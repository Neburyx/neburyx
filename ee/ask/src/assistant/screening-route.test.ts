import { ExtensionRefusal, MAX_READ_REFS, screeningResponseSchema, type AuditEvent, type ElementRefs, type ElementsScope, type ExtensionRequest, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ScreeningRun } from './screen-list.js';
import { createScreeningRoute } from './screening-route.js';
import { createScreeningStore, type ScreeningBinding } from './screening-store.js';

const SOURCE = 'src-1';
const INVESTIGATION = 'inv-1';
const OWNER: ScreeningBinding = { userId: 'person-1', investigationId: INVESTIGATION, sourceId: SOURCE, mask: false };
const key = (id: string): string => JSON.stringify(['node', SOURCE, 'widget', id]);

const label = (value: number, scope: string) => ({ quality: 'exact' as const, value, scope });
const match = (entryId: string) => ({ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, entryId, term: { kind: 'name' as const, property: 'label' }, matcher: { id: 'm', version: '1' }, score: 0.93, reasons: [{ code: 'exact-name' }], explanation: 'The terms agree.' });

type Element = ScreeningRun['elements'][number];
const element = (id: string, over: Partial<Element> = {}): Element => ({ key: key(id), entityType: 'widget', state: 'screened', notCompared: [], matches: [], matchedCount: 0, ...over });
const matched = (id: string): Element => element(id, { matches: [match(`e-${id}`)], matchedCount: 1 });

function runOf(elements: readonly Element[], over: Partial<ScreeningRun['coverage']> = {}): ScreeningRun {
  return {
    lists: [{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), loadedAt: '2026-12-01T00:00:00.000Z', entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' } }],
    elements,
    coverage: { screened: label(0, 'elements'), partlyScreened: label(0, 'elements'), matched: label(0, 'elements'), skipped: label(0, 'elements'), skippedByReason: {}, notReached: label(0, 'elements'), matches: label(elements.reduce((sum, item) => sum + item.matchedCount, 0), 'matches'), matchCap: 10, matchesNotShown: label(0, 'matches'), comparisons: { spent: 4, budget: 1000 }, complete: true, ...over },
  };
}

const prop = (keyName: string, value: string, masked: boolean) => ({ key: keyName, dataClass: 'text' as const, masked, ...(masked ? { maskedBy: 'request' as const } : { value }) });
const nodeOf = (id: string, masked: readonly string[] = []): GraphNode => ({ ref: { sourceId: SOURCE, entityType: 'widget', stableId: id }, display: { title: id, type: 'widget' }, properties: [prop('label', 'x', masked.includes('label')), prop('serial', 'y', masked.includes('serial')), prop('colour', 'z', masked.includes('colour'))], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const reading = (nodes: GraphNode[]): SummaryReading => ({ nodes, edges: [], unresolved: 0, uncounted: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'input' } });

interface Seen {
  scopes: ElementsScope[];
  refs: ElementRefs[];
}

function requestOf(read: (scope: ElementsScope, refs: ElementRefs) => Promise<SummaryReading>, over: Partial<ExtensionRequest> = {}, seen: Seen = { scopes: [], refs: [] }): ExtensionRequest {
  return {
    principalId: OWNER.userId,
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    audit: { record: () => Promise.resolve() },
    askClassifier: { availability: () => ({ available: false, reason: 'x' }), classify: () => Promise.resolve({ status: 'failed' }) } as never,
    caseSummarizer: { maxElements: 1, availability: () => ({ available: false, reason: 'off' }), summarize: () => Promise.reject(new Error('unused')) } as never,
    signal: new AbortController().signal,
    investigation: { id: INVESTIGATION, sourceId: SOURCE },
    params: { id: INVESTIGATION, screeningId: 'unset' },
    query: { mask: 'false' },
    screeningRoles: () => new Map([['widget', { names: ['label'], identifiers: [{ property: 'serial', kind: 'serialtag' }] }]]),
    readElements: (scope, refs) => {
      seen.scopes.push(scope);
      seen.refs.push(refs);
      return read(scope, refs);
    },
    ...over,
  };
}

const everyone = (): ((scope: ElementsScope, refs: ElementRefs) => Promise<SummaryReading>) => (_scope, refs) => Promise.resolve(reading(refs.entities.map((entity) => nodeOf(entity.stableId))));

function setup(run: ScreeningRun, over: { now?: () => number; ttlMs?: number; maxHeld?: number; auditFailure?: Error } = {}) {
  const store = createScreeningStore(over);
  const screeningId = store.put(OWNER, run);
  const delivered: AuditEvent[] = [];
  const durable = () => ({ record: async (event: AuditEvent) => (over.auditFailure === undefined ? void delivered.push(event) : Promise.reject(over.auditFailure)) });
  const route = createScreeningRoute({ store: () => store, durable });
  const ask = (id: string, request: ExtensionRequest) => route.handler({ ...request, params: { id: INVESTIGATION, screeningId: id } });
  return { store, route, screeningId, delivered, ask };
}

const refusalOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExtensionRefusal);
    const refusal = error as ExtensionRefusal;
    return { code: refusal.code, reason: refusal.reason, message: refusal.message };
  }
  throw new Error('the call was not refused');
};

