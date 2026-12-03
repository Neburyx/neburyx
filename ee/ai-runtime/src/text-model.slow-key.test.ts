import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTextModel } from './text-model.js';

const KEY = ['synthetic', 'credential', '4444'].join('-');
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'Summarise.', values: 'a synthetic view' };

vi.mock('./provider-key.js', () => ({ readProviderKey: async () => new Promise<string>((resolve) => setTimeout(() => resolve(['synthetic', 'credential', '4444'].join('-')), 400)) }));

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
  stub.reply = json(200, message());
});
afterAll(() => stub.close());

describe('a key read that takes longer than the whole timeout', () => {
  it('still sends the request and succeeds, because the deadline counts from after the read, as in the old client', async () => {
    const model = createTextModel({
      configuration: { model: 'm', key: { kind: 'env', name: 'TEST_KEY' }, limits: { timeoutMs: 200, maxRetries: 0, maxTokens: 64, effort: 'low' }, cache: { enabled: false, ttl: '5m' } },
      env: {},
      baseUrl: stub.baseUrl,
    });
    expect(await model.complete(REQUEST, new AbortController().signal)).toMatchObject({ status: 'ok' });
    expect(stub.headers[0]?.authorization).toBe(`Bearer ${KEY}`);
  });
});
