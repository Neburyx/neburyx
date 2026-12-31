import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderConfiguration } from '@neburyx/ee-ai-runtime';
import { connectionProbes } from './connection-test.js';

const ENV = { TEST_KEY: ['synthetic', 'credential', '4444'].join('-') };

const configuration = (model: string, timeoutMs: number, maxTokens: number, maxRetries = 0): ProviderConfiguration => ({
  provider: 'anthropic',
  model,
  key: { kind: 'env', name: 'TEST_KEY' },
  limits: { timeoutMs, maxRetries, maxTokens, effort: 'low' },
  cache: { enabled: true, ttl: '5m' },
});

const answered = (text: string) => json(200, message({ stop_reason: 'end_turn', content: [{ type: 'text', text }] }));

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(() => stub.close());
beforeEach(() => {
  stub.bodies.length = 0;
  stub.reply = answered('OK');
});

const probesOf = (...configurations: Parameters<typeof connectionProbes>[0]['configurations']) => connectionProbes({ configurations, env: ENV, baseUrl: stub.baseUrl });
const signal = () => new AbortController().signal;

describe('the probes of the configured models', () => {
  it('make one for each distinct model, sending the smallest output limit of the features that share it', async () => {
    const probes = probesOf(['ask', configuration('a', 2_000, 900)], ['summary', configuration('b', 2_000, 4_000)], ['assistant', configuration('b', 9_000, 300)]);
    expect(probes.map(({ modelRef, features }) => [modelRef, features])).toEqual([['a', ['ask']], ['b', ['summary', 'assistant']]]);
    await probes[1]?.send(signal());
    expect(stub.bodies).toHaveLength(1);
    expect(JSON.parse(stub.bodies[0] ?? '')).toMatchObject({ model: 'b', max_tokens: 300, messages: [{ role: 'user', content: 'Reply OK' }] });
  });

  it('wait for the longest deadline of the features that share a model', async () => {
    stub.reply = (response, request) => void setTimeout(() => answered('OK')(response, request), 300);
    const [probe] = probesOf(['summary', configuration('b', 50, 100)], ['assistant', configuration('b', 5_000, 100)]);
    expect(await probe?.send(signal())).toMatchObject({ outcome: 'ok' });
  });

  it.each([500, 429])('send one request to a model that answers %i, whatever retries are set', async (status) => {
    stub.reply = json(status, { type: 'error', error: { type: 'api_error', message: 'MARK-REPLY' } });
    const [probe] = probesOf(['ask', configuration('a', 5_000, 100, 5)]);
    expect(await probe?.send(signal())).toEqual({ outcome: status === 429 ? 'rate-limited' : 'provider-error', tokensIn: 'unknown', tokensOut: 'unknown', sent: true });
    expect(stub.bodies).toHaveLength(1);
  });

  it('give the outcome and the token counts, and nothing of the reply', async () => {
    stub.reply = answered('MARK-REPLY');
    const [probe] = probesOf(['ask', configuration('a', 5_000, 100)]);
    const reply = await probe?.send(signal());
    expect(Object.keys(reply ?? {}).sort()).toEqual(['outcome', 'sent', 'tokensIn', 'tokensOut']);
    expect(JSON.stringify(reply)).not.toContain('MARK-');
  });
});

const reply = (stopReason: string, text: string) => json(200, message({ stop_reason: stopReason, content: [{ type: 'text', text }] }));
const apiError = (status: number, type: string) => json(status, { type: 'error', error: { type, message: 'MARK-REPLY' } });

describe('what a probe says went wrong', () => {
  it.each([
    ['model-not-found', apiError(404, 'not_found_error')],
    ['rejected', apiError(401, 'authentication_error')],
    ['rate-limited', apiError(429, 'rate_limit_error')],
    ['provider-error', apiError(503, 'overloaded_error')],
    ['unusable-reply', reply('max_tokens', 'MARK-REPLY')],
    ['unusable-reply', json(200, { unexpected: 'MARK-REPLY' })],
    ['refused', reply('refusal', 'MARK-REPLY')],
  ] as const)('says %s', async (outcome, answer) => {
    stub.reply = answer;
    const failures: unknown[] = [];
    const [probe] = connectionProbes({ configurations: [['ask', configuration('a', 5_000, 100)]], env: ENV, baseUrl: stub.baseUrl, onFailure: (failure) => failures.push(failure) });
    const said = await probe?.send(signal());
    expect(said).toMatchObject({ outcome, sent: true });
    expect(JSON.stringify([said, failures])).not.toContain('MARK-');
    for (const failure of failures) expect(['code', 'errorType', 'reason', 'status']).toEqual(expect.arrayContaining(Object.keys(failure as object)));
  });

  it('says a model at no address is unreachable', async () => {
    const [probe] = connectionProbes({ configurations: [['ask', configuration('a', 5_000, 100)]], env: ENV, baseUrl: 'http://127.0.0.1:1' });
    expect(await probe?.send(signal())).toMatchObject({ outcome: 'unreachable' });
  });

  it('says rejected, and sends nothing, where the key cannot be read', async () => {
    const failures: unknown[] = [];
    const [probe] = connectionProbes({ configurations: [['ask', configuration('a', 5_000, 100)]], env: {}, baseUrl: stub.baseUrl, onFailure: (failure) => failures.push(failure) });
    expect(await probe?.send(signal())).toEqual({ outcome: 'rejected', tokensIn: 'unknown', tokensOut: 'unknown', sent: false });
    expect(failures).toEqual([{ code: 'rejected' }]);
    expect(stub.bodies).toHaveLength(0);
  });

  it('ends a key read that never returns at the deadline, having sent nothing', async () => {
    const [probe] = connectionProbes({ configurations: [['ask', configuration('a', 50, 100)]], env: ENV, baseUrl: stub.baseUrl, readKey: () => new Promise(() => undefined) });
    expect(await probe?.send(signal())).toEqual({ outcome: 'timed-out', tokensIn: 'unknown', tokensOut: 'unknown', sent: false });
    expect(stub.bodies).toHaveLength(0);
  });

  it('ends a model that never answers at the deadline', async () => {
    stub.reply = () => undefined;
    const [probe] = probesOf(['ask', configuration('a', 100, 100)]);
    expect(await probe?.send(signal())).toMatchObject({ outcome: 'timed-out', sent: true });
  });

  it('says a call the caller ended is cancelled, and starts none after that', async () => {
    const caller = new AbortController();
    stub.reply = () => void setImmediate(() => caller.abort());
    const [first, second] = probesOf(['ask', configuration('a', 5_000, 100)], ['summary', configuration('b', 5_000, 100)]);
    expect(await first?.send(caller.signal)).toMatchObject({ outcome: 'cancelled', sent: true });
    expect(await second?.send(caller.signal)).toMatchObject({ outcome: 'cancelled', sent: false });
    expect(stub.bodies).toHaveLength(1);
  });
});
