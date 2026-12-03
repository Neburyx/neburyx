import type { ServerResponse } from 'node:http';
import { json, message, startLocalStub, type LocalStub, type StubReply } from '@neburyx-kit/llm-providers/testing';
import { configureProvider, type ProviderConfiguration } from '@neburyx/ee-ai-runtime';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readAssistantSettings } from './assistant/settings.js';
import { readSummarySettings } from './case-summary/settings.js';
import { configureAsk } from './configure.js';
import { createFeatureTextModels } from './model-ports.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

const KEY = ['synthetic', 'credential', '7777'].join('-');
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'The fixed instructions.', values: 'the values' };
const SIGNAL = new AbortController().signal;
const FOLDER = makeAskFolder(['source-a']);
const BASE_ENV = { NEBURYX_ASK_API_KEY: KEY, NEBURYX_ASK_MAPPING_FOLDER: FOLDER };

afterAll(removeAskFolders);

let stub: LocalStub;
const held: ServerResponse[] = [];
beforeAll(async () => {
  stub = await startLocalStub();
  stub.reply = json(200, message());
});
afterAll(() => stub.close());
afterEach(() => {
  for (const response of held.splice(0)) response.destroy();
  stub.bodies.length = 0;
  stub.headers.length = 0;
  stub.reply = json(200, message());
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

const bodyOf = (index = 0): { model?: string; max_tokens?: number; output_config?: { effort?: string }; system?: unknown } => JSON.parse(stub.bodies[index] ?? '{}') as { model?: string; max_tokens?: number; output_config?: { effort?: string }; system?: unknown };

describe('the text model of each feature, over its own settings', () => {
  const ENV = {
    ...BASE_ENV,
    NEBURYX_ASK_CLASSIFICATION_MODEL: 'ask-model',
    NEBURYX_ASK_MAX_TOKENS: '111',
    NEBURYX_ASK_MAX_RETRIES: '2',
    NEBURYX_ASK_EFFORT: 'high',
    NEBURYX_AI_CACHE: 'on',
    NEBURYX_AI_CACHE_TTL: '1h',
    NEBURYX_SUMMARY_MODEL: 'summary-model',
    NEBURYX_SUMMARY_MAX_OUTPUT_TOKENS: '2222',
    NEBURYX_ASSISTANT_MODEL: 'assistant-model',
    NEBURYX_ASSISTANT_MAX_OUTPUT_TOKENS: '3333',
  };

  it('sends Ask the model, output limit, effort and cache of its configuration', async () => {
    const ports = createFeatureTextModels({ ...(await inputsOf(ENV)), baseUrl: stub.baseUrl });
    await ports.ask?.complete(REQUEST, SIGNAL);
    expect(bodyOf()).toMatchObject({ model: 'ask-model', max_tokens: 111, output_config: { effort: 'high' }, system: [{ cache_control: { type: 'ephemeral', ttl: '1h' } }] });
  });

  it('sends the summary and the assistant their own model and output limit, with the effort and cache of the shared configuration', async () => {
    const ports = createFeatureTextModels({ ...(await inputsOf(ENV)), baseUrl: stub.baseUrl });
    await ports.summary?.complete(REQUEST, SIGNAL);
    await ports.assistant?.complete(REQUEST, SIGNAL);
    expect(bodyOf(0)).toMatchObject({ model: 'summary-model', max_tokens: 2222, output_config: { effort: 'high' }, system: [{ cache_control: { ttl: '1h' } }] });
    expect(bodyOf(1)).toMatchObject({ model: 'assistant-model', max_tokens: 3333, output_config: { effort: 'high' }, system: [{ cache_control: { ttl: '1h' } }] });
    expect([stub.headers[0]?.authorization, stub.headers[1]?.authorization]).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`]);
  });

  it('retries as Ask is set to for Ask, and never for the summary and the assistant, whatever Ask is set to', async () => {
    stub.reply = (response) => {
      response.writeHead(500, { 'content-type': 'application/json', 'retry-after-ms': '1' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'again' } }));
    };
    const ports = createFeatureTextModels({ ...(await inputsOf(ENV)), baseUrl: stub.baseUrl });
    await ports.ask?.complete(REQUEST, SIGNAL);
    expect(stub.bodies).toHaveLength(3);
    stub.bodies.length = 0;
    await ports.summary?.complete(REQUEST, SIGNAL);
    await ports.assistant?.complete(REQUEST, SIGNAL);
    expect(stub.bodies).toHaveLength(2);
  });

  it('ends a call at the timeout of its own feature', async () => {
    const slow: StubReply = (response) => void held.push(response);
    stub.reply = slow;
    const ports = createFeatureTextModels({ ...(await inputsOf({ ...ENV, NEBURYX_ASK_TIMEOUT_MS: '30000', NEBURYX_ASSISTANT_TIMEOUT_MS: '1000', NEBURYX_ASSISTANT_TOTAL_TIMEOUT_MS: '2000' })), baseUrl: stub.baseUrl });
    const started = Date.now();
    expect(await ports.assistant?.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'failed', code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('leaves the configuration of Ask as it was', async () => {
    const inputs = await inputsOf(ENV);
    const before = JSON.stringify(inputs.ask);
    createFeatureTextModels({ ...inputs, baseUrl: stub.baseUrl });
    expect(JSON.stringify(inputs.ask)).toBe(before);
    expect(inputs.ask?.limits.maxRetries).toBe(2);
    expect(inputs.ask?.model).toBe('ask-model');
  });
});

describe('which features have a model path', () => {
  const present = (ports: ReturnType<typeof createFeatureTextModels>): string[] => Object.keys(ports).sort();

  it('gives all three when all are on and configured', async () => {
    expect(present(createFeatureTextModels({ ...(await inputsOf(BASE_ENV)), baseUrl: stub.baseUrl }))).toEqual(['ask', 'assistant', 'summary']);
  });

  it.each([
    ['Ask', { ask: false }, ['assistant', 'summary']],
    ['the summary', { summary: false }, ['ask', 'assistant']],
    ['the assistant', { assistant: false }, ['ask', 'summary']],
  ] as const)('gives no path to %s when it is off, and the others keep theirs', async (_name, features, expected) => {
    const ports = createFeatureTextModels({ ...(await inputsOf(BASE_ENV)), features, baseUrl: stub.baseUrl });
    expect(present(ports)).toEqual([...expected]);
  });

  it('gives none with all three off, configures nothing from the provider settings, and makes no request', async () => {
    const features = { ask: false, summary: false, assistant: false };
    const inputs = await inputsOf({});
    expect(inputs.ask).toBeUndefined();
    expect(inputs.provider).toBeUndefined();
    expect(present(createFeatureTextModels({ ...inputs, features, baseUrl: stub.baseUrl }))).toEqual([]);
    expect(stub.bodies).toHaveLength(0);
  });

  it('gives none to a feature that is on with no key, and the start-up outcome is the one of today', async () => {
    const inputs = await inputsOf({ NEBURYX_ASK_MAPPING_FOLDER: FOLDER });
    expect(inputs.ask).toBeUndefined();
    expect(inputs.provider).toBeUndefined();
    expect(present(createFeatureTextModels({ ...inputs, baseUrl: stub.baseUrl }))).toEqual([]);
    expect(JSON.stringify((await configureAsk({ NEBURYX_ASK_MAPPING_FOLDER: FOLDER })).outcome)).toContain('NEBURYX_ASK_API_KEY or NEBURYX_ASK_API_KEY_FILE is required when the AI preview is on');
    expect(stub.bodies).toHaveLength(0);
  });

  it('gives none to a feature that is on with both a key and a key file', async () => {
    const inputs = await inputsOf({ ...BASE_ENV, NEBURYX_ASK_API_KEY_FILE: '/tmp/a-key-file' });
    expect(present(createFeatureTextModels({ ...inputs, baseUrl: stub.baseUrl }))).toEqual([]);
    expect(JSON.stringify((await configureProvider({ ...BASE_ENV, NEBURYX_ASK_API_KEY_FILE: '/tmp/a-key-file' })).outcome)).toContain('are both set; set one');
  });

  it('keeps the shared provider configuration for the summary and the assistant with Ask off, and no Ask path', async () => {
    const env = { NEBURYX_ASK_API_KEY: KEY };
    const ports = createFeatureTextModels({ ...(await inputsOf(env)), features: { ask: false }, baseUrl: stub.baseUrl });
    expect(present(ports)).toEqual(['assistant', 'summary']);
    expect(await ports.summary?.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'ok' });
  });

  it('answers rejected with no request when the key becomes unreadable after start-up, which is not a start-up problem', async () => {
    const env: Record<string, string> = { ...BASE_ENV };
    const ports = createFeatureTextModels({ ...(await inputsOf(env)), env, baseUrl: stub.baseUrl });
    delete env.NEBURYX_ASK_API_KEY;
    expect(await ports.ask?.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'failed', code: 'rejected' });
    expect(stub.bodies).toHaveLength(0);
  });
});
