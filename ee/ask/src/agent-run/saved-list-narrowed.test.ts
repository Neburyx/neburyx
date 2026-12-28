import { runShortIdOf, savedCheckedListDocumentSchema, type SavedCheckedListDocument } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { call, finishedRun, step, PERSON, PLAN, SOURCE } from './checked-list-test-support.js';
import { checkedListOf, savedListOf } from './checked-list.js';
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
  const offered = new Set(open);
  const made = [
    ['the hidden pattern last', [...open, hidden]],
    ['the hidden pattern first', [hidden, ...open]],
  ] as const;
  const cases = made.flatMap(([where, labels]) => (['saver', 'other'] as const).flatMap((audience) => [RESTRICTED, STALE].map((display) => [where, audience, display.bindings, labels, display] as const)));

  it.each(cases)('reads the same as a list of a run without it, with %s, to a %s, bindings %s', (_where, audience, _bindings, labels, display) => {
    const wide = savedListOf(savedFrom(labels), { ...display, offered }, false, audience);
    expect(wide).toEqual(savedListOf(savedFrom(open), { ...display, offered }, false, audience));
    expect(JSON.stringify(wide)).not.toContain(hidden);
  });

  it('lists no pattern check that has no label to hold to the offered ones', () => {
    const document = savedFrom(open);
    const unlabelled = savedCheckedListDocumentSchema.parse({ ...document, items: document.items.map((item) => ({ ...item, check: { ...item.check, label: undefined } })) });
    expect(savedListOf(unlabelled, { ...RESTRICTED, offered }, false, 'saver').items.map((item) => item.checkId)).toEqual(['read-selection']);
  });

  it('says nothing of how the run ended', () => {
    const list = savedListOf(savedFrom(open), { ...RESTRICTED, offered }, false, 'saver');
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
    ['partial on the read budget', { state: 'partial', notDone: ['read-budget'] }],
    ['partial on the deadline', { state: 'partial', notDone: ['deadline'] }],
    ['failed on the deadline', { state: 'failed', failure: 'deadline', figures: [] }],
  ] as const;

  it.each(stops.flatMap(([how, check]) => (['saver', 'other'] as const).map((audience) => [how, audience, check] as const)))('a check %s reads the same to a %s with and without the hidden pattern, and names no limit', (_how, audience, check) => {
    const wide = savedListOf(stoppedAt(savedFrom([...open, hidden]), check), { ...RESTRICTED, offered }, false, audience);
    expect(wide).toEqual(savedListOf(stoppedAt(savedFrom(open), check), { ...RESTRICTED, offered }, false, audience));
    expect(JSON.stringify(wide)).not.toMatch(/over-limit|read-budget|deadline|stopped|not-reached/);
  });

  it('a check a limit stopped keeps its state and says no more of why, whichever limit it was', () => {
    const answers = stops.map(([, check]) => savedListOf(stoppedAt(savedFrom(open), check), { ...RESTRICTED, offered }, false, 'saver').items.find((item) => item.checkId === 'read-selection'));
    const [overLimit, stopped, notReached, onBudget, onDeadline, failed] = answers;
    expect(overLimit).toEqual(stopped);
    expect(overLimit).toEqual(notReached);
    expect(onBudget).toEqual(onDeadline);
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

  it('is answered that way by the route, from the patterns the reader is offered now', async () => {
    const stored = { document: savedFrom([...open, hidden]), saverName: '' };
    const { list } = await showRig({ stored, restricted: true, offered: open }).show();
    expect(list.runState).toBeUndefined();
    expect(list.items.map((item) => item.label).filter((label) => label !== undefined)).toEqual(open);
    expect((await showRig({ stored, offered: open }).show()).list.runState).toBe('finished');
  });
});
