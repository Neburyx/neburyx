import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiDataExample, ExtensionRequest, SummaryRequest } from '@neburyx/contracts';
import { createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ai-runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { loadSummaryInstructions } from '../case-summary/load-instructions.js';
import { createMemorySummaryRunStore } from '../case-summary/run-store.js';
import { createCaseSummarizer } from '../case-summary/summarizer.js';
import { createSummaryRoute } from '../case-summary/summary-route.js';
import { createAskClassifier } from '../classify/classifier.js';
import { loadAskFolder } from '../folder/load.js';
import { buildPatternCatalog } from '../patterns/catalog.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { inlineChecks } from '../testing/assistant-rig.js';
import { askExample, summaryExample } from './examples.js';
import { EXAMPLE_PATTERNS, EXAMPLE_PLACEHOLDERS, EXAMPLE_QUESTION, EXAMPLE_READING } from './fixtures.js';

const temporary = mkdtempSync(join(tmpdir(), 'nbx-example-'));
afterAll(() => {
  removeAskFolders();
  rmSync(temporary, { recursive: true, force: true });
});

interface Sent {
  readonly instructions: string;
  readonly values: string;
}

const sectionsOf = (example: AiDataExample): Sent => ({ instructions: example.sections[0]?.text ?? '', values: example.sections[1]?.text ?? '' });

function fileOf(name: string, text: string): string {
  const path = join(temporary, name);
  writeFileSync(path, text);
  return path;
}

async function summarySentWith(env: Record<string, string>, sourceTypology: string): Promise<Sent> {
  const loaded = await loadSummaryInstructions({ env });
  if (!loaded.ok) throw new Error('the instructions did not load');
  const sent: Sent[] = [];
  const provider: ModelProvider = { complete: async (request) => (sent.push({ instructions: request.instructions ?? '', values: request.values }), { status: 'ok', text: '{"sentences":[]}', usage: { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }) };
  const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink: { record: async () => undefined } });
  const store = createMemorySummaryRunStore();
  const settings = { model: 'm', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 1, maxElements: 300, maxOutputTokens: 4000, maxInputTokens: 100_000, retentionDays: 30 };
  const caseSummarizer = createCaseSummarizer({ checks: inlineChecks(), settings, instructions: loaded.instructionsFor(sourceTypology), model: () => model, audit: () => ({ record: async () => undefined }), tokenKeys: () => ({ current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 7) } }), runs: () => store, availability: () => ({ available: true }) });
  const body: SummaryRequest = { investigationId: '0192f000-0000-7000-8000-000000000042', sourceId: 'example', entities: EXAMPLE_READING.nodes.map((node) => node.ref), edges: [], aggregates: [], derived: [] };
  const request = {
    policyVersion: () => Promise.resolve('none'),
    principalId: '01939999-0000-7000-8000-0000000000aa',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    audit: { record: async () => undefined },
    caseSummarizer,
    signal: new AbortController().signal,
    readElements: async () => ({ ...EXAMPLE_READING, readUnder: { policyVersion: 'none' } }),
    body,
  } as unknown as ExtensionRequest;
  await createSummaryRoute().handler(request);
  const [first] = sent;
  if (first === undefined) throw new Error('nothing was sent');
  return first;
}

describe('the examples of what is sent', () => {
  it('is for Ask what the classifier sends, with the operator’s classification file named in its place', async () => {
    const path = makeAskFolder(['demo']);
    writeFileSync(join(path, 'demo', 'classification.md'), 'MARK-CLASSIFICATION');
    const loaded = await loadAskFolder({ folder: path, sourceIds: ['demo'] });
    if (!loaded.ok) throw new Error('the folder did not load');
    const sent: Sent[] = [];
    const classifier = createAskClassifier({
      folder: () => loaded.folder,
      model: { modelRef: 'm', call: (request) => (sent.push({ instructions: request.instructions ?? '', values: request.values }), Promise.reject(new Error('stop'))), asProvider: () => ({ complete: () => Promise.reject(new Error('unused')) }) },
    });
    const patternCatalog = buildPatternCatalog(EXAMPLE_PATTERNS)?.catalog.text ?? '';
    await classifier.classify({ sourceId: 'demo', question: EXAMPLE_QUESTION, actorId: 'a', actorRole: 'investigator', traceId: 't', patternCatalog }, new AbortController().signal);
    const real = sent[0];
    expect({ instructions: real?.instructions.replace('MARK-CLASSIFICATION', EXAMPLE_PLACEHOLDERS.classification), values: real?.values }).toEqual(sectionsOf(askExample()));
  });

  it.each([
    ['the shipped prompt and no typology', false, false],
    ['the shipped prompt and a typology of the source’s folder', false, true],
    ['a prompt and a typology of the operator’s files', true, false],
  ])('is for a case summary what is sent, with %s', async (_name, operator, folderTypology) => {
    const env: Record<string, string> = operator ? { NEBURYX_SUMMARY_PROMPT_FILE: fileOf('prompt.md', 'MARK-PROMPT'), NEBURYX_SUMMARY_TYPOLOGY_FILE: fileOf('typology.md', 'MARK-TYPOLOGY') } : {};
    const loaded = await loadSummaryInstructions({ env });
    if (!loaded.ok) throw new Error('the instructions did not load');
    const real = await summarySentWith(env, folderTypology ? 'MARK-TYPOLOGY' : '');
    const shown = sectionsOf(summaryExample(loaded.exampleFor(folderTypology)));
    expect({ instructions: real.instructions.replace('MARK-PROMPT', EXAMPLE_PLACEHOLDERS.summaryPrompt).replace('MARK-TYPOLOGY', EXAMPLE_PLACEHOLDERS.typology), values: real.values }).toEqual(shown);
    expect(JSON.stringify(shown)).not.toContain('MARK-');
    expect(shown.instructions.includes(EXAMPLE_PLACEHOLDERS.summaryPrompt)).toBe(operator);
  });
});
