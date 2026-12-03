import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalProviderSettingError, createLocalProvider, type LocalProviderOptions } from './local.js';
import { createLocalTextModel } from './local-text-model.js';
import { productAnswerOf } from './reply-contract.js';
import type { ModelRequest } from './reply-contract.js';
import { completion, json, startLocalStub, type LocalReply, type LocalStub } from './testing/local-stub.js';

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(async () => {
  await stub.close();
});

const REQUEST: ModelRequest = { promptId: 'test.prompt', version: 2, instructions: 'FIXED-INSTRUCTIONS', values: 'THE-VALUES' };
const signal = (): AbortSignal => new AbortController().signal;
const options = (extra: Partial<LocalProviderOptions> = {}): LocalProviderOptions => ({ baseUrl: stub.baseUrl, model: 'local-model', limits: { timeoutMs: 1000, maxTokens: 777 }, ...extra });
const schema = { type: 'object', properties: { route: { type: 'string' } } };

interface Outcome {
  readonly answer: unknown;
  readonly body: unknown;
  readonly headers: Record<string, unknown>;
  readonly reported: unknown[];
}

async function run(kind: 'old' | 'new', reply: LocalReply, extra: Partial<LocalProviderOptions> = {}, request: ModelRequest = REQUEST): Promise<Outcome> {
  stub.reply = reply;
  const bodies = stub.bodies.length;
  const reported: unknown[] = [];
  const given = options({ ...extra, onFailure: (failure) => reported.push(failure) });
  const answer = kind === 'old' ? await createLocalProvider(given).complete(request, signal()) : productAnswerOf(await createLocalTextModel(given).complete(request, signal()));
  const sent = stub.bodies.length > bodies;
  return { answer, body: sent ? JSON.parse(stub.bodies[stub.bodies.length - 1] ?? '{}') : undefined, headers: sent ? (stub.headers[stub.headers.length - 1] ?? {}) : {}, reported };
}

const REPLIES: ReadonlyArray<readonly [string, LocalReply]> = [
  ['ok', json(200, completion({}, { content: 'THE-ANSWER', reasoning_content: 'SECRET-REASONING' }))],
  ['ok with unknown usage', json(200, completion({ usage: { prompt_tokens: 5 } }))],
  ['empty content', json(200, completion({}, { content: '' }))],
  ['refusal', json(200, completion({}, { refusal: 'no' }))],
  ['cut at the limit', json(200, { ...completion(), choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: 'cut' } }] })],
  ['tool call', json(200, completion({}, { tool_calls: [{ id: 't', type: 'function', function: { name: 'f', arguments: '{}' } }] }))],
  ['401', json(401, { error: { type: 'authentication_error', message: 'PRIVATE' } })],
  ['429', json(429, { error: { type: 'rate_limit_error', message: 'x' } })],
  ['500 with a long type', json(500, { error: { type: 'a very long and spaced type', message: 'x' } })],
  ['not json', json(200, 'plain')],
  ['dropped connection', (response) => response.destroy()],
];

