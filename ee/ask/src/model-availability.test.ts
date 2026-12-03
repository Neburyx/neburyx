import { type AuditSink } from '@neburyx/contracts';
import { configureProvider } from '@neburyx/ee-ai-runtime';
import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readAssistantSettings } from './assistant/settings.js';
import { readSummarySettings } from './case-summary/settings.js';
import { configureAsk } from './configure.js';
import { createFeatureTextModels } from './model-ports.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

const sink: AuditSink = { record: async () => undefined };
vi.mock('@neburyx/ee-audit', () => ({ createAuditSink: () => ({ sink, close: async () => undefined }) }));
const { createEnterpriseExtension } = await import('./index.js');

const SINK_CONTEXT = { databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined };
const CONTEXT = { sourceIds: ['source-a'] };
const FOLDER = makeAskFolder(CONTEXT.sourceIds);
const KEY = ['synthetic', 'credential', '8888'].join('-');
const ON = { ask: true, summary: true, assistant: true };

afterAll(removeAskFolders);

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
  stub.reply = json(200, message());
});
afterAll(() => stub.close());

/** What the real extension says is usable, and what the feature ports of the same settings give. */
async function observe(env: Record<string, string>, features: Partial<typeof ON>) {
  const extension = createEnterpriseExtension({ features, modelBaseUrl: stub.baseUrl, runStore: () => ({ record: async () => undefined, close: async () => undefined }) });
  const outcome = await extension.configure?.({ preview: true }, env, { ...CONTEXT, features });
  extension.createAuditSink?.(SINK_CONTEXT);
  const summary = readSummarySettings(env);
  const assistant = readAssistantSettings(env);
  const ports = createFeatureTextModels({
    features,
    ask: (await configureAsk(env)).configuration,
    provider: (await configureProvider(env)).configuration,
    summary: summary.ok ? summary.settings : undefined,
    assistant: assistant.ok ? assistant.settings : undefined,
    env,
    baseUrl: stub.baseUrl,
  });
  return {
    outcome,
    reported: { ask: extension.askClassifier() !== undefined, summary: extension.caseSummarizer?.() !== undefined, assistant: extension.aiAvailability?.().assistant.available === true },
    ports: { ask: ports.ask !== undefined, summary: ports.summary !== undefined, assistant: ports.assistant !== undefined },
  };
}

describe('the model path of a feature is there exactly where the extension reports the feature usable', () => {
  const ENV = { NEBURYX_ASK_API_KEY: KEY, NEBURYX_ASK_MAPPING_FOLDER: FOLDER };

  it.each([
    ['all on', ON],
    ['Ask off', { ...ON, ask: false }],
    ['the summary off', { ...ON, summary: false }],
    ['the assistant off', { ...ON, assistant: false }],
    ['Ask and the summary off', { ...ON, ask: false, summary: false }],
  ])('with %s', async (_name, features) => {
    const seen = await observe(ENV, features);
    expect(seen.outcome?.ok).toBe(true);
    expect(seen.ports).toEqual(seen.reported);
    expect(seen.ports.ask).toBe(features.ask);
    expect(seen.ports.assistant).toBe(features.assistant);
    expect(stub.bodies).toHaveLength(0);
  });

  it('gives none and reports none with all three off and no provider setting', async () => {
    const seen = await observe({}, { ask: false, summary: false, assistant: false });
    expect(seen.outcome?.ok).toBe(true);
    expect(seen.ports).toEqual({ ask: false, summary: false, assistant: false });
    expect(seen.reported).toEqual({ ask: false, summary: false, assistant: false });
  });

  it.each([
    ['no key', { NEBURYX_ASK_MAPPING_FOLDER: FOLDER }, 'is required when the AI preview is on'],
    ['a key and a key file together', { ...ENV, NEBURYX_ASK_API_KEY_FILE: '/tmp/a-key-file' }, 'are both set; set one'],
  ])('refuses the start and gives no model path with %s', async (_name, env, problem) => {
    const seen = await observe(env, ON);
    expect(seen.outcome?.ok).toBe(false);
    expect(JSON.stringify(seen.outcome)).toContain(problem);
    expect(seen.ports).toEqual({ ask: false, summary: false, assistant: false });
    expect(seen.reported).toEqual({ ask: false, summary: false, assistant: false });
    expect(stub.bodies).toHaveLength(0);
  });
});
