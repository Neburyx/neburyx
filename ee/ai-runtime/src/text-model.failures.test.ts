import type { ServerResponse } from 'node:http';
import { json, message, startLocalStub, startPlainStub, type LocalStub, type StubReply, type StubServer } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderFailure } from '@neburyx-kit/llm-providers';
import type { ProviderConfiguration } from './provider-configuration.js';
import { createTextModel } from './text-model.js';

const KEY = ['synthetic', 'credential', '3333'].join('-');
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'Summarise.', values: 'a synthetic view' };
const SIGNAL = new AbortController().signal;
const ENV = { TEST_KEY: KEY };

const configuration = (timeoutMs: number, maxRetries = 0): Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'> => ({
  model: 'm',
  key: { kind: 'env', name: 'TEST_KEY' },
  limits: { timeoutMs, maxRetries, maxTokens: 64, effort: 'low' },
  cache: { enabled: false, ttl: '5m' },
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
const retryNow = (status: number): StubReply => (response) => {
  response.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '1' });
  response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'again' } }));
};

interface Case {
  readonly reply: StubReply;
  readonly status: 'failed' | 'refused';
  readonly code?: string;
  /** What the failure callback is told: the code, the status and the short error type, and nothing else. */
  readonly reports: readonly Record<string, unknown>[];
}

const CASES: Readonly<Record<string, Case>> = {
  timeout: { reply: (response) => void held.push(response), status: 'failed', code: 'timeout', reports: [{ code: 'timeout' }] },
  unreachable: { reply: (response) => response.destroy(), status: 'failed', code: 'unreachable', reports: [{ code: 'unreachable' }] },
  'a 401': { reply: error(401, 'authentication_error'), status: 'failed', code: 'rejected', reports: [{ code: 'rejected', status: 401, errorType: 'authentication_error' }] },
  'a 403': { reply: error(403, 'permission_error'), status: 'failed', code: 'rejected', reports: [{ code: 'rejected', status: 403, errorType: 'permission_error' }] },
  'a 429': { reply: error(429, 'rate_limit_error'), status: 'failed', code: 'rate-limited', reports: [{ code: 'rate-limited', status: 429, errorType: 'rate_limit_error' }] },
  'a 500': { reply: error(500, 'api_error'), status: 'failed', code: 'provider-error', reports: [{ code: 'provider-error', status: 500, errorType: 'api_error' }] },
  'a bad reply': { reply: json(200, { unexpected: true }), status: 'failed', code: 'bad-reply', reports: [{ code: 'bad-reply', status: 200 }] },
  'a reply cut at the token limit': { reply: json(200, message({ stop_reason: 'max_tokens' })), status: 'failed', code: 'truncated', reports: [{ code: 'truncated', status: 200 }] },
  'a refusal': { reply: json(200, message({ stop_reason: 'refusal', content: [] })), status: 'refused', reports: [] },
};

describe('each failure answers the code of the reply, as the provider has always done', () => {
  it.each(Object.entries(CASES))('%s', async (_name, expected) => {
    stub.reply = expected.reply;
    const settings = configuration(400);
    const newFailures: ProviderFailure[] = [];
    const answer = await createTextModel({ configuration: settings, env: ENV, baseUrl: stub.baseUrl, onFailure: (failure) => void newFailures.push(failure) }).complete(REQUEST, SIGNAL);
    expect(answer.status).toBe(expected.status);
    if (expected.code !== undefined) expect(answer).toMatchObject({ code: expected.code });
    expect(answer.prompt).toEqual({ id: 'test.prompt', version: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(newFailures).toEqual(expected.reports);
  });

  it('leaves the answer unchanged when the failure callback throws', async () => {
    stub.reply = error(500, 'api_error');
    const answer = await createTextModel({
      configuration: configuration(400),
      env: ENV,
      baseUrl: stub.baseUrl,
      onFailure: () => {
        throw new Error('a callback that fails');
      },
    }).complete(REQUEST, SIGNAL);
    expect(answer).toMatchObject({ status: 'failed', code: 'provider-error' });
  });
});

describe('the attempts and the one deadline', () => {
  it.each([
    [0, 1],
    [2, 3],
  ])('with %i repeats sends exactly %i attempts for a repeatable retryable reply, as the provider has always done', async (retries, attempts) => {
    stub.reply = retryNow(500);
    const answer = await createTextModel({ configuration: configuration(20_000, retries), env: ENV, baseUrl: stub.baseUrl }).complete(REQUEST, SIGNAL);
    expect(answer).toMatchObject({ status: 'failed', code: 'provider-error' });
    expect(stub.bodies).toHaveLength(attempts);
  });

  it('ends a call whose reply body stalls at the one deadline', async () => {
    stub.reply = (response) => {
      held.push(response);
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
      response.write('{"id":');
    };
    const started = Date.now();
    const answer = await createTextModel({ configuration: configuration(300), env: ENV, baseUrl: stub.baseUrl }).complete(REQUEST, SIGNAL);
    expect(answer).toMatchObject({ status: 'failed', code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('ends a call whose caller aborts it as a timeout, as the provider has always done', async () => {
    stub.reply = (response) => void held.push(response);
    const abort = new AbortController();
    const pending = createTextModel({ configuration: configuration(20_000), env: ENV, baseUrl: stub.baseUrl }).complete(REQUEST, abort.signal);
    setTimeout(() => abort.abort(), 100);
    expect(await pending).toMatchObject({ status: 'failed', code: 'timeout' });
  });
});

describe('a redirect', () => {
  let other: StubServer;
  let reached = 0;
  beforeAll(async () => {
    other = await startPlainStub((response) => {
      reached += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(message()));
    });
  });
  afterAll(() => other.close());

  it('is not followed: the call fails as unreachable and the second destination receives no request (the old provider followed it, a difference reported for decision)', async () => {
    stub.reply = (response) => {
      response.writeHead(307, { location: `${other.baseUrl}/v1/messages` });
      response.end();
    };
    const reported: unknown[] = [];
    const answer = await createTextModel({ configuration: configuration(2000), env: ENV, baseUrl: stub.baseUrl, onFailure: (failure) => reported.push(failure) }).complete(REQUEST, SIGNAL);
    expect(answer).toMatchObject({ status: 'failed', code: 'unreachable' });
    expect(reached).toBe(0);
    // the report says why, and holds neither the target of the redirect nor its query
    expect(reported).toEqual([{ code: 'unreachable', reason: 'redirect-refused' }]);
    expect(JSON.stringify(reported)).not.toContain(other.baseUrl);
  });
});
