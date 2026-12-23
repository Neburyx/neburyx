import { rmSync } from 'node:fs';
import { errorBodySchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { EXPAND_NEIGHBORS_ID } from '../gate/templates/expand-neighbors.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { degreePreviewBoundedTemplate } from '../gate/templates/degree-preview.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const sourceOf = (extra: Record<string, unknown> = {}) =>
  baseSource({
    id: 'demo',
    entities: [
      { type: 'hub', label: 'Hub', stable_id: 'hubId' },
      { type: 'leaf', label: 'Leaf', stable_id: 'leafId', filterable: ['band'], sortable: ['rating'] },
    ],
    relationships: [
      { type: 'LINKED', from: 'hub', to: 'leaf', stable_id: 'relId', observed_at: 'seenAt', filterable: ['score'], sortable: ['points'] },
      { type: 'SEEN', from: 'hub', to: 'leaf' },
    ],
    ...extra,
  });
const mapping = parseMapping(fileOf(sourceOf()), 'neburyx.yaml');

const hub = plainNode(['Hub'], { hubId: 'H-1' }, 'e-hub');
const leaf = (id: string) => plainNode(['Leaf'], { leafId: id }, `e-${id}`);
const pageRows = Array.from({ length: 3 }, (_, index) => ({ a: hub, m: leaf(`l${index}`), rel: plainRelationship('LINKED', hub, leaf(`l${index}`), { relId: `r${index}` }, `rel-${index}`), phase: 2, ts: null, id: `r${index}`, rtype: 'LINKED', dir: 'out', ntype: null, flag: null, members: null, first: null }));
const degreesOf = (linked: number, seen: number): ExecuteOutcome => ({ status: 'rows', rows: [{ c0: linked, c1: seen }] });

interface Options {
  readonly degrees?: ExecuteOutcome;
  readonly refusalEventFails?: boolean;
  readonly mapping?: MappingModel;
  /** The types hidden from the person. */
  readonly hidden?: Hidden;
  /** The source that answers a degree read from the statement itself, in place of `degrees`. */
  readonly counts?: (call: ExecuteCall) => ExecuteOutcome;
  readonly degreeEventFails?: boolean;
}

async function started(options: Options = {}) {
  const used = options.mapping ?? mapping;
  const [source] = used.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const answer = (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (call.templateId === 'entity-load') return Promise.resolve(entityRows(plainNode(['Hub'], { hubId: 'H-1' })));
    if (call.templateId.startsWith('degree-preview')) return Promise.resolve(options.counts?.(call) ?? options.degrees ?? degreesOf(10, 10));
    return Promise.resolve({ status: 'rows', rows: pageRows });
  };
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), answer));
  const events: AuditEvent[] = [];
  const defaults = communitySeams();
  const { hidden } = options;
  const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = {
    policy: hidden === undefined ? defaults.policy : restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }),
    coordinator: defaults.coordinator,
    audit: { record: (event) => (events.push(event), Promise.resolve()) },
    readAudit: {
      record: (event) => {
        const refusal = options.refusalEventFails === true && event.result === 'refused' && event.resourceType === 'ranked-read-too-costly';
        const degree = options.degreeEventFails === true && event.action === degreePreviewBoundedTemplate.auditAction;
        if (refusal || degree) return Promise.reject(new Error('the store is down'));
        events.push(event);
        return Promise.resolve();
      },
    },
  };
  const declaredTypesOf = () => ({ entityTypes: new Set(['hub', 'leaf', 'ghost']), relationshipTypes: new Set(['LINKED', 'SEEN', 'NEAR']) });
  const parts = testSourceGate(used, { executor, seams, declaredTypesOf });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping: used, gate: parts.gate, seams, declaredTypesOf, degreeVerdicts: { isCheap: () => true, revisionOf: () => 0 } });
  return { app, executor, events };
}

type Started = Awaited<ReturnType<typeof started>>;
const post = (app: Started['app'], body: object) => app.inject({ method: 'POST', url: '/v1/graph/expand', payload: body });
const ranked = { on: 'neighbor', property: 'rating', order: 'desc' } as const;
const request = (extra: Record<string, unknown> = {}) => ({ sourceId: 'demo', ref: { entityType: 'hub', stableId: 'H-1' }, neighborTypes: ['leaf'], rank: ranked, ...extra });
const expandCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === EXPAND_NEIGHBORS_ID);
const degreeCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'degree-preview-cheap');

