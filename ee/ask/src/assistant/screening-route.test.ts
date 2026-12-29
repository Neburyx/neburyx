import { communityDecision, entityViewKey, ExtensionRefusal, MAX_READ_REFS, screeningResponseSchema, type AuditEvent, type ElementRefs, type ElementsScope, type ExtensionRequest, type GraphNode, type ProfileExtension, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { communitySeams } from '../../../../services/api/src/seams/community-seams.js';
import type { Seams } from '../../../../services/api/src/seams/seams.js';
import { searchMappingOf, startSearchApp, widget } from '../../../../services/api/src/testing/search-app.js';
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
    sourceGranted: () => Promise.resolve(true),
    policyVersion: () => Promise.resolve('none'),
    // with no sign-in nothing of a stored copy is asked about
    checkStored: (_scope, copies) => Promise.resolve({ restricted: false, sourceChanged: false, copies: copies.map(() => 'checked' as const) }),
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
    expect(shown.coverage).toMatchObject({ matches: { value: 1 } });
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
    expect(shown.coverage).toMatchObject({ matches: { quality: 'lowerBound', value: 14, scope: 'matches' }, matchesNotShown: { quality: 'lowerBound', value: 13, scope: 'matches' } });
  });
});

describe('a screening whose source the policy cannot decide on', () => {
  it('is a fault, and never a screening that is not there', async () => {
    const { ask, screeningId } = setup(runOf([matched('a')]));
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });

    await expect(ask(screeningId, requestOf(everyone(), { policyVersion: () => Promise.reject(fault) }))).rejects.toBe(fault);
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

describe('what a restricted viewer is told of a partly screened element that is still listed', () => {
  // the panel says "no match" among the compared values of such an element exactly when its count of matches is 0, so the route must never lower that count and keep the element listed
  it('keeps the count of matches the run found, also past the cap, and lists an element masked now as skipped instead', async () => {
    const partly = (id: string, found: number) => element(id, { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }], matches: Array.from({ length: found }, (_, at) => match(`e-${id}-${at}`)), matchedCount: found });
    const run = runOf([partly('left-out', 2), partly('first', 1), partly('past-cap', 1), partly('none', 0), partly('masked-now', 1)], { matchCap: 1 });
    const { ask, screeningId } = setup(run);
    const read = (_scope: ElementsScope, refs: ElementRefs) => Promise.resolve(reading(refs.entities.map((entity) => nodeOf(entity.stableId, entity.stableId === 'masked-now' ? ['label'] : []))));
    const restricted: ExtensionRequest['checkStored'] = (_scope, copies) =>
      Promise.resolve({ restricted: true, sourceChanged: false, copies: copies.map((_, at) => (at === 0 ? ('unchecked' as const) : ('checked' as const))), nodes: copies.slice(1).flatMap((copy) => copy.entities.map((entity) => nodeOf(entity.stableId, entity.stableId === 'masked-now' ? ['label'] : []))) });
    const shown = screeningResponseSchema.parse(await ask(screeningId, requestOf(read, { checkStored: restricted })));
    expect(shown.elements.map((item) => [item.key, item.state, item.matches.length, item.matchedCount])).toEqual([[key('first'), 'partly-screened', 1, 1], [key('past-cap'), 'partly-screened', 0, 1], [key('none'), 'partly-screened', 0, 0], [key('masked-now'), 'skipped', 0, 0]]);
    expect(shown.coverage).toEqual({ complete: true });
  });
});

