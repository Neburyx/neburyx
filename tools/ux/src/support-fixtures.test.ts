import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coverageResponseSchema, degreePreviewSchema, derivedNeighborsResponseSchema, errorBodySchema, errorResponseSchema, investigationResponseSchema, readRefsResponseSchema, sourceProfileSchema, sourcesResponseSchema, type GraphEdge } from '@neburyx/contracts';
import { INSURANCE_SOURCE, serveOptions, type ServeMode } from './serve-options.ts';
import { derivedNeighborsOf, FIXTURE_NAMES, makeFixture, PERSONAL_AMOUNT, WINDOW_EDGE, WINDOW_END } from './support-fixtures.ts';
import { createSupportServer } from './support-server.ts';

let folder = '';
let closing: (() => Promise<void>) | undefined;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'ux-fixtures-'));
  writeFileSync(join(folder, 'index.html'), '<!doctype html><title>app</title>');
});

afterEach(async () => {
  await closing?.();
  closing = undefined;
  rmSync(folder, { recursive: true, force: true });
});

async function start(mode: ServeMode): Promise<string> {
  const server: Server = createSupportServer(serveOptions(folder, mode));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closing = () => new Promise<void>((done) => void server.close(() => done()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server is not listening on a port');
  return `http://127.0.0.1:${address.port}`;
}

const post = (base: string, path: string, body: unknown): Promise<Response> => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

/** The investigation a fixture opened, from the support server's own answer, which has no contract of its own. */
async function investigationIdOf(opened: Response): Promise<string> {
  const body: unknown = await opened.json();
  const id: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'investigationId') : undefined;
  if (typeof id !== 'string') throw new Error(`FIXTURE_NOT_OPENED: ${JSON.stringify(body)}`);
  return id;
}

/** The status and the code of a refusal, whose body must be the API's error envelope as the client checks it. */
async function refusalOf(answer: Promise<Response>): Promise<readonly [number, string]> {
  const settled = await answer;
  const body: unknown = await settled.json();
  errorResponseSchema.parse(body);
  return [settled.status, errorBodySchema.parse(body).error.code];
}

/** The relationships loaded at an entity as the client counts them for coverage: a stored relationship once at each of its ends, an aggregate by its members. */
function endsAt(edges: readonly GraphEdge[], ref: { readonly entityType: string; readonly stableId: string }): number {
  const at = (end: { readonly entityType: string; readonly stableId: string }): number => (end.entityType === ref.entityType && end.stableId === ref.stableId ? 1 : 0);
  return edges.filter((edge) => edge.semantics === 'stored').reduce((sum, edge) => sum + ('aggregate' in edge.ref ? (edge.memberCount?.value ?? 0) : 1) * (at(edge.from) + at(edge.to)), 0);
}

/** Every reference a fixture's draft loads, as the page asks for them again. */
function askAgain(sourceId: string, edges: readonly GraphEdge[], nodes: readonly { readonly ref: { readonly entityType: string; readonly stableId: string } }[], mask = false): unknown {
  return {
    sourceId,
    mask,
    entities: nodes.map((node) => ({ sourceId, entityType: node.ref.entityType, stableId: node.ref.stableId })),
    edges: edges.flatMap((edge) => ('stableId' in edge.ref ? [edge.ref] : [])),
    aggregates: edges.flatMap((edge) => ('aggregate' in edge.ref ? [edge.ref] : [])),
    derived: edges.flatMap((edge) => ('derived' in edge.ref ? [edge.ref] : [])),
  };
}

describe.each([
  ['the banking pack', '', 'banking-demo'],
  ['the insurance pack', 'insurance', INSURANCE_SOURCE],
] as const)('the named fixtures on %s', (_pack, mode, sourceId) => {
  it('open an investigation whose draft loads the fixture, and the source answers its reads from it, under the mask too', async () => {
    const base = await start(mode);
    const profile = await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json();
    for (const name of FIXTURE_NAMES) {
      const opened = await post(base, '/__support/fixture', { name, sourceId });
      expect(opened.status).toBe(200);
      const investigationId = await investigationIdOf(opened);
      const { draft } = investigationResponseSchema.parse(await (await fetch(`${base}/v1/investigations/${investigationId}`)).json());
      const fixture = makeFixture(name, sourceId, profile, false);
      expect(draft.queryContext.loaded.nodes).toHaveLength(fixture.loadedNodes.length);
      expect(draft.queryContext.loaded.edges).toHaveLength(fixture.edges.length);
      const read = readRefsResponseSchema.parse(await (await post(base, '/v1/graph/read-refs', askAgain(sourceId, fixture.edges, fixture.loadedNodes))).json());
      expect(read.nodes.map((node) => node.ref)).toEqual(fixture.loadedNodes.map((node) => node.ref));
      expect(read.edges.map((edge) => edge.ref)).toEqual(fixture.edges.map((edge) => edge.ref));
      expect(read.missing).toEqual({ entities: [], edges: [] });
      const masked = readRefsResponseSchema.parse(await (await post(base, '/v1/graph/read-refs', askAgain(sourceId, [], fixture.loadedNodes, true))).json());
      expect(masked.nodes.flatMap((node) => node.properties).filter((property) => property.dataClass === 'name').every((property) => property.masked && property.value === '•••')).toBe(true);
    }
  });

  it('hold what each state needs: every property kind with empty and personal values (T1), disagreeing units (T6)', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t1 = makeFixture('T1', sourceId, profile, false);
    const classes = new Set(t1.nodes.flatMap((node) => node.properties.map((property) => property.dataClass)));
    for (const kind of ['text', 'number', 'date', 'dateTime', 'boolean']) expect(classes).toContain(kind);
    expect(t1.nodes.some((node) => node.properties.length < (profile.entityTypes.find((entry) => entry.type === node.ref.entityType)?.properties.length ?? 0))).toBe(true);
    expect(new Set(t1.nodes.map((node) => node.ref.entityType)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(t1.edges.map((edge) => edge.type)).size).toBeGreaterThanOrEqual(2);
    const t6 = makeFixture('T6', sourceId, profile, false);
    // two types of the loaded entities list one property, each with its own unit, and their entities hold a value of it
    const loadedTypes = new Set(t6.nodes.map((node) => node.ref.entityType));
    const unitsOf = t6.profile.entityTypes.filter((entry) => loadedTypes.has(entry.type)).flatMap((entry) => Object.entries(entry.propertyDisplay ?? {}).flatMap(([key, display]) => (display.unit === undefined ? [] : [{ key, type: entry.type, unit: display.unit }])));
    expect(unitsOf.map((entry) => entry.unit).sort()).toEqual(['u1', 'u2']);
    expect(new Set(unitsOf.map((entry) => entry.key)).size).toBe(1);
    for (const { key, type } of unitsOf) expect(t6.nodes.filter((node) => node.ref.entityType === type).some((node) => node.properties.some((property) => property.key === key && typeof property.value === 'number'))).toBe(true);
  });

  it('fill a title the profile builds from personal data from the entity\'s own values, masked when the value is masked, and leave every other title as the type and the stable ID', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    for (const mask of [false, true]) {
      const t1 = makeFixture('T1', sourceId, profile, mask);
      for (const node of t1.nodes) {
        const entry = profile.entityTypes.find((candidate) => candidate.type === node.ref.entityType);
        const personal = entry?.titleUsesPii === true && (entry.pii.some((key) => entry.title.includes(`{${key}}`)));
        if (!personal) expect(node.display.title).toBe(`${entry?.displayName ?? node.ref.entityType} ${node.ref.stableId}`);
        else expect(node.display.title).toBe(mask ? '•••' : (node.properties.find((property) => entry.title.includes(`{${property.key}}`))?.value ?? ''));
      }
    }
  });

  it('T2: relationships observed a millisecond before each edge of the window, on it and after it', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const times = makeFixture('T2', sourceId, profile, false).edges.flatMap((edge) => (edge.observedAt === undefined ? [] : [Date.parse(edge.observedAt)]));
    for (const edge of [WINDOW_EDGE, WINDOW_END]) expect(times.filter((time) => Math.abs(time - Date.parse(edge)) <= 1).sort((one, other) => one - other)).toEqual([-1, 0, 1].map((step) => Date.parse(edge) + step));
  });

  it('T3: one relationship between two entities of one loaded type, so a collapsed card of that type holds it', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t3 = makeFixture('T3', sourceId, profile, false);
    const loaded = new Set(t3.loadedNodes.map((node) => JSON.stringify(node.ref)));
    const inside = t3.edges.filter((edge) => edge.from.entityType === edge.to.entityType && edge.from.stableId !== edge.to.stableId);
    expect(inside).toHaveLength(1);
    for (const edge of inside) expect([loaded.has(JSON.stringify(edge.from)), loaded.has(JSON.stringify(edge.to))]).toEqual([true, true]);
  });

  it('T4: an aggregate with an exact member count and a rule-derived relationship beside stored ones', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t4 = makeFixture('T4', sourceId, profile, false);
    expect(t4.edges.some((edge) => 'stableId' in edge.ref)).toBe(true);
    expect(t4.edges.some((edge) => 'aggregate' in edge.ref && edge.memberCount?.quality === 'exact')).toBe(true);
    expect(t4.edges.some((edge) => edge.semantics === 'derived' && 'derived' in edge.ref)).toBe(true);
  });

  it('T5: one entity left unloaded, the far end of a loaded relationship, and a relationship the source holds and the draft does not load, which a preview counts', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t5 = makeFixture('T5', sourceId, profile, false);
    const loaded = new Set(t5.loadedNodes.map((node) => JSON.stringify(node.ref)));
    expect(t5.loadedNodes).toHaveLength(t5.nodes.length - 1);
    expect(t5.edges.filter((edge) => !loaded.has(JSON.stringify(edge.to)))).toHaveLength(1);
    expect(t5.unloadedEdges).toHaveLength(1);
    const [held] = t5.unloadedEdges;
    if (held === undefined) throw new Error('NO_UNLOADED_RELATIONSHIP');
    await post(base, '/__support/fixture', { name: 'T5', sourceId });
    const preview = degreePreviewSchema.parse(await (await post(base, '/v1/graph/preview-expansion', { sourceId, ref: { entityType: held.from.entityType, stableId: held.from.stableId } })).json());
    expect(preview.total.value).toBe(endsAt(t5.edges, held.from) + endsAt([held], held.from));
    const read = readRefsResponseSchema.parse(await (await post(base, '/v1/graph/read-refs', askAgain(sourceId, t5.edges, t5.loadedNodes))).json());
    expect(read.edges.map((edge) => JSON.stringify(edge.ref))).not.toContain(JSON.stringify(held.ref));
    await post(base, '/__support/reset', {});
  });

  it('answers a rule-derived neighbor run from the fixture: one result per rule from the entity\'s type, with its derived relationships there and an exact count', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t4 = makeFixture('T4', sourceId, profile, false);
    const derived = t4.edges.find((edge) => edge.semantics === 'derived');
    if (derived === undefined) throw new Error('NO_DERIVED_RELATIONSHIP');
    await post(base, '/__support/fixture', { name: 'T4', sourceId });
    const ref = { entityType: derived.from.entityType, stableId: derived.from.stableId };
    const answer = derivedNeighborsResponseSchema.parse(await (await post(base, '/v1/graph/derived-neighbors', { sourceId, ref })).json());
    expect(answer.ref).toEqual({ sourceId, ...ref });
    expect(answer.results.map((result) => result.ruleId)).toEqual(profile.derivedRules.filter((rule) => rule.from === ref.entityType).map((rule) => rule.id));
    const own = answer.results.find((result) => result.ruleId === derived.derivation?.ruleId);
    expect(own?.count).toEqual({ value: 1, quality: 'exact', scope: 'derived:neighbors' });
    expect(own?.edges.map((edge) => JSON.stringify(edge.ref))).toEqual([JSON.stringify(derived.ref)]);
    expect(own?.nodes.map((node) => JSON.stringify(node.ref)).sort()).toEqual([JSON.stringify(derived.from), JSON.stringify(derived.to)].sort());
    if (derived.from.entityType === derived.to.entityType && 'derived' in derived.ref) {
      const far = { entityType: derived.to.entityType, stableId: derived.to.stableId };
      const turned = derivedNeighborsResponseSchema.parse(await (await post(base, '/v1/graph/derived-neighbors', { sourceId, ref: far })).json()).results.find((result) => result.ruleId === derived.derivation?.ruleId);
      expect(turned?.edges).toHaveLength(1);
      expect(turned?.edges[0]?.from).toEqual(derived.to);
      expect(turned?.edges[0]?.to).toEqual(derived.from);
      expect(turned?.edges[0]?.ref).toEqual({ sourceId, derived: { ruleId: derived.ref.derived.ruleId, from: derived.ref.derived.to, to: derived.ref.derived.from } });
      // the turned reference is the one the page saves, so a read again must find it
      const again = readRefsResponseSchema.parse(await (await post(base, '/v1/graph/read-refs', { sourceId, mask: false, entities: [], edges: [], aggregates: [], derived: [turned?.edges[0]?.ref] })).json());
      expect(again.edges.map((edge) => edge.ref)).toEqual([turned?.edges[0]?.ref]);
      expect(again.missing.edges).toEqual([]);
    }
    const derivedRefusal = (body: unknown, query = '') => refusalOf(post(base, `/v1/graph/derived-neighbors${query}`, body));
    expect(await derivedRefusal({ sourceId, ref: { entityType: 'no-such-type', stableId: 'x' } })).toEqual([404, 'NOT_FOUND']);
    expect(await derivedRefusal({ sourceId, ref: { entityType: ref.entityType, stableId: 'no-such-entity' } })).toEqual([404, 'NOT_FOUND']);
    expect(await derivedRefusal({ sourceId })).toEqual([400, 'INVALID_REQUEST']);
    const ruleless = profile.entityTypes.find((entry) => !profile.derivedRules.some((rule) => rule.from === entry.type));
    if (ruleless !== undefined) {
      const lone = { entityType: ruleless.type, stableId: 'no-such-entity' };
      expect(derivedNeighborsResponseSchema.parse(await (await post(base, '/v1/graph/derived-neighbors', { sourceId, ref: lone })).json())).toEqual({ ref: { sourceId, ...lone }, results: [] });
    }
    expect(await derivedRefusal({ sourceId, ref }, '?extra=1')).toEqual([400, 'INVALID_REQUEST']);
    await post(base, '/__support/reset', {});
    expect((await post(base, '/v1/graph/derived-neighbors', { sourceId, ref })).status).toBe(405);
  });

  it('answers coverage from the previews it served: unknown before a preview, then the total less what is loaded, and unknown again after a reset', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t5 = makeFixture('T5', sourceId, profile, false);
    const [held] = t5.unloadedEdges;
    if (held === undefined) throw new Error('NO_UNLOADED_RELATIONSHIP');
    const ref = { entityType: held.from.entityType, stableId: held.from.stableId };
    const ask = { sourceId, entities: [{ ref: { sourceId, ...ref }, loadedRelationships: endsAt(t5.edges, held.from), loadedQuality: 'exact' }] };
    const coverage = async () => coverageResponseSchema.parse(await (await post(base, '/v1/graph/coverage', ask)).json());
    await post(base, '/__support/fixture', { name: 'T5', sourceId });
    expect(await coverage()).toEqual({ notRetrieved: { quality: 'unknown', scope: 'not yet retrieved' }, uncounted: 1 });
    await post(base, '/v1/graph/preview-expansion', { sourceId, ref });
    expect(await coverage()).toEqual({ notRetrieved: { value: endsAt([held], held.from), quality: 'exact', scope: 'not yet retrieved' }, uncounted: 0 });
    expect(coverageResponseSchema.parse(await (await post(base, '/v1/graph/coverage', { ...ask, mask: true })).json()).uncounted).toBe(1);
    const refusal = (body: unknown) => refusalOf(post(base, '/v1/graph/coverage', body));
    const [entry] = ask.entities;
    expect(await refusal({ ...ask, entities: [{ ...entry, ref: { ...entry?.ref, sourceId: 'another-source' } }] })).toEqual([400, 'SOURCE_MISMATCH']);
    expect(await refusal({ ...ask, entities: [entry, entry] })).toEqual([400, 'INVALID_REQUEST']);
    expect(await refusal({ ...ask, entities: [{ ...entry, ref: { sourceId, entityType: 'no-such-type', stableId: 'x' } }] })).toEqual([404, 'NOT_FOUND']);
    expect(await refusal({ sourceId })).toEqual([400, 'INVALID_REQUEST']);
    expect(await refusalOf(post(base, '/v1/graph/coverage?extra=1', ask))).toEqual([400, 'INVALID_REQUEST']);
    await post(base, '/__support/fixture', { name: 'T5', sourceId });
    expect((await coverage()).uncounted).toBe(1);
    await post(base, '/__support/reset', {});
    expect((await post(base, '/v1/graph/coverage', ask)).status).toBe(405);
  });

  it('answers exports normally again after a reset, a refusal mode set before it included', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t1 = makeFixture('T1', sourceId, profile, false);
    const [row] = t1.loadedNodes;
    if (row === undefined) throw new Error('NO_ROW');
    // an export names rows the page was given, so the fixture is opened and read as the page reads it before each one
    const exportOne = async (key: string): Promise<Response> => {
      const id = await investigationIdOf(await post(base, '/__support/fixture', { name: 'T1', sourceId }));
      await post(base, '/v1/graph/read-refs', askAgain(sourceId, t1.edges, t1.loadedNodes));
      return fetch(`${base}/v1/investigations/${id}/exports`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity'], rows: [row.ref] }) });
    };
    await post(base, '/__support/export-mode', { mode: 'large' });
    const refused = await exportOne('refused-before-reset-1');
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('export-too-large');
    await post(base, '/__support/reset', {});
    const again = await exportOne('answered-after-reset-1');
    const text = await again.text();
    expect(text).not.toContain('export-too-large');
    expect(again.status, text).toBeLessThan(300);
  });

  it('asked with the personal amount, add a personal number with a unit to the first type alone, served while the fixture holds, and change nothing else', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const plain = makeFixture('T1', sourceId, profile, false);
    const asked = makeFixture('T1', sourceId, profile, false, false, true);
    const [first] = new Set(plain.nodes.map((node) => node.ref.entityType));
    const entry = asked.profile.entityTypes.find((candidate) => candidate.type === first);
    expect(entry?.properties.at(-1)).toBe(PERSONAL_AMOUNT.key);
    expect(entry?.pii.at(-1)).toBe(PERSONAL_AMOUNT.key);
    expect(entry?.pii.slice(0, -1)).toEqual(profile.entityTypes.find((candidate) => candidate.type === first)?.pii);
    expect(entry?.filterKinds?.[PERSONAL_AMOUNT.key]).toBe('number');
    expect(entry?.propertyDisplay?.[PERSONAL_AMOUNT.key]).toEqual({ label: PERSONAL_AMOUNT.label, unit: PERSONAL_AMOUNT.unit });
    expect(asked.profile.entityTypes.filter((candidate) => candidate.type !== first)).toEqual(profile.entityTypes.filter((candidate) => candidate.type !== first));
    const amounts = (fixture: typeof asked): unknown[] => fixture.nodes.filter((node) => node.ref.entityType === first).map((node) => node.properties.find((property) => property.key === PERSONAL_AMOUNT.key));
    expect(amounts(asked)).toEqual(PERSONAL_AMOUNT.values.map((value) => ({ key: PERSONAL_AMOUNT.key, value, dataClass: 'number', masked: false })));
    expect(amounts(makeFixture('T1', sourceId, profile, true, false, true)).every((property) => typeof property === 'object' && property !== null && Reflect.get(property, 'masked') === true)).toBe(true);
    expect(amounts(makeFixture('T1', sourceId, profile, false, true, true)).map((property) => (typeof property === 'object' && property !== null ? Reflect.get(property, 'maskedBy') : undefined))).toEqual([undefined, undefined, 'policy']);
    // the rest of every entity and every relationship is as without it
    expect(asked.nodes.map((node) => ({ ...node, properties: node.properties.filter((property) => property.key !== PERSONAL_AMOUNT.key) }))).toEqual(plain.nodes);
    expect(asked.edges).toEqual(plain.edges);
    expect(await investigationIdOf(await post(base, '/__support/fixture', { name: 'T1', sourceId, personalAmount: true }))).toMatch(/.+/);
    const served = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    expect(served.entityTypes.find((candidate) => candidate.type === first)?.properties).toContain(PERSONAL_AMOUNT.key);
    await post(base, '/__support/reset', {});
    expect(sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json())).toEqual(profile);
    expect((await post(base, '/__support/fixture', { name: 'T1', sourceId, personalAmount: 'yes' })).status).toBe(400);
  });

  it('serve T6’s profile only while T6 holds, and reset puts every fixture back', async () => {
    const base = await start(mode);
    const plain = await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).text();
    await post(base, '/__support/fixture', { name: 'T6', sourceId });
    if (mode === '') expect(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).text()).not.toBe(plain);
    await post(base, '/__support/reset', {});
    expect(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).text()).toBe(plain);
    const fixture = makeFixture('T1', sourceId, JSON.parse(plain), false);
    const read = readRefsResponseSchema.parse(await (await post(base, '/v1/graph/read-refs', askAgain(sourceId, fixture.edges, fixture.loadedNodes))).json());
    expect(read.edges).toEqual([]);
  });

  it('(failure path) refuses an unknown fixture name or source with 400 and changes nothing', async () => {
    const base = await start(mode);
    const before = await (await fetch(`${base}/v1/investigations`)).text();
    for (const body of [{ name: 'T99', sourceId }, { name: 'T1', sourceId: 'no-such-source' }, { sourceId }]) expect((await post(base, '/__support/fixture', body)).status).toBe(400);
    expect(await (await fetch(`${base}/v1/investigations`)).text()).toBe(before);
  });
});

