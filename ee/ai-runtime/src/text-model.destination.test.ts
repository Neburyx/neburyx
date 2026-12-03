import { afterEach, describe, expect, it, vi } from 'vitest';

const seen: { baseUrl: string; credential: () => string | undefined | Promise<string | undefined> }[] = [];

vi.mock('@neburyx-kit/llm-providers', () => ({
  createAnthropicModel: (options: { baseUrl: string; credential: () => string | undefined | Promise<string | undefined> }) => {
    seen.push(options);
    return { complete: () => Promise.reject(new Error('no call is made in this suite')) };
  },
}));

const { createTextModel } = await import('./text-model.js');

afterEach(() => {
  seen.length = 0;
  vi.unstubAllEnvs();
});

describe('the destination of the text model', () => {
  it('is the Anthropic service when none is given, whatever address the environment holds', () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9');
    createTextModel({
      configuration: { model: 'm', key: { kind: 'env', name: 'K' }, limits: { timeoutMs: 1000, maxRetries: 0, maxTokens: 10, effort: 'low' }, cache: { enabled: false, ttl: '5m' } },
      env: { K: 'a-synthetic-key' },
    });
    expect(seen.map((options) => options.baseUrl)).toEqual(['https://api.anthropic.com']);
  });
});
