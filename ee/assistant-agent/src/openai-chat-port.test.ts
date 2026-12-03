import type { ServerResponse } from 'node:http';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { createCallRecorder as createLegacyCallRecorder, createProductAuditAdapter, type AuditedCallContext } from '@neburyx/ee-ai-runtime';
import { completion, json, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createOpenAiCompatibleChatModel as createLegacyChatModel } from './chat-model.js';
import { createAuditedOpenAiChatModel } from './chat-port.js';
import { applyTracingSetting, resetTracingGuardForTest } from './tracing-guard.js';

const KEY = ['synthetic', 'credential', '1313'].join('-');
const CONTEXT: AuditedCallContext = { action: 'assistant.agent', actorId: 'person-1', actorRole: 'investigator', traceId: 'trace-1', sourceId: 'source-1', investigationId: 'inv-1' };
const MESSAGES = [new SystemMessage('the fixed instructions'), new HumanMessage('a question')];
const LIMITS = { timeoutMs: 5000, maxTokens: 111 };
const HOOK = { context: () => CONTEXT, promptId: 'assistant.agent', promptVersion: 1, modelRef: 'local-model' } as const;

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
  stub.urls.length = 0;
});

const memory = () => {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: async (event) => void events.push(event) };
  return { events, sink };
};

interface Pair {
  readonly newEvents: AuditEvent[];
  readonly oldEvents: AuditEvent[];
  readonly outcomeNew: unknown;
  readonly outcomeOld: unknown;
  readonly bodyNew: string[];
  readonly bodyOld: string[];
  readonly headersNew: Record<string, unknown> | undefined;
  readonly headersOld: Record<string, unknown> | undefined;
  readonly urlNew: string | undefined;
  readonly urlOld: string | undefined;
}

async function both(reply: StubReply, extra: { key?: string; baseUrl?: string; abortAfterMs?: number } = {}): Promise<Pair> {
  stub.reply = reply;
  const baseUrl = extra.baseUrl ?? stub.baseUrl;
  const fresh = memory();
  const old = memory();
  const keyed = extra.key === undefined ? {} : { key: extra.key };
  const modern = await createAuditedOpenAiChatModel({ model: 'local-model', baseUrl, limits: LIMITS, ...keyed, audit: createProductAuditAdapter({ sink: fresh.sink }), hook: HOOK });
  const previous = createLegacyChatModel({ model: 'local-model', baseUrl, limits: LIMITS, ...keyed, hook: { ...HOOK, recorder: createLegacyCallRecorder({ sink: old.sink }) } });
  const run = async (model: { invoke: typeof previous.invoke } | undefined): Promise<unknown> => {
    const controller = new AbortController();
    if (extra.abortAfterMs !== undefined) setTimeout(() => controller.abort(), extra.abortAfterMs);
    return model?.invoke(MESSAGES, { signal: controller.signal }).then(
      (answer) => ({ answer: String(answer.content) }),
      (failure: unknown) => ({ code: (failure as { code?: string }).code, name: (failure as Error).name }),
    );
  };
  const outcomeNew = await run(modern);
  const bodyNew = stub.bodies.splice(0);
  const headersNew = stub.headers.splice(0)[0];
  const urlNew = stub.urls.splice(0)[0];
  const outcomeOld = await run(previous);
  const bodyOld = stub.bodies.splice(0);
  const headersOld = stub.headers.splice(0)[0];
  const urlOld = stub.urls.splice(0)[0];
  return { newEvents: fresh.events, oldEvents: old.events, outcomeNew, outcomeOld, bodyNew, bodyOld, headersNew, headersOld, urlNew, urlOld };
}

