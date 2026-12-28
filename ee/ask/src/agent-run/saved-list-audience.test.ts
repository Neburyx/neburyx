import {
  AGENT_CHECK_LIMITS,
  AGENT_CHECK_NOT_DONE_CODES,
  AGENT_CHECK_NOT_RUN_REASONS,
  AGENT_CHECK_PAST_LIMIT,
  AGENT_CHECK_REASON_CLASS,
  ASSISTANT_STEP_CODES,
  ExtensionRefusal,
  savedCheckedListDocumentSchema,
  savedCheckedListResponseSchema,
  type AgentCheckFigure,
  type AgentCheckedListItem,
  type SavedCheckedListResponse,
  type SavedCheckedListDocument,
} from '@neburyx/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { PERSON, OTHER, RUN, SOURCE, key } from './checked-list-test-support.js';
import { savedListOf, type SavedListDisplay } from './checked-list.js';
import { CURRENT_PLAN, SEEDED_VALUE, savedDocument, showRig } from './save-route-test-support.js';
import type { SavedListAudience } from './shown-to-others.js';

const VERSION = { plan: CURRENT_PLAN };
const exact = (value: number) => ({ quality: 'exact' as const, value });
const ENTITIES = (value: number): AgentCheckFigure => ({ kind: 'read', unit: 'entities', count: exact(value) });
const CALLS = (value: number): AgentCheckFigure => ({ kind: 'work', unit: 'calls', count: exact(value) });
const FINDINGS = (value: number): AgentCheckFigure => ({ kind: 'finding', unit: 'findings', count: exact(value), withinInput: true });
const PATTERNS = (value: number): AgentCheckFigure => ({ kind: 'fixed', unit: 'patterns', count: exact(value) });
const UNREAD: AgentCheckFigure = { kind: 'source', unit: 'unread', count: { quality: 'unknown' } };

interface Check {
  readonly check: AgentCheckedListItem;
  readonly keys?: readonly string[];
}

const completed = (checkId: string, figures: readonly AgentCheckFigure[]): AgentCheckedListItem => ({ checkId, version: VERSION, state: 'completed', figures: [...figures] });
const notRun = (checkId: string, reason: AgentCheckedListItem['reason'] & string, reasonClass = AGENT_CHECK_REASON_CLASS[reason], figures: readonly AgentCheckFigure[] = []): AgentCheckedListItem => ({
  checkId,
  version: VERSION,
  state: 'not-run',
  reason,
  reasonClass,
  figures: [...figures],
});
const partial = (checkId: string, notDone: NonNullable<AgentCheckedListItem['notDone']>, figures: readonly AgentCheckFigure[] = [ENTITIES(1)]): AgentCheckedListItem => ({
  checkId,
  version: VERSION,
  state: 'partial',
  notDone: [...notDone],
  figures: [...figures],
});
const failed = (checkId: string, failure: string): AgentCheckedListItem => ({ checkId, version: VERSION, state: 'failed', failure, figures: [] });

/** A saved document of the given checks, each with its own keys, under the fixture's bindings; parsed, so every case is a document the store could hold. */
function documentOf(checks: readonly Check[], over: Partial<SavedCheckedListDocument> = {}): SavedCheckedListDocument {
  const references = [...new Set(checks.flatMap((each) => each.keys ?? []))];
  return savedCheckedListDocumentSchema.parse({
    listId: '0192f000-0000-7000-8000-0000000000d1',
    savedBy: PERSON,
    savedAt: '2026-12-07T10:00:00.000Z',
    runId: RUN,
    runShortId: RUN.slice(0, 8),
    sourceId: SOURCE,
    bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: CURRENT_PLAN, sourceIdentity: 'identity-1' },
    runState: 'finished',
    references,
    items: checks.map((each) => ({ check: each.check, refs: (each.keys ?? []).map((held) => references.indexOf(held)) })),
    ...over,
  });
}

const readable = (document: SavedCheckedListDocument, hidden: readonly string[] = []): SavedListDisplay => ({
  bindings: 'current',
  restricted: false,
  readable: new Set(document.references.filter((held) => !hidden.includes(held))),
});