describe('a ranking over a node with too many relationships', () => {
  it.each([[5_000, 5_000], [50_000, 50_000]])('runs at %i + %i relationships (at the default bound of 100,000) and reads the page', async (linked, seen) => {
    const { app, executor } = await started({ degrees: degreesOf(linked, seen) });
    expect((await post(app, request())).statusCode).toBe(200);
    expect(expandCalls(executor)).toHaveLength(1);
    await app.close();
  });

  it.each([[100_001, 0], [200_000, 0], [60_000, 60_000]])('is refused before any ranking statement at %i + %i relationships, with the code, the reason, the offer and the trace ID', async (linked, seen) => {
    const { app, executor } = await started({ degrees: degreesOf(linked, seen) });
    const response = await post(app, request());
    expect(response.statusCode).toBe(422);
    const body = errorBodySchema.parse(response.json());
    expect(body.error).toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', retryable: false, details: { reason: 'ranked-read-too-costly' } });
    expect(body.error.traceId.length).toBeGreaterThan(0);
    expect(JSON.stringify(response.json())).not.toMatch(/MATCH|H-1|Hub/);
    expect(expandCalls(executor)).toHaveLength(0);
    await app.close();
  });

  it('reads the degree through the gate before the page, once', async () => {
    const { app, executor } = await started();
    await post(app, request());
    const order = executor.calls.map((call) => call.templateId).filter((id) => id === 'degree-preview-cheap' || id === EXPAND_NEIGHBORS_ID);
    expect(order).toEqual(['degree-preview-cheap', EXPAND_NEIGHBORS_ID]);
    await app.close();
  });

  it('refuses a rank by a relationship property and a filtered ranking in the same way, and never reads a page', async () => {
    const { app, executor } = await started({ degrees: degreesOf(200_000, 0) });
    expect((await post(app, request({ relTypes: ['LINKED'], rank: { on: 'relationship', property: 'points', order: 'asc' } }))).statusCode).toBe(422);
    expect((await post(app, request({ relTypes: ['LINKED'], filters: [{ on: 'relationship', property: 'score', op: 'eq', value: { kind: 'number', value: 3 } }] }))).statusCode).toBe(422);
    expect(expandCalls(executor)).toHaveLength(0);
    await app.close();
  });

  it('does not refuse a read with no rank, and reads no degree for it', async () => {
    const { app, executor } = await started({ degrees: degreesOf(200_000, 0) });
    expect((await post(app, request({ rank: undefined }))).statusCode).toBe(200);
    expect(degreeCalls(executor)).toHaveLength(0);
    expect(expandCalls(executor)).toHaveLength(1);
    await app.close();
  });

  it('refuses a request that holds a cursor in the same way', async () => {
    const { app, executor } = await started({ degrees: degreesOf(200_000, 0) });
    expect((await post(app, request({ cursors: { leaf: 'any-cursor' } }))).statusCode).toBe(422);
    expect(expandCalls(executor)).toHaveLength(0);
    await app.close();
  });

  it('offers the ranking narrowed to a type that is within the bound, and that narrowed ranking runs', async () => {
    const { app, executor } = await started({ degrees: degreesOf(200_000, 10) });
    const body = errorBodySchema.parse((await post(app, request())).json());
    expect(body.error.details).toEqual({ reason: 'ranked-read-too-costly', offer: 'narrow-relationship-types' });
    const followed = await started({ degrees: degreesOf(200_000, 10) });
    expect((await post(followed.app, request({ relTypes: ['SEEN'] }))).statusCode).toBe(200);
    expect(expandCalls(followed.executor)).toHaveLength(1);
    expect(expandCalls(executor)).toHaveLength(0);
    await app.close();
    await followed.app.close();
  });

  it('offers the unranked page when no type is within the bound, and that page is not refused', async () => {
    const { app } = await started({ degrees: degreesOf(200_000, 200_000) });
    const body = errorBodySchema.parse((await post(app, request())).json());
    expect(body.error.details).toEqual({ reason: 'ranked-read-too-costly', offer: 'unranked-expand' });
    expect((await post(app, request({ rank: undefined }))).statusCode).toBe(200);
    await app.close();
  });

  it('lets the ranking run under the read budget when the degree read fails', async () => {
    const { app, executor } = await started({ degrees: { status: 'unavailable', reason: 'unreachable' } });
    expect((await post(app, request())).statusCode).toBe(200);
    expect(expandCalls(executor)).toHaveLength(1);
    await app.close();
  });

  it('stores one refused event beside the degree read\'s own event, holding no value', async () => {
    const { app, events } = await started({ degrees: degreesOf(200_000, 0) });
    await post(app, request());
    const refused = events.filter((event) => event.result === 'refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ action: 'graph.expand', resourceType: 'ranked-read-too-costly', sourceId: 'demo' });
    expect(JSON.stringify(refused[0])).not.toContain('H-1');
    expect(events.some((event) => event.result === 'success')).toBe(true);
    await app.close();
  });

  it('ends with AUDIT_UNAVAILABLE and returns no refusal when the refused event cannot be stored', async () => {
    const { app } = await started({ degrees: degreesOf(200_000, 0), refusalEventFails: true });
    const response = await post(app, request());
    expect(response.statusCode).toBe(503);
    expect(errorBodySchema.parse(response.json()).error.code).toBe('AUDIT_UNAVAILABLE');
    await app.close();
  });
});

/** `SEEN` and the type `ghost` are what a test hides: either may hold far more than the bound of 100, which must never add to the person's sum. */
const bounded = parseMapping(
  fileOf(
    sourceOf({
      entities: [
        { type: 'hub', label: 'Hub', stable_id: 'hubId' },
        { type: 'leaf', label: 'Leaf', stable_id: 'leafId', filterable: ['band'], sortable: ['rating'] },
        { type: 'ghost', label: 'Ghost', stable_id: 'ghostId' },
      ],
      relationships: [
        { type: 'LINKED', from: 'hub', to: 'leaf', stable_id: 'relId', observed_at: 'seenAt', filterable: ['score'], sortable: ['points'] },
        { type: 'SEEN', from: 'hub', to: 'leaf' },
        { type: 'NEAR', from: 'hub', to: 'leaf' },
        { type: 'LINKED', from: 'hub', to: 'ghost', stable_id: 'relId', observed_at: 'seenAt', filterable: ['score'], sortable: ['points'] },
      ],
      budgets: { ranked_read_max_neighbors: 100 },
    }),
  ),
  'neburyx.yaml',
);

describe('a ranking by a person a relationship type is hidden from', () => {
  /** The columns of the bounded count of the two permitted pairs, in the order of the mapping. */
  const permitted = (linked: number, near: number): ExecuteOutcome => degreesOf(linked, near);
  const restricted = (degrees: ExecuteOutcome, extra: Partial<Options> = {}) => started({ mapping: bounded, hidden: { relationshipTypes: ['SEEN'] }, degrees, ...extra });

  /** A source that holds 40 permitted relationships of each of two types, `seen` of the type `SEEN`, and `ghosts` of `LINKED` that end at a ghost: it counts whatever the statement asks it to. */
  const holding =
    (seen: number, ghosts: number) =>
    (call: ExecuteCall): ExecuteOutcome => {
      let from = 0;
      const row = [...call.cypher.matchAll(/AS (c\d+)/g)].map((column) => {
        const counted = call.cypher.slice(from, column.index);
        from = column.index;
        const type = /:`([A-Z_]+)`\]/.exec(counted)?.[1];
        if (type === 'SEEN') return [String(column[1]), seen];
        return [String(column[1]), type === 'LINKED' && !counted.includes(':`Ghost`') ? 40 + ghosts : 40];
      });
      return { status: 'rows', rows: [Object.fromEntries(row)] };
    };

  it.each<[string, Hidden, number, number]>([
    ['a relationship type', { relationshipTypes: ['SEEN'] }, 5000, 0],
    ['an entity type', { entityTypes: ['ghost'] }, 0, 5000],
  ])('runs for a person %s is hidden from, where the same source refuses a person who sees it', async (_name, hidden, seen, ghosts) => {
    const [permittedOnly, whole] = [await started({ mapping: bounded, hidden, counts: holding(seen, ghosts) }), await started({ mapping: bounded, counts: holding(seen, ghosts) })];
    expect((await post(permittedOnly.app, request())).statusCode).toBe(200);
    expect(expandCalls(permittedOnly.executor)).toHaveLength(1);
    const refused = await post(whole.app, request());
    expect([refused.statusCode, errorBodySchema.parse(refused.json()).error.code]).toEqual([422, 'QUERY_BUDGET_EXCEEDED']);
    expect(expandCalls(whole.executor)).toHaveLength(0);
    await Promise.all([permittedOnly.app.close(), whole.app.close()]);
  });

  it('reads no page when the event of the degree read cannot be stored', async () => {
    const unstored = await restricted(permitted(10, 0), { degreeEventFails: true });
    const response = await post(unstored.app, request());
    expect([response.statusCode, errorBodySchema.parse(response.json()).error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(expandCalls(unstored.executor)).toHaveLength(0);
    await unstored.app.close();
  });

  it.each([[99, 0], [100, 0], [60, 40]])('runs under the read budget at %i + %i permitted relationships, with a bound of 100', async (linked, near) => {
    const { app, executor } = await restricted(permitted(linked, near));
    expect((await post(app, request())).statusCode).toBe(200);
    expect(executor.calls.map((call) => call.templateId).filter((id) => id.startsWith('degree-preview'))).toEqual(['degree-preview-bounded']);
    expect(expandCalls(executor)).toHaveLength(1);
    expect(executor.calls.map((call) => call.cypher).join('\n')).not.toContain('SEEN');
    await app.close();
  });

  it.each([
    ['narrow-relationship-types', 101, 0],
    ['narrow-relationship-types', 70, 70],
    ['unranked-expand', 101, 101],
  ])('is refused with the offer %s at %i + %i permitted relationships', async (offer, linked, near) => {
    const { app, executor } = await restricted(permitted(linked, near));
    const response = await post(app, request());
    expect(response.statusCode).toBe(422);
    expect(errorBodySchema.parse(response.json()).error).toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { reason: 'ranked-read-too-costly', offer } });
    expect(expandCalls(executor)).toHaveLength(0);
    await app.close();
  });

  it('runs under the read budget when the degree read fails, and ends when the event of its refusal cannot be stored', async () => {
    const failed = await restricted({ status: 'unavailable', reason: 'unreachable' });
    expect((await post(failed.app, request())).statusCode).toBe(200);
    expect(expandCalls(failed.executor)).toHaveLength(1);
    const unstored = await restricted(permitted(101, 0), { refusalEventFails: true });
    const response = await post(unstored.app, request());
    expect([response.statusCode, errorBodySchema.parse(response.json()).error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    await failed.app.close();
    await unstored.app.close();
  });
});
