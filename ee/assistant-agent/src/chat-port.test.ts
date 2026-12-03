import type { ServerResponse } from 'node:http';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { createCallRecorder as createLegacyCallRecorder, createProductAuditAdapter, type AuditedCallContext } from '@neburyx/ee-ai-runtime';
import { json, message, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAnthropicChatModel as createLegacyChatModel } from './chat-model.js';
import { createAuditedChatModel } from './chat-port.js';
import { applyTracingSetting, resetTracingGuardForTest } from './tracing-guard.js';
import type { CallTrace } from './audited-model.js';

const KEY = ['synthetic', 'credential', '1212'].join('-');
const CONTEXT: AuditedCallContext = { action: 'assistant.agent', actorId: 'person-1', actorRole: 'investigator', traceId: 'trace-1', sourceId: 'source-1', investigationId: 'inv-1' };
const MESSAGES = [new SystemMessage('the fixed instructions'), new HumanMessage('a question')];
const configuration = (cacheEnabled: boolean, ttl: '5m' | '1h' = '1h') => ({
  model: 'model-a',
  key: { kind: 'env' as const, name: 'THE_KEY' },
  cache: { enabled: cacheEnabled, ttl },
  limits: { timeoutMs: 5000, maxRetries: 0, maxTokens: 321, effort: 'low' as const },
});
const ENV = { THE_KEY: KEY };

let stub: LocalStub;
const held: ServerResponse[] = [];
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(() => stub.close());
afterEach(() => {
  for (const response of held.splice(0)) response.destroy();
  stub.bodies.length = 0;
  stub.headers.length = 0;
  resetTracingGuardForTest();
});

const memory = (write: (event: AuditEvent) => Promise<void> = async () => undefined) => {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: async (event) => (events.push(event), write(event)) };
  return { events, sink };
};
const error = (status: number, type: string): StubReply => json(status, { type: 'error', error: { type, message: 'a synthetic failure' } });

/** A record of the calls the host keeps: what it was told, in order. */
function tracker(log: string[]): (call: { instructions: string }) => CallTrace {
  return (call) => {
    log.push(`start:${call.instructions}`);
    return {
      received: (answer) => void log.push(`received:${answer.text}:${answer.usage.kind}:${answer.model}`),
      end: (outcome) => void log.push(`end:${outcome.aborted}:${outcome.failure?.code ?? 'none'}:${outcome.failure?.errorClass ?? 'none'}`),
    };
  };
}