describe('the route that reads a screening', () => {
  it('is a GET of the principal on an investigation of the caller, with strict path and query', () => {
    const route = createScreeningRoute({ store: () => undefined, durable: () => undefined });
    expect(route).toMatchObject({ method: 'GET', url: '/v1/investigations/:id/screenings/:screeningId', permission: 'principal', investigation: { param: 'id', missing: 'NOT_FOUND' } });
    expect(route.params?.safeParse({ id: 'a', screeningId: 'b', extra: 1 }).success).toBe(false);
    expect(route.query?.safeParse({ mask: 'maybe' }).success).toBe(false);
    expect(route.query?.safeParse({ other: 'true' }).success).toBe(false);
  });

  it('answers NOT_FOUND alike for an ID that is another person’s, another investigation’s, another source’s, expired, unknown or from before a restart', async () => {
    let now = 1_000;
    const { store, ask, screeningId } = setup(runOf([matched('a')]), { now: () => now, ttlMs: 500 });
    const request = requestOf(everyone());
    const another = (binding: ScreeningBinding) => store.put(binding, runOf([matched('a')]));
    const stranger = another({ ...OWNER, userId: 'person-2' });
    const elsewhere = another({ ...OWNER, investigationId: 'inv-2' });
    const otherSource = another({ ...OWNER, sourceId: 'src-2' });
    const unknown = '0192f000-0000-7000-8000-0000000000ff';
    const fresh = createScreeningRoute({ store: () => createScreeningStore(), durable: () => undefined });
    const outcomes = [
      await refusalOf(ask(stranger, request)),
      await refusalOf(ask(elsewhere, request)),
      await refusalOf(ask(otherSource, request)),
      await refusalOf(ask(unknown, request)),
      await refusalOf(fresh.handler({ ...request, params: { id: INVESTIGATION, screeningId } })),
    ];
    now += 501;
    outcomes.push(await refusalOf(ask(screeningId, request)));
    expect(outcomes[0]).toMatchObject({ code: 'NOT_FOUND' });
    for (const outcome of outcomes) expect(outcome).toEqual(outcomes[0]);
  });

  it('reads nothing through the gate for an ID it refuses', async () => {
    const seen: Seen = { scopes: [], refs: [] };
    const { ask } = setup(runOf([matched('a')]));
    await refusalOf(ask('unknown', requestOf(everyone(), {}, seen)));
    expect(seen.scopes).toEqual([]);
  });

  it('refuses as not in this edition when the store or the investigation is not there', async () => {
    const request = requestOf(everyone());
    expect(await refusalOf(createScreeningRoute({ store: () => undefined, durable: () => undefined }).handler(request))).toMatchObject({ code: 'ASK_UNSUPPORTED' });
    const { route } = setup(runOf([]));
    const { investigation: _gone, ...without } = request;
    expect(await refusalOf(route.handler(without))).toMatchObject({ code: 'ASK_UNSUPPORTED' });
  });

  it('opens a stored result that holds an unavailable element named by a placeholder key, as the contract has it', async () => {
    const placeholders = [JSON.stringify(['unresolved', 1]), JSON.stringify(['unresolved', 2])].map((placeholder): Element => ({ key: placeholder, state: 'skipped', skipReason: 'unavailable', notCompared: [], matches: [], matchedCount: 0 }));
    const { ask, screeningId } = setup(runOf([matched('a'), ...placeholders]));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(everyone())));
    expect(shown.elements.filter((held) => held.skipReason === 'unavailable').map((held) => held.key)).toEqual(placeholders.map((held) => held.key));
  });

  it('shows the lists used, the matches and the coverage of the caller’s own screening, as the contract has them', async () => {
    const { ask, screeningId } = setup(runOf([matched('a'), element('b'), element('c', { state: 'skipped', skipReason: 'no-roles', entityType: undefined }), element('d', { state: 'not-reached', entityType: undefined })], { complete: false }));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(everyone())));
    expect(shown.screeningId).toBe(screeningId);
    expect(shown.lists).toEqual([{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), loadedAt: '2026-12-01T00:00:00.000Z', entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' } }]);
    expect(shown.elements.map((item) => [item.state, item.skipReason, item.matchedCount])).toEqual([['screened', undefined, 1], ['screened', undefined, 0], ['skipped', 'no-roles', 0], ['not-reached', undefined, 0]]);
    expect(shown.elements[0]?.matches).toEqual([{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, entryId: 'e-a', term: { kind: 'name' }, score: 0.93, reasons: [{ code: 'exact-name' }], explanation: 'The terms agree.' }]);
    expect(shown.coverage).toMatchObject({ screened: { quality: 'exact', value: 2 }, matched: { value: 1 }, skipped: { value: 1 }, skippedByReason: { 'no-roles': { value: 1 } }, notReached: { value: 1 }, matches: { value: 1 }, matchCap: 10, complete: false });
    expect(JSON.stringify(shown)).not.toContain('"property"');
  });

  it('reads the screened elements again for this viewer with the mask of the request, in calls of at most the gate’s limit, and not the skipped ones', async () => {
    const ids = Array.from({ length: MAX_READ_REFS * 2 + 5 }, (_, index) => `w${index}`);
    const seen: Seen = { scopes: [], refs: [] };
    const { ask, screeningId } = setup(runOf([...ids.map((id) => element(id)), element('skipped', { state: 'skipped', skipReason: 'masked' })]));
    await ask(screeningId, requestOf(everyone(), { query: { mask: 'true' } }, seen));
    expect(seen.refs.map((refs) => refs.entities.length)).toEqual([MAX_READ_REFS, MAX_READ_REFS, 5]);
    expect(seen.scopes.every((scope) => scope.mask && scope.investigationId === INVESTIGATION && scope.sourceId === SOURCE)).toBe(true);
    const unmasked: Seen = { scopes: [], refs: [] };
    await ask(screeningId, requestOf(everyone(), { query: undefined }, unmasked));
    expect(unmasked.scopes.every((scope) => !scope.mask)).toBe(true);
  });

  it('shows an element whose screened property is masked for the viewer now as skipped (masked), never as a match or as no match', async () => {
    const run = runOf([matched('a'), element('b'), matched('c')]);
    const { ask, screeningId } = setup(run);
    const read = (_scope: ElementsScope, refs: ElementRefs) => Promise.resolve(reading(refs.entities.map((entity) => nodeOf(entity.stableId, entity.stableId === 'a' ? ['label'] : entity.stableId === 'b' ? ['serial'] : ['colour']))));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(read, { query: { mask: 'true' } })));
    expect(shown.elements.map((item) => [item.state, item.skipReason, item.matches.length, item.matchedCount])).toEqual([['skipped', 'masked', 0, 0], ['skipped', 'masked', 0, 0], ['screened', undefined, 1, 1]]);
    expect(shown.coverage).toMatchObject({ screened: { value: 1 }, matched: { value: 1 }, skipped: { value: 2 }, skippedByReason: { masked: { value: 2 } }, matches: { value: 1 }, matchesNotShown: { value: 0 } });
  });

  it('shows an element that no longer resolves as skipped (unavailable), as it does one the viewer may not read', async () => {
    const { ask, screeningId } = setup(runOf([matched('a'), matched('b')]));
    const read = (_scope: ElementsScope, refs: ElementRefs) => Promise.resolve(reading(refs.entities.filter((entity) => entity.stableId === 'b').map((entity) => nodeOf(entity.stableId))));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(read)));
    expect(shown.elements.map((item) => [item.state, item.skipReason, item.matches.length])).toEqual([['skipped', 'unavailable', 0], ['screened', undefined, 1]]);
    expect(shown.coverage.matches.value).toBe(1);
  });

  it('shows every screened element as skipped (unavailable) when the mapping no longer says what to screen, as nothing can then be checked against the mask', async () => {
    const { ask, screeningId } = setup(runOf([matched('a')]));
    for (const screeningRoles of [undefined, () => new Map()]) {
      const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(everyone(), { screeningRoles })));
      expect(shown.elements[0]).toMatchObject({ state: 'skipped', skipReason: 'unavailable', matches: [] });
    }
  });

  it('lets a failure of the gate end the read: it is never turned into a match or a no match', async () => {
    const { ask, screeningId } = setup(runOf([matched('a')]));
    const failing = () => Promise.reject(new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE' } as never));
    await expect(ask(screeningId, requestOf(failing))).rejects.toBeInstanceOf(ExtensionRefusal);
  });

  it('keeps the matches not shown as a count and the lower bound of the run', async () => {
    const run = runOf([{ ...matched('a'), matchedCount: 14 }], { matches: { quality: 'lowerBound', value: 14, scope: 'matches' }, matchesNotShown: { quality: 'lowerBound', value: 13, scope: 'matches' } });
    const { ask, screeningId } = setup(run);
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(everyone())));
    expect(shown.coverage.matches).toEqual({ quality: 'lowerBound', value: 14, scope: 'matches' });
    expect(shown.coverage.matchesNotShown).toEqual({ quality: 'lowerBound', value: 13, scope: 'matches' });
  });
});

