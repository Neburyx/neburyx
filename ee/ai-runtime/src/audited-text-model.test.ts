import type { ServerResponse } from 'node:http';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { json, message, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { promptRecordOf, type ModelAnswer as LibraryAnswer, type TextModel } from '@neburyx-kit/llm-runtime';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createProductAuditAdapter } from './audit-adapter.js';
import { AuditUnavailableError, type AuditedCallContext } from './audited-contract.js';
import { createAuditedTextModel } from './audited-text-model.js';
import type { ProviderConfiguration } from './provider-configuration.js';
import type { ModelAnswer } from './reply-contract.js';
import { createTextModel } from './text-model.js';

const KEY = ['synthetic', 'credential', '9999'].join('-');
const ENV = { TEST_KEY: KEY };
const RUN_ID = '01939999-0000-7000-8000-0000000000cc';
const REQUEST = { promptId: 'test.prompt', version: 3, instructions: 'The fixed instructions.', values: 'the values' };
const CONTEXT: AuditedCallContext = { action: 'test.call', actorId: 'actor-1', actorRole: 'investigator', traceId: 'trace-1', sourceId: 'source-1', investigationId: 'inv-1', runId: RUN_ID };
const settings = (timeoutMs = 400, maxRetries = 0): ProviderConfiguration => ({
  provider: 'anthropic',
  model: 'claude-test-model',
  key: { kind: 'env', name: 'TEST_KEY' },
  cache: { enabled: true, ttl: '5m' },
  limits: { timeoutMs, maxRetries, maxTokens: 64, effort: 'low' },
});

let stub: LocalStub;
const held: ServerResponse[] = [];
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(() => stub.close());
afterEach(() => {
  for (const response of held.splice(0)) response.destroy();
  stub.bodies.length = 0;
});

const error = (status: number, type: string): StubReply => json(status, { type: 'error', error: { type, message: 'a synthetic failure' } });
const memory = (write: (event: AuditEvent) => Promise<void> = async () => undefined) => {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: async (event) => (events.push(event), write(event)) };
  return { events, sink };
};

/** The audited text call over the Anthropic text model and the stub, with its own memory sink. */
function pair(configuration: ProviderConfiguration, overrides: { sink?: AuditSink } = {}) {
  const fresh = memory();
  const adapter = createProductAuditAdapter({ sink: overrides.sink ?? fresh.sink });
  const modern = createAuditedTextModel({ model: createTextModel({ configuration, env: ENV, baseUrl: stub.baseUrl }), modelRef: configuration.model, adapter });
  return { modern, fresh };
}

