import { json, message, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { CONFORMANCE_CASES, type ConformanceScenario } from '@neburyx-kit/llm-runtime/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createTextModel } from './text-model.js';

const KEY = ['synthetic', 'credential', '6666'].join('-');

const SCENARIOS: Readonly<Record<ConformanceScenario, StubReply>> = {
  'ok-known-usage': json(200, message()),
  'ok-unknown-usage': json(200, message({ usage: undefined })),
  refused: json(200, message({ stop_reason: 'refusal', content: [] })),
  timeout: () => undefined,
  'rate-limited': json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }),
  rejected: json(401, { type: 'error', error: { type: 'authentication_error', message: 'no' } }),
  'provider-error': json(500, { type: 'error', error: { type: 'api_error', message: 'broken' } }),
  unreachable: (response) => response.destroy(),
  'bad-reply': json(200, { unexpected: true }),
  truncated: json(200, message({ stop_reason: 'max_tokens' })),
  'model-asks-for-a-tool': json(200, message({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'lookup', input: {} }] })),
};

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(() => stub.close());

describe('the conformance cases on the text model of the provider configuration, over the stub', () => {
  describe.each(CONFORMANCE_CASES)('$name', (conformanceCase) => {
    it('passes', async () => {
      await conformanceCase.run({
        model: createTextModel({
          configuration: { model: 'model-a', key: { kind: 'env', name: 'TEST_KEY' }, limits: { timeoutMs: 1000, maxRetries: 0, maxTokens: 512, effort: 'low' }, cache: { enabled: true, ttl: '5m' } },
          env: { TEST_KEY: KEY },
          baseUrl: stub.baseUrl,
        }),
        arrange: (scenario) => {
          stub.reply = SCENARIOS[scenario];
        },
      });
    });
  });
});
