import type { ServerResponse } from 'node:http';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { createProductAuditAdapter, type AuditedCallContext } from '@neburyx/ee-ai-runtime';
import { completion, json, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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

async function one(reply: StubReply, extra: { key?: string; baseUrl?: string; abortAfterMs?: number } = {}) {
  stub.reply = reply;
  const baseUrl = extra.baseUrl ?? stub.baseUrl;
  const fresh = memory();
  const keyed = extra.key === undefined ? {} : { key: extra.key };
  const model = await createAuditedOpenAiChatModel({ model: 'local-model', baseUrl, limits: LIMITS, ...keyed, audit: createProductAuditAdapter({ sink: fresh.sink }), hook: HOOK });
  const controller = new AbortController();
  if (extra.abortAfterMs !== undefined) setTimeout(() => controller.abort(), extra.abortAfterMs);
  const outcome = await model?.invoke(MESSAGES, { signal: controller.signal }).then(
    (answer) => ({ answer: String(answer.content) }),
    (failure: unknown) => ({ code: (failure as { code?: string }).code, name: (failure as Error).name }),
  );
  return { events: fresh.events, outcome, body: stub.bodies.splice(0), headers: stub.headers.splice(0)[0], url: stub.urls.splice(0)[0] };
}

describe('the audited OpenAI-compatible chat model over the library and the audit adapter', () => {
  it('sends the request to the path: model, output limit, messages, no cache marker', async () => {
    const seen = await one(json(200, completion()));
    expect(seen.body).toHaveLength(1);
    expect(JSON.parse(seen.body[0] ?? '{}')).toEqual({ model: 'local-model', stream: false, max_tokens: 111, messages: [{ role: 'system', content: 'the fixed instructions' }, { role: 'user', content: 'a question' }] });
    expect(seen.url).toContain('/v1/chat/completions');
    expect(seen.outcome).toEqual({ answer: 'A synthetic answer.' });
  });

  it('sends a fixed placeholder as the bearer value when no key is given, and the key when one is', async () => {
    const without = await one(json(200, completion()));
    expect(String(without.headers?.['authorization'])).toMatch(/^Bearer a-local-server-needs-no-key$/);
    const keyed = await one(json(200, completion()), { key: KEY });
    expect(keyed.headers?.['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('accepts an address with a trailing slash', async () => {
    const seen = await one(json(200, completion()), { baseUrl: `${stub.baseUrl}/` });
    expect(seen.url).toBe('/v1/chat/completions');
  });
});

const SHA = 'd086a941c6bcc53e7dbe4ed76dad050ff5bcd75a34477a9036c1c9164f9d8be9';
const UNKNOWN = { tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' };
const eventOf = (result: 'success' | 'failed', ai: Record<string, unknown>) => ({
  actorId: 'person-1',
  actorRole: 'investigator',
  action: 'assistant.agent',
  result,
  sourceId: 'source-1',
  investigationId: 'inv-1',
  traceId: 'trace-1',
  detail: { ai: { modelRef: 'local-model', promptId: 'assistant.agent', promptVersion: '1', promptSha256: SHA, ...ai } },
});

describe('one product event for each call', () => {
  it('for a success: the answer and the event with the counts the server stated, and none for the cache', async () => {
    const seen = await one(json(200, completion()));
    expect(seen.outcome).toEqual({ answer: 'A synthetic answer.' });
    expect(seen.events).toEqual([eventOf('success', { tokensIn: 12, tokensOut: 34, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' })]);
  });

  it.each([
    ['a 429', json(429, { error: { type: 'rate_limit_error', message: 'slow' } }), 'rate-limited', { errorClass: 'RateLimitError', errorCode: '429' }],
    ['a 401', json(401, { error: { type: 'authentication_error', message: 'no' } }), 'rejected', { errorClass: 'AuthenticationError', errorCode: '401' }],
    ['a 500', json(500, { error: { type: 'server_error', message: 'broken' } }), 'provider-error', { errorClass: 'InternalServerError', errorCode: '500' }],
    ['a dropped connection', (response: ServerResponse) => response.destroy(), 'unreachable', { errorClass: 'APIConnectionError' }],
  ] as const)('for %s: the thrown code and the failed event with its failure detail', async (_name, reply, code, failure) => {
    const seen = await one(reply);
    expect(seen.outcome).toEqual({ code, name: 'Error' });
    expect(seen.events).toEqual([eventOf('failed', { ...UNKNOWN, failure })]);
  });

  it('for an aborted call: a timeout code and one failed event', async () => {
    const seen = await one((response) => void held.push(response), { abortAfterMs: 100 });
    expect(seen.outcome).toEqual({ code: 'timeout', name: 'Error' });
    expect(seen.events).toEqual([eventOf('failed', { ...UNKNOWN, failure: { errorClass: 'Error' } })]);
  });
});

describe('what the library builds beyond the plain request', () => {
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

  it('reaches the path prefix of a gateway before /v1', async () => {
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