describe('one product event for each call, with the values the contract holds', () => {
  const ZERO = { tokensIn: 'unknown', tokensOut: 'unknown' } as const;
  const CASES: readonly [string, StubReply, { readonly status: string; readonly result: string; readonly counts: Record<string, unknown> }][] = [
    ['a success', json(200, message({ usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 5 } })), { status: 'ok', result: 'success', counts: { tokensIn: 12, tokensOut: 34, cacheReadTokens: 5 } }],
    ['a success with no usage', json(200, message({ usage: undefined })), { status: 'ok', result: 'success', counts: ZERO }],
    ['a refusal', json(200, message({ stop_reason: 'refusal', content: [] })), { status: 'refused', result: 'refused', counts: {} }],
    ['a 500', error(500, 'api_error'), { status: 'failed', result: 'failed', counts: ZERO }],
    ['a 401', error(401, 'authentication_error'), { status: 'failed', result: 'failed', counts: ZERO }],
    ['a 429', error(429, 'rate_limit_error'), { status: 'failed', result: 'failed', counts: ZERO }],
    ['a bad reply', json(200, { unexpected: true }), { status: 'failed', result: 'failed', counts: ZERO }],
    ['a reply cut at the token limit', json(200, message({ stop_reason: 'max_tokens' })), { status: 'failed', result: 'failed', counts: {} }],
    ['a call that times out', (response) => void held.push(response), { status: 'failed', result: 'failed', counts: ZERO }],
  ];

  it.each(CASES)('for %s', async (_name, reply, expected) => {
    stub.reply = reply;
    const { modern, fresh } = pair(settings());
    const answer = await modern.call(REQUEST, CONTEXT, new AbortController().signal);
    expect(answer.status).toBe(expected.status);
    expect(fresh.events).toHaveLength(1);
    expect(fresh.events[0]).toMatchObject({ actorId: 'actor-1', actorRole: 'investigator', action: 'test.call', result: expected.result, sourceId: 'source-1', investigationId: 'inv-1', traceId: 'trace-1' });
    expect(fresh.events[0]?.detail?.ai).toMatchObject({ promptId: 'test.prompt', promptVersion: '3', ...expected.counts });
    // the text path stores no failure detail: the failure code of the product is never part of an event
    expect(fresh.events[0]?.detail?.ai).not.toHaveProperty('failure');
  });

  it('for a call that retries: one event for the logical call', async () => {
    stub.reply = (response) => {
      response.writeHead(500, { 'content-type': 'application/json', 'retry-after-ms': '1' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'again' } }));
    };
    const { modern, fresh } = pair(settings(20_000, 2));
    await modern.call(REQUEST, CONTEXT, new AbortController().signal);
    expect(stub.bodies).toHaveLength(3);
    expect(fresh.events).toHaveLength(1);
    expect(fresh.events[0]).toMatchObject({ result: 'failed' });
  });

  it('records the action, role, scope, model and prompt of the call as the contract holds them', async () => {
    stub.reply = json(200, message());
    const { modern, fresh } = pair(settings());
    await modern.call(REQUEST, CONTEXT, new AbortController().signal);
    expect(fresh.events[0]).toMatchObject({ actorId: 'actor-1', actorRole: 'investigator', action: 'test.call', result: 'success', sourceId: 'source-1', investigationId: 'inv-1', traceId: 'trace-1' });
    expect(fresh.events[0]?.detail?.ai).toMatchObject({ promptId: 'test.prompt', promptVersion: '3', runId: RUN_ID, tokensIn: 12, tokensOut: 34 });
  });
});

describe('the answer callback and the sink', () => {
  it('calls the callback with the answer in the product shape only after the sink has settled, and holds the answer until then', async () => {
    stub.reply = json(200, message());
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { sink } = memory(async () => {
      order.push('sink');
      await gate;
      order.push('sink settled');
    });
    const { modern } = pair(settings(), { sink });
    let seen: ModelAnswer | undefined;
    const pending = modern.call(REQUEST, { ...CONTEXT, onProviderAnswer: (answer) => (order.push('callback'), (seen = answer)) }, new AbortController().signal).then((answer) => (order.push('returned'), answer));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(order).toEqual(['sink']);
    release();
    await pending;
    expect(order).toEqual(['sink', 'sink settled', 'callback', 'returned']);
    expect(seen).toMatchObject({ status: 'ok', usage: { kind: 'known' } });
    expect(JSON.stringify(seen)).not.toContain('"state"');
  });

  it('throws the product AuditUnavailableError, and never calls the callback, when the sink rejects', async () => {
    stub.reply = json(200, message());
    const { sink } = memory(() => Promise.reject(new Error('the store is down')));
    const { modern } = pair(settings(), { sink });
    const seen: ModelAnswer[] = [];
    await expect(modern.call(REQUEST, { ...CONTEXT, onProviderAnswer: (answer) => seen.push(answer) }, new AbortController().signal)).rejects.toBeInstanceOf(AuditUnavailableError);
    expect(seen).toEqual([]);
  });
});

