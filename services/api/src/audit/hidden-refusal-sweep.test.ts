import { readFileSync } from 'node:fs';
import { edgeRefSegmentOf, errorResponseSchema, sourceLinkSegmentOf } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';
import type { AuditEvent, Seams } from '../seams/seams.js';
import { ROUTE_RULES } from './route-rules.js';

const mapping = hiddenMapping();
const ME = LOCAL_IDENTITY.principal.id;
const VAULT: Hidden = { entityTypes: ['vault'] };
const KEY = { 'idempotency-key': 'hidden-refusal-key-0001' };

interface Asked {
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly url: string;
  readonly payload?: object;
  readonly headers?: Record<string, string>;
}

const get = (url: string): Asked => ({ method: 'GET', url });
const post = (url: string, payload: object, headers: Record<string, string> = {}): Asked => ({ method: 'POST', url, payload, headers });
const ref = (entityType: string) => ({ entityType, stableId: 'v1' });
const onSource = (entityType: string) => ({ sourceId: 'demo', ...ref(entityType) });
/** The relationship is one every person sees, so only the type the step arrives at is in question. */
const definition = (arrivesAt: string, relationship = 'KNOWS') => ({ anchorType: 'person', steps: [{ relationshipTypes: [relationship], direction: 'out', arrivesAt }] });
const derivedEdge = (ruleId: string): Asked => get(`/v1/edges/${encodeURIComponent(edgeRefSegmentOf({ sourceId: 'demo', derived: { ruleId, from: onSource('person'), to: { ...onSource('person'), stableId: 'v2' } } }))}`);

const investigation = (entityType: string): Asked => post('/v1/investigations', { sourceId: 'demo', entity: onSource(entityType) });
const sourceLink = (entityType: string): Asked => get(`/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: onSource(entityType) }))}`);
const path = (to: string, relationship: string) => post('/v1/graph/paths', { sourceId: 'demo', from: { entityType: 'person', stableId: 'p1' }, to: { entityType: to, stableId: 'p2' }, relTypes: [relationship], maxHops: 3, limit: 5 });
const template = (id: string, params: object) => post(`/v1/templates/${id}/run`, { sourceId: 'demo', params: { ref: { entityType: 'person', stableId: 'p1' }, ...params } }, KEY);

/** What a request naming a type is asked, and whether its answer says the thing is not there (recorded whoever asks) or that the request is not valid (recorded only for a type that is hidden). */
interface TypeCase {
  readonly route: string;
  readonly action: string;
  readonly missing: 'not-found' | 'invalid';
  /** The event of a source link still says the type that was asked for. */
  readonly detailSaysType?: true;
  readonly ask: (entityType: string) => Asked;
}

