import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetTracingGuardForTest } from '@neburyx/ee-ai-runtime';
import type { TypeDescriptions } from '@neburyx/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from './index.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

const folder = makeAskFolder(['demo']);
const keys = mkdtempSync(join(tmpdir(), 'ee-ask-ai-data-'));
const keyPath = join(keys, 'MARK-KEY-PATH');
writeFileSync(keyPath, 'MARK-PROVIDER-KEY');
chmodSync(keyPath, 0o600);

const TRACING = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'MARK-TRACING-KEY', LANGSMITH_ENDPOINT: 'https://MARK-USER:MARK-PASSWORD@traces.example.test:8443/MARK-PATH?token=MARK-QUERY', LANGSMITH_PROJECT: 'MARK-PROJECT' };

afterEach(() => {
  for (const name of Object.keys(TRACING)) delete process.env[name];
  resetTracingGuardForTest();
});
afterAll(() => {
  removeAskFolders();
  rmSync(keys, { recursive: true, force: true });
});

const BASE = {
  NEBURYX_ASK_API_KEY_FILE: keyPath,
  NEBURYX_ASK_MAPPING_FOLDER: folder,
  NEBURYX_ASK_CLASSIFICATION_MODEL: 'model-of-ask',
  NEBURYX_SUMMARY_MODEL: 'model-of-summary',
  NEBURYX_ASSISTANT_MODEL: 'model-of-assistant',
};

async function factsOf(env: Readonly<Record<string, string>>, features?: { readonly ask: boolean; readonly summary: boolean; readonly assistant: boolean }, typeDescriptions?: Readonly<Record<string, TypeDescriptions>>) {
  const extension = createEnterpriseExtension();
  const outcome = await extension.configure?.({ preview: true }, env, { sourceIds: ['demo'], ...(features === undefined ? {} : { features }), ...(typeDescriptions === undefined ? {} : { typeDescriptions }) });
  if ('NEBURYX_ASK_API_KEY_FILE' in env) expect(outcome).toMatchObject({ ok: true });
  return extension.aiDataFacts?.();
}

describe('what the extension says of the data of the AI features', () => {
  it('gives the provider, the model of each feature and tracing off', async () => {
    expect(await factsOf(BASE)).toEqual({
      provider: { name: 'anthropic', host: 'api.anthropic.com' },
      models: { ask: 'model-of-ask', summary: 'model-of-summary', assistant: 'model-of-assistant' },
      tracing: { state: 'off' },
      assistantContext: { text: true, turns: 3 },
      keptDays: { summary: 30, assistant: 30 },
      examples: ['ask', 'summary', 'assistant', 'assistant', 'assistant', 'assistant', 'assistant'].map((feature) => expect.objectContaining({ feature })),
    });
  });

  it('puts no text of an operator’s file, key, path, folder, intent or mapping type name in an example', async () => {
    const marked = makeAskFolder(['demo']);
    writeFileSync(join(marked, 'demo', 'classification.md'), 'MARK-CLASSIFICATION');
    writeFileSync(join(marked, 'demo', 'typologies.md'), '- MARK-FOLDER-TYPOLOGY');
    const prompt = join(keys, 'MARK-PROMPT-PATH');
    writeFileSync(prompt, 'MARK-PROMPT');
    const files = ['NEBURYX_SUMMARY_PROMPT_FILE', 'NEBURYX_ASSISTANT_PROMPT_FILE', 'NEBURYX_ASSISTANT_VIEW_PROMPT_FILE', 'NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE'];
    const examples = JSON.stringify((await factsOf({ ...BASE, NEBURYX_ASK_MAPPING_FOLDER: marked, ...Object.fromEntries(files.map((name) => [name, prompt])) }, undefined, { demo: { entityTypes: [{ type: 'MARK-TYPE', label: 'MARK-LABEL', displayName: 'MARK-DISPLAY', description: 'MARK-MEANING' }], relationshipTypes: [] } }))?.examples);
    expect(examples).not.toMatch(/MARK-|model-of|demo|byId/u);
    for (const placeholder of ['[your classification instructions]', '[your case summary prompt]', '[your router prompt]', '[your view answer prompt]', '[your overview prompt]', '[your typology]', '[your description of this type]']) expect(examples).toContain(placeholder);
  });

  it('gives no model for a feature the deployment turns off, and no tracing state while that is the assistant', async () => {
    Object.assign(process.env, TRACING);
    const facts = await factsOf({ ...BASE, NEBURYX_ASSISTANT_TRACING: 'on' }, { ask: true, summary: false, assistant: false });
    expect(facts?.models).toEqual({ ask: 'model-of-ask' });
    expect(facts).not.toHaveProperty('tracing');
  });

  it('gives no model where no provider is configured', async () => {
    const facts = await factsOf({});
    expect(facts?.models).toEqual({});
    expect(facts?.tracing).toEqual({ state: 'off' });
  });

  it('gives the tracing host with its port, and no other part of the address, key or project', async () => {
    Object.assign(process.env, TRACING);
    const facts = await factsOf({ ...BASE, NEBURYX_ASSISTANT_TRACING: 'on' });
    expect(facts?.tracing).toEqual({ state: 'on', host: 'traces.example.test:8443' });
    expect(JSON.stringify(facts)).not.toMatch(/MARK-/i);
  });

  it('gives no host for an address that is not a web address', async () => {
    Object.assign(process.env, TRACING, { LANGSMITH_ENDPOINT: 'MARK-ADDRESS:9000' });
    expect((await factsOf({ ...BASE, NEBURYX_ASSISTANT_TRACING: 'on' }))?.tracing).toEqual({ state: 'on', host: null });
  });

  it('says tracing is incomplete where a variable it needs is missing', async () => {
    Object.assign(process.env, { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'MARK-TRACING-KEY' });
    expect((await factsOf({ ...BASE, NEBURYX_ASSISTANT_TRACING: 'on' }))?.tracing).toEqual({ state: 'incomplete' });
  });

  it('says tracing is off where it is not turned on, whatever the environment holds', async () => {
    Object.assign(process.env, TRACING);
    expect((await factsOf(BASE))?.tracing).toEqual({ state: 'off' });
  });

  it('says how much of a thread the assistant is given, from its own settings', async () => {
    expect((await factsOf(BASE))?.assistantContext).toEqual({ text: true, turns: 3 });
    expect((await factsOf({ ...BASE, NEBURYX_ASSISTANT_CONTEXT_TEXT: 'false', NEBURYX_ASSISTANT_CONTEXT_TURNS: '5' }))?.assistantContext).toEqual({ text: false, turns: 5 });
    expect((await factsOf({ ...BASE, NEBURYX_SUMMARY_RUN_RETENTION_DAYS: '7', NEBURYX_ASSISTANT_RUN_RETENTION_DAYS: '9' }))?.keptDays).toEqual({ summary: 7, assistant: 9 });
  });
});
