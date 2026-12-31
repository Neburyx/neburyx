import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityViewKey, type AiDataExample, type ExtensionRequest, type TypeDescriptions } from '@neburyx/contracts';
import type { AuditedModelCall } from '@neburyx/ee-ai-runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { withView } from '../assistant/context.js';
import { loadAssistantInstructions } from '../assistant/load-instructions.js';
import { loadOverviewInstructions } from '../assistant/overview-instructions.js';
import { createAssistantRouter } from '../assistant/router.js';
import { OVERVIEW_PROMPT_ID, OVERVIEW_PROMPT_VERSION, OVERVIEW_REQUEST } from '../assistant/verdict-overview.js';
import { createViewAnswer, type ViewInput, type ViewProgress } from '../assistant/view-answer.js';
import { loadViewInstructions } from '../assistant/view-instructions.js';
import { loadAskFolder } from '../folder/load.js';
import { buildPatternCatalog } from '../patterns/catalog.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { inlineChecks } from '../testing/assistant-rig.js';
import { assistantExamples } from './assistant.js';
import { EXAMPLE_PATTERNS, EXAMPLE_PLACEHOLDERS, EXAMPLE_READING, EXAMPLE_ROUTER_MESSAGE, EXAMPLE_SOURCE_ID, EXAMPLE_SUMMARY_SENTENCE, EXAMPLE_TYPES, EXAMPLE_VIEW_MESSAGE } from './fixtures.js';

const temporary = mkdtempSync(join(tmpdir(), 'nbx-example-'));
afterAll(() => {
  removeAskFolders();
  rmSync(temporary, { recursive: true, force: true });
});

interface Sent {
  readonly instructions: string;
  readonly values: string;
}

const sectionsOf = (example: AiDataExample | undefined): Sent => ({ instructions: example?.sections[0]?.text ?? '', values: example?.sections[1]?.text ?? '' });

function fileOf(name: string, text: string): string {
  const path = join(temporary, name);
  writeFileSync(path, text);
  return path;
}

const capture = (sent: Sent[]): AuditedModelCall => ({ modelRef: 'm', call: (request) => (sent.push({ instructions: request.instructions ?? '', values: request.values }), Promise.reject(new Error('stop'))), asProvider: () => ({ complete: () => Promise.reject(new Error('unused')) }) });

const MARKS: ReadonlyArray<readonly [string, string]> = [
  ['MARK-ROUTER-PROMPT', EXAMPLE_PLACEHOLDERS.routerPrompt],
  ['MARK-VIEW-PROMPT', EXAMPLE_PLACEHOLDERS.viewPrompt],
  ['MARK-OVERVIEW-PROMPT', EXAMPLE_PLACEHOLDERS.overviewPrompt],
  ['MARK-CLASSIFICATION', EXAMPLE_PLACEHOLDERS.classification],
  ['MARK-TYPOLOGY', EXAMPLE_PLACEHOLDERS.typology],
  ['MARK-DESCRIPTION', EXAMPLE_PLACEHOLDERS.typeDescription],
];
const shownAs = ({ instructions, values }: Sent): Sent => {
  const replaced = (text: string): string => MARKS.reduce((held, [mark, placeholder]) => held.replaceAll(mark, placeholder), text);
  return { instructions: replaced(instructions), values: replaced(values) };
};

const TYPES: TypeDescriptions = { ...EXAMPLE_TYPES, entityTypes: EXAMPLE_TYPES.entityTypes.map((type) => ({ ...type, description: 'MARK-DESCRIPTION' })) };

const refs = { entities: EXAMPLE_READING.nodes.map((node) => node.ref), edges: EXAMPLE_READING.edges.map((edge) => edge.ref).filter((ref) => 'stableId' in ref), aggregates: [], derived: [] };

