import { ExtensionRefusal, MAX_READ_REFS, type AgentCheckedListResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { INVESTIGATION, LIST, PACK_A, PERSON, PLAN, RUN, SOURCE, call, finishedRun, key, rig, step, storeWith, type RigOptions } from './checked-list-test-support.js';
import type { RunRow } from './model.js';
import { statusOf } from './status.js';

const edge = (id: string): string => JSON.stringify(['edge', SOURCE, 'stored', 'LINKS', 'a', 'b', id]);
const many = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, at) => key(`${prefix}-${at}`));

/** A run whose widening read twelve entities and a relationship, whose pattern ran on one start and whose lead step set two leads; the patterns past the plan's limit were four. */
function displayRun(over: Partial<RunRow> = {}): RunRow {
  return finishedRun({
    summary: [
      step('read-selection', 'done'),
      step('widen', 'done'),
      step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'p1' }, { code: 'over-plan-limit', count: { quality: 'exact', value: 4 } }]),
      step('rank-and-group', 'done', undefined, true),
    ],
    entries: [
      call('s1', 'read-selection', 'ok', { references: [key('a'), key('b')] }),
      call('w1', 'widen', 'ok', { references: [...many('w', 12), edge('e1')] }),
      call('p1', 'run-patterns', 'ok', { kind: 'pattern', references: [key('a'), key('p')] }),
      call('r1', 'rank-and-group', 'ok', { kind: 'analysis', references: [key('a')] }),
    ],
    leads: [{ reason: 'shared-connection', references: [key('a')], finding: { position: 0, partial: false, notDone: [], size: { quality: 'exact', value: 1 } } }],
    ...over,
  });
}

const listWith = (options: RigOptions, row = displayRun()) => rig(storeWith(row), options);
const kindsOf = (answer: AgentCheckedListResponse): Record<string, string[]> => Object.fromEntries(answer.items.map((item) => [item.checkId, item.figures.map((figure) => `${figure.kind}:${figure.unit}`)]));
const statesOf = (answer: AgentCheckedListResponse) => answer.items.map(({ checkId, state, reason, reasonClass, notDone, failure }) => ({ checkId, state, reason, reasonClass, notDone, failure }));
/** The answer with every number set to zero: what is left is its shape. */
const shapeOf = (answer: AgentCheckedListResponse): string => JSON.stringify(answer, (_, value: unknown) => (typeof value === 'number' ? 0 : value));

