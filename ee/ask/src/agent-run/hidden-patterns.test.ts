import { AGENT_CHECK_PAST_LIMIT, agentRunStatusResponseSchema, type AgentCheckedListItem, type ExtensionRequest, type PackPatternList, type SavedCheckedListDocument } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { INVESTIGATION, LIST, PACK_A, PERSON, RUN, accessOf, call, finishedRun, rig, step, storeWith } from './checked-list-test-support.js';
import { saveRig, showRig } from './save-route-test-support.js';
import { createAgentRunStatusRoute } from './status.js';

const LABEL_A = 'First pattern of pack A';
const LABEL_B = 'Second pattern of pack A';
const BOTH: PackPatternList = { version: LIST, patterns: [...PACK_A.patterns, { id: 'p1', label: LABEL_B, anchorType: 'Vault', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };
/** The list of a reader from whom the second pattern's type is hidden. */
const NARROWED: PackPatternList = { version: 'list.narrowed', patterns: PACK_A.patterns };

/** A run that considered two patterns, could not run one, and left three past the plan's limit. */
const runOfTwo = () =>
  finishedRun({
    patternsConsidered: 2,
    summary: [step('read-selection', 'done'), step('widen', 'done'), step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'p0' }, { code: 'over-allowance', position: 1 }, { code: 'over-plan-limit', count: { quality: 'exact', value: 3 } }])],
    entries: [call('s1', 'read-selection'), call('w1', 'widen'), call('p0', 'run-patterns', 'ok', { kind: 'pattern', tool: 'pack_pattern_0' })],
  });

const ofPatterns = (items: readonly AgentCheckedListItem[]): string[] => items.map((item) => item.checkId).filter((id) => id.startsWith('run-patterns:') || id === AGENT_CHECK_PAST_LIMIT);

const countsOf = (items: readonly AgentCheckedListItem[]): Record<string, number> => items.reduce<Record<string, number>>((all, item) => ({ ...all, [item.state]: (all[item.state] ?? 0) + 1 }), {});

async function storedList(): Promise<SavedCheckedListDocument> {
  const saving = saveRig({ row: runOfTwo(), patterns: BOTH });
  await saving.save();
  const document = saving.rows.get(PERSON)?.document;
  if (document === undefined) throw new Error('the run was not saved');
  return document;
}

const showTo = async (document: SavedCheckedListDocument, reader: { readonly restricted?: boolean; readonly patterns: PackPatternList }) => showRig({ stored: { document, saverName: 'One' }, ...reader }).show();

describe('a saved checked list and a type hidden since', () => {
  it('lists no pattern, label or number past the limit where the reader\'s patterns are not the run\'s, and counts what it lists', async () => {
    const document = await storedList();
    expect(ofPatterns(document.items.map((item) => item.check))).toEqual(['run-patterns:0', 'run-patterns:1', AGENT_CHECK_PAST_LIMIT]);
    const shown = await showTo(document, { restricted: true, patterns: NARROWED });
    expect(ofPatterns(shown.list.items)).toEqual([]);
    expect(shown.list.items.length).toBeGreaterThan(0);
    expect(shown.list.counts).toEqual(countsOf(shown.list.items));
    expect(JSON.stringify(shown)).not.toContain(LABEL_A);
    expect(JSON.stringify(shown)).not.toContain(LABEL_B);
  });

  it('keeps every pattern where what is hidden changes no pattern of theirs', async () => {
    const document = await storedList();
    const shown = await showTo(document, { restricted: true, patterns: BOTH });
    expect(ofPatterns(shown.list.items)).toEqual(['run-patterns:0', 'run-patterns:1', AGENT_CHECK_PAST_LIMIT]);
  });

  it('keeps every pattern for a reader nothing is hidden from, whatever the pack lists now', async () => {
    const document = await storedList();
    const shown = await showTo(document, { patterns: NARROWED });
    expect(ofPatterns(shown.list.items)).toEqual(['run-patterns:0', 'run-patterns:1', AGENT_CHECK_PAST_LIMIT]);
  });

  it('lists no pattern of a list stored with no pattern list version to a reader something is hidden from', async () => {
    const document = await storedList();
    const { patternListVersion: _, ...bindings } = document.bindings;
    const shown = await showTo({ ...document, bindings }, { restricted: true, patterns: BOTH });
    expect(ofPatterns(shown.list.items)).toEqual([]);
  });
});

describe('the checked list of a run and a type hidden since', () => {
  const narrowed = { restricted: true, patterns: NARROWED, scope: { policyVersion: 'p2', patternListVersion: NARROWED.version } };

  it('lists no pattern and no number past the limit, and does not say the patterns changed', async () => {
    const list = await rig(storeWith(runOfTwo()), narrowed).list();
    expect(ofPatterns(list.items)).toEqual([]);
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.counts).toEqual(countsOf(list.items));
    expect(list).not.toHaveProperty('patternsChanged');
  });

  it('does the same for a run whose record was not kept', async () => {
    const list = await rig(storeWith({ ...runOfTwo(), recordCleared: true }), { ...narrowed, events: { started: { planVersion: runOfTwo().planVersion }, closed: undefined, steps: [{ stepId: 'p0', tool: 'pack_pattern_0', outcome: 'ok' }], duplicateSteps: 0 } as never }).list();
    expect(ofPatterns(list.items)).toEqual([]);
  });

  it('names no position of a pattern that did not run in its status', async () => {
    const row = runOfTwo();
    const route = createAgentRunStatusRoute({ store: storeWith(row), currentBinding: async () => ({ policyVersion: 'p2', mappingVersion: 'm1', mask: false }) });
    const request = { ...accessOf({ restricted: true }), principalId: PERSON, principalRole: 'investigator', traceId: 'trace-1', policyMasks: async () => false, packPatterns: () => NARROWED, params: { id: INVESTIGATION, runId: RUN }, investigation: { id: INVESTIGATION, sourceId: row.sourceId }, audit: { record: async () => undefined } } as unknown as ExtensionRequest;
    const status = agentRunStatusResponseSchema.parse(await route.handler(request));
    expect(status.steps.map((entry) => entry.key)).toContain('run-patterns');
    for (const entry of status.steps) expect(entry).not.toHaveProperty('notRun');
  });
});