describe('the cap of matches a viewer sees', () => {
  const capped = (cap: number) => runOf([element('a', { matches: [match('e1'), match('e2'), match('e3')], matchedCount: 3 }), element('b', { matches: [match('e4'), match('e5'), match('e6')], matchedCount: 3 })], { matchCap: cap });

  it('is applied over the elements the viewer can still read: a match of an element they cannot read takes no room from one they can', async () => {
    const { ask, screeningId } = setup(capped(3));
    const unreadable = (_scope: ElementsScope, refs: ElementRefs) => Promise.resolve(reading(refs.entities.map((entity) => nodeOf(entity.stableId, entity.stableId === 'a' ? ['label'] : []))));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(unreadable)));
    expect(shown.elements.map((item) => [item.state, item.matches.length, item.matchedCount])).toEqual([['skipped', 0, 0], ['screened', 3, 3]]);
    expect(shown.coverage).toMatchObject({ matches: { value: 3 }, matchesNotShown: { value: 0 } });
  });

  it('is still reached when both elements are readable, with the matches that were left out counted', async () => {
    const { ask, screeningId } = setup(capped(3));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(everyone())));
    expect(shown.elements.map((item) => [item.matches.length, item.matchedCount])).toEqual([[3, 3], [0, 3]]);
    expect(shown.coverage).toMatchObject({ matches: { value: 6 }, matchesNotShown: { value: 3 }, matchCap: 3 });
  });
});

