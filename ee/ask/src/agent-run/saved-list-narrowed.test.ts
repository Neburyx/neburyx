import { runShortIdOf, savedCheckedListDocumentSchema, type SavedCheckedListDocument } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { call, finishedRun, step, PERSON, PLAN, SOURCE } from './checked-list-test-support.js';
import { checkedListOf, savedListOf, withoutPatternChecks } from './checked-list.js';
import { showRig } from './save-route-test-support.js';

const PACKS = [
  { open: ['Parcels of one sender'], hidden: 'Ring of vaults' },
  { open: ['Items of one holder'], hidden: 'Depot loop' },
];

/** A list saved from a run over the given patterns, one call each, as the saver was offered them then. */
function savedFrom(labels: readonly string[]): SavedCheckedListDocument {
  const calls = labels.map((_, position) => call(`step-${position + 2}`, 'run-patterns', 'ok', { kind: 'pattern', tool: `pack_pattern_${position}` }));
  const row = finishedRun({
    patternsConsidered: labels.length,
    // a version of its own for each list of patterns, as the host makes it
    patternListVersion: `patterns:${labels.join('|')}`,
    summary: [step('read-selection', 'done'), step('run-patterns', 'done', calls.map((entry, position) => ({ code: 'pattern-called' as const, position, stepId: entry.stepId })))],
    entries: [call('step-1', 'read-selection'), ...calls],
  });
  const list = checkedListOf(row, labels);
  return savedCheckedListDocumentSchema.parse({
    listId: '0192f000-0000-7000-8000-0000000000aa',
    savedBy: PERSON,
    savedAt: '2026-01-01T00:00:00.000Z',
    runId: row.id,
    runShortId: runShortIdOf(row.id),
    sourceId: SOURCE,
    bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: PLAN, sourceIdentity: 'database-1' },
    runState: 'finished',
    references: [],
    items: list.items.map((check) => ({ check, refs: [] })),
  });
}

const RESTRICTED = { bindings: 'current', readable: new Set<string>(), restricted: true } as const;
const WHOLE = { bindings: 'current', readable: new Set<string>(), restricted: false } as const;
const STALE = { bindings: 'stale' } as const;