describe('a check of stored copies that answers a restricted viewer without the entities it read', () => {
  it('is refused, and nothing is read a second time', async () => {
    const { ask, screeningId } = setup(runOf([matched('a')]));
    const seen: Seen = { scopes: [], refs: [] };
    const bare: ExtensionRequest['checkStored'] = (_scope, copies) => Promise.resolve({ restricted: true, sourceChanged: false, copies: copies.map(() => 'checked' as const) });
    await expect(ask(screeningId, requestOf(everyone(), { checkStored: bare }, seen))).rejects.toThrow('no entities');
    expect(seen.refs).toEqual([]);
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
    expect([store.find(first, asked), store.find(second, asked), store.find(third, asked)].map((found) => found !== undefined)).toEqual([false, true, true]);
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

const UNDER = 'investigator.g1.s0.m0';
/** The version of a screening made while a type was already hidden. */
const RESTRICTED = { policyVersion: `${UNDER}.r0123456789abcdef` };
const SCREENED_ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'ownerName'], screening: { names: ['ownerName'] } },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId', search: ['gadgetId'] },
];
const demoRef = (stableId: string, entityType = 'widget') => ({ sourceId: 'demo', entityType, stableId });
const demoElement = (stableId: string, over: Partial<Element> = {}, entityType = 'widget'): Element => ({ key: entityViewKey(demoRef(stableId, entityType)), entityType, state: 'screened', notCompared: [], matches: [], matchedCount: 0, ...over });
const demoMatched = (stableId: string): Element => demoElement(stableId, { matches: [match(`e-${stableId}`)], matchedCount: 1 });
const SKIPPED = { state: 'skipped', skipReason: 'nothing-to-compare' } as const;

/** The real application and gate with the screening route alone, for a signed-in person whose type `gadget` is hidden once a case says so. A widget whose ID starts `widget-gained` has gained that type since. */
async function applicationOf(run: ScreeningRun, binding: Partial<ScreeningBinding> = {}) {
  const held = { granted: true, hidden: false, auditRefused: false, changeAfter: Number.POSITIVE_INFINITY, decisions: 0, changeOnRead: false, changed: false, failing: undefined as 'unavailable' | 'timeout' | undefined, vanishing: false, loads: 0 };
  const admitted: unknown[] = [];
  const policy: Seams['policy'] = {
    authorizeSource: () => Promise.resolve(held.granted ? { allowed: true } : { allowed: false, reason: 'no-grant' }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1' }),
    decideSource: () => {
      held.decisions += 1;
      if (!held.granted) return Promise.resolve({ allowed: false, reason: 'no-grant' });
      const sensitiveGrant = held.changed || held.decisions > held.changeAfter;
      return Promise.resolve({ ...communityDecision(), sensitiveGrant, restrictedEntityTypes: held.hidden ? ['gadget'] : [], policyVersion: sensitiveGrant ? 'investigator.g1.s1.m0' : UNDER });
    },
  };
  const events: AuditEvent[] = [];
  const audit = {
    record: async (event: AuditEvent) => {
      if (held.auditRefused && event.action === 'graph.read_refs') throw new Error('the audit is down');
      events.push(event);
    },
  };
  const store = createScreeningStore();
  const extension: ProfileExtension = { name: 'screening', routeGroups: [{ routes: [createScreeningRoute({ store: () => store, durable: () => audit })] }] };
  const rig = await startSearchApp({
    mapping: searchMappingOf({ entities: SCREENED_ENTITIES }),
    rows: [widget(1)],
    held: ['widget/widget-first', 'widget/widget-second', 'widget/widget-gained', 'widget/widget-gained-too', 'gadget/gadget-first'],
    policy,
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set<string>(), ruleDigestOf: () => '0123456789abcdef' }),
    appOptions: { extension, previewOn: true, seams: { ...communitySeams(), audit, readAudit: audit, policy }, limiter: { admit: (key) => void admitted.push(key), inspect: () => new Map(), close: () => undefined } },
  });
  const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: JSON.stringify({ sourceId: 'demo', entity: demoRef('widget-first') }), headers: { 'content-type': 'application/json' } });
  expect(opened.statusCode).toBeLessThan(300);
  const investigationId = opened.json<{ investigation: { id: string } }>().investigation.id;
  const person = await rig.store.localPrincipal();
  const screeningId = store.put({ userId: person.id, investigationId, sourceId: 'demo', mask: false, policyVersion: UNDER, ...binding }, run);
  const execute = rig.executor.execute.bind(rig.executor);
  rig.executor.execute = async (call) => {
    if (!call.templateId.startsWith('entity-load')) return execute(call);
    if (held.changeOnRead) held.changed = true;
    if (held.failing === 'unavailable') return { status: 'unavailable', reason: 'unreachable' };
    if (held.failing === 'timeout') return { status: 'timeout' };
    held.loads += 1;
    const answer = await execute(call);
    // an element that is gone by any read after the first
    if (held.vanishing && held.loads > 1 && answer.status === 'rows') return { ...answer, rows: answer.rows.filter((row) => !JSON.stringify(row).includes('widget-first')) };
    // as the source answers a statement that refuses the label of the hidden type
    const refused = /NOT \w+:`Gadget`/.test(call.cypher);
    return answer.status === 'rows' && refused ? { ...answer, rows: answer.rows.filter((row) => !JSON.stringify(row).includes('widget-gained')) } : answer;
  };
  events.length = 0;
  rig.executor.calls.length = 0;
  held.decisions = 0;
  admitted.length = 0;
  const read = async (query = '', id = screeningId) => {
    const answer = await rig.app.inject({ url: `/v1/investigations/${investigationId}/screenings/${id}${query}` });
    const body = answer.json<{ error?: { code: string; details?: { reason?: string } } }>();
    return { status: answer.statusCode, code: body.error?.code, reason: body.error?.details?.reason, text: answer.body.replace(/"traceId":"[^"]*"/, '"traceId":"-"'), shown: () => screeningResponseSchema.parse(body) };
  };
  return { ...rig, held, read, events, admitted, screeningEvents: () => events.filter((event) => event.action === 'screening.read'), stop: () => rig.app.close() };
}

