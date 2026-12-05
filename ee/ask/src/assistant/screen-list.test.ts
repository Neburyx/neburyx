import { createHostDispatch, type HostCeilings, type CeilingLimits } from '@neburyx/ee-assistant-agent';
import { parseAuditDetail, type AuditEvent, type ElementRefs, type ExtensionRequest, type GraphNode, type ScreeningRoles, type SummaryReading, type WatchlistInfo, type WatchlistMatch, type WatchlistsCapability } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { checkToolPolicy, policyToolOf } from './tool-policy.js';
import { SCREEN_LIST_SENTENCE, SCREEN_LIST_TOOL, screenListTool, type ScreenListOptions, type ScreeningRun } from './screen-list.js';

const SOURCE = 'src-1';
const INVESTIGATION = 'inv-1';
const key = (type: string, id: string): string => JSON.stringify(['node', SOURCE, type, id]);
const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (args: Record<string, unknown>) => ({ callId: 'model-call-1', name: SCREEN_LIST_TOOL, args });

const LISTED_NAME = 'Quillon Marrow';
const LISTED_ID = 'ZZ-7781234';
const ENTRY_VALUES = [LISTED_NAME, LISTED_ID, 'Brevik Tallow'];

const info = (listId: string, kinds: readonly string[]): WatchlistInfo => ({ listId, version: 'v3', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' }, loadedAt: '2026-12-01T00:00:00.000Z', identifierKinds: kinds });

interface FakeEntry {
  readonly entryId: string;
  readonly values: readonly string[];
}
const ONE_ENTRY: readonly FakeEntry[] = [{ entryId: 'e1', values: ENTRY_VALUES }];

/** A stand-in for the application's capability: exact, case-insensitive matches on the invented entries, one comparison per entry for each term; a term with no letter or digit is refused as the library refuses it; the limit and the budget are enforced as the library enforces them. */
function capability(over: { readonly lists?: readonly WatchlistInfo[]; readonly entries?: readonly FakeEntry[] } = {}): WatchlistsCapability & { readonly seen: string[]; readonly calls: { limit?: number; maxComparisons?: number }[] } {
  const seen: string[] = [];
  const calls: { limit?: number; maxComparisons?: number }[] = [];
  const lists = over.lists ?? [info('list-one', ['serialtag'])];
  const entries = over.entries ?? ONE_ENTRY;
  return {
    seen,
    calls,
    lists: () => lists,
    screen: (request) => {
      const terms = [...(request.names ?? []), ...(request.identifiers ?? []).map((identifier) => identifier.value)];
      if (terms.some((term) => !/[a-z0-9]/i.test(term))) return { ok: false, code: 'empty-term' };
      calls.push({ ...(request.limit === undefined ? {} : { limit: request.limit }), ...(request.maxComparisons === undefined ? {} : { maxComparisons: request.maxComparisons }) });
      const budget = request.maxComparisons ?? 1_000_000;
      const needed = terms.length * entries.length;
      if (needed > budget) return { ok: true, value: { matches: [], matched: { quality: 'lowerBound', value: 0, scope: 'input' }, scanned: budget, complete: false, stoppedIn: 'list-one' } };
      seen.push(...terms);
      const matches: WatchlistMatch[] = terms.flatMap((term, index) =>
        entries.flatMap((entry) =>
          entry.values.some((value) => value.toLowerCase() === term.toLowerCase())
            ? [{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, entryId: entry.entryId, term: request.names === undefined ? { kind: 'identifier' as const, index, identifierKind: 'serialtag' } : { kind: 'name' as const, index }, matcher: { id: 'exact', version: '1.0.0' }, score: 1, reasons: [{ code: 'exact' }], explanation: 'same value after normalization' }]
            : [],
        ),
      );
      return { ok: true, value: { matches: matches.slice(0, request.limit ?? 20), matched: { quality: 'exact', value: matches.length, scope: 'input' }, scanned: needed, complete: true } };
    },
  };
}

const prop = (keyName: string, value: string | undefined, masked = false) => ({ key: keyName, dataClass: 'text' as const, masked, ...(masked ? { maskedBy: 'request' as const } : value === undefined ? {} : { value }) });
const nodeOf = (type: string, id: string, properties: ReturnType<typeof prop>[]): GraphNode => ({ ref: { sourceId: SOURCE, entityType: type, stableId: id }, display: { title: id, type }, properties, qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const reading = (nodes: GraphNode[]): SummaryReading => ({ nodes, edges: [], unresolved: 0, uncounted: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'input' } });

const LIMITS: CeilingLimits = { steps: { setting: 'S', max: 12 }, pages: { setting: 'P', max: 20 }, references: { setting: 'R', max: 100 }, concurrentReads: { setting: 'C', max: 2 }, hops: { setting: 'H', max: 4 }, rows: { setting: 'W' } };
const CEILINGS: HostCeilings = { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 };

interface Setup {
  readonly nodes: readonly GraphNode[];
  readonly roles?: ReadonlyMap<string, ScreeningRoles>;
  readonly watchlists?: WatchlistsCapability;
  readonly mask?: boolean;
  readonly comparisons?: number;
  readonly matchCap?: number;
  readonly signal?: AbortSignal;
  /** Whether the durable writer stores the events or refuses them. */
  readonly writer?: 'ok' | 'rejects';
  readonly ceilings?: HostCeilings;
  readonly tokens?: ReturnType<NonNullable<ScreenListOptions['tokens']>>;
}

const ROLES_A = new Map<string, ScreeningRoles>([['alpha', { names: ['nm'], identifiers: [{ property: 'tg', kind: 'serialtag' }] }]]);
const ROLES_B = new Map<string, ScreeningRoles>([['beta', { names: ['moniker', 'alias'], identifiers: [{ property: 'code', kind: 'serialtag' }] }]]);

function rig(setup: Setup) {
  const events: AuditEvent[] = [];
  const reads: ElementRefs[] = [];
  const recorded: ScreeningRun[] = [];
  const settled: [string, boolean][] = [];
  const request = {
    principalId: 'p-1',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    signal: new AbortController().signal,
    audit: { record: async () => undefined },
    investigationReadable: async () => undefined,
    askSourceReadable: async () => undefined,
    readElements: async (_scope: unknown, refs: ElementRefs) => {
      reads.push(refs);
      const wanted = new Set(refs.entities.map((entity) => entity.stableId));
      return reading(setup.nodes.filter((node) => wanted.has(node.ref.stableId)));
    },
  } as unknown as ExtensionRequest;
  const watchlists = setup.watchlists ?? capability();
  const dispatch = createHostDispatch({
    request,
    scope: { sourceId: SOURCE, investigationId: INVESTIGATION, mask: setup.mask ?? false },
    durable: () => ({ record: async (event) => (setup.writer === 'rejects' ? Promise.reject(new Error('down')) : void events.push(event)) }),
    ceilings: setup.ceilings ?? CEILINGS,
    limits: LIMITS,
    newId: () => 'id-1',
  });
  dispatch.addTool(screenListTool({ watchlists, roles: setup.roles ?? ROLES_A, record: (run) => (recorded.push(run), `scr-${recorded.length}`), settle: (id, ok) => void settled.push([id, ok]), signal: setup.signal ?? request.signal, comparisons: setup.comparisons ?? 1_000_000, matchCap: setup.matchCap ?? 10, ...(setup.tokens === undefined ? {} : { tokens: () => setup.tokens as NonNullable<Setup['tokens']> }) }));
  return { dispatch, events, reads, recorded, settled, watchlists };
}

const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
const alpha = (id: string, properties: ReturnType<typeof prop>[]) => nodeOf('alpha', id, properties);

describe('the arguments of the tool are element references only', () => {
  it.each(['actor', 'investigationId', 'sourceId', 'mask', 'query', 'listIds', 'names', 'value'])('refuses a call that names %s before any read', async (field) => {
    const { dispatch, reads, recorded, events } = rig({ nodes: [] });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1')], [field]: 'x' }), control());
    expect(JSON.parse(text)).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(reads).toHaveLength(0);
    expect(recorded).toHaveLength(0);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'invalid-arguments' });
  });

  it('is of the screening kind and uses no starter factory', async () => {
    const tool = screenListTool({ watchlists: capability(), roles: ROLES_A, record: () => 'x', settle: () => undefined, signal: new AbortController().signal, comparisons: 1_000_000, matchCap: 10 });
    expect(tool.kind).toBe('screening');
    expect(tool.lists).toEqual([{ listId: 'list-one', sha256: 'c'.repeat(64) }]);
    expect(checkToolPolicy(policyToolOf(SCREEN_LIST_TOOL, tool), { operations: [], ceilings: CEILINGS })).toMatchObject({ ok: true, kind: 'screening', failures: [] });
  });
});

describe('what an element offers to compare', () => {
  it('compares only the mapped properties, each term alone, and finds the match without keeping a value', async () => {
    const element = alpha('a1', [prop('nm', LISTED_NAME), prop('tg', LISTED_ID), prop('unmapped', 'Brevik Tallow')]);
    const { dispatch, recorded, watchlists } = rig({ nodes: [element] });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(JSON.parse(text)).toMatchObject({ status: 'ok', output: { message: SCREEN_LIST_SENTENCE, screeningId: 'scr-1' } });
    expect((watchlists as ReturnType<typeof capability>).seen).toEqual([LISTED_NAME, LISTED_ID]);
    const [run] = recorded;
    expect(run?.elements).toHaveLength(1);
    expect(run?.elements[0]).toMatchObject({ key: key('alpha', 'a1'), state: 'screened', notCompared: [] });
    expect(run?.elements[0]?.matches.map((match) => match.term)).toEqual([{ kind: 'name', property: 'nm' }, { kind: 'identifier', property: 'tg', identifierKind: 'serialtag' }]);
    expect(JSON.stringify(run)).not.toContain(LISTED_NAME);
    expect(JSON.stringify(run)).not.toContain(LISTED_ID);
    expect(JSON.parse(text).output).not.toHaveProperty('matches');
  });

  it('says no match only for an element that was screened, and says so with no matches', async () => {
    const { dispatch, recorded } = rig({ nodes: [alpha('a1', [prop('nm', 'Nobody Atall'), prop('tg', 'QQ-1')])] });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(recorded[0]?.elements[0]).toMatchObject({ state: 'screened', matches: [] });
  });

  it('reads through the gate with the request, once for the elements, and from no other path', async () => {
    const { dispatch, reads } = rig({ nodes: [alpha('a1', [prop('nm', 'x y')])] });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(reads).toHaveLength(1);
    expect(reads[0]?.entities).toEqual([{ sourceId: SOURCE, entityType: 'alpha', stableId: 'a1' }]);
  });
});

describe('what cannot be screened is skipped with its reason and is never no match', () => {
  it('skips an element that did not resolve as unavailable, one reason for gone, denied or unreadable', async () => {
    const { dispatch, recorded, watchlists } = rig({ nodes: [alpha('a1', [prop('nm', LISTED_NAME)])] });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'gone')] }), control());
    expect(JSON.parse(text).status).toBe('ok');
    expect(text).not.toContain('Not resolved');
    expect(recorded[0]?.elements.map((element) => [element.key, element.state, element.skipReason])).toEqual([
      [key('alpha', 'a1'), 'screened', undefined],
      [key('alpha', 'gone'), 'skipped', 'unavailable'],
    ]);
    expect((watchlists as ReturnType<typeof capability>).seen).toEqual([LISTED_NAME]);
  });

  it('skips an element whose entity type has no screening roles, and one whose screening values are masked', async () => {
    const other = nodeOf('gamma', 'g1', [prop('nm', LISTED_NAME)]);
    const masked = alpha('a2', [prop('nm', undefined, true), prop('tg', undefined, true)]);
    const { dispatch, recorded, watchlists } = rig({ nodes: [other, masked], mask: true });
    await dispatch.dispatch(call({ elements: [key('gamma', 'g1'), key('alpha', 'a2')] }), control());
    expect(recorded[0]?.elements.map((element) => [element.state, element.skipReason])).toEqual([['skipped', 'no-roles'], ['skipped', 'masked']]);
    expect((watchlists as ReturnType<typeof capability>).seen).toEqual([]);
  });

  it('skips an element with nothing to compare (empty, no letter or digit) and one with only identifiers of a kind no list carries', async () => {
    const empty = alpha('a1', [prop('nm', '   '), prop('tg', '--')]);
    const kindless = alpha('a2', [prop('nm', undefined), prop('tg', 'QQ-9')]);
    const { dispatch, recorded } = rig({ nodes: [empty, kindless], watchlists: capability({ lists: [info('list-one', ['othertag'])] }) });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    expect(recorded[0]?.elements.map((element) => [element.state, element.skipReason])).toEqual([['skipped', 'nothing-to-compare'], ['skipped', 'no-list-for-kind']]);
  });

  it('screens in part when some terms were masked, too long or past the first ten, and lists what was not compared', async () => {
    const roles = new Map<string, ScreeningRoles>([['alpha', { names: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10', 'n11', 'n12'], identifiers: [{ property: 'tg', kind: 'serialtag' }, { property: 'tgb', kind: 'othertag' }] }]]);
    const names = Array.from({ length: 12 }, (_value, index) => prop(`n${index + 1}`, `Name Number ${index + 1}`));
    const element = alpha('a1', [...names, prop('tg', 'x'.repeat(257)), prop('tgb', 'AB-1')]);
    const { dispatch, recorded } = rig({ nodes: [element], roles });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const [screened] = recorded[0]?.elements ?? [];
    expect(screened?.state).toBe('partly-screened');
    expect(screened?.notCompared).toEqual(expect.arrayContaining([{ reason: 'past-the-first-ten', count: 2 }, { reason: 'empty-or-too-long', count: 1 }, { reason: 'no-list-for-kind', count: 1 }]));
  });

  it('is partly screened, never plain no match, when one property is masked and another is compared', async () => {
    const element = alpha('a1', [prop('nm', 'Nobody Atall'), prop('tg', undefined, true)]);
    const { dispatch, recorded } = rig({ nodes: [element] });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(recorded[0]?.elements[0]).toMatchObject({ state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }], matches: [] });
  });

  it('refuses when no list is approved, and keeps nothing', async () => {
    const { dispatch, recorded } = rig({ nodes: [alpha('a1', [prop('nm', LISTED_NAME)])], watchlists: capability({ lists: [] }) });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(JSON.parse(text)).toEqual({ status: 'refused', code: 'no-list-loaded' });
    expect(recorded).toHaveLength(0);
  });
});