/** The list as a reader is answered it: parsed by the saved list's response schema, so a list the contract would refuse fails the test. */
const shown = (document: SavedCheckedListDocument, display: SavedListDisplay, audience: SavedListAudience, planChanged = false): SavedCheckedListResponse['list'] =>
  savedCheckedListResponseSchema.parse({ savedAt: document.savedAt, runShortId: document.runShortId, list: savedListOf(document, display, planChanged, audience) }).list;

const ids = (list: SavedCheckedListResponse['list']): string[] => list.items.map((item) => item.checkId);
const codeOfThrown = (thrown: unknown): unknown => (typeof thrown === 'object' && thrown !== null && 'code' in thrown ? thrown.code : undefined);

/**
 * What another reader must never be answered: a check of which a figure was withheld for their access, a check whose state or codes the rules do not show them, a reason of a check that did not run, a figure the stored check did not hold or
 * one larger than stored, a count of a check not listed, and any value. Throws with what leaked.
 */
function expectNothingLeaksToOther(list: SavedCheckedListResponse['list'], document: SavedCheckedListDocument, mayList: readonly string[]): void {
  const stored = new Map(document.items.map((item) => [item.check.checkId, item.check]));
  const leaks: string[] = [];
  for (const item of list.items) {
    if (!mayList.includes(item.checkId)) leaks.push(`${item.checkId} is listed`);
    if (item.reason !== undefined || item.reasonClass !== undefined) leaks.push(`${item.checkId} has a reason`);
    const own = stored.get(item.checkId);
    for (const figure of item.figures) {
      const before = own?.figures.find((each) => each.kind === figure.kind && each.unit === figure.unit);
      if (before === undefined) leaks.push(`${item.checkId} has a figure it did not hold`);
      else if (figure.count.quality !== 'unknown' && (before.count.quality === 'unknown' || figure.count.value > before.count.value)) leaks.push(`${item.checkId} has a larger figure`);
    }
  }
  for (const [state, count] of Object.entries(list.counts)) if (count !== list.items.filter((item) => item.state === state).length) leaks.push(`the ${state} count is not the listed checks'`);
  if (JSON.stringify(list).includes(SEEDED_VALUE)) leaks.push('a value');
  if (leaks.length > 0) throw new Error(`leaked to another reader: ${leaks.join('; ')}`);
}

