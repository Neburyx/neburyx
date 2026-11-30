import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRefsResponseSchema, sourceProfileSchema, type GraphEdge } from '@neburyx/contracts';
import { INSURANCE_SOURCE, serveOptions, type ServeMode } from './serve-options.ts';
import { FIXTURE_NAMES, makeFixture, WINDOW_EDGE } from './support-fixtures.ts';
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
      const { investigationId } = (await opened.json()) as { investigationId: string };
      const { draft } = (await (await fetch(`${base}/v1/investigations/${investigationId}`)).json()) as { draft: { queryContext: { loaded: { nodes: unknown[]; edges: unknown[] } } } };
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

  it('hold what each state needs: every property kind with empty and personal values (T1), the window edge to the millisecond (T2), source-only relationships (T4), an end not loaded (T5), disagreeing units (T6)', async () => {
    const base = await start(mode);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${sourceId}/profile`)).json());
    const t1 = makeFixture('T1', sourceId, profile, false);
    const classes = new Set(t1.nodes.flatMap((node) => node.properties.map((property) => property.dataClass)));
    for (const kind of ['text', 'number', 'date', 'dateTime', 'boolean']) expect(classes).toContain(kind);
    expect(t1.nodes.some((node) => node.properties.length < (profile.entityTypes.find((entry) => entry.type === node.ref.entityType)?.properties.length ?? 0))).toBe(true);
    expect(new Set(t1.nodes.map((node) => node.ref.entityType)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(t1.edges.map((edge) => edge.type)).size).toBeGreaterThanOrEqual(2);
    expect(makeFixture('T2', sourceId, profile, false).edges.slice(0, 3).map((edge) => Date.parse(edge.observedAt ?? '') - Date.parse(WINDOW_EDGE))).toEqual([-1, 0, 1]);
    const t4 = makeFixture('T4', sourceId, profile, false);
    expect(t4.edges.some((edge) => 'aggregate' in edge.ref && edge.memberCount?.quality === 'exact') || t4.edges.some((edge) => edge.semantics === 'derived')).toBe(true);
    const t5 = makeFixture('T5', sourceId, profile, false);
    expect(t5.loadedNodes).toHaveLength(t5.nodes.length - 1);
    const t6 = makeFixture('T6', sourceId, profile, false);
    // two types of the loaded entities list one property, each with its own unit, and their entities hold a value of it
    const loadedTypes = new Set(t6.nodes.map((node) => node.ref.entityType));
    const unitsOf = t6.profile.entityTypes.filter((entry) => loadedTypes.has(entry.type)).flatMap((entry) => Object.entries(entry.propertyDisplay ?? {}).flatMap(([key, display]) => (display.unit === undefined ? [] : [{ key, type: entry.type, unit: display.unit }])));
    expect(unitsOf.map((entry) => entry.unit).sort()).toEqual(['u1', 'u2']);
    expect(new Set(unitsOf.map((entry) => entry.key)).size).toBe(1);
    for (const { key, type } of unitsOf) expect(t6.nodes.filter((node) => node.ref.entityType === type).some((node) => node.properties.some((property) => property.key === key && typeof property.value === 'number'))).toBe(true);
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
    const listed = (await (await fetch(`${base}/v1/sources`)).json()) as { items: { id: string }[] };
    expect(listed.items.map((item) => item.id)).toEqual([INSURANCE_SOURCE]);
    const profile = sourceProfileSchema.parse(await (await fetch(`${base}/v1/sources/${INSURANCE_SOURCE}/profile`)).json());
    expect(profile.sourceId).toBe(INSURANCE_SOURCE);
  });
});