describe('a call that cannot be recorded', () => {
  it('throws a RangeError, before any request or event, for a prompt id or a version the event cannot hold', async () => {
    stub.reply = json(200, message());
    const { modern, fresh } = pair(settings());
    await expect(modern.call({ ...REQUEST, promptId: 'a prompt id with spaces' }, CONTEXT, new AbortController().signal)).rejects.toThrow(new RangeError('the prompt id or version cannot be recorded in the audit'));
    await expect(modern.call({ ...REQUEST, version: -1 }, CONTEXT, new AbortController().signal)).rejects.toBeInstanceOf(RangeError);
    expect(stub.bodies).toHaveLength(0);
    expect(fresh.events).toHaveLength(0);
  });

  it('throws the product AuditUnavailableError for a scope the adapter refuses, before the model is called', async () => {
    stub.reply = json(200, message());
    const { modern, fresh } = pair(settings());
    await expect(modern.call(REQUEST, { ...CONTEXT, runId: 'not-a-run-id' }, new AbortController().signal)).rejects.toBeInstanceOf(AuditUnavailableError);
    expect(stub.bodies).toHaveLength(0);
    expect(fresh.events).toHaveLength(0);
  });

  const answerOf = (overrides: Partial<Extract<LibraryAnswer, { status: 'ok' }>>): LibraryAnswer => ({ status: 'ok', text: 't', usage: { state: 'unknown' }, model: 'm', prompt: promptRecordOf(REQUEST), ...overrides });
  const modelOf = (answer: LibraryAnswer): TextModel => ({ complete: async () => answer });
  const withModel = (model: TextModel) => {
    const { events, sink } = memory();
    return { events, call: createAuditedTextModel({ model, modelRef: 'configured-model', adapter: createProductAuditAdapter({ sink }) }) };
  };

  it('records a failed event and then throws the product AuditUnavailableError for an answer whose prompt record differs from the one sent, and returns no answer', async () => {
    const { events, call } = withModel(modelOf(answerOf({ prompt: { id: 'other.prompt', version: 3, sha256: 'a'.repeat(64) } })));
    await expect(call.call(REQUEST, CONTEXT, new AbortController().signal)).rejects.toBeInstanceOf(AuditUnavailableError);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'failed', detail: { ai: { promptId: 'test.prompt', modelRef: 'configured-model' } } });
  });

  it('throws the product AuditUnavailableError for an event that cannot be built, and returns no answer', async () => {
    const { events, call } = withModel(modelOf(answerOf({ model: '' })));
    await expect(call.call(REQUEST, CONTEXT, new AbortController().signal)).rejects.toBeInstanceOf(AuditUnavailableError);
    expect(events).toHaveLength(0);
  });
});

describe('a call that fails or is cancelled', () => {
  it('records a failure and rethrows the original error when the model throws, keeping its text out of the event', async () => {
    const original = new Error('SENTINEL-ERROR-TEXT');
    const { events, sink } = memory();
    const call = createAuditedTextModel({ model: { complete: () => Promise.reject(original) }, modelRef: 'configured-model', adapter: createProductAuditAdapter({ sink }) });
    await expect(call.call(REQUEST, CONTEXT, new AbortController().signal)).rejects.toBe(original);
    expect(events).toHaveLength(1);
    expect(events[0]?.result).toBe('failed');
    expect(JSON.stringify(events)).not.toContain('SENTINEL-ERROR-TEXT');
  });

  it('stores one failed event for a model that throws after an abort, and rethrows the original error', async () => {
    const abort = new AbortController();
    const original = new Error('aborted by the caller');
    const throwing = { complete: async () => (abort.abort(), Promise.reject(original)) };
    const modern = memory();
    const call = createAuditedTextModel({ model: throwing, modelRef: 'configured-model', adapter: createProductAuditAdapter({ sink: modern.sink }) });
    await expect(call.call(REQUEST, CONTEXT, abort.signal)).rejects.toBe(original);
    expect(modern.events).toHaveLength(1);
    expect(modern.events[0]).toMatchObject({ result: 'failed' });
    expect(modern.events[0]?.detail?.ai).toMatchObject({ modelRef: 'configured-model', tokensIn: 'unknown', tokensOut: 'unknown' });
  });

  it('stores for an Anthropic call that the caller aborts, which answers failed with the code timeout, one failed event', async () => {
    stub.reply = (response) => void held.push(response);
    const { modern, fresh } = pair(settings(20_000));
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    expect(await modern.call(REQUEST, CONTEXT, abort.signal)).toMatchObject({ status: 'failed', code: 'timeout' });
    expect(fresh.events).toHaveLength(1);
    expect(fresh.events[0]).toMatchObject({ result: 'failed' });
  });
});

describe('the call as a provider', () => {
  it('is the same call for one context, with the answer in the product shape', async () => {
    stub.reply = json(200, message());
    const { modern, fresh } = pair(settings());
    const answer = await modern.asProvider(CONTEXT).complete(REQUEST, new AbortController().signal);
    expect(answer).toMatchObject({ status: 'ok', usage: { kind: 'known' } });
    expect(fresh.events).toHaveLength(1);
    expect(modern.modelRef).toBe('claude-test-model');
  });
});