const RUN_OF_ONE = runOf([demoMatched('widget-first')]);
const UNKNOWN_ID = '0192f000-0000-7000-8000-0000000000ff';

describe('a screening of a person with no grant on its source', () => {
  it('is NOT_FOUND with one denied event and no read, the same for a screening held and for one that is not', async () => {
    const rig = await applicationOf(RUN_OF_ONE);
    rig.held.granted = false;
    const answer = await rig.read();
    expect(answer).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(rig.screeningEvents().map((event) => [event.result, event.sourceId])).toEqual([['denied', 'demo']]);
    expect((await rig.read('', UNKNOWN_ID)).text).toBe(answer.text);
    expect(rig.executor.calls).toEqual([]);
    rig.held.granted = true;
    expect((await rig.read()).status).toBe(200);
    await rig.stop();
  });
});

describe('a screening made under other access than the person has now', () => {
  it.each([
    ['another masking by the policy', { policyVersion: 'investigator.g1.s0.m1' }, ''],
    ['another role', { policyVersion: 'viewer.g1.s0.m0' }, ''],
    ['another grant of sensitive values', { policyVersion: 'investigator.g1.s1.m0' }, ''],
    ['no recorded version', { policyVersion: undefined }, ''],
    ['the version of no sign-in', { policyVersion: 'none' }, ''],
    ['values, where this read is masked', {}, '?mask=true'],
  ])('answers as an expired one, with no source read: %s', async (_label, binding, query) => {
    const { policyVersion, ...rest } = { policyVersion: UNDER as string | undefined, ...binding };
    const rig = await applicationOf(RUN_OF_ONE, { ...rest, policyVersion } as Partial<ScreeningBinding>);
    const answer = await rig.read(query);
    expect(answer).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(answer.text).toBe((await rig.read(query, UNKNOWN_ID)).text);
    expect(rig.executor.calls).toEqual([]);
    expect(rig.screeningEvents()).toEqual([]);
    await rig.stop();
  });

  // the rules that hide types are part of the version, so one added or taken back since is another access
  it.each([
    ['added', {}, true],
    ['taken back', RESTRICTED, false],
  ])('answers as an expired one, with no source read, once a type rule has been %s', async (_label, binding, hidden) => {
    const rig = await applicationOf(runOf([demoMatched('widget-first'), demoElement('gadget-first', SKIPPED, 'gadget')]), binding);
    rig.held.hidden = hidden;
    const answer = await rig.read();
    expect(answer).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(answer.text).toBe((await rig.read('', UNKNOWN_ID)).text);
    expect(rig.executor.calls).toEqual([]);
    expect(rig.screeningEvents()).toEqual([]);
    await rig.stop();
  });

  it('shows one made before only the count of their grants moved', async () => {
    const rig = await applicationOf(RUN_OF_ONE, { policyVersion: 'investigator.g0.s0.m0' });
    expect((await rig.read()).status).toBe(200);
    await rig.stop();
  });

  it('shows one made masked to a read that asks for no mask', async () => {
    const rig = await applicationOf(RUN_OF_ONE, { mask: true });
    expect((await rig.read('?mask=false')).status).toBe(200);
    await rig.stop();
  });

  it.each([
    ['re-pointed', { sourceIdentityHash: 'another-database' }, {}],
    ['removed', { sourceId: 'gone' }, { sourceId: 'gone' }],
  ])('answers as an expired one, with no source read, once the source is %s', async (_label, change, binding) => {
    const rig = await applicationOf(RUN_OF_ONE, binding);
    Object.assign(rig.store.investigations[0] as object, change);
    const answer = await rig.read();
    expect(answer).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(rig.executor.calls).toEqual([]);
    expect(rig.screeningEvents()).toEqual([]);
    await rig.stop();
  });
});

