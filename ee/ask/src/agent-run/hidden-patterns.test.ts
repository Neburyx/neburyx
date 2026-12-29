import { AGENT_CHECK_PAST_LIMIT, agentRunStatusResponseSchema, type AgentCheckedListItem, type ExtensionRequest, type PackPatternList, type SavedCheckedListDocument } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { INVESTIGATION, LIST, PACK_A, PERSON, RUN, accessOf, call, finishedRun, rig, step, storeWith } from './checked-list-test-support.js';
import { saveRig, showRig } from './save-route-test-support.js';
import { createAgentRunStatusRoute } from './status.js';

const LABEL_A = 'First pattern of pack A';
const LABEL_B = 'Second pattern of pack A';
const BOTH: PackPatternList = {
  version: LIST,
  patterns: [...PACK_A.patterns, ...['p1', 'p2'].map((id) => ({ id, label: LABEL_B, anchorType: 'Vault', form: { kind: 'preset' as const, template: 'shared-attribute' as const, parameters: {} } }))],
};
/** The list of a reader from whom the second pattern's type is hidden. */
const NARROWED: PackPatternList = { version: 'list.narrowed', patterns: PACK_A.patterns };

/** A run of a list of three patterns under a limit of two: it called one, could not run one and left one past the limit. */
const runOfTwo = () =>
  finishedRun({
    patternsConsidered: 2,
    summary: [step('read-selection', 'done'), step('widen', 'done'), step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'p0' }, { code: 'over-allowance', position: 1 }, { code: 'over-plan-limit', count: { quality: 'exact', value: 1 } }])],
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
  it('lists only the patterns offered to the reader where they are not those of the run, with no label, position or number past the limit of the run, and counts what it lists', async () => {
    const document = await storedList();
    expect(ofPatterns(document.items.map((item) => item.check))).toEqual(['run-patterns:0', 'run-patterns:1', AGENT_CHECK_PAST_LIMIT]);
    const shown = await showTo(document, { restricted: true, patterns: NARROWED });
    expect(ofPatterns(shown.list.items)).toEqual(['run-patterns:0']);
    expect(shown.list.items.find((item) => item.checkId === 'run-patterns:0')).toMatchObject({ label: LABEL_A, version: { patternList: NARROWED.version } });
    expect(shown.list.counts).toEqual(countsOf(shown.list.items));
    expect(JSON.stringify(shown)).not.toContain(LABEL_B);
    expect(JSON.stringify(shown)).not.toContain(LIST);
  });

  it('keeps every pattern where what is hidden changes no pattern of theirs', async () => {
    const document = await storedList();
    const shown = await showTo(document, { restricted: true, patterns: BOTH });
    expect(ofPatterns(shown.list.items)).toEqual(['run-patterns:0', 'run-patterns:1', AGENT_CHECK_PAST_LIMIT]);
  });

  it("lists no pattern where the source's mapping changed since, though the pack lists the same IDs", async () => {
    const document = await storedList();
    const shown = await showRig({ stored: { document, saverName: 'One' }, restricted: true, patterns: BOTH, mappingVersion: 'm2' }).show();
    expect(ofPatterns(shown.list.items)).toEqual([]);
    expect(JSON.stringify(shown)).not.toContain(LABEL_A);
  });

  it('keeps every pattern for a reader nothing is hidden from, whatever the pack lists now', async () => {
    const document = await storedList();
    const shown = await showTo(document, { patterns: NARROWED });
    expect(ofPatterns(shown.list.items)).toEqual(['run-patterns:0', 'run-patterns:1', AGENT_CHECK_PAST_LIMIT]);
  });

  it('lists no pattern of a list whose checks name no pattern list version to a reader something is hidden from', async () => {
    const document = await storedList();
    const items = document.items.map((item) => ({ ...item, check: { ...item.check, version: { plan: document.bindings.planVersion } } }));
    const shown = await showTo({ ...document, items }, { restricted: true, patterns: BOTH });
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

  const statusOfRun = async (row: ReturnType<typeof runOfTwo>, patterns: PackPatternList, mappingNow = 'm1') => {
    const route = createAgentRunStatusRoute({ store: storeWith(row), currentBinding: async () => ({ policyVersion: 'p2', mappingVersion: mappingNow, mask: false }) });
    const request = { ...accessOf({ restricted: true, mappingNow }), principalId: PERSON, principalRole: 'investigator', traceId: 'trace-1', policyMasks: async () => false, packPatterns: () => patterns, params: { id: INVESTIGATION, runId: RUN }, investigation: { id: INVESTIGATION, sourceId: row.sourceId }, audit: { record: async () => undefined } } as unknown as ExtensionRequest;
    return agentRunStatusResponseSchema.parse(await route.handler(request));
  };
  /** A run whose only incomplete step is its patterns. */
  const partialByPatterns = () => finishedRun({ ...runOfTwo(), summary: runOfTwo().summary.map((entry) => (entry.key === 'run-patterns' ? { ...entry, state: 'partial' as const } : entry)) });

  it('says nothing of the pattern step in its status, and is not partial for it', async () => {
    for (const [patterns, mappingNow] of [[NARROWED, 'm1'], [BOTH, 'm2']] as const) {
      const status = await statusOfRun(partialByPatterns(), patterns, mappingNow);
      expect(status.steps.map((entry) => entry.key)).toEqual(['read-selection', 'widen']);
      expect(status.partial).toBe(false);
    }
  });

  it('answers the same for a reader with no pattern of their own whether the run had a hidden one or none', async () => {
    const none: PackPatternList = { version: 'list.empty', patterns: [] };
    const hadHidden = await statusOfRun(partialByPatterns(), none);
    const hadNone = await statusOfRun(finishedRun({ ...partialByPatterns(), patternListVersion: none.version, patternsConsidered: 0 }), none);
    const told = (status: typeof hadHidden) => ({ steps: status.steps.map((entry) => entry.key), partial: status.partial });
    expect(told(hadNone)).toEqual(told(hadHidden));
  });

  it('keeps the pattern step where the reader\'s patterns are the run\'s, and places none of the calls that did not run', async () => {
    const status = await statusOfRun(partialByPatterns(), BOTH);
    const patternStep = status.steps.find((entry) => entry.key === 'run-patterns');
    expect(patternStep).toMatchObject({ state: 'partial' });
    expect(patternStep).not.toHaveProperty('notRun');
    expect(status.partial).toBe(true);
  });
});