describe('a stale binding keeps the states and withholds the figures, as the status route does', () => {
  it('keeps each state, reason and fixed figure under a changed policy, mapping or mask, withholds every other figure, and does not say a binding changed', async () => {
    const current = await listWith({}).list();
    for (const scope of [{ policyVersion: 'p2' }, { mappingVersion: 'm2' }, { mask: true }]) {
      const { list, reads } = listWith({ scope });
      const stale = await list();
      expect(statesOf(stale)).toEqual(statesOf(current));
      expect(stale.items.flatMap((item) => item.figures)).toEqual([{ kind: 'fixed', unit: 'patterns', count: { quality: 'exact', value: 4 } }]);
      expect(Object.keys(stale).sort()).toEqual(Object.keys(current).sort());
      expect(reads.gate).toBe(0);
    }
  });

  it('takes a version that names another rule, or none, for a changed policy, and the same rule for the same', async () => {
    const under = 'viewer.g0.s0.m1.r0123456789abcdef';
    const made = displayRun({ policyVersion: under });
    const current = await listWith({ scope: { policyVersion: under } }, made).list();
    expect(current.items.flatMap((item) => item.figures).some((figure) => figure.kind !== 'fixed')).toBe(true);
    for (const policyVersion of ['viewer.g0.s0.m1.rfedcba9876543210', 'viewer.g0.s0.m1']) {
      const stale = await listWith({ scope: { policyVersion } }, made).list();
      expect(stale.items.flatMap((item) => item.figures).every((figure) => figure.kind === 'fixed'), policyVersion).toBe(true);
    }
  });

  it('agrees with the status route under the same change: states shown, counts withheld', () => {
    const row = displayRun({ summary: displayRun().summary.map((entry) => ({ ...entry, count: { quality: 'exact', value: 3 } })) });
    const status = statusOf(row, row.endedAtMs ?? 0, false);
    expect(status.steps.map((each) => each.state)).toEqual(row.summary.map((entry) => entry.state));
    expect(status.steps.every((each) => each.count === undefined)).toBe(true);
  });

  it('marks a changed pattern list alone, with the pattern checks keeping their states and no label, and no plan change', async () => {
    const answer = await listWith({ scope: { patternListVersion: 'list.2' }, patterns: { ...PACK_A, version: 'list.2' } }).list();
    expect(answer.patternsChanged).toBe(true);
    expect(answer.planChanged).toBeUndefined();
    const pattern = answer.items.find((item) => item.checkId === 'run-patterns:0');
    expect(pattern).toMatchObject({ state: 'completed', version: { plan: PLAN, patternList: LIST } });
    expect(pattern?.label).toBeUndefined();
  });

  it('shows the list of a changed plan with its states and the run\'s own plan version, figures by the other bindings', async () => {
    const current = await listWith({}).list();
    const changed = await listWith({ planVersion: 'plan.2' }).list();
    expect(changed).toEqual({ ...current, planChanged: true });
    expect(changed.planVersion).toBe(PLAN);
    const stale = await listWith({ planVersion: 'plan.2', scope: { policyVersion: 'p2' } }).list();
    expect(stale.planChanged).toBe(true);
    expect(statesOf(stale)).toEqual(statesOf(current));
    expect(stale.items.flatMap((item) => item.figures).every((figure) => figure.kind === 'fixed')).toBe(true);
  });

  it('answers not found for another source and a scope no longer readable, a stable error for one that cannot be resolved, and never record-no-longer-valid', async () => {
    expect(await listWith({ scope: { sourceId: 'src-2' } }).refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(await listWith({ resolution: 'closed' }).refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(await listWith({ resolution: 'not-available' }).refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(await listWith({ resolution: 'throws' }).refusal()).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
  });

  it('is a fault where the policy could not answer: no refusal is answered and no event is written', async () => {
    const held = listWith({ resolution: 'fault', readable: false });
    await expect(held.list()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect([held.queued, held.delivered, held.reads.gate]).toEqual([[], [], 0]);
  });
});

describe('a figure the viewer may no longer see is recomputed or withheld without a trace', () => {
  it('recomputes the read figures of a check with a reference withheld, withholds its work, source and finding figures, and keeps every state', async () => {
    const current = await listWith({}).list();
    const after = await listWith({ hidden: new Set([key('w-0'), edge('e1')]) }).list();
    expect(statesOf(after)).toEqual(statesOf(current));
    expect(after.items.find((item) => item.checkId === 'widen')?.figures).toEqual([{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 11 } }]);
    expect(after.items.find((item) => item.checkId === 'read-selection')).toEqual(current.items.find((item) => item.checkId === 'read-selection'));
    expect(after.items.find((item) => item.checkId === 'run-patterns:past-limit')?.figures).toEqual([{ kind: 'fixed', unit: 'patterns', count: { quality: 'exact', value: 4 } }]);
  });

  it('withholds the figures of every check that holds a withheld key, the lead step\'s leads too', async () => {
    const after = await listWith({ hidden: new Set([key('a')]) }).list();
    expect(kindsOf(after)).toEqual({ 'read-selection': ['read:entities'], widen: ['read:entities', 'read:relationships', 'work:calls'], 'run-patterns:0': ['read:entities'], 'run-patterns:past-limit': ['fixed:patterns'], 'rank-and-group': [] });
  });

  it('gives the same shape for one withheld reference and for ten', async () => {
    const one = await listWith({ hidden: new Set(many('w', 1)) }).list();
    const ten = await listWith({ hidden: new Set(many('w', 10)) }).list();
    expect(shapeOf(one)).toBe(shapeOf(ten));
    expect(one.items.find((item) => item.checkId === 'widen')?.figures[0]?.count).toEqual({ quality: 'exact', value: 11 });
    expect(ten.items.find((item) => item.checkId === 'widen')?.figures[0]?.count).toEqual({ quality: 'exact', value: 2 });
  });

  it('differs, before and after one reference becomes unreadable, only in the affected check\'s figures', async () => {
    const before = await listWith({}).list();
    const after = await listWith({ hidden: new Set([key('p')]) }).list();
    const strip = (answer: AgentCheckedListResponse) => ({ ...answer, items: answer.items.map((item) => (item.checkId === 'run-patterns:0' ? { ...item, figures: [] } : item)) });
    expect(strip(after)).toEqual(strip(before));
    expect(after.items.find((item) => item.checkId === 'run-patterns:0')?.figures).toEqual([{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }]);
  });
});

describe('every display reads again through the gate and stores nothing', () => {
  it('answers no list when the gate cannot answer: its refusal, or the one stable error', async () => {
    const store = storeWith(displayRun());
    const before = JSON.stringify([...store.rows.values()]);
    expect(await rig(store, { failure: new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' }) }).refusal()).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined });
    expect(await rig(store, { failure: new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' }) }).refusal()).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
    expect(await rig(store, { failure: new Error('timed out') }).refusal()).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
    // the host's gate answers with its own error, not the extension's: its code is kept
    const unrecorded = Object.assign(new Error('not recorded'), { code: 'AUDIT_UNAVAILABLE' });
    await expect(rig(store, { failure: unrecorded }).list()).rejects.toBe(unrecorded);
    expect(JSON.stringify([...store.rows.values()])).toBe(before);
  });

  it('answers not found once the run is gone with the viewer\'s access', async () => {
    const store = storeWith(displayRun());
    store.rows.clear();
    expect(await rig(store).refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
  });

  it('reads each distinct key once per display in chunks of the bound, again on the next display, and writes nothing back', async () => {
    const row = displayRun({ entries: [...displayRun().entries, call('w2', 'widen', 'ok', { references: many('x', MAX_READ_REFS + 1) })] });
    const store = storeWith(row);
    const before = JSON.stringify([...store.rows.values()]);
    const { list, reads } = rig(store);
    await list();
    const distinct = new Set(row.entries.flatMap((entry) => entry.references)).size;
    expect(reads.keys).toBe(distinct);
    expect(reads.gate).toBe(Math.ceil(distinct / MAX_READ_REFS));
    await list();
    expect(reads.keys).toBe(2 * distinct);
    expect(reads.model).toBe(0);
    expect(JSON.stringify([...store.rows.values()])).toBe(before);
  });
});

/** The run as kept, and as one whose record was cleared, whose list is read from its audit events. */
const KEPT_AND_CLEARED = [
  ['a kept record', displayRun],
  ['a cleared record', () => displayRun({ recordCleared: true, planVersion: PLAN })],
] as const;

/** What a source removed or re-pointed looks like to the parts that would read its scope. */
const CHANGED_SOURCE: RigOptions = { sourceChanged: true, resolution: 'not-available', readable: false };

describe('the list of a run is told only while the grant of its source is held', () => {
  it.each(KEPT_AND_CLEARED)('is the one NOT_FOUND with one denied event once it is gone, with nothing read: %s', async (_label, row) => {
    const lost = listWith({ granted: false }, row());
    expect(await lost.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(lost.queued).toEqual([{ actorId: PERSON, actorRole: 'investigator', action: 'checked-list.read', result: 'denied', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: RUN, traceId: 'trace-1' }]);
    expect([lost.reads.gate, lost.checks.length, lost.eventReads.length, lost.delivered.length]).toEqual([0, 0, 0, 0]);
  });
});

describe('the list of a run whose source was removed or re-pointed', () => {
  it.each(KEPT_AND_CLEARED)('keeps its states and the plan\'s fixed figures, reads nothing and records no denied event: %s', async (_label, row) => {
    const current = await listWith({}, row()).list();
    const changed = listWith(CHANGED_SOURCE, row());
    const answer = await changed.list();
    expect(statesOf(answer)).toEqual(statesOf(current));
    expect(answer.items.flatMap((item) => item.figures)).toEqual([{ kind: 'fixed', unit: 'patterns', count: { quality: 'exact', value: 4 } }]);
    expect(answer.patternsChanged).toBeUndefined();
    expect([changed.reads.gate, changed.checks.length, changed.queued]).toEqual([0, 0, []]);
    expect(changed.delivered).toHaveLength(1);
  });

  it('says the plan changed where the server runs another', async () => {
    expect((await listWith({ ...CHANGED_SOURCE, planVersion: 'plan.2' }).list()).planChanged).toBe(true);
  });
});

describe('the list of a run read by a person from whom a type is hidden', () => {
  it('shows no source, finding or work figure where every key is read, and keeps the states, the read and the fixed figures', async () => {
    const whole = await listWith({}).list();
    const { list, reads, checks } = listWith({ restricted: true });
    const answer = await list();
    expect(statesOf(answer)).toEqual(statesOf(whole));
    expect(answer.items.map((item) => item.figures)).toEqual(whole.items.map((item) => item.figures.filter((figure) => figure.kind === 'read' || figure.kind === 'fixed')));
    expect(checks).toHaveLength(1);
    expect(reads.gate).toBe(0);
  });

  it('counts a read figure again from the keys that come back, and leaves out one whose key names no element', async () => {
    const row = displayRun({ entries: [call('s1', 'read-selection', 'ok', { references: [key('a'), key('b'), 'not-a-key'] })] });
    const answer = await listWith({ restricted: true, hidden: new Set([key('b')]) }, row).list();
    expect(answer.items.find((item) => item.checkId === 'read-selection')?.figures).toEqual([{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }]);
  });

  it('shows no work or finding figure of a run that holds no key at all', async () => {
    const answer = await listWith({ restricted: true }, displayRun({ entries: [], leads: [] })).list();
    expect(answer.items.flatMap((item) => item.figures).filter((figure) => figure.kind !== 'fixed')).toEqual([]);
  });
});

describe('a list of a run that cannot be checked', () => {
  it.each([
    ['the source is unavailable', 'SOURCE_UNAVAILABLE'],
    ['the check runs out of time', 'QUERY_TIMEOUT'],
    ['the read cannot be audited', 'AUDIT_UNAVAILABLE'],
    ['access changed between the reads', 'CONFLICT'],
  ])('is refused with the host\'s own answer, nothing delivered and the run kept, where %s', async (_label, code) => {
    const failure = Object.assign(new Error('refused'), { code });
    for (const options of [{ restricted: true, checkFailure: failure }, { failure }]) {
      const store = storeWith(displayRun());
      const before = JSON.stringify([...store.rows.values()]);
      const held = rig(store, options);
      expect(await held.refusal().catch(() => 'not an extension refusal')).toBe('not an extension refusal');
      await expect(held.route.handler({ ...held.request, params: { id: INVESTIGATION, runId: RUN } })).rejects.toBe(failure);
      expect(held.delivered).toEqual([]);
      expect(JSON.stringify([...store.rows.values()])).toBe(before);
    }
  });

  it('reads under one access', () => {
    expect(listWith({}).route.oneDecision).toBe(true);
  });
});