describe('the fourth support server', () => {
  it('lists only the insurance pack’s own source, with that pack’s profile', async () => {
    const base = await start('insurance');
    const listed = sourcesResponseSchema.parse(await (await fetch(`${base}/v1/sources`)).json());
    expect(listed.items.map((item) => item.id)).toEqual([INSURANCE_SOURCE]);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${INSURANCE_SOURCE}/profile`)).json());
    expect(profile.sourceId).toBe(INSURANCE_SOURCE);
  });
});

describe('coverage beside two sources', () => {
  it('keeps the previews of one source when a fixture is set on another, and forgets them all on a reset', async () => {
    const base = await start('two-sources');
    const sourceId = 'banking-demo';
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const [node] = makeFixture('T1', sourceId, profile, false).nodes;
    if (node === undefined) throw new Error('NO_ENTITY');
    const ref = { entityType: node.ref.entityType, stableId: node.ref.stableId };
    const ask = { sourceId, entities: [{ ref: node.ref, loadedRelationships: 0, loadedQuality: 'exact' }] };
    const uncounted = async () => coverageResponseSchema.parse(await (await post(base, '/v1/graph/coverage', ask)).json()).uncounted;
    await post(base, '/__support/fixture', { name: 'T1', sourceId });
    await post(base, '/v1/graph/preview-expansion', { sourceId, ref });
    expect(await uncounted()).toBe(0);
    expect((await post(base, '/__support/fixture', { name: 'T1', sourceId: 'claims-demo' })).status).toBe(200);
    expect(await uncounted()).toBe(0);
    await post(base, '/__support/reset', {});
    await post(base, '/__support/fixture', { name: 'T1', sourceId });
    expect(await uncounted()).toBe(1);
  });
});

describe('a rule-derived run from the far end of a relationship', () => {
  it('turns it to start there, with its supports in path order from there and the entities they pass through', async () => {
    const base = await start('');
    const sourceId = 'banking-demo';
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t4 = makeFixture('T4', sourceId, profile, false);
    const rule = profile.derivedRules.find((entry) => entry.from === entry.to);
    const [first, second] = t4.edges.filter((edge) => edge.semantics === 'stored' && 'stableId' in edge.ref);
    const [sample] = t4.nodes;
    if (rule === undefined || first === undefined || second === undefined || sample === undefined) throw new Error('NO_SAME_TYPE_RULE_OR_SUPPORTS');
    const end = (stableId: string) => ({ sourceId, entityType: rule.from, stableId });
    const near = end('near');
    const far = end('far');
    const node = (ref: { readonly sourceId: string; readonly entityType: string; readonly stableId: string }) => ({ ...sample, ref });
    const middle = [first.from, first.to, second.from, second.to];
    const linked = { ref: { sourceId, derived: { ruleId: rule.id, from: near, to: far } }, from: near, to: far, type: rule.id, direction: 'from-to' as const, semantics: 'derived' as const, derivation: { ruleId: rule.id, ruleVersion: rule.ruleVersion, supportingEdgeRefs: [first.ref, second.ref] }, properties: [], evidenceRefs: [], qualityFlags: [] };
    const fixture = { ...t4, nodes: [node(near), node(far), ...t4.nodes], edges: [first, second, linked] };
    const result = derivedNeighborsOf(fixture, far)?.results.find((entry) => entry.ruleId === rule.id);
    const [turned] = result?.edges.filter((edge) => edge.semantics === 'derived') ?? [];
    expect(turned?.from).toEqual(far);
    expect(turned?.derivation?.supportingEdgeRefs).toEqual([second.ref, first.ref]);
    expect(result?.edges.filter((edge) => edge.semantics === 'stored').map((edge) => edge.ref)).toEqual([first.ref, second.ref]);
    for (const ref of middle) expect(result?.nodes.map((entry) => JSON.stringify(entry.ref))).toContain(JSON.stringify(ref));
  });
});
