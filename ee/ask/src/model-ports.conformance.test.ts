import { json, message, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { configureProvider } from '@neburyx/ee-ai-runtime';
import { CONFORMANCE_CASES, type ConformanceScenario } from '@neburyx-kit/llm-runtime/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { readAssistantSettings } from './assistant/settings.js';
import { readSummarySettings } from './case-summary/settings.js';
import { configureAsk } from './configure.js';
import { createFeatureTextModels } from './model-ports.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

const KEY = ['synthetic', 'credential', '8888'].join('-');
const FOLDER = makeAskFolder(['source-a']);
const ENV = {
  NEBURYX_ASK_API_KEY: KEY,
  NEBURYX_ASK_MAPPING_FOLDER: FOLDER,
  NEBURYX_ASK_TIMEOUT_MS: '1000',
  NEBURYX_SUMMARY_TIMEOUT_MS: '1000',
  NEBURYX_ASSISTANT_TIMEOUT_MS: '1000',
  NEBURYX_ASSISTANT_TOTAL_TIMEOUT_MS: '2000',
};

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
afterAll(async () => {
  await stub.close();
  removeAskFolders();
});

async function inputsOf(env: Record<string, string>) {
  const ask = await configureAsk(env);
  const provider = await configureProvider(env);
  const summary = readSummarySettings(env);
  const assistant = readAssistantSettings(env);
  return {
    ask: ask.configuration,
    provider: provider.configuration,
    summary: summary.ok ? summary.settings : undefined,
    assistant: assistant.ok ? assistant.settings : undefined,
    env,
  };
}


describe.each(['ask', 'summary', 'assistant'] as const)('the conformance cases on the %s text model, built from its own settings', (feature) => {
  describe.each(CONFORMANCE_CASES)('$name', (conformanceCase) => {
    it('passes', async () => {
      const model = createFeatureTextModels({ ...(await inputsOf(ENV)), baseUrl: stub.baseUrl })[feature];
      if (model === undefined) throw new Error(`no ${feature} text model`);
      await conformanceCase.run({
        model,
        arrange: (scenario) => {
          stub.reply = SCENARIOS[scenario];
        },
      });
    });
  });
});
