import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProviderConfiguration } from './provider-configuration.js';
import { createTextModel } from './text-model.js';
import { productAnswerOf, productProviderOf } from './reply-contract.js';

const KEY = ['synthetic', 'credential', '1234567890'].join('-');
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'Summarise the view in two sentences.', values: 'a synthetic view of two people' };
const SIGNAL = new AbortController().signal;
const CONFIGURATION: Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'> = {
  model: 'claude-test-model',
  key: { kind: 'env', name: 'TEST_MODEL_KEY' },
  limits: { timeoutMs: 2000, maxRetries: 0, maxTokens: 321, effort: 'low' },
  cache: { enabled: false, ttl: '5m' },
};

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(() => stub.close());
afterEach(() => {
  stub.bodies.length = 0;
  stub.headers.length = 0;
  stub.urls.length = 0;
  vi.unstubAllEnvs();
});

describe('the text model over the provider configuration', () => {
  it('sends one request with the configured model, output limit and effort, and answers ok with the text and the counts', async () => {
    stub.reply = json(200, message({ usage: { input_tokens: 12, output_tokens: 34 } }));
    const model = createTextModel({ configuration: CONFIGURATION, env: { TEST_MODEL_KEY: KEY }, baseUrl: stub.baseUrl });
    const answer = await model.complete(REQUEST, SIGNAL);
    expect(stub.urls).toEqual(['/v1/messages']);
    const body = JSON.parse(stub.bodies[0] ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'claude-test-model', max_tokens: 321, output_config: { effort: 'low' } });
    expect(answer).toMatchObject({ status: 'ok', usage: { state: 'known', inputTokens: 12, outputTokens: 34 } });
    expect(answer.status === 'ok' ? answer.text : '').toBe('A synthetic answer.');
  });

  it('sends the configured credential and reads no credential or address from the environment', async () => {
    stub.reply = json(200, message());
    vi.stubEnv('ANTHROPIC_API_KEY', 'a-key-from-the-sdk-variable');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:1');
    const model = createTextModel({ configuration: CONFIGURATION, env: { TEST_MODEL_KEY: KEY }, baseUrl: stub.baseUrl });
    await model.complete(REQUEST, SIGNAL);
    expect(stub.headers[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(stub.headers[0])).not.toContain('a-key-from-the-sdk-variable');
  });

  it('answers in the product shape, with `kind` for the usage, through the product provider', async () => {
    stub.reply = json(200, message({ usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 0 } }));
    const provider = productProviderOf(createTextModel({ configuration: CONFIGURATION, env: { TEST_MODEL_KEY: KEY }, baseUrl: stub.baseUrl }));
    const answer = await provider.complete(REQUEST, SIGNAL);
    expect(answer).toMatchObject({ status: 'ok', usage: { kind: 'known', inputTokens: 12, outputTokens: 34, cacheReadTokens: 0 } });
    expect(JSON.stringify(answer)).not.toContain('"state"');
  });
});

describe('the conversion of an answer to the product shape', () => {
  const prompt = { id: 'p', version: 1, sha256: 'a'.repeat(64) };

  it('keeps a stated zero and leaves an unstated cache count out', () => {
    const answer = productAnswerOf({ status: 'ok', text: 't', model: 'm', prompt, usage: { state: 'known', inputTokens: 1, outputTokens: 2, cacheReadTokens: 0 } });
    expect(answer).toMatchObject({ usage: { kind: 'known', cacheReadTokens: 0 } });
    expect(answer.status === 'ok' && 'cacheWriteTokens' in answer.usage).toBe(false);
  });

  it('turns unknown usage into `kind` unknown, and a refusal and a failure keep their fields', () => {
    expect(productAnswerOf({ status: 'refused', usage: { state: 'unknown' }, prompt, received: 'x' })).toEqual({ status: 'refused', usage: { kind: 'unknown' }, prompt, received: 'x' });
    expect(productAnswerOf({ status: 'failed', code: 'timeout', prompt })).toEqual({ status: 'failed', code: 'timeout', prompt });
    expect(productAnswerOf({ status: 'failed', code: 'bad-reply', usage: { state: 'unknown' }, prompt })).toEqual({ status: 'failed', code: 'bad-reply', usage: { kind: 'unknown' }, prompt });
  });
});