async function both(reply: StubReply, options: { cache?: boolean; abortAfterMs?: number } = {}) {
  stub.reply = reply;
  const fresh = memory();
  const old = memory();
  const freshLog: string[] = [];
  const oldLog: string[] = [];
  const modern = await createAuditedChatModel({
    configuration: configuration(options.cache ?? true),
    env: ENV,
    baseUrl: stub.baseUrl,
    audit: createProductAuditAdapter({ sink: fresh.sink }),
    hook: { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a', trace: tracker(freshLog) },
  });
  const previous = await createLegacyChatModel({
    configuration: configuration(options.cache ?? true),
    env: ENV,
    baseUrl: stub.baseUrl,
    hook: { recorder: createLegacyCallRecorder({ sink: old.sink }), context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a', trace: tracker(oldLog) },
  });
  const run = async (model: typeof modern) => {
    const controller = new AbortController();
    if (options.abortAfterMs !== undefined) setTimeout(() => controller.abort(), options.abortAfterMs);
    return model?.invoke(MESSAGES, { signal: controller.signal }).then(
      (answer) => ({ answer: String(answer.content) }),
      (failure: unknown) => ({ code: (failure as { code?: string }).code, name: (failure as Error).name }),
    );
  };
  const outcomeNew = await run(modern);
  const bodyNew = stub.bodies.splice(0);
  const outcomeOld = await run(previous);
  const bodyOld = stub.bodies.splice(0);
  return { fresh, old, freshLog, oldLog, outcomeNew, outcomeOld, bodyNew, bodyOld };
}

describe('the audited Anthropic chat model over the library and the audit adapter', () => {
  it('sends the request the old chat model sent: model, output limit, effort, no retry, cache breakpoints with the lifetime, and the credential', async () => {
    const seen = await both(json(200, message()));
    expect(seen.bodyNew).toHaveLength(1);
    expect(JSON.parse(seen.bodyNew[0] ?? '{}')).toEqual(JSON.parse(seen.bodyOld[0] ?? '{}'));
    expect(JSON.parse(seen.bodyNew[0] ?? '{}')).toMatchObject({ model: 'model-a', max_tokens: 321, output_config: { effort: 'low' } });
    expect(seen.bodyNew[0]).toContain('"ttl":"1h"');
    expect(stub.headers.map((headers) => headers.authorization)).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`]);
  });

  it('sends no cache marker with caching off', async () => {
    const seen = await both(json(200, message()), { cache: false });
    expect(seen.bodyNew[0]).not.toContain('cache_control');
    expect(JSON.parse(seen.bodyNew[0] ?? '{}')).toEqual(JSON.parse(seen.bodyOld[0] ?? '{}'));
  });

  it('is undefined, with no request, when the key cannot be read, and keeps no reason', async () => {
    const model = await createAuditedChatModel({
      configuration: configuration(true),
      env: {},
      baseUrl: stub.baseUrl,
      audit: createProductAuditAdapter({ sink: memory().sink }),
      hook: { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' },
    });
    expect(model).toBeUndefined();
    expect(stub.bodies).toHaveLength(0);
  });
});

describe('one product event for each call, equal to the one the old chat model stores', () => {
  it.each([
    ['a success', json(200, message({ usage: { input_tokens: 120, output_tokens: 7, cache_read_input_tokens: 100, cache_creation_input_tokens: 10 } }))],
    ['a 429', error(429, 'rate_limit_error')],
    ['a 401', error(401, 'authentication_error')],
    ['a 500', error(500, 'api_error')],
    ['a dropped connection', (response: ServerResponse) => response.destroy()],
  ] as const)('for %s: the events, the failure class and codes, and the order of what the host is told', async (_name, reply) => {
    const seen = await both(reply);
    expect(seen.fresh.events).toHaveLength(1);
    expect(seen.fresh.events).toEqual(seen.old.events);
    expect(seen.freshLog).toEqual(seen.oldLog);
    expect(seen.outcomeNew).toEqual(seen.outcomeOld);
  });

  it('for an aborted call: a failed event with the short failure detail, as the old model stores it, and the same error class', async () => {
    const seen = await both((response) => void held.push(response), { abortAfterMs: 100 });
    expect(seen.fresh.events).toHaveLength(1);
    expect(seen.fresh.events[0]?.result).toBe('failed');
    expect(seen.fresh.events).toEqual(seen.old.events);
    expect(seen.freshLog).toEqual(seen.oldLog);
  });
});

describe('the tracing variables when a model is made', () => {
  it('are removed from the environment before the model is made, and a variable set after the import is removed too', async () => {
    process.env['LANGSMITH_TRACING'] = 'true';
    process.env['LANGCHAIN_API_KEY'] = 'a-synthetic-tracing-key';
    await createAuditedChatModel({
      configuration: configuration(true),
      env: ENV,
      baseUrl: stub.baseUrl,
      audit: createProductAuditAdapter({ sink: memory().sink }),
      hook: { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' },
    });
    expect(Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/iu.test(name))).toEqual([]);
  });

  it('keeps the supported variables of an opt-in and removes the others, for the model of the library as for the old one', async () => {
    const operator: Record<string, string> = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'a-synthetic-tracing-key', LANGSMITH_ENDPOINT: 'https://tracing.example.test', LANGCHAIN_VERBOSE: 'true' };
    const present = () => Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/iu.test(name)).sort();
    try {
      Object.assign(process.env, operator);
      applyTracingSetting(false);
      Object.assign(process.env, operator);
      applyTracingSetting(true);
      expect(present()).toEqual(['LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
      await createAuditedChatModel({
        configuration: configuration(true),
        env: ENV,
        baseUrl: stub.baseUrl,
        audit: createProductAuditAdapter({ sink: memory().sink }),
        hook: { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' },
      });
      expect(present()).toEqual(['LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
      expect(process.env['LANGCHAIN_VERBOSE']).toBeUndefined();
    } finally {
      resetTracingGuardForTest();
    }
  });
});

describe('the credential in the events of the chat model, with a server that echoes it', () => {
  const ECHO = ['syntheticcredential', 'wwww'].join('');
  it.each([
    ['as the error type of a failed call', error(500, ECHO)],
    ['as the model name of a successful reply', json(200, message({ model: ECHO }))],
  ] as const)('is in no audit event, %s', async (_name, reply) => {
    stub.reply = reply;
    const { events, sink } = memory();
    const model = await createAuditedChatModel({
      configuration: configuration(true),
      env: { THE_KEY: ECHO },
      baseUrl: stub.baseUrl,
      audit: createProductAuditAdapter({ sink }),
      hook: { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' },
    });
    await model?.invoke(MESSAGES).catch(() => undefined);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events).includes(ECHO)).toBe(false);
  });
});

describe('a refused redirect on the chat model', () => {
  it('stores one failed event with the redirect-refused code, and holds no target of the redirect', async () => {
    stub.reply = (response) => {
      response.writeHead(307, { location: 'http://127.0.0.1:9/elsewhere?secret=1' });
      response.end();
    };
    const { events, sink } = memory();
    const model = await createAuditedChatModel({
      configuration: configuration(true),
      env: ENV,
      baseUrl: stub.baseUrl,
      audit: createProductAuditAdapter({ sink }),
      hook: { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' },
    });
    await model?.invoke(MESSAGES).catch(() => undefined);
    expect(events).toHaveLength(1);
    expect(events[0]?.result).toBe('failed');
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(events[0]?.detail).toMatchObject({ ai: { failure: { errorCode: 'redirect-refused' } } });
  });
});