describe.each(PACKS)('a saved list read by a person who may no longer see what $hidden reads', ({ open, hidden }) => {
  const narrowed = { unmapped: new Set<string>(), unanchored: false };
  const withoutPatterns = (document: SavedCheckedListDocument, audience: 'saver' | 'other') => withoutPatternChecks(savedListOf(document, { ...RESTRICTED, narrowed }, false, audience));
  it('says of a check their view maps no role for only that it is not mapped, whatever it came to for the saver', () => {
    const document = savedFrom(open);
    const ran = savedCheckedListDocumentSchema.parse({ ...document, items: [...document.items, { check: { checkId: 'shared-identifiers', version: { plan: PLAN }, state: 'completed', figures: [] }, refs: [] }] });
    const list = savedListOf(ran, { ...RESTRICTED, narrowed: { unmapped: new Set(['shared-identifiers']), unanchored: false } }, false, 'saver');
    expect(list.items.at(-1)).toEqual({ checkId: 'shared-identifiers', version: { plan: PLAN }, state: 'not-run', reason: 'not-mapped', reasonClass: expect.any(String), figures: [] });
  });

  it('says nothing of how the run ended', () => {
    const list = savedListOf(savedFrom(open), { ...RESTRICTED, narrowed }, false, 'saver');
    expect(Object.keys(list)).not.toEqual(expect.arrayContaining(['runState']));
    expect(list.items.map((item) => item.checkId)).toEqual(['read-selection', ...open.map((_, position) => `run-patterns:${position}`)]);
  });

  /** The saved list with its read of the selection stopped as `check` says. */
  const stoppedAt = (document: SavedCheckedListDocument, check: object): SavedCheckedListDocument =>
    savedCheckedListDocumentSchema.parse({ ...document, items: document.items.map((item) => (item.check.checkId === 'read-selection' ? { ...item, check: { ...item.check, ...check } } : item)) });
  const stops = [
    ['not run over the limit', { state: 'not-run', reason: 'over-limit', reasonClass: 'execution', figures: [] }],
    ['not run as stopped', { state: 'not-run', reason: 'stopped', reasonClass: 'execution', figures: [] }],
    ['not reached', { state: 'not-run', reason: 'not-reached', reasonClass: 'execution', figures: [] }],
    ['not run as refused', { state: 'not-run', reason: 'refused', reasonClass: 'execution', figures: [] }],
    ['partial on the read budget', { state: 'partial', notDone: ['read-budget'] }],
    ['partial with leads cut', { state: 'partial', notDone: ['leads-cut'] }],
    ['partial with a part not read', { state: 'partial', notDone: ['part-not-read'] }],
    ['partial with a wait not held', { state: 'partial', notDone: ['wait-not-held'] }],
    ['partial on a refused call', { state: 'partial', notDone: ['skipped-masked', 'call-refused'] }],
    ['partial on the deadline', { state: 'partial', notDone: ['deadline'] }],
    ['failed on the deadline', { state: 'failed', failure: 'deadline', figures: [] }],
  ] as const;

  it.each(stops.flatMap(([how, check]) => (['saver', 'other'] as const).map((audience) => [how, audience, check] as const)))('a check %s reads the same to a %s with and without the hidden pattern, and names no limit', (_how, audience, check) => {
    // the route takes every pattern check out where the reader's list is not the run's, so the two are compared without them
    const wide = withoutPatterns(stoppedAt(savedFrom([...open, hidden]), check), audience);
    expect(wide).toEqual(withoutPatterns(stoppedAt(savedFrom(open), check), audience));
    expect(JSON.stringify(wide)).not.toMatch(/over-limit|read-budget|deadline|stopped|not-reached|leads-cut|part-not-read|wait-not-held|call-refused|"refused"/);
  });

  it('a check a limit stopped keeps its state and says no more of why, whichever limit it was', () => {
    const answers = stops.map(([, check]) => savedListOf(stoppedAt(savedFrom(open), check), { ...RESTRICTED, narrowed }, false, 'saver').items.find((item) => item.checkId === 'read-selection'));
    const [overLimit, stopped, notReached, refusedRun, onBudget, leadsCut, partNotRead, waitNotHeld, refusedCall, onDeadline, failed] = answers;
    expect(overLimit).toEqual(stopped);
    expect(overLimit).toEqual(notReached);
    expect(overLimit).toEqual(refusedRun);
    for (const partial of [leadsCut, partNotRead, waitNotHeld, refusedCall, onDeadline]) expect(partial).toEqual(onBudget);
    expect([overLimit?.state, overLimit?.reason, onBudget?.state, onBudget?.notDone, failed?.state, failed?.failure]).toEqual(['not-run', undefined, 'partial', ['incomplete'], 'failed', 'unknown']);
  });

  it('keeps the cause of a stop for a person nothing is hidden from', () => {
    const list = savedListOf(stoppedAt(savedFrom(open), stops[0][1]), WHOLE, false, 'saver');
    expect(list.items.find((item) => item.checkId === 'read-selection')?.reason).toBe('over-limit');
  });

  it('keeps every check and the run state for a person nothing is hidden from', () => {
    const list = savedListOf(savedFrom([...open, hidden]), WHOLE, false, 'saver');
    expect(list.runState).toBe('finished');
    expect(list.items.map((item) => item.label)).toContain(hidden);
  });

  it.each([
    ['hidden', false, { entityTypes: ['vault'], relationshipTypes: [], names: ['vault'], shown: { entityTypes: [], relationshipTypes: [], derivedRules: [] } }],
    ['shown again', true, undefined],
  ])('is not answered by the route where a type is %s while it is answered', async (_how, restricted, types) => {
    const stored = { document: savedFrom([...open, hidden]), saverName: '' };
    expect(await showRig({ stored, restricted, offered: open, hiddenNow: { types } }).thrown()).toMatchObject({ code: 'CONFLICT', reason: 'read-access-changed' });
  });

  it('is answered by the route with no pattern check where the reader is offered another list than the run had', async () => {
    const shown = async (labels: readonly string[], restricted: boolean) => (await showRig({ stored: { document: savedFrom(labels), saverName: '' }, restricted, offered: open }).show()).list;
    const wide = await shown([...open, hidden], true);
    expect(wide.items.map((item) => item.checkId)).toEqual(['read-selection']);
    expect([wide.runState, JSON.stringify(wide).includes(hidden)]).toEqual([undefined, false]);
    expect((await shown(open, true)).items.map((item) => item.label).filter((label) => label !== undefined)).toEqual(open);
    expect((await shown(open, false)).runState).toBe('finished');
  });
});