describe('the list where a run stopped', () => {
  it('is carried to the investigator with the lower bound', async () => {
    const { ask, screeningId } = setup(runOf([element('a')], { complete: false, stoppedIn: 'list-one' }));
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(everyone())));
    expect(shown.coverage).toMatchObject({ complete: false, stoppedIn: 'list-one' });
  });
});

describe('the store of finished screenings', () => {
  it('gives opaque IDs, one for each screening', () => {
    const store = createScreeningStore();
    const ids = [store.put(OWNER, runOf([])), store.put(OWNER, runOf([]))];
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('holds a bounded number and drops the oldest first', () => {
    const store = createScreeningStore({ maxHeld: 2 });
    const [first, second, third] = [store.put(OWNER, runOf([])), store.put(OWNER, runOf([])), store.put(OWNER, runOf([]))];
    const asked = { userId: OWNER.userId, investigationId: INVESTIGATION, sourceId: SOURCE };
    expect([store.find(first, asked), store.find(second, asked), store.find(third, asked)].map((run) => run !== undefined)).toEqual([false, true, true]);
  });

  it('forgets a screening once it has expired and gives room to a new one', () => {
    let now = 0;
    const store = createScreeningStore({ now: () => now, ttlMs: 10 });
    const id = store.put(OWNER, runOf([]));
    const asked = { userId: OWNER.userId, investigationId: INVESTIGATION, sourceId: SOURCE };
    expect(store.find(id, asked)).toBeDefined();
    now = 10;
    expect(store.find(id, asked)).toBeUndefined();
  });
});

describe('the variant of the fixed line a held screening has', () => {
  const skippedOnly = [element('a', { state: 'skipped', skipReason: 'masked' }), element('b', { state: 'not-reached' })];
  const noneSpent = (elements: readonly Element[]): ScreeningRun => ({ ...runOf(elements), coverage: { ...runOf(elements).coverage, comparisons: { spent: 0, budget: 1000 } } });

  it('is nothing-compared only when no comparison ran and no element was screened, in whole or in part', () => {
    const store = createScreeningStore();
    const none = store.put(OWNER, noneSpent(skippedOnly));
    const stopped = store.put(OWNER, runOf(skippedOnly));
    const some = store.put(OWNER, noneSpent([element('a', { state: 'skipped', skipReason: 'masked' }), element('b')]));
    const partly = store.put(OWNER, noneSpent([element('a', { state: 'partly-screened' })]));
    expect(store.variantOf(none)).toBe('nothing-compared');
    // comparisons were spent (and a budget then stopped the run): that is not a run in which nothing could be compared
    expect(store.variantOf(stopped)).toBeUndefined();
    expect(store.variantOf(some)).toBeUndefined();
    expect(store.variantOf(partly)).toBeUndefined();
  });

  it('is none for an ID that is pending, dropped, expired or unknown, and given once the ID is released', () => {
    let at = 0;
    const store = createScreeningStore({ ttlMs: 1000, now: () => at });
    const pending = store.put(OWNER, noneSpent(skippedOnly), { pending: true });
    expect(store.variantOf(pending)).toBeUndefined();
    store.release(pending);
    expect(store.variantOf(pending)).toBe('nothing-compared');
    const dropped = store.put(OWNER, noneSpent(skippedOnly));
    store.drop(dropped);
    expect(store.variantOf(dropped)).toBeUndefined();
    at = 2000;
    expect(store.variantOf(pending)).toBeUndefined();
    expect(store.variantOf('0192f000-0000-4000-8000-000000000000')).toBeUndefined();
  });
});

describe('the event of a screening that is read', () => {
  const skipped = element('a', { state: 'skipped', skipReason: 'unavailable' });

  it('is stored before the answer and names the screening, the investigation and how many elements, with no key or value', async () => {
    const { ask, screeningId, delivered } = setup(runOf([skipped]));
    await ask(screeningId, requestOf(everyone()));
    expect(delivered).toEqual([{ actorId: OWNER.userId, actorRole: 'investigator', action: 'screening.read', result: 'success', sourceId: SOURCE, investigationId: INVESTIGATION, resourceType: 'screening', resourceRef: screeningId, detail: { delivered: { items: 1 } }, traceId: 'tr-1' }]);
  });

  it('refuses a screening with no element to read again, returning nothing, when the event cannot be stored', async () => {
    const seen: Seen = { scopes: [], refs: [] };
    const { ask, screeningId } = setup(runOf([skipped]), { auditFailure: new Error('the audit store is down') });
    expect(await refusalOf(ask(screeningId, requestOf(everyone(), {}, seen)))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(seen.refs).toEqual([]);
  });
});