describe("a saved list's figures, recomputed for each reader", () => {
  it.each([
    ['the same grants counter and no sensitive-properties grant', 'investigator.g3.s0.m0', false],
    ['the saver\'s own version', 'investigator.g3.s1.m0', true],
  ])('takes the list as made under another version unless the reader\'s version is the one it was saved under: %s', async (_name, readers, current) => {
    const saved = await savedDocument();
    const document = { ...saved, bindings: { ...saved.bindings, policyVersion: 'investigator.g3.s1.m0' } };
    const { list } = await showRig({ stored: { document, saverName: 'One' }, policyVersion: readers, readers: [PERSON, OTHER] }).show(OTHER);
    expect(list.items.some((item) => item.figures.some((figure) => figure.kind !== 'fixed'))).toBe(current);
  });

  it('is NOT_FOUND to a reader the policy masks when it was saved without the mask, with no read, and shown when it was saved with it', async () => {
    const document = await savedDocument();
    const unmasked = showRig({ stored: { document, saverName: 'One' }, policyMasks: true });
    expect(await unmasked.thrown()).toMatchObject({ code: 'NOT_FOUND' });
    expect(unmasked.reads.calls).toBe(0);
    const masked = showRig({ stored: { document: { ...document, bindings: { ...document.bindings, mask: true } }, saverName: 'One' }, policyMasks: true });
    expect((await masked.show()).list.items.length).toBeGreaterThan(0);
  });

  it('answers the one stable error and no list when a chunk of the gate fails again after its one retry, and the list when the retry answers', async () => {
    const document = await savedDocument();
    const twice = showRig({ stored: { document, saverName: 'One' }, failure: new Error('socket closed'), failures: 2 });
    const refusal = (await twice.thrown()) as ExtensionRefusal;
    expect([refusal.code, refusal.reason]).toEqual(['SOURCE_UNAVAILABLE', 'unreachable']);
    expect(twice.reads.calls).toBe(2);
    const once = showRig({ stored: { document, saverName: 'One' }, failure: new Error('socket closed'), failures: 1 });
    expect((await once.show()).list.items).toEqual(document.items.map((item) => item.check));
  });

  it.each([
    ['the audit could not be written', 'AUDIT_UNAVAILABLE', 'AUDIT_UNAVAILABLE'],
    ["the reader's rate is spent", 'RATE_LIMITED', 'RATE_LIMITED'],
    ['the request was refused', 'INVALID_REQUEST', 'INVALID_REQUEST'],
  ])('answers the host as it refused when %s, with no second read and no part of the list', async (_, code, answered) => {
    const document = await savedDocument();
    const refused = Object.assign(new Error('refused by the host'), { code });
    const rig = showRig({ stored: { document, saverName: 'One' }, failure: refused });
    expect(codeOfThrown(await rig.thrown())).toBe(answered);
    expect(rig.reads.calls).toBe(1);
  });

  it('answers the one NOT_FOUND when the reader lost the investigation mid-read, and shows the list stale when its source changed mid-read, each with no second read', async () => {
    const document = await savedDocument();
    const lost = showRig({ stored: { document, saverName: 'One' }, failure: Object.assign(new Error('gone'), { code: 'NOT_FOUND' }) });
    const thrown = (await lost.thrown()) as ExtensionRefusal;
    expect([thrown instanceof ExtensionRefusal, thrown.code, lost.reads.calls]).toEqual([true, 'NOT_FOUND', 1]);
    const changed = showRig({ stored: { document, saverName: 'One' }, failure: Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'source-changed' } }) });
    const list = (await changed.show()).list;
    expect([changed.reads.calls, list.items.every((item) => item.figures.every((figure) => figure.kind === 'fixed'))]).toEqual([1, true]);
  });

  it('reads the source again once when it could not be reached, and answers its refusal as it is when it still cannot', async () => {
    const document = await savedDocument();
    const down = Object.assign(new Error('down'), { code: 'SOURCE_UNAVAILABLE', details: { reason: 'circuit-open' } });
    const rig = showRig({ stored: { document, saverName: 'One' }, failure: down });
    expect([await rig.thrown(), rig.reads.calls]).toEqual([down, 2]);
  });

  it('masks a reader who is not the saver and asks for no masking, and gives the saver the mask they saved under', async () => {
    const document = await savedDocument();
    expect(document.bindings.mask).toBe(false);
    const rig = showRig({ stored: { document, saverName: 'One' }, readers: [PERSON, OTHER] });
    await rig.show(OTHER);
    const asOther = [...rig.reads.masks];
    rig.reads.masks.length = 0;
    await rig.show(PERSON);
    expect([asOther.every((mask) => mask), rig.reads.masks.every((mask) => !mask), asOther.length > 0]).toEqual([true, true, true]);
  });

  it('refuses the display when the gate cannot write its audit record, with no retry and no part of the list', async () => {
    const document = await savedDocument();
    const audit = new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    const rig = showRig({ stored: { document, saverName: 'One' }, failure: audit });
    expect(await rig.thrown()).toBe(audit);
    expect(rig.reads.calls).toBe(1);
  });

  it('withholds the source, finding and work figures of a check any of whose references is withheld, and keeps its fixed figures and its read figure recounted', () => {
    const document = documentOf([
      { check: completed('run-patterns:0', [ENTITIES(3), CALLS(2), FINDINGS(1)]), keys: [key('a'), key('b'), key('c')] },
      { check: partial('widen', ['deadline'], [ENTITIES(2), UNREAD]), keys: [key('d'), key('e')] },
    ]);
    const list = shown(document, readable(document, [key('b'), key('e')]), 'saver');
    expect(list.items.map((item) => item.figures)).toEqual([[ENTITIES(2)], [ENTITIES(1)]]);
  });

  it('drops, for another reader, a check of which a figure is withheld for their access, and counts only the listed checks', () => {
    const document = documentOf([
      { check: completed('read-selection', [ENTITIES(2)]), keys: [key('a'), key('b')] },
      { check: completed('run-patterns:0', [ENTITIES(1), FINDINGS(1)]), keys: [key('c')] },
      { check: partial('widen', ['deadline'], [ENTITIES(1), UNREAD]), keys: [key('d')] },
      { check: completed('find-cycles', [ENTITIES(1)]), keys: [key('e')] },
    ]);
    const list = shown(document, readable(document, [key('b'), key('c'), key('d'), key('e')]), 'other');
    expect(ids(list)).toEqual(['read-selection']);
    expect(list.items[0]?.figures).toEqual([ENTITIES(1)]);
    expect(list.counts).toEqual({ completed: 1 });
    expectNothingLeaksToOther(list, document, ['read-selection']);
  });

  it('keeps the dates a saved flow summary read for the saver and for another reader, as the run\'s own fact, and under a plan that changed', () => {
    const flow: AgentCheckedListItem = { ...completed('flow-summary', [FINDINGS(0)]), flowWindow: 'all-dates' };
    const document = documentOf([{ check: completed('read-selection', [ENTITIES(1)]), keys: [key('a')] }, { check: flow, keys: [key('f')] }]);
    for (const audience of ['saver', 'other'] as const) {
      const list = shown(document, readable(document), audience);
      expect(list.items.map((item) => [item.checkId, item.flowWindow])).toEqual([['read-selection', undefined], ['flow-summary', 'all-dates']]);
    }
    expect(shown(document, readable(document), 'other', true).items[1]?.flowWindow).toBe('all-dates');
    expectNothingLeaksToOther(shown(document, readable(document), 'other'), document, ['read-selection', 'flow-summary']);
  });

  it('keeps, for the saver, every check with a withheld figure absent', () => {
    const document = documentOf([
      { check: completed('run-patterns:0', [ENTITIES(1), FINDINGS(1)]), keys: [key('c')] },
      { check: completed('find-cycles', [ENTITIES(1)]), keys: [key('e')] },
    ]);
    const list = shown(document, readable(document, [key('c'), key('e')]), 'saver');
    expect(list.items.map((item) => [item.checkId, item.figures])).toEqual([
      ['run-patterns:0', []],
      ['find-cycles', []],
    ]);
    expect(list.counts).toEqual({ completed: 2 });
  });

  it('recounts a read figure as the references still readable, never with a stronger label, and shows a fixed figure as stored', () => {
    const document = documentOf([
      { check: completed('read-selection', [ENTITIES(3)]), keys: [key('a'), key('b'), key('c')] },
      { check: notRun(AGENT_CHECK_PAST_LIMIT, 'over-limit', 'plan', [PATTERNS(4)]) },
    ]);
    for (const audience of ['saver', 'other'] as const) {
      const list = shown(document, readable(document, [key('a')]), audience);
      expect(list.items[0]?.figures).toEqual([ENTITIES(2)]);
      expect(list.items[1]?.figures).toEqual([PATTERNS(4)]);
    }
  });

  it("answers another reader who may read every reference the saver's list, for checks whose states the rules show them", () => {
    const document = documentOf([
      { check: completed('read-selection', [ENTITIES(2)]), keys: [key('a'), key('b')] },
      { check: completed('run-patterns:0', [ENTITIES(1), CALLS(1), FINDINGS(1)]), keys: [key('c')] },
    ]);
    expect(shown(document, readable(document), 'other')).toEqual(shown(document, readable(document), 'saver'));
  });

  it('answers the same fields and header shape whether one, ten or no checks are dropped, with no count of what was dropped and no total of the plan', () => {
    const checks = Array.from({ length: 12 }, (_, at): Check => ({ check: completed(`run-patterns:${at}`, [ENTITIES(1), FINDINGS(1)]), keys: [key(`k${at}`)] }));
    const document = documentOf(checks);
    const lists = [[], [key('k0')], checks.slice(0, 10).map((_, at) => key(`k${at}`))].map((hidden) => shown(document, readable(document, hidden), 'other'));
    expect(lists.map((list) => list.items.length)).toEqual([12, 11, 2]);
    for (const list of lists) {
      expect(Object.keys(list).sort()).toEqual(Object.keys(lists[0] ?? {}).sort());
      expect(list.counts).toEqual({ completed: list.items.length });
      expect(JSON.stringify(list)).not.toMatch(/"of":|dropped|withheld|hidden/);
      if (list.items.length < checks.length) expect(JSON.stringify(list)).not.toMatch(new RegExp(`\\b${checks.length}\\b`));
    }
  });

  it('withholds every non-fixed figure for every reader alike under a stale binding, and drops no check for it', () => {
    const document = documentOf([{ check: completed('run-patterns:0', [ENTITIES(1), FINDINGS(1)]), keys: [key('c')] }, { check: notRun(AGENT_CHECK_PAST_LIMIT, 'over-limit', 'plan', [PATTERNS(4)]) }]);
    for (const audience of ['saver', 'other'] as const) {
      const list = shown(document, { bindings: 'stale' }, audience);
      expect(list.items.map((item) => [item.checkId, item.figures])).toEqual([
        ['run-patterns:0', []],
        [AGENT_CHECK_PAST_LIMIT, [PATTERNS(4)]],
      ]);
    }
  });

  it('reads each distinct reference once, writes nothing back to the document and keeps no copy between displays', async () => {
    const document = await savedDocument();
    const before = structuredClone(document);
    const rig = showRig({ stored: { document, saverName: 'One' }, hidden: new Set([key('step-2')]) });
    await rig.show();
    await rig.show();
    expect(document).toEqual(before);
    expect(rig.reads.keys).toBe(document.references.length * 2);
  });

  it('is the saved-list display function with one more parameter, the audience', () => {
    expectTypeOf(savedListOf).parameter(3).toEqualTypeOf<SavedListAudience>();
    expectTypeOf<SavedListAudience>().toEqualTypeOf<'saver' | 'other'>();
    expect(savedListOf.length).toBe(4);
  });

  it('the leak check fails on a list that leaks to another reader: a withheld check, a reason, a larger figure, a count or a value', () => {
    const document = documentOf([{ check: completed('run-patterns:0', [ENTITIES(1), FINDINGS(1)]), keys: [key('c')] }, { check: notRun('widen', 'not-mapped') }]);
    const saver = shown(document, readable(document, [key('c')]), 'saver');
    expect(() => expectNothingLeaksToOther(saver, document, ['widen'])).toThrow(/run-patterns:0 is listed.*widen has a reason/);
    const other = shown(document, readable(document), 'other');
    const larger = { ...other, items: other.items.map((item) => ({ ...item, figures: item.figures.map((figure) => (figure.kind === 'read' ? ENTITIES(5) : figure)) })) };
    expect(() => expectNothingLeaksToOther(larger, document, ['run-patterns:0', 'widen'])).toThrow(/larger figure/);
    expect(() => expectNothingLeaksToOther({ ...other, counts: { ...other.counts, failed: 1 } }, document, ['run-patterns:0', 'widen'])).toThrow(/failed count/);
    expect(() =>
      expectNothingLeaksToOther({ ...other, items: [...other.items, { ...completed('find-cycles', []), label: SEEDED_VALUE }] }, document, ['run-patterns:0', 'widen', 'find-cycles']),
    ).toThrow(/a value/);
  });
});