describe('a screening read by a person from whom a type is hidden', () => {
  const run = runOf([
    demoMatched('widget-first'),
    demoMatched('widget-gained'),
    demoElement('widget-gained-too', SKIPPED),
    demoElement('widget-second', SKIPPED),
    demoElement('gadget-first', SKIPPED, 'gadget'),
    element('unused', { key: JSON.stringify(['unresolved', 1]), entityType: undefined, state: 'skipped', skipReason: 'unavailable' }),
    demoElement('widget-gone', { state: 'not-reached' }),
  ], { complete: false, stoppedIn: 'list-one' });

  it('is read again element by element, screened or not; what does not come back is left out and no figure is sent', async () => {
    const rig = await applicationOf(run, RESTRICTED);
    rig.held.hidden = true;
    const answer = await rig.read();
    const shown = answer.shown();
    expect(shown.elements.map((item) => [item.key, item.state, item.matches.length])).toEqual([[entityViewKey(demoRef('widget-first')), 'screened', 1], [entityViewKey(demoRef('widget-second')), 'skipped', 0]]);
    expect(shown.coverage).toEqual({ complete: false });
    expect(answer.text).not.toMatch(/widget-gained|widget-gone|gadget-first|unresolved|stoppedIn/);
    expect(rig.screeningEvents().map((event) => event.detail)).toEqual([{ delivered: { items: 2 } }]);
    await rig.stop();
  });

  it('reads the source once, as one counted request, for the elements it shows and the values it screened', async () => {
    const rig = await applicationOf(runOf([demoMatched('widget-first'), demoElement('widget-second', SKIPPED)]), RESTRICTED);
    rig.held.hidden = true;
    expect((await rig.read()).shown().elements.map((item) => [item.state, item.matches.length])).toEqual([['screened', 1], ['skipped', 0]]);
    expect([rig.admitted.length, rig.held.loads]).toEqual([1, 1]);
    await rig.stop();
  });

  it('never shows as skipped an element that is gone by a later read', async () => {
    const rig = await applicationOf(runOf([demoMatched('widget-first')]), RESTRICTED);
    Object.assign(rig.held, { hidden: true, vanishing: true });
    const shown = (await rig.read()).shown();
    expect(shown.elements.map((item) => [item.key, item.state, item.matches.map((found) => found.entryId)])).toEqual([[entityViewKey(demoRef('widget-first')), 'screened', ['e-widget-first']]]);
    expect([rig.admitted.length, rig.held.loads]).toEqual([1, 1]);
    await rig.stop();
  });

  it('sends no figure where nothing it holds comes back', async () => {
    const rig = await applicationOf(runOf([element('unused', { key: JSON.stringify(['unresolved', 1]), entityType: undefined, state: 'skipped', skipReason: 'unavailable' })]), RESTRICTED);
    rig.held.hidden = true;
    const shown = (await rig.read()).shown();
    expect([shown.elements, shown.coverage]).toEqual([[], { complete: true }]);
    await rig.stop();
  });
});

describe('a screening read while the access to its source changes', () => {
  const run = runOf([demoMatched('widget-first'), demoElement('widget-second', SKIPPED)]);

  it.each([
    ['as the elements are read', true, { changeOnRead: true }],
    ['as the elements are read, with no type hidden', false, { changeOnRead: true }],
    ['between the decision of the check and that of its read', true, { changeAfter: 4 }],
  ])('is CONFLICT and sends nothing, where it changes %s', async (_label, hidden, change) => {
    const rig = await applicationOf(hidden ? run : runOf([demoMatched('widget-first'), demoElement('widget-second', SKIPPED)]), hidden ? RESTRICTED : {});
    Object.assign(rig.held, { hidden }, change);
    const answer = await rig.read();
    expect(answer).toMatchObject({ status: 409, code: 'CONFLICT', reason: 'read-access-changed' });
    expect(answer.text).not.toContain('list-one');
    expect(rig.screeningEvents()).toEqual([]);
    await rig.stop();
  });
});

describe('a screening that cannot be checked', () => {
  // nothing of it was screened, so the check of what it holds is its only read
  const skippedOnly = runOf([demoElement('widget-first', SKIPPED), demoElement('widget-second', SKIPPED)]);

  it.each([
    ['the source is unavailable', { failing: 'unavailable' as const }, 503, 'SOURCE_UNAVAILABLE'],
    ['the source does not answer in time', { failing: 'timeout' as const }, 504, 'QUERY_TIMEOUT'],
    ['the read cannot be audited', { auditRefused: true }, 503, 'AUDIT_UNAVAILABLE'],
  ])('is refused, sends nothing and is kept, where %s', async (_label, fault, status, code) => {
    const rig = await applicationOf(skippedOnly, RESTRICTED);
    Object.assign(rig.held, { hidden: true }, fault);
    const answer = await rig.read();
    expect(answer).toMatchObject({ status, code });
    expect(answer.text).not.toContain('widget-');
    expect(rig.screeningEvents()).toEqual([]);
    Object.assign(rig.held, { failing: undefined, auditRefused: false });
    expect((await rig.read()).shown().elements).toHaveLength(2);
    await rig.stop();
  });
});

describe('a screening read with no change of access and no hidden type', () => {
  it('is shown with its matches and every figure, the skipped element it holds not read', async () => {
    const rig = await applicationOf(runOf([demoMatched('widget-first'), demoElement('widget-gone', SKIPPED)]));
    const shown = (await rig.read()).shown();
    expect(shown.elements.map((item) => [item.state, item.matches.length])).toEqual([['screened', 1], ['skipped', 0]]);
    expect(shown.coverage).toMatchObject({ matches: { value: 1 }, skipped: { value: 1 }, complete: true });
    expect(rig.executor.calls.filter((call) => call.templateId.startsWith('entity-load'))).toHaveLength(1);
    await rig.stop();
  });
});
