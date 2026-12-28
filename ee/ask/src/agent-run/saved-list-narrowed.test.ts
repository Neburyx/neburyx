import { AGENT_CHECK_PAST_LIMIT, runShortIdOf, savedCheckedListDocumentSchema, type SavedCheckedListDocument } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { call, finishedRun, step, PERSON, PLAN, SOURCE } from './checked-list-test-support.js';
import { checkedListOf, savedListOf } from './checked-list.js';
import { showRig } from './save-route-test-support.js';

const PACKS = [
  { open: ['Parcels of one sender'], hidden: 'Ring of vaults' },
  { open: ['Items of one holder'], hidden: 'Depot loop' },
];

/** A list of patterns as a reader is offered it, under a version of its own as the host makes it, with how many of theirs are past the plan's limit. */
const theirs = (labels: readonly (string | undefined)[], past = 0) => ({ version: `patterns:${labels.join('|')}`, labels, past });

/** A list saved from a run over the given patterns, one call each, as the saver was offered them then, with how many more were past the plan's limit. */
function savedFrom(labels: readonly string[], past = 0): SavedCheckedListDocument {
  const calls = labels.map((_, position) => call(`step-${position + 2}`, 'run-patterns', 'ok', { kind: 'pattern', tool: `pack_pattern_${position}` }));
  const row = finishedRun({
    patternsConsidered: labels.length,
    patternListVersion: theirs(labels).version,
    summary: [step('read-selection', 'done'), step('run-patterns', 'done', [...calls.map((entry, position) => ({ code: 'pattern-called' as const, position, stepId: entry.stepId })), ...(past === 0 ? [] : [{ code: 'over-plan-limit' as const, count: { quality: 'exact' as const, value: past } }])])],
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
  const narrowed = { patterns: theirs(open), unmapped: new Set<string>(), unanchored: false };
  const made = [
    ['the hidden pattern last', [...open, hidden]],
    ['the hidden pattern first', [hidden, ...open]],
  ] as const;
  const cases = made.flatMap(([where, labels]) => (['saver', 'other'] as const).flatMap((audience) => [RESTRICTED, STALE].map((display) => [where, audience, display.bindings, labels, display] as const)));

  it.each(cases)('reads the same as a list of a run without it, with %s, to a %s, bindings %s', (_where, audience, _bindings, labels, display) => {
    const wide = savedListOf(savedFrom(labels), { ...display, narrowed }, false, audience);
    expect(wide).toEqual(savedListOf(savedFrom(open), { ...display, narrowed }, false, audience));
    expect(JSON.stringify(wide)).not.toContain(hidden);
  });

  it('lists as not run, with no reason, every offered pattern the saved run did not come to, so that no place is left empty', () => {
    const offered = [...open, 'Parcels of another day'];
    const list = savedListOf(savedFrom([hidden, ...open]), { ...RESTRICTED, narrowed: { ...narrowed, patterns: theirs(offered) } }, false, 'saver');
    expect(list.items.map((item) => [item.checkId, item.label])).toEqual([['read-selection', undefined], ...offered.map((label, position) => [`run-patterns:${position}`, label])]);
    expect(list.items.at(-1)).toEqual({ checkId: `run-patterns:${open.length}`, version: { plan: PLAN, patternList: theirs(offered).version }, label: 'Parcels of another day', state: 'not-run', figures: [] });
  });

  it('shows no saved state under an offered name that its check does not carry', () => {
    const document = savedFrom(open);
    const unlabelled = savedCheckedListDocumentSchema.parse({ ...document, items: document.items.map((item) => ({ ...item, check: { ...item.check, label: undefined } })) });
    const list = savedListOf(unlabelled, { ...RESTRICTED, narrowed }, false, 'saver');
    expect(list.items.map((item) => [item.checkId, item.state])).toEqual([['read-selection', 'completed'], ...open.map((_, position) => [`run-patterns:${position}`, 'not-run'])]);
  });

  it('says of a check their view maps no role for only that it is not mapped, whatever it came to for the saver', () => {
    const document = savedFrom(open);
    const ran = savedCheckedListDocumentSchema.parse({ ...document, items: [...document.items, { check: { checkId: 'shared-identifiers', version: { plan: PLAN }, state: 'completed', figures: [] }, refs: [] }] });
    const list = savedListOf(ran, { ...RESTRICTED, narrowed: { ...narrowed, unmapped: new Set(['shared-identifiers']) } }, false, 'saver');
    expect(list.items.at(-1)).toEqual({ checkId: 'shared-identifiers', version: { plan: PLAN }, state: 'not-run', reason: 'not-mapped', reasonClass: expect.any(String), figures: [] });
  });

  const [first = ''] = open;
  const shownOf = (labels: readonly string[], offered: readonly (string | undefined)[]) =>
    savedListOf(savedFrom(labels), { ...RESTRICTED, narrowed: { patterns: theirs(offered), unmapped: new Set(), unanchored: false } }, false, 'saver').items.map((item) => [item.checkId, item.state]);

  it('shows no saved state under a name more saved checks carry than are offered: one of them may be a hidden one', () => {
    expect(shownOf([first, first], [first])).toEqual([['read-selection', 'completed'], ['run-patterns:0', 'not-run']]);
    expect(shownOf([first, first], [first, first])).toEqual([['read-selection', 'completed'], ['run-patterns:0', 'completed'], ['run-patterns:1', 'completed']]);
  });

  it('takes no saved check for an offered pattern with no name to tell it by', () => {
    const document = savedFrom(open);
    const unlabelled = savedCheckedListDocumentSchema.parse({ ...document, items: document.items.map((item) => ({ ...item, check: { ...item.check, label: undefined } })) });
    const list = savedListOf(unlabelled, { ...RESTRICTED, narrowed: { patterns: theirs([undefined]), unmapped: new Set(), unanchored: false } }, false, 'saver');
    expect(list.items.map((item) => [item.checkId, item.state])).toEqual([['read-selection', 'completed'], ['run-patterns:0', 'not-run']]);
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
    const wide = savedListOf(stoppedAt(savedFrom([...open, hidden]), check), { ...RESTRICTED, narrowed }, false, audience);
    expect(wide).toEqual(savedListOf(stoppedAt(savedFrom(open), check), { ...RESTRICTED, narrowed }, false, audience));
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

  const byRoute = async (labels: readonly string[], restricted: boolean, past = 0, offered: readonly string[] = open) => (await showRig({ stored: { document: savedFrom(labels, past), saverName: '' }, restricted, offered }).show()).list;

  it('is answered by the route with the reader\'s own patterns, the same whether the run had the hidden one or not', async () => {
    const held = await byRoute([...open, hidden], true);
    expect(held).toEqual(await byRoute(open, true));
    expect(held.items.map((item) => item.label).filter((label) => label !== undefined)).toEqual(open);
    expect([held.runState, JSON.stringify(held).includes(hidden)]).toEqual([undefined, false]);
    expect((await byRoute(open, false)).runState).toBe('finished');
  });

  // nine of theirs, one past the plan's eight
  const many = Array.from({ length: 8 }, (_, at) => `Kind ${at}`);
  const offeredMany = [...many, 'Kind 8'];

  it('gives the number past the limit of the reader\'s own list, never the run\'s', async () => {
    const held = await byRoute([...many.slice(0, 7), hidden], true, 2, offeredMany);
    expect(held.items.at(-1)).toMatchObject({ checkId: AGENT_CHECK_PAST_LIMIT, figures: [{ count: { value: 1 } }] });
    const absent = await byRoute(many, true, 1, offeredMany);
    expect(held.items.at(-1)).toEqual({ ...absent.items.at(-1), version: held.items.at(-1)?.version });
    expect(JSON.stringify(held)).not.toContain(hidden);
  });

  it('gives no number past the limit where the reader\'s own list is within it', async () => {
    const held = await byRoute([...open, hidden], true, 3);
    expect(held.items.map((item) => item.checkId)).not.toContain(AGENT_CHECK_PAST_LIMIT);
    expect(JSON.stringify(held)).not.toContain('"value":3');
  });
});