const TYPE_CASES: readonly (readonly [string, TypeCase])[] = (
  [
    ['an expansion preview', { route: 'POST /v1/graph/preview-expansion', action: 'entity.degree_preview', missing: 'not-found', ask: (type) => post('/v1/graph/preview-expansion', { sourceId: 'demo', ref: ref(type) }) }],
    ['derived neighbors', { route: 'POST /v1/graph/derived-neighbors', action: 'entity.derived_rule_run', missing: 'not-found', ask: (type) => post('/v1/graph/derived-neighbors', { sourceId: 'demo', ref: ref(type) }) }],
    ['coverage', { route: 'POST /v1/graph/coverage', action: 'entity.degree_preview', missing: 'not-found', ask: (type) => post('/v1/graph/coverage', { sourceId: 'demo', entities: [{ ref: onSource(type), loadedRelationships: 0, loadedQuality: 'exact' }] }) }],
    ['a source link to a type', { route: 'GET /v1/source-links/:ref', action: 'source.link', missing: 'not-found', detailSaysType: true, ask: sourceLink }],
    ['a template anchor', { route: 'POST /v1/templates/:id/run', action: 'entity.shared_attribute_run', missing: 'not-found', ask: (type) => post('/v1/templates/shared-attribute/run', { sourceId: 'demo', params: { ref: ref(type), attributeType: 'item', via: 'OWNS' } }, KEY) }],
    ['an expand to a neighbor type', { route: 'POST /v1/graph/expand', action: 'graph.expand', missing: 'invalid', ask: (type) => post('/v1/graph/expand', { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' }, neighborTypes: [type] }) }],
    ['a search of a type', { route: 'POST /v1/search/entities', action: 'entity.search', missing: 'invalid', ask: (type) => post('/v1/search/entities', { sourceId: 'demo', text: 'abc', entityTypes: [type] }) }],
    ['more of a search of a type', { route: 'POST /v1/search/entities/more', action: 'entity.search', missing: 'invalid', ask: (type) => post('/v1/search/entities/more', { sourceId: 'demo', text: 'abc', group: 'exact', cursor: 'a-cursor', entityTypes: [type] }) }],
    ['a pattern run', { route: 'POST /v1/patterns/run', action: 'pattern.run', missing: 'invalid', ask: (type) => post('/v1/patterns/run', { sourceId: 'demo', definition: definition(type), anchor: { entityType: 'person', stableId: 'p1' } }, KEY) }],
    ['a pattern validation', { route: 'POST /v1/patterns/validate', action: 'pattern.validate', missing: 'invalid', ask: (type) => post('/v1/patterns/validate', { sourceId: 'demo', definition: definition(type) }) }],
    ['a pattern preview', { route: 'POST /v1/patterns/preview', action: 'pattern.preview', missing: 'invalid', ask: (type) => post('/v1/patterns/preview', { sourceId: 'demo', definition: definition(type) }) }],
  ] satisfies readonly (readonly [string, TypeCase])[]
);

const SOURCE_CASES = [
  { route: 'GET /v1/sources/:id/profile', action: 'source.profile', ask: (sourceId: string) => get(`/v1/sources/${sourceId}/profile`) },
  { route: 'GET /v1/templates', action: 'template.list', ask: (sourceId: string) => get(`/v1/templates?sourceId=${sourceId}`) },
  { route: 'GET /v1/lookup/destinations', action: 'lookup.destinations', ask: (sourceId: string) => get(`/v1/lookup/destinations?sourceId=${sourceId}`) },
];

/** The requests that reach the gate, or a check like its own: `plain` is what is recorded for a type no source declares where nothing is hidden from the person. */
const GATE_CASES = [
  { name: 'an investigation opened on a type', route: 'POST /v1/investigations', ask: investigation, hidden: 'vault', undeclared: 'cellar', plain: [] },
  { name: 'a path to a type', route: 'POST /v1/graph/paths', ask: (type: string) => path(type, 'KNOWS'), hidden: 'vault', undeclared: 'cellar', plain: ['refused'] },
  { name: 'a path over a relationship type', route: 'POST /v1/graph/paths', ask: (relationship: string) => path('person', relationship), hidden: 'OPENS', undeclared: 'LOCKS', plain: ['refused'] },
  { name: 'linked entities of a type', route: 'POST /v1/templates/:id/run', ask: (type: string) => template('linked-entities', { targetType: type, via: ['KNOWS'], direction: 'out', maxHops: 1 }), hidden: 'vault', undeclared: 'cellar', plain: ['refused'] },
  { name: 'linked entities over a relationship type', route: 'POST /v1/templates/:id/run', ask: (relationship: string) => template('linked-entities', { targetType: 'person', via: [relationship], direction: 'out', maxHops: 1 }), hidden: 'OPENS', undeclared: 'LOCKS', plain: ['refused'] },
  { name: 'a shared attribute of a type', route: 'POST /v1/templates/:id/run', ask: (type: string) => template('shared-attribute', { attributeType: type, via: 'OWNS' }), hidden: 'vault', undeclared: 'cellar', plain: ['refused'] },
  { name: 'a shared attribute over a relationship type', route: 'POST /v1/templates/:id/run', ask: (relationship: string) => template('shared-attribute', { attributeType: 'item', via: relationship }), hidden: 'OPENS', undeclared: 'LOCKS', plain: ['refused'] },
];

/** The routes that have their case below, or in the suite named here. */
const STORED_CASES = ['GET /v1/edges/:ref', 'POST /v1/patterns/:id/run', 'POST /v1/patterns', 'PUT /v1/patterns/:id', 'POST /v1/patterns/:id/copy'];
const ELSEWHERE = [{ route: 'DELETE /v1/patterns/:id', file: '../patterns/saved-pattern-withheld.test.ts', title: 'answers every request about another person’s withheld shared pattern as not found, with nothing written or read' }, { route: 'POST /v1/lookup/prepare', file: '../lookup/prepare.test.ts', title: 'answers a hidden type as one the source does not declare where %s, with one denied event, no read and no approval' }];

const down: Seams['audit'] = { record: () => Promise.reject(new Error('the writer is down')) };
/** A writer that takes an event and never says it is stored, as a very slow one would. */
const held: Seams['audit'] = { record: () => new Promise<void>(() => undefined) };
const quiet: Seams['audit'] = { record: () => Promise.resolve() };
const UNAVAILABLE = { status: 503, body: { code: 'AUDIT_UNAVAILABLE' } };

/** `no answer` when the request has not been answered in far longer than any answer of the rig takes. */
const within = <T>(answer: Promise<T>): Promise<T | 'no answer'> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'no answer'>((resolve) => {
    timer = setTimeout(() => resolve('no answer'), 2_000);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
};

async function started(policy: Seams['policy'], audit?: Seams['audit'], options: Parameters<typeof startSearchApp>[0] = {}) {
  const rig = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy, ...(audit === undefined ? {} : { audit }), ...options });
  const answer = async (asked: Asked) => {
    const response = await rig.app.inject({ method: asked.method, url: asked.url, headers: { accept: 'application/json', ...asked.headers }, ...(asked.payload === undefined ? {} : { payload: asked.payload }) });
    const failed = errorResponseSchema.safeParse(response.json());
    return { status: response.statusCode, body: failed.success ? { code: failed.data.error.code, details: failed.data.error.details } : response.json() };
  };
  return { ...rig, answer };
}

const restricted = (hidden: Hidden = VAULT) => restrictingPolicy({ [ME]: hidden });
const recorded = (events: readonly AuditEvent[]) => events.map((event) => [event.action, event.result]);

async function asked(request: Asked, policy: Seams['policy'], audit?: Seams['audit'], options?: Parameters<typeof startSearchApp>[0]) {
  const rig = await started(policy, audit, options);
  const answer = await rig.answer(request);
  await rig.app.close();
  return { answer, events: rig.events, statements: rig.executor.calls.length };
}

describe('the routes that record a refusal of something hidden', () => {
  it('each have a case here, and no case is for another route', () => {
    const marked = Object.entries(ROUTE_RULES).flatMap(([route, rule]) => (rule.refusesHidden === undefined ? [] : [`${route} ${rule.refusesHidden}`]));
    const typed = [...TYPE_CASES.map(([, entry]) => entry.route), ...GATE_CASES.map((entry) => entry.route), ...STORED_CASES, ...ELSEWHERE.map((entry) => entry.route)];
    const covered = [...SOURCE_CASES.map((entry) => `${entry.route} source`), ...[...new Set(typed)].map((route) => `${route} type`)];
    expect(marked.sort()).toEqual(covered.sort());
    for (const { file, title } of ELSEWHERE) expect(readFileSync(new URL(file, import.meta.url), 'utf8')).toContain(title);
  });
});

describe.each(SOURCE_CASES)('$route for a source the person may not read', ({ action, ask }) => {
  const refusing: Seams['policy'] = { ...restrictingPolicy({}), decideSource: () => Promise.resolve({ allowed: false, reason: 'no-grant' }) };

  it('records one denied event, which names the source only when it is configured, and reads nothing', async () => {
    const hidden = await asked(ask('demo'), refusing);
    const unknown = await asked(ask('nowhere'), refusing);
    expect(hidden.answer).toEqual(unknown.answer);
    expect([hidden.answer.status, hidden.statements]).toEqual([404, 0]);
    expect(recorded(hidden.events)).toEqual([[action, 'denied']]);
    expect(hidden.events[0]?.sourceId).toBe('demo');
    expect(recorded(unknown.events)).toEqual([[action, 'denied']]);
    expect(unknown.events[0]).not.toHaveProperty('sourceId');
  });

  it('answers the same when the event cannot be written', async () => {
    expect((await asked(ask('demo'), refusing, down)).answer).toEqual((await asked(ask('demo'), refusing)).answer);
  });
});

describe.each(TYPE_CASES)('%s that names a type', (_name, { action, missing, detailSaysType, ask }) => {
  it('records one denied event for a hidden type, naming no type, and reads nothing', async () => {
    const { events, statements } = await asked(ask('vault'), restricted());
    expect(recorded(events)).toEqual([[action, 'denied']]);
    expect(JSON.stringify({ ...events[0], action: '', ...(detailSaysType === true ? { detail: undefined } : {}) })).not.toContain('vault');
    expect(statements).toBe(0);
  });

  it.each([
    ['something is hidden from the person', VAULT, 'denied'],
    ['nothing is hidden from the person', {}, 'refused'],
  ])('answers a type the source does not declare as a hidden one when %s', async (_case, hidden, result) => {
    const undeclared = await asked(ask('cellar'), restricted(hidden));
    const asHidden = await asked(ask('vault'), restricted());
    expect(undeclared.answer.status).toBe(missing === 'not-found' ? 404 : asHidden.answer.status);
    expect(JSON.stringify(undeclared.answer).replaceAll('cellar', 'vault')).toBe(JSON.stringify(asHidden.answer));
    expect(recorded(undeclared.events)).toEqual(missing === 'not-found' ? [[action, result]] : []);
  });

  it('answers a hidden type as one the source does not declare when the event cannot be written, which where the answer is not found is that the audit is unavailable', async () => {
    const [asHidden, undeclared] = [await asked(ask('vault'), restricted(), down), await asked(ask('cellar'), restricted(), down)];
    if (missing === 'not-found') expect(asHidden.answer).toMatchObject(UNAVAILABLE);
    else expect(asHidden.answer).toEqual((await asked(ask('vault'), restricted())).answer);
    expect(JSON.stringify(undeclared.answer).replaceAll('cellar', 'vault')).toBe(JSON.stringify(asHidden.answer));
  });

  it('answers without waiting for the queued writer, however slow it is, so the time taken says nothing', async () => {
    const answers = await Promise.all(['vault', 'cellar'].map((type) => within(asked(ask(type), restricted(), undefined, { audit: held, readAudit: quiet }))));
    for (const answer of answers) expect(answer).not.toBe('no answer');
  });
});

/** Each route that answers `NOT_FOUND`, asked for a type, and for a record the source does not hold where the route answers `NOT_FOUND` for one. */
const PARITY_CASES: readonly (readonly [string, (entityType: string) => Asked, 'not found for a missing record' | 'answers for a missing record'])[] = [
  ['an entity read', (type) => get(`/v1/entities/demo/${type}/v1`), 'not found for a missing record'],
  ['an entity lookup by reference', (type) => post('/v1/entities/lookup', { sourceId: 'demo', ref: ref(type) }), 'not found for a missing record'],
  ['an entity lookup by value', (type) => post('/v1/entities/lookup', { sourceId: 'demo', value: { entityType: type, value: 'v1' } }), 'not found for a missing record'],
  ['a stored edge', (type) => get(`/v1/edges/${encodeURIComponent(edgeRefSegmentOf({ sourceId: 'demo', type: 'OWNS', from: 'person', to: type === 'person' ? 'item' : type, stableId: 'k1' }))}`), 'not found for a missing record'],
  ['an expansion preview', (type) => post('/v1/graph/preview-expansion', { sourceId: 'demo', ref: ref(type) }), 'not found for a missing record'],
  ['derived neighbors', (type) => post('/v1/graph/derived-neighbors', { sourceId: 'demo', ref: ref(type) }), 'not found for a missing record'],
  ['coverage', (type) => post('/v1/graph/coverage', { sourceId: 'demo', entities: [{ ref: onSource(type), loadedRelationships: 0, loadedQuality: 'exact' }] }), 'answers for a missing record'],
  ['a path', (type) => path(type, 'KNOWS'), 'not found for a missing record'],
  ['a template anchor', (type) => post('/v1/templates/shared-attribute/run', { sourceId: 'demo', params: { ref: ref(type), attributeType: 'item', via: 'OWNS' } }, KEY), 'not found for a missing record'],
  ['an opened investigation', investigation, 'not found for a missing record'],
  ['a source link', sourceLink, 'not found for a missing record'],
];

describe.each(PARITY_CASES)('%s with the audit store down', (_name, ask, records) => {
  const nothingThere: Parameters<typeof startSearchApp>[0] = { rows: [], held: [] };
  const twins = async (types: readonly string[], audit?: Seams['audit'], options?: Parameters<typeof startSearchApp>[0]) => (await Promise.all(types.map((type) => asked(ask(type), restricted(), audit, { ...nothingThere, ...options })))).map(({ answer }) => answer);
  /** A hidden type, an undeclared one and a record the source does not hold. */
  const ALL = ['vault', 'cellar', 'person'];
  const NOT_FOUND = records === 'not found for a missing record' ? ALL : ['vault', 'cellar'];

  it('says that the audit is unavailable for a hidden type, an undeclared one and a missing record alike', async () => {
    for (const answer of await twins(ALL, down)) expect(answer).toMatchObject(UNAVAILABLE);
  });

  it('answers each of them as not found while the store works', async () => {
    for (const answer of await twins(NOT_FOUND)) expect(answer).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
  });

  it('writes the event of a refusal on the writer that is awaited', async () => {
    for (const answer of await twins(ALL, undefined, { readAudit: down })) expect(answer).toMatchObject(UNAVAILABLE);
  });
});

describe.each(GATE_CASES)('$name', ({ ask, hidden, undeclared, plain }) => {
  const policy = () => restricted(hidden === 'vault' ? VAULT : { relationshipTypes: [hidden] });

  it('records one denied event where the name is hidden, and answers one the source does not declare the same way', async () => {
    const [asHidden, unknown] = [await asked(ask(hidden), policy()), await asked(ask(undeclared), restricted({}))];
    expect(asHidden.events.map((event) => event.result)).toEqual(['denied']);
    expect(unknown.events.map((event) => event.result)).toEqual(plain);
    expect(asHidden.answer).toEqual((await asked(ask(undeclared), policy())).answer);
    expect([asHidden.statements, unknown.statements]).toEqual([0, 0]);
  });
});

/** A person who saves a pattern that arrives at a vault, and then loses that type. */
async function savedThenHidden() {
  const hidden: Record<string, Hidden> = {};
  const rig = await started(restrictingPolicy(hidden));
  const save = (name: string, arrivesAt: string, relationship: string) => rig.answer(post('/v1/patterns', { sourceId: 'demo', kind: 'definition', name, definition: definition(arrivesAt, relationship) }));
  const saved = await save('To a vault', 'vault', 'OPENS');
  expect(saved.status).toBe(201);
  const lose = () => {
    hidden[ME] = VAULT;
    rig.events.length = 0;
  };
  return { ...rig, save, lose, id: String(Reflect.get(saved.body as object, 'id')) };
}

describe('saving, changing and copying a pattern that names a hidden type', () => {
  it('records a denied event for each, and none for a type no source declares', async () => {
    const rig = await savedThenHidden();
    const plain = await rig.save('To a person', 'person', 'KNOWS');
    const change = (arrivesAt: string) => rig.answer({ method: 'PUT', url: `/v1/patterns/${String(Reflect.get(plain.body as object, 'id'))}`, payload: { expectedVersion: 1, definition: definition(arrivesAt) } });
    rig.lose();
    expect([(await rig.save('Another', 'cellar', 'KNOWS')).status, (await change('cellar')).status]).toEqual([400, 400]);
    expect(recorded(rig.events)).toEqual([]);
    expect([(await rig.save('Another', 'vault', 'KNOWS')).status, (await change('vault')).status]).toEqual([400, 400]);
    expect(recorded(rig.events)).toEqual([['pattern.save', 'denied'], ['pattern.change', 'denied']]);
    rig.events.length = 0;
    expect((await rig.answer({ method: 'PUT', url: `/v1/patterns/${rig.id}`, payload: { expectedVersion: 1, name: 'Renamed' } })).status).toBe(404);
    expect((await rig.answer(post(`/v1/patterns/${rig.id}/copy`, {}))).status).toBe(404);
    expect(recorded(rig.events)).toEqual([['pattern.change', 'denied'], ['pattern.copy', 'denied']]);
    await rig.app.close();
  });
});

describe.each([
  ['through a hidden type', 'through-vault', ['edge.derived_support', 'denied']],
  ['of no rule of the source', 'through-nothing', undefined],
] as const)('a derived edge %s', (_name, ruleId, event) => {
  it('is refused the same way with the writer down, with a denied event only for a hidden rule', async () => {
    const { answer, events, statements } = await asked(derivedEdge(ruleId), restricted());
    expect([answer.status, statements]).toEqual([400, 0]);
    expect(recorded(events)).toEqual(event === undefined ? [] : [event]);
    expect((await asked(derivedEdge(ruleId), restricted(), down)).answer).toEqual(answer);
  });
});

describe.each([
  ['a template run from a hidden anchor', post('/v1/templates/shared-attribute/run', { sourceId: 'demo', params: { ref: ref('vault'), attributeType: 'item', via: 'OWNS' } }, KEY), 404, 'entity.shared_attribute_run'],
  ['a pattern run that arrives at a hidden type', post('/v1/patterns/run', { sourceId: 'demo', definition: definition('vault', 'OPENS'), anchor: { entityType: 'person', stableId: 'p1' } }, KEY), 400, 'pattern.run'],
] as const)('a repeat of %s', (_name, request, status, action) => {
  it('answers as the first did and records the same denied event again, with the writers working or failing', async () => {
    const rig = await started(restricted());
    const [first, second] = [await rig.answer(request), await rig.answer(request)];
    expect(second).toEqual(first);
    expect(first.status).toBe(status);
    expect(rig.events).toEqual([rig.events[0], { ...rig.events[0], traceId: expect.any(String) }]);
    expect(recorded(rig.events)).toEqual([[action, 'denied'], [action, 'denied']]);
    await rig.app.close();
    let working = true;
    const failing = await started(restricted(), { record: () => (working ? Promise.resolve() : Promise.reject(new Error('the writer is down'))) }, { readAudit: quiet });
    const before = await failing.answer(request);
    working = false;
    expect(await failing.answer(request)).toEqual(before);
    await failing.app.close();
  });
});

describe('a repeat of a refused pattern run after the person lost the source', () => {
  it.each(['vault', 'nothing'])('answers not found, whether the type it named, %s, is hidden from them or not declared', async (type) => {
    const base = restricted();
    let lost = false;
    const rig = await started({ ...base, decideSource: (request) => (lost ? Promise.resolve({ allowed: false as const, reason: 'no-grant' as const }) : (base.decideSource?.(request) ?? Promise.reject(new Error('the policy decides on sources')))) });
    const request = post('/v1/patterns/run', { sourceId: 'demo', definition: definition(type, 'OPENS'), anchor: { entityType: 'person', stableId: 'p1' } }, KEY);
    expect((await rig.answer(request)).status).toBe(400);
    lost = true;
    expect(await rig.answer(request)).toEqual({ status: 404, body: { code: 'NOT_FOUND', details: undefined } });
    await rig.app.close();
  });
});

describe('a stored thing that names a type hidden since', () => {
  it('answers a saved pattern run, a preset run and a derived edge without waiting for the queued writer', async () => {
    const hidden: Record<string, Hidden> = {};
    let stuck = false;
    const rig = await started(restrictingPolicy(hidden), { record: (event) => (stuck ? held.record(event) : Promise.resolve()) }, { readAudit: quiet });
    const saved = await rig.answer(post('/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'To a vault', definition: definition('vault', 'OPENS') }));
    expect(saved.status).toBe(201);
    hidden[ME] = VAULT;
    stuck = true;
    const anchored = { sourceId: 'demo', params: { ref: { entityType: 'person', stableId: 'p1' } } };
    const answers = await Promise.all([post(`/v1/patterns/${Reflect.get(saved.body as object, 'id')}/run`, {}, KEY), post('/v1/templates/own-vault/run', anchored, { 'idempotency-key': 'hidden-refusal-key-0004' }), derivedEdge('through-vault')].map((request) => within(rig.answer(request))));
    for (const answer of answers) expect(answer).not.toBe('no answer');
    await rig.app.close();
  });

  it('records a denied event for a saved pattern run and a preset run, and none for a preset the source does not have', async () => {
    const hidden: Record<string, Hidden> = {};
    const rig = await started(restrictingPolicy(hidden));
    const saved = await rig.answer(post('/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'To a vault', definition: definition('vault', 'OPENS') }));
    expect(saved.status).toBe(201);
    hidden[ME] = VAULT;
    rig.events.length = 0;
    const run = await rig.answer(post(`/v1/patterns/${Reflect.get(saved.body as object, 'id')}/run`, {}, KEY));
    expect(run).toMatchObject({ status: 200, body: { status: 'unavailable' } });
    expect(recorded(rig.events)).toEqual([['pattern.run', 'denied']]);
    const anchored = { sourceId: 'demo', params: { ref: { entityType: 'person', stableId: 'p1' } } };
    rig.events.length = 0;
    expect((await rig.answer(post('/v1/templates/own-vault/run', anchored, { 'idempotency-key': 'hidden-refusal-key-0002' }))).status).toBe(404);
    expect(recorded(rig.events)).toEqual([['entity.shared_attribute_run', 'denied']]);
    rig.events.length = 0;
    expect((await rig.answer(post('/v1/templates/own-nothing/run', anchored, { 'idempotency-key': 'hidden-refusal-key-0003' }))).status).toBe(404);
    expect(recorded(rig.events)).toEqual([]);
    expect(rig.executor.calls).toEqual([]);
    await rig.app.close();
  });
});