describe('the mask of the request', () => {
  it('skips every element whose screening values the gate masked, whatever the lists hold', async () => {
    const masked = alpha('a1', [prop('nm', undefined, true), prop('tg', undefined, true)]);
    const open = alpha('a2', [prop('nm', LISTED_NAME), prop('tg', LISTED_ID)]);
    const withMask = rig({ nodes: [masked, open], mask: true });
    await withMask.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(withMask.recorded[0]?.elements[0]).toMatchObject({ state: 'skipped', skipReason: 'masked' });
    expect((withMask.watchlists as ReturnType<typeof capability>).seen).toEqual([]);
  });
});

describe('the model hears only that screening ran', () => {
  it('returns the fixed sentence and an opaque ID, with no list, count or value, and stores the result apart', async () => {
    const element = alpha('a1', [prop('nm', LISTED_NAME)]);
    const { dispatch, recorded } = rig({ nodes: [element, alpha('a2', [prop('nm', undefined, true)])], mask: false });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    for (const hidden of [LISTED_NAME, 'list-one', 'v3', 'sha', 'matches', 'skipped', 'count', 'entryId']) expect(text.toLowerCase()).not.toContain(hidden.toLowerCase());
    expect(JSON.parse(text)).toEqual({ status: 'ok', output: { message: SCREEN_LIST_SENTENCE, screeningId: 'scr-1' }, citations: [] });
    expect(recorded).toHaveLength(1);
  });
});