describe('the states, reasons and header facts another reader may see', () => {
  const SHOWN_NOT_RUN = ['not-mapped', 'not-offered', 'no-anchor-parameter', 'invalid-definition', 'not-recorded', 'stopped', 'not-reached'];
  const SHOWN_NOT_DONE = ['deadline', 'stopped', 'call-stopped'];
  const SHOWN_FAILURES = [
    'cancelled',
    'deadline',
    'fan-cancelled',
    'fan-deadline',
    'rapid-movement-cancelled',
    'rapid-movement-deadline',
    'unknown-algorithm',
    'invalid-settings',
    'invalid-projection',
    'invalid-limits',
    'limit-above-ceiling',
    'unexpected-error',
    'output-mismatch',
    'invalid-result',
    'unknown',
  ];

  it.each(AGENT_CHECK_NOT_RUN_REASONS.map((reason) => [reason, SHOWN_NOT_RUN.includes(reason)] as const))(
    'a check not run for %s is listed for another reader: %s, and never with its reason',
    (reason, listed) => {
      const document = documentOf([{ check: notRun('widen', reason) }]);
      const list = shown(document, readable(document), 'other');
      expect(list.items).toEqual(listed ? [{ checkId: 'widen', version: VERSION, state: 'not-run', figures: [] }] : []);
      expectNothingLeaksToOther(list, document, listed ? ['widen'] : []);
      expect(shown(document, readable(document), 'saver').items).toEqual([notRun('widen', reason)]);
    },
  );

  it("lists the patterns past the plan's limit for another reader as plain not run with their fixed count, and drops a limit of the run", () => {
    const document = documentOf([{ check: notRun(AGENT_CHECK_PAST_LIMIT, 'over-limit', 'plan', [PATTERNS(4)]) }, { check: notRun('run-patterns:1', 'over-limit', 'execution') }]);
    expect(shown(document, readable(document), 'other').items).toEqual([{ checkId: AGENT_CHECK_PAST_LIMIT, version: VERSION, state: 'not-run', figures: [PATTERNS(4)] }]);
  });

  it.each(AGENT_CHECK_NOT_DONE_CODES.map((code) => [code, SHOWN_NOT_DONE.includes(code)] as const))('a partial check that did not do %s is listed for another reader: %s', (code, listed) => {
    const document = documentOf([{ check: partial('find-cycles', [code]), keys: [key('a')] }]);
    expect(ids(shown(document, readable(document), 'other'))).toEqual(listed ? ['find-cycles'] : []);
    expect(ids(shown(document, readable(document), 'saver'))).toEqual(['find-cycles']);
  });

  it.each([
    [['deadline', 'stopped'], true],
    [['deadline', 'call-stopped'], true],
    [['deadline', 'call-refused'], false],
    [['stopped', 'skipped-masked'], false],
    [['deadline', 'page-limit'], false],
    [['call-stopped', 'declined'], false],
  ] as const)('a partial check with %j is listed for another reader only when every code is one they may see: %s', (codes, listed) => {
    const document = documentOf([{ check: partial('find-cycles', [...codes]), keys: [key('a')] }]);
    expect(ids(shown(document, readable(document), 'other'))).toEqual(listed ? ['find-cycles'] : []);
  });

  it('lists a failed check for another reader only for a code of time, of the settings or of the tool, and for no code it does not know', () => {
    const listed = ASSISTANT_STEP_CODES.filter((code) => ids(shown(documentOf([{ check: failed('find-cycles', code) }]), { bindings: 'stale' }, 'other')).length === 1);
    expect(listed.sort()).toEqual([...SHOWN_FAILURES].sort());
    for (const code of ASSISTANT_STEP_CODES) expect(ids(shown(documentOf([{ check: failed('find-cycles', code) }]), { bindings: 'stale' }, 'saver'))).toEqual(['find-cycles']);
  });

  it('closes a code it does not know: a check carrying one is not listed for another reader', () => {
    const document = documentOf([{ check: completed('find-cycles', []) }]);
    const later = { ...document, items: [{ check: { ...partial('find-cycles', ['deadline']), notDone: ['deadline', 'a-later-code'] }, refs: [] }] } as unknown as SavedCheckedListDocument;
    expect(savedListOf(later, { bindings: 'stale' }, false, 'other').items).toEqual([]);
  });

  it.each(AGENT_CHECK_LIMITS.map((limit) => [limit, limit === 'time' || limit === 'steps'] as const))(
    'a partial result that stopped at the %s limit names it to another reader: %s; the saver always',
    (limit, named) => {
      const document = documentOf([{ check: completed('find-cycles', []) }], { runState: 'limit-reached', resultKind: 'partial', limit });
      const other = shown(document, readable(document), 'other');
      expect([other.resultKind, other.limit]).toEqual(['partial', named ? limit : undefined]);
      const saver = shown(document, readable(document), 'saver');
      expect([saver.resultKind, saver.limit]).toEqual(['partial', limit]);
    },
  );

  it('answers another reader codes and labelled figures, and no value, title, reason or prose', async () => {
    const document = await savedDocument();
    const rig = showRig({ stored: { document: { ...document, savedBy: OTHER }, saverName: 'One' } });
    const answer = await rig.show();
    const text = JSON.stringify(answer);
    expect(text).not.toContain(SEEDED_VALUE);
    expect(text).not.toContain('"reason"');
    expect(answer.list.items.length).toBeGreaterThan(0);
  });
});

describe('another reader with no grant on the source', () => {
  it('is NOT_FOUND with one denied event, told nothing of the list or of its saver', async () => {
    const lost = showRig({ stored: { document: await savedDocument(), saverName: 'One' }, readers: [PERSON, OTHER], granted: false });
    await expect(lost.show(OTHER)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(lost.queued.map((event) => [event.actorId, event.action, event.result, event.resourceRef])).toEqual([[OTHER, 'checked-list.read', 'denied', undefined]]);
    expect([lost.reads.calls, lost.checks.length, lost.delivered.length]).toEqual([0, 0, 0]);
  });
});
