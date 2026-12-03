import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTextModel } from './text-model.js';

const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'Summarise.', values: 'a synthetic view' };

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
  stub.reply = json(200, message());
});
afterAll(() => stub.close());

describe('a credential whose value is the word the library once used as its deadline signal', () => {
  // The vendored 0.1.0 adapter answers `timeout` with no request; the 0.1.1 fix sends it like any key. When 0.1.1 is vendored, `it.fails` becomes `it`.
  it.fails('is sent like any other credential', async () => {
    const model = createTextModel({
      configuration: { model: 'm', key: { kind: 'env', name: 'TEST_KEY' }, limits: { timeoutMs: 2000, maxRetries: 0, maxTokens: 64, effort: 'low' }, cache: { enabled: false, ttl: '5m' } },
      env: { TEST_KEY: 'timeout' },
      baseUrl: stub.baseUrl,
    });
    expect(await model.complete(REQUEST, new AbortController().signal)).toMatchObject({ status: 'ok' });
    expect(stub.headers[0]?.authorization).toBe('Bearer timeout');
  });
});