describe('the local text model against the local provider it replaces', () => {
  it.each(REPLIES)('sends the same request and reaches the same answer and report for: %s', async (_name, reply) => {
    const old = await run('old', reply);
    const next = await run('new', reply);
    expect(next.body).toEqual(old.body);
    expect(next.headers['authorization']).toBeUndefined();
    expect(next.headers['x-api-key']).toBeUndefined();
    expect(next.answer).toEqual(old.answer);
    expect(next.reported).toEqual(old.reported);
    expect(JSON.stringify(next.answer)).not.toContain('SECRET-REASONING');
  });

  it('sends the same request for thinking off, a schema, and a request with no instructions', async () => {
    for (const [extra, request] of [
      [{ thinking: 'off' as const }, REQUEST],
      [{ schemas: { 'test.prompt': schema } }, REQUEST],
      [{ schemas: { 'test.prompt': schema } }, { ...REQUEST, promptId: 'other.prompt' }],
      [{}, { promptId: 'p', version: 1, values: 'ONLY-VALUES' }],
    ] as const) {
      const old = await run('old', json(200, completion()), extra, request);
      const next = await run('new', json(200, completion()), extra, request);
      expect(next.body).toEqual(old.body);
      expect(next.answer).toEqual(old.answer);
    }
  });

  it('ends a stalled body, a stalled call and an aborted call as a timeout, as before', async () => {
    const stalled: LocalReply = (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"choices":');
    };
    const short = { limits: { timeoutMs: 150, maxTokens: 10 } };
    expect((await run('new', stalled, short)).answer).toMatchObject({ status: 'failed', code: 'timeout' });
    expect((await run('new', () => undefined, short)).answer).toMatchObject({ status: 'failed', code: 'timeout' });
    stub.reply = () => undefined;
    const controller = new AbortController();
    const pending = createLocalTextModel(options({ limits: { timeoutMs: 30000, maxTokens: 10 } })).complete(REQUEST, controller.signal);
    setTimeout(() => controller.abort(), 50);
    expect(await pending).toMatchObject({ status: 'failed', code: 'timeout' });
  });

  it('does not follow a redirect and reports why, without the target', async () => {
    const reported: unknown[] = [];
    const answer = await run('new', (response) => {
      response.writeHead(307, { location: 'http://127.0.0.1:9/elsewhere?secret=1' });
      response.end();
    }).then((outcome) => outcome.answer);
    expect(answer).toMatchObject({ status: 'failed', code: 'unreachable' });
    stub.reply = (response) => {
      response.writeHead(307, { location: 'http://127.0.0.1:9/elsewhere?secret=1' });
      response.end();
    };
    await createLocalTextModel(options({ onFailure: (failure) => reported.push(failure) })).complete(REQUEST, signal());
    expect(reported).toEqual([{ code: 'unreachable', reason: 'redirect-refused' }]);
  });

  it('writes no text of the request or the reply to a report', async () => {
    const { reported } = await run('new', json(200, { unexpected: 'REPLY-TEXT' }));
    expect(JSON.stringify(reported)).not.toMatch(/REPLY-TEXT|THE-VALUES|FIXED-INSTRUCTIONS/);
  });
});

describe('the address of the server', () => {
  it('sends the call to the origin whatever path, query or fragment the setting carries, as the local provider did', async () => {
    const before = stub.bodies.length;
    stub.reply = json(200, completion());
    const answer = await createLocalTextModel(options({ baseUrl: `${stub.baseUrl}/v1/some/prefix?x=1#frag` })).complete(REQUEST, signal());
    expect(answer.status).toBe('ok');
    expect(stub.bodies).toHaveLength(before + 1);
  });

  it.each(['http://127.0.0.1:8089', 'http://localhost:8089', 'http://[::1]:8089'])('accepts %s', (baseUrl) => {
    expect(() => createLocalTextModel(options({ baseUrl }))).not.toThrow();
  });

  it.each([
    ['https://127.0.0.1:8089', 'must use http'],
    ['http://0.0.0.0:8089', 'must be a loopback address'],
    ['http://192.168.1.20:8089', 'must be a loopback address'],
    ['http://example.test:8089', 'must be a loopback address'],
    ['http://user:secret@127.0.0.1:8089', 'user information'],
    ['::garbage::value', 'is not an address'],
  ])('refuses %s before any request, with the setting error of the product, naming the setting and never the value', (baseUrl, reason) => {
    const before = stub.bodies.length;
    let failure: unknown;
    try {
      createLocalTextModel(options({ baseUrl }));
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(LocalProviderSettingError);
    expect((failure as Error).message).toContain(reason);
    expect((failure as Error).message).not.toContain('secret');
    expect((failure as Error).message).not.toContain(baseUrl);
    expect(stub.bodies).toHaveLength(before);
  });
});