async function sentBy(operator: boolean): Promise<{ readonly real: readonly Sent[]; readonly shown: readonly Sent[] }> {
  const env: Record<string, string> = operator
    ? {
        NEBURYX_ASSISTANT_PROMPT_FILE: fileOf('router.md', 'MARK-ROUTER-PROMPT'),
        NEBURYX_ASSISTANT_VIEW_PROMPT_FILE: fileOf('view.md', 'MARK-VIEW-PROMPT'),
        NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE: fileOf('overview.md', 'MARK-OVERVIEW-PROMPT'),
        NEBURYX_ASSISTANT_TYPOLOGY_FILE: fileOf('typology.md', 'MARK-TYPOLOGY'),
      }
    : {};
  const router = await loadAssistantInstructions({ env });
  const view = await loadViewInstructions({ env });
  const overview = await loadOverviewInstructions({ env });
  const path = makeAskFolder(['demo']);
  writeFileSync(join(path, 'demo', 'classification.md'), 'MARK-CLASSIFICATION');
  const folder = await loadAskFolder({ folder: path, sourceIds: ['demo'] });
  if (!router.ok || !view.ok || !overview.ok || !folder.ok) throw new Error('the instructions did not load');

  const sent: Sent[] = [];
  const model = capture(sent);
  const patternCatalog = buildPatternCatalog(EXAMPLE_PATTERNS)?.catalog.text ?? '';
  const viewText = withView(undefined, refs, EXAMPLE_SOURCE_ID).viewText ?? '';
  const route = createAssistantRouter({ model, folder: () => folder.folder, instructions: (hidden) => router.instructionsFor(hidden), multiRead: () => true, maxInputTokens: () => 100_000 });
  await route({ sourceId: 'demo', investigationId: 'inv-1', message: EXAMPLE_ROUTER_MESSAGE, viewElementKeys: [], viewText, actorId: 'a', actorRole: 'investigator', traceId: 't', patternCatalog }, new AbortController().signal);

  const settings = () => ({ model: 'm', maxInputTokens: 100_000, maxCalls: 4, timeoutMs: 60_000, totalTimeoutMs: 180_000 });
  const readElements = (async () => ({ ...EXAMPLE_READING, readUnder: { policyVersion: 'none' } })) as unknown as ViewInput['readElements'];
  const input = (message: string): ViewInput => ({ sourceId: EXAMPLE_SOURCE_ID, investigationId: 'inv-1', mask: false, message, viewElementKeys: refs.entities.map((ref) => entityViewKey(ref)), actorId: 'a', actorRole: 'investigator', traceId: 't', readElements, signal: new AbortController().signal, deadline: new AbortController().signal, callsUsed: 0, startedAt: Date.now(), progress: { calls: 0, read: 0, readStarted: false } satisfies ViewProgress, hiddenNames: undefined });

  const selected = EXAMPLE_READING.nodes[0];
  const answer = createViewAnswer({ model, instructions: () => view.instructionsFor(''), checks: inlineChecks(), settings });
  const cites = ['n1', 'n2', 'e1'];
  const summary = { payload: { mask: true, inputRefs: [...EXAMPLE_READING.nodes.map((node, index) => ({ key: `n${index === 0 ? 2 : 1}`, kind: 'entity', ref: node.ref })), ...EXAMPLE_READING.edges.map((edge) => ({ key: 'e1', kind: 'relationship', ref: edge.ref }))], sentences: [{ text: EXAMPLE_SUMMARY_SENTENCE, cites }] }, refs: { entities: [], edges: [], aggregates: [], derived: [] }, given: [] } as unknown as NonNullable<ViewInput['summary']>;
  await answer({ ...input(EXAMPLE_VIEW_MESSAGE), summary, typeDescriptions: TYPES, selection: selected === undefined ? [] : [entityViewKey(selected.ref)] }).catch(() => undefined);

  const overviewAnswer = createViewAnswer({ model, prompt: { id: OVERVIEW_PROMPT_ID, version: OVERVIEW_PROMPT_VERSION, action: 'assistant.overview', connectionsOnly: true }, instructions: () => overview.instructionsFor(), checks: inlineChecks(), settings });
  await overviewAnswer(input(OVERVIEW_REQUEST)).catch(() => undefined);

  const shown = assistantExamples({ routerPrompt: router.shownPrompt, hasQuestions: true, multiRead: true, hasDescriptions: true, view: view.exampleFor(false), overview: overview.example });
    expect(shown.map((item) => item.needs)).toEqual([undefined, 'summary', undefined]);
  return { real: sent, shown: shown.map(sectionsOf) };
}

describe('the examples of what the assistant sends', () => {
  it.each([
    ['the shipped prompts', false],
    ['prompts and a typology of the operator’s files', true],
  ])('are what the router, the answer from the view and the overview send, with %s', async (_name, operator) => {
    const { real, shown } = await sentBy(operator);
    expect(real).toHaveLength(3);
    expect(real.map(shownAs)).toEqual(shown);
    expect(JSON.stringify(shown)).not.toContain('MARK-');
  });
});