describe('the same suite on a second data model', () => {
  it('screens another entity type with other property names and the same results', async () => {
    const element = nodeOf('beta', 'b1', [prop('moniker', undefined), prop('alias', 'Quillon  Marrow'), prop('code', LISTED_ID)]);
    const { dispatch, recorded } = rig({ nodes: [element], roles: ROLES_B });
    await dispatch.dispatch(call({ elements: [key('beta', 'b1')] }), control());
    expect(recorded[0]?.elements[0]).toMatchObject({ entityType: 'beta', state: 'screened' });
    expect(recorded[0]?.elements[0]?.matches.map((match) => match.term)).toEqual([{ kind: 'identifier', property: 'code', identifierKind: 'serialtag' }]);
  });
});

const MANY: readonly FakeEntry[] = [
  { entryId: 'e1', values: [LISTED_NAME] },
  { entryId: 'e2', values: [LISTED_NAME] },
  { entryId: 'e3', values: [LISTED_NAME] },
];
const elementNamed = (id: string, value: string) => alpha(id, [prop('nm', value)]);

describe('the bounds of one screening', () => {
  it('gives each call the matches cap as its limit and what is left of the comparisons budget, and nothing the model chose', async () => {
    const rigged = rig({ nodes: [elementNamed('a1', LISTED_NAME), elementNamed('a2', 'Other Person')], comparisons: 10, matchCap: 4 });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    expect((rigged.watchlists as ReturnType<typeof capability>).calls).toEqual([{ limit: 4, maxComparisons: 10 }, { limit: 4, maxComparisons: 9 }]);
  });

  it('reports the elements a spent budget did not reach as not reached, never as no match, and the step as not completed', async () => {
    const nodes = [elementNamed('a1', LISTED_NAME), elementNamed('a2', 'Other Person'), elementNamed('a3', 'Third Person')];
    const rigged = rig({ nodes, comparisons: 2 });
    const text = await rigged.dispatch.dispatch(call({ elements: nodes.map((node) => key('alpha', node.ref.stableId)) }), control());
    expect(JSON.parse(text.split('\n')[0] ?? '')).toMatchObject({ status: 'partial', omitted: [{ code: 'not-completed' }] });
    const [run] = rigged.recorded;
    expect(run?.elements.map((element) => element.state)).toEqual(['screened', 'screened', 'not-reached']);
    expect(run?.elements[2]).toMatchObject({ matches: [], matchedCount: 0 });
    expect(run?.coverage).toMatchObject({ complete: false, notReached: { quality: 'exact', value: 1 }, comparisons: { spent: 2, budget: 2 }, screened: { quality: 'exact', value: 2 } });
  });

  it('carries the lower-bound label and the list where a call was stopped, and screens that element in part at most', async () => {
    const rigged = rig({ nodes: [elementNamed('a1', LISTED_NAME), elementNamed('a2', 'Other Person')], watchlists: capability({ entries: MANY.slice(0, 2) }), comparisons: 3 });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    const [run] = rigged.recorded;
    expect(run?.elements.map((element) => element.state)).toEqual(['screened', 'not-reached']);
    expect(run?.coverage).toMatchObject({ complete: false, stoppedIn: 'list-one', matches: { quality: 'lowerBound' } });
  });

  it('keeps matches up to the cap in the order the elements were screened, and an element whose matches were dropped is still a possible match with how many were not shown', async () => {
    const rigged = rig({ nodes: [elementNamed('a1', LISTED_NAME), elementNamed('a2', LISTED_NAME), elementNamed('a3', 'Other Person')], watchlists: capability({ entries: MANY }), matchCap: 4 });
    await rigged.dispatch.dispatch(call({ elements: ['a1', 'a2', 'a3'].map((id) => key('alpha', id)) }), control());
    const [run] = rigged.recorded;
    expect(run?.elements.map((element) => [element.key.slice(-4, -2), element.matches.length, element.matchedCount])).toEqual([['a1', 3, 3], ['a2', 3, 3], ['a3', 0, 0]]);
    expect(run?.coverage).toMatchObject({ matchCap: 4, matches: { quality: 'exact', value: 6 }, matchesNotShown: { quality: 'exact', value: 2 }, matched: { value: 2 } });
    expect(run?.elements[1]?.state).toBe('screened');
  });

  it('compares each value of a property that holds a list, so that a name among several is never left out', async () => {
    const aliases = { key: 'nm', dataClass: 'list' as const, masked: false, value: ['Other Person', LISTED_NAME] } as unknown as ReturnType<typeof prop>;
    const rigged = rig({ nodes: [alpha('a1', [aliases, prop('tg', 'plain-value')])] });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const [run] = rigged.recorded;
    expect(run?.elements[0]).toMatchObject({ state: 'screened', matchedCount: 1 });
  });

  it('counts a value of a list that is neither text nor a number as not compared, never as compared', async () => {
    const odd = { key: 'nm', dataClass: 'list' as const, masked: false, value: [{ nested: true }] } as unknown as ReturnType<typeof prop>;
    const rigged = rig({ nodes: [alpha('a1', [odd, prop('tg', 'plain-value')])] });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const [run] = rigged.recorded;
    expect(run?.elements[0]).toMatchObject({ state: 'partly-screened', notCompared: [{ reason: 'empty-or-too-long', count: 1 }] });
  });

  it.each([
    ['names', { names: [], identifiers: [{ property: 'tg', kind: 'serialtag' }] }, 'names-not-mapped'],
    ['identifiers', { names: ['nm'], identifiers: [] }, 'identifiers-not-mapped'],
  ])('screens an element in part, and says why, when no %s are mapped for its type', async (_what, declared, reason) => {
    const rigged = rig({ nodes: [alpha('a1', [prop('nm', LISTED_NAME), prop('tg', 'plain-value')])], roles: new Map<string, ScreeningRoles>([['alpha', declared]]) });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const [run] = rigged.recorded;
    expect(run?.elements[0]).toMatchObject({ state: 'partly-screened', notCompared: [{ reason, count: 1 }] });
    expect(run?.coverage).toMatchObject({ partlyScreened: { value: 1 }, screened: { value: 0 } });
  });

  it('keeps the matches a call found before the budget stopped it, as a lower bound, and never reports the element as having none', async () => {
    const stopped: WatchlistsCapability = {
      ...capability(),
      screen: () => ({ ok: true, value: { matches: [{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, entryId: 'e1', term: { kind: 'name', index: 0 }, matcher: { id: 'exact', version: '1.0.0' }, score: 1, reasons: [{ code: 'exact' }], explanation: 'same value after normalization' }], matched: { quality: 'lowerBound', value: 1, scope: 'input' }, scanned: 1, complete: false, stoppedIn: 'list-one' } }),
    };
    const rigged = rig({ nodes: [elementNamed('a1', LISTED_NAME)], watchlists: stopped });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const [run] = rigged.recorded;
    expect(run?.elements[0]).toMatchObject({ state: 'partly-screened', matchedCount: 1, notCompared: [{ reason: 'budget-spent', count: 1 }] });
    expect(run?.elements[0]?.matches).toHaveLength(1);
    expect(run?.coverage).toMatchObject({ complete: false, matched: { quality: 'lowerBound', value: 1 }, matches: { quality: 'lowerBound', value: 1 }, stoppedIn: 'list-one' });
  });

  it('counts, for the investigator only, the lists used with their exact entry counts and the elements by state and by reason', async () => {
    const nodes = [elementNamed('a1', LISTED_NAME), elementNamed('a2', 'Other Person'), alpha('a3', [prop('nm', undefined, true)])];
    const rigged = rig({ nodes, mask: true });
    await rigged.dispatch.dispatch(call({ elements: ['a1', 'a2', 'a3', 'a4'].map((id) => key('alpha', id)) }), control());
    const [run] = rigged.recorded;
    expect(run?.lists).toEqual([{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), loadedAt: '2026-12-01T00:00:00.000Z', entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' } }]);
    expect(run?.coverage).toMatchObject({
      screened: { quality: 'exact', value: 2 },
      partlyScreened: { value: 0 },
      matched: { value: 1 },
      skipped: { value: 2 },
      skippedByReason: { masked: { value: 1 }, unavailable: { value: 1 } },
      notReached: { value: 0 },
      complete: true,
    });
  });

  it('puts nothing of a screening in what the model reads, whatever the elements and the lists hold', async () => {
    const nodes = [elementNamed('a1', LISTED_NAME), alpha('a2', [prop('nm', undefined, true)]), nodeOf('gamma', 'g1', [prop('nm', LISTED_NAME)])];
    const rigged = rig({ nodes, watchlists: capability({ entries: MANY }), matchCap: 1, comparisons: 5 });
    const text = await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2'), key('gamma', 'g1'), key('alpha', 'gone')] }), control());
    for (const hidden of [...ENTRY_VALUES, LISTED_NAME, 'list-one', 'v3', 'same value', 'e1', 'e2', 'Not resolved', 'skipped', 'masked', 'unavailable', 'matched', 'count', 'not-reached']) expect(text.toLowerCase()).not.toContain(hidden.toLowerCase());
  });
});

describe('a turn that is cancelled or times out during a screening', () => {
  it('screens no further element after the signal aborts, and releases no result', async () => {
    const controller = new AbortController();
    const inner = capability();
    const stopping: WatchlistsCapability = { lists: inner.lists, screen: (request) => (controller.abort(), inner.screen(request)) };
    const nodes = [elementNamed('a1', LISTED_NAME), elementNamed('a2', 'Other Person')];
    const rigged = rig({ nodes, watchlists: stopping, signal: controller.signal });
    const text = await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    expect(JSON.parse(text)).toEqual({ status: 'failed', code: 'stopped' });
    expect(inner.seen).toEqual([LISTED_NAME]);
    expect(rigged.recorded).toHaveLength(0);
  });

  it('starts none when the signal is aborted before the first element', async () => {
    const controller = new AbortController();
    controller.abort();
    const rigged = rig({ nodes: [elementNamed('a1', LISTED_NAME)], signal: controller.signal });
    const text = await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(JSON.parse(text.split('\n')[0] ?? '')).toMatchObject({ status: 'failed' });
    expect((rigged.watchlists as ReturnType<typeof capability>).seen).toEqual([]);
    expect(rigged.recorded).toHaveLength(0);
  });
});

describe('the event of a screening step', () => {
  const run = async (over: Partial<Setup> = {}, elements = [key('alpha', 'a1'), key('alpha', 'a2'), key('alpha', 'gone')]) => {
    const nodes = [elementNamed('a1', LISTED_NAME), alpha('a2', [prop('nm', undefined, true)])];
    const rigged = rig({ nodes, ...over });
    const outcome = await rigged.dispatch.dispatch(call({ elements }), control()).then(
      (text) => ({ text }),
      (error: unknown) => ({ error }),
    );
    return { rigged, outcome };
  };

  it('is one event holding the step ID, the tool and its kind, each list’s ID and SHA-256, the counts by state and by reason of skipping with their labels, the cost and the outcome', async () => {
    const { rigged } = await run();
    expect(rigged.events).toHaveLength(1);
    const step = stepOf(rigged.events[0]);
    expect(step).toMatchObject({ stepId: 'id-1', tool: SCREEN_LIST_TOOL, kind: 'screening', outcome: 'ok', coverage: ['exact'], lists: [{ listId: 'list-one', sha256: 'c'.repeat(64) }] });
    const counts = Object.fromEntries((step?.parameters ?? []).flatMap((parameter) => ('count' in parameter ? [[parameter.name, parameter.count]] : [])));
    expect(counts).toMatchObject({ references: 2, screened: 1, partlyScreened: 0, matched: 1, skipped: 2, notReached: 0, 'skipped.masked': 1, 'skipped.unavailable': 1 });
    // every count of the event is labelled: none is left without its quality
    const labelled = (step?.parameters ?? []).filter((parameter) => 'count' in parameter);
    expect(labelled.length).toBeGreaterThan(8);
    expect(labelled.filter((parameter) => !('quality' in parameter && parameter.quality === 'exact')).map((parameter) => parameter.name)).toEqual([]);
    expect(step?.cost.timeMs).toBeGreaterThanOrEqual(0);
  });

  it('labels each count by its own quality: a run stopped by the budget has its match figures as lower bounds and the counts of elements and comparisons exact', async () => {
    const stopped: WatchlistsCapability = {
      ...capability(),
      screen: () => ({ ok: true, value: { matches: [], matched: { quality: 'lowerBound', value: 1, scope: 'input' }, scanned: 1, complete: false, stoppedIn: 'list-one' } }),
    };
    const { rigged } = await run({ watchlists: stopped });
    const quality = Object.fromEntries((stepOf(rigged.events[0])?.parameters ?? []).flatMap((parameter) => ('quality' in parameter && parameter.quality !== undefined ? [[parameter.name, parameter.quality]] : [])));
    expect(quality).toMatchObject({ references: 'exact', comparisons: 'exact', skipped: 'exact', notReached: 'exact', matches: 'lowerBound', matched: 'lowerBound', matchesNotShown: 'lowerBound' });
  });

  it('carries a lower bound label when the budget stopped the run', async () => {
    const { rigged } = await run({ comparisons: 1, watchlists: capability({ entries: MANY }) });
    expect(stepOf(rigged.events[0])?.coverage).toContain('lowerBound');
    expect(stepOf(rigged.events[0])?.outcome).toBe('partial');
  });

  it('holds no name, identifier, entry value, term, explanation or element value of the rig’s data, in any event the run wrote', async () => {
    const { rigged } = await run();
    const written = JSON.stringify(rigged.events);
    for (const hidden of [...ENTRY_VALUES, LISTED_NAME, 'Other Person', '"e1"', 'An invented list', 'agree', 'explanation']) expect(written).not.toContain(hidden);
    expect(written).not.toContain(key('alpha', 'a1'));
  });

  it('is stored before the result is released: the screening is told it was recorded', async () => {
    const { rigged, outcome } = await run();
    expect(outcome).toHaveProperty('text');
    expect(rigged.settled).toEqual([['scr-1', true]]);
  });

  it('refuses the step when it cannot be stored: nothing is returned to the model, and the result is told to be forgotten', async () => {
    const { rigged, outcome } = await run({ writer: 'rejects' });
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(outcome).not.toHaveProperty('text');
    expect(rigged.settled).toEqual([['scr-1', false]]);
  });

  it('is written for a step refused over a ceiling, with the ceiling and no list content, and the screening runs no comparison', async () => {
    const rigged = rig({ nodes: [elementNamed('a1', LISTED_NAME)], ceilings: { ...CEILINGS, steps: 1 } });
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const seen = (rigged.watchlists as ReturnType<typeof capability>).seen.length;
    await rigged.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const step = stepOf(rigged.events[1]);
    expect(step).toMatchObject({ kind: 'screening', outcome: 'over-ceiling', ceiling: 'steps', cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 } });
    expect(step?.lists).toBeUndefined();
    expect(rigged.recorded).toHaveLength(1);
    expect(rigged.settled).toEqual([['scr-1', true]]);
    expect((rigged.watchlists as ReturnType<typeof capability>).seen).toHaveLength(seen);
  });
});

describe('the elements may be named by the tokens of this turn\'s result', () => {
  const ref = { sourceId: SOURCE, entityType: 'alpha', stableId: 'a1' };
  const tokens = new Map<string, unknown>([
    ['n1', { kind: 'entity', ref }],
    ['e1', { kind: 'relationship', ref: { sourceId: SOURCE, relationshipType: 'R', stableId: 'r1', from: ref, to: ref } }],
  ]);
  const nodes = () => [alpha('a1', [prop('nm', LISTED_NAME)])];

  it('screens the entity a token of this turn names', async () => {
    const { dispatch, reads, recorded } = rig({ nodes: nodes(), tokens: tokens as NonNullable<Setup['tokens']> });
    const text = await dispatch.dispatch(call({ elements: ['n1'] }), control());
    expect(JSON.parse(text)).toMatchObject({ status: 'ok' });
    expect(reads[0]?.entities).toEqual([ref]);
    expect(recorded).toHaveLength(1);
  });

  it.each(['n9', 'a1', 'Quillon Marrow', '{"forged":true}'])('refuses %s, which is no token of this turn', async (given) => {
    const { dispatch, reads, recorded } = rig({ nodes: nodes(), tokens: tokens as NonNullable<Setup['tokens']> });
    const text = await dispatch.dispatch(call({ elements: [given] }), control());
    expect(JSON.parse(text)).toMatchObject({ status: 'refused', code: 'references-not-resolved' });
    expect(reads).toHaveLength(0);
    expect(recorded).toHaveLength(0);
  });

  it('keeps each distinct token it does not hold as an unavailable element of its own, with a key that is never empty, beside the one it holds', async () => {
    const { dispatch, recorded } = rig({ nodes: nodes(), tokens: tokens as NonNullable<Setup['tokens']> });
    const text = await dispatch.dispatch(call({ elements: ['n1', 'n7', 'e1', 'n7'] }), control());
    expect(JSON.parse(text)).toMatchObject({ status: 'ok' });
    const elements = recorded[0]?.elements ?? [];
    expect(elements.map((element) => [element.state, element.skipReason ?? null])).toEqual([['screened', null], ['skipped', 'unavailable'], ['skipped', 'unavailable']]);
    expect(new Set(elements.map((element) => element.key)).size).toBe(3);
    expect(elements.every((element) => element.key.length > 0)).toBe(true);
  });

  it.each([
    ['before', ['n7', 'n1', 'n2']],
    ['after', ['n1', 'n2', 'n7']],
  ])('keeps a rejected token unavailable when it comes %s the element the budget runs out on, and the run is as complete as without it', async (_order, names) => {
    const two = new Map<string, unknown>([...tokens, ['n2', { kind: 'entity', ref: { sourceId: SOURCE, entityType: 'alpha', stableId: 'a2' } }]]);
    const { dispatch, recorded } = rig({ nodes: [alpha('a1', [prop('nm', LISTED_NAME)]), alpha('a2', [prop('nm', 'Other Name')])], tokens: two as NonNullable<Setup['tokens']>, comparisons: 2, watchlists: capability({ entries: [{ entryId: 'e1', values: ENTRY_VALUES }, { entryId: 'e2', values: ['Zed'] }] }) });
    await dispatch.dispatch(call({ elements: names }), control());
    const states = recorded[0]?.elements.map((element) => [element.key.includes('unresolved'), element.state, element.skipReason ?? null]);
    expect(states?.filter(([rejected]) => rejected)).toEqual([[true, 'skipped', 'unavailable']]);
  });

  it('leaves the run complete when the only element that resolves uses the last comparison and rejected tokens follow it', async () => {
    const { dispatch, recorded } = rig({ nodes: nodes(), tokens: tokens as NonNullable<Setup['tokens']>, comparisons: 1 });
    await dispatch.dispatch(call({ elements: ['n1', 'n7', 'n8'] }), control());
    expect(recorded[0]?.coverage).toMatchObject({ complete: true, comparisons: { spent: 1, budget: 1 } });
    expect(recorded[0]?.elements.map((held) => held.state)).toEqual(['screened', 'skipped', 'skipped']);
  });

  it('refuses a token that names a relationship', async () => {
    const { dispatch, reads, recorded } = rig({ nodes: nodes(), tokens: tokens as NonNullable<Setup['tokens']> });
    const text = await dispatch.dispatch(call({ elements: ['e1'] }), control());
    expect(JSON.parse(text)).toMatchObject({ status: 'refused', code: 'references-not-resolved' });
    expect(reads).toHaveLength(0);
    expect(recorded).toHaveLength(0);
  });
});