describe('the audited OpenAI-compatible chat model over the library and the audit adapter', () => {
  it('sends the request the old model sent, to the same path: model, output limit, messages, no cache marker', async () => {
    const seen = await both(json(200, completion()));
    expect(seen.bodyNew).toHaveLength(1);
    expect(JSON.parse(seen.bodyNew[0] ?? '{}')).toEqual(JSON.parse(seen.bodyOld[0] ?? '{}'));
    expect(seen.bodyNew[0]).not.toContain('cache_control');
    expect(seen.urlNew).toBe(seen.urlOld);
    expect(seen.urlNew).toContain('/v1/chat/completions');
    expect(seen.outcomeNew).toEqual(seen.outcomeOld);
  });

  it('sends the same fixed placeholder as the bearer value when no key is given, and the key when one is', async () => {
    const without = await both(json(200, completion()));
    expect(without.headersNew?.['authorization']).toBe(without.headersOld?.['authorization']);
    expect(String(without.headersNew?.['authorization'])).toMatch(/^Bearer a-local-server-needs-no-key$/);
    const keyed = await both(json(200, completion()), { key: KEY });
    expect(keyed.headersNew?.['authorization']).toBe(`Bearer ${KEY}`);
    expect(keyed.headersOld?.['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('accepts an address with a trailing slash, as before', async () => {
    const seen = await both(json(200, completion()), { baseUrl: `${stub.baseUrl}/` });
    expect(seen.urlNew).toBe(seen.urlOld);
    expect(seen.urlNew).toBe('/v1/chat/completions');
  });
});

describe('one product event for each call, equal to the one the old chat model stores', () => {
  it.each([
    ['a success', json(200, completion())],
    ['a 429', json(429, { error: { type: 'rate_limit_error', message: 'slow' } })],
    ['a 401', json(401, { error: { type: 'authentication_error', message: 'no' } })],
    ['a 500', json(500, { error: { type: 'server_error', message: 'broken' } })],
    ['a dropped connection', (response: ServerResponse) => response.destroy()],
  ] as const)('for %s', async (_name, reply) => {
    const seen = await both(reply);
    expect(seen.newEvents).toHaveLength(1);
    expect(seen.newEvents).toEqual(seen.oldEvents);
    expect(seen.outcomeNew).toEqual(seen.outcomeOld);
  });

  it('for an aborted call: one failed event, equal to the old one', async () => {
    const seen = await both((response) => void held.push(response), { abortAfterMs: 100 });
    expect(seen.newEvents).toHaveLength(1);
    expect(seen.newEvents[0]?.result).toBe('failed');
    expect(seen.newEvents).toEqual(seen.oldEvents);
  });
});

describe('what the library builds that the old model did not', () => {
  const build = (extra: { key?: string; baseUrl?: string }) =>
    createAuditedOpenAiChatModel({ model: 'local-model', baseUrl: extra.baseUrl ?? stub.baseUrl, limits: LIMITS, ...(extra.key === undefined ? {} : { key: extra.key }), audit: createProductAuditAdapter({ sink: memory().sink }), hook: HOOK });

  it.each(['', '   '])('treats the supplied blank key %j as no key: the model is built and the placeholder is sent, never a blank bearer value', async (key) => {
    stub.reply = json(200, completion());
    const model = await build({ key });
    expect(model).toBeDefined();
    await model?.invoke(MESSAGES);
    expect(stub.headers.map((headers) => headers['authorization'])).toEqual(['Bearer a-local-server-needs-no-key']);
  });

  it.each(['http://user:secret@127.0.0.1:9', 'http://127.0.0.1:9?x=1', 'http://127.0.0.1:9#frag'])('refuses %s with a setting error that never holds the value', async (baseUrl) => {
    const failure = await build({ baseUrl }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).not.toContain('secret');
    expect(failure?.message).not.toContain(baseUrl);
  });

  it('reaches the path prefix of a gateway before /v1, as the old constructor did', async () => {
    stub.reply = json(200, completion());
    const model = await build({ baseUrl: `${stub.baseUrl}/gateway/` });
    await model?.invoke(MESSAGES);
    expect(stub.urls).toEqual(['/gateway/v1/chat/completions']);
  });
});

describe('the tracing variables when the OpenAI-compatible model is made', () => {
  const present = () => Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/iu.test(name)).sort();
  const make = () => createAuditedOpenAiChatModel({ model: 'local-model', baseUrl: stub.baseUrl, limits: LIMITS, audit: createProductAuditAdapter({ sink: memory().sink }), hook: HOOK });

  it('removes a variable set after the import before the model is made', async () => {
    process.env['LANGSMITH_TRACING'] = 'true';
    process.env['LANGCHAIN_API_KEY'] = 'a-synthetic-tracing-key';
    await make();
    expect(present()).toEqual([]);
  });

  it('keeps the supported variables of an opt-in and removes the others', async () => {
    const operator: Record<string, string> = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'a-synthetic-tracing-key', LANGSMITH_ENDPOINT: 'https://tracing.example.test', LANGCHAIN_VERBOSE: 'true' };
    try {
      Object.assign(process.env, operator);
      applyTracingSetting(false);
      Object.assign(process.env, operator);
      applyTracingSetting(true);
      await make();
      expect(present()).toEqual(['LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
      expect(process.env['LANGCHAIN_VERBOSE']).toBeUndefined();
    } finally {
      resetTracingGuardForTest();
    }
  });
});

describe('the credential in the events of the OpenAI-compatible chat model, with a server that echoes it', () => {
  const ECHO = ['syntheticcredential', 'eeee'].join('');
  it.each([
    ['as the error type of a failed call', json(500, { error: { type: ECHO, message: ECHO } })],
    ['as the model name of a successful reply', json(200, completion({ model: ECHO }))],
    ['in the text of a reply', json(200, completion({}, { content: ECHO }))],
  ] as const)('is in no audit event, %s', async (_name, reply) => {
    stub.reply = reply;
    const { events, sink } = memory();
    const model = await createAuditedOpenAiChatModel({ model: 'local-model', baseUrl: stub.baseUrl, limits: LIMITS, key: ECHO, audit: createProductAuditAdapter({ sink }), hook: HOOK });
    await model?.invoke(MESSAGES).catch(() => undefined);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events).includes(ECHO)).toBe(false);
  });
});
