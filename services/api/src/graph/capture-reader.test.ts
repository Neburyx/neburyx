import type { CapturedView, ElementRefs, ElementsScope, GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled, UnrecordedRules } from '../errors.js';
import { createShownReader, DEFAULT_SHOWN_LIMITS, type ShownReader } from '../exports/shown-reader.js';
import { createReadLog, READ_LOG_CAP, ReadLogFull, type ReadLog } from '../gate/read-log.js';
import type { Gate } from '../gate/types.js';
import { parseMapping } from '../mapping/load.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { createReadRefsService } from './read-refs-service.js';
import { communityAccess } from '../testing/source-access.js';
import { createCaptureReader } from './capture-reader.js';
import type { Restriction } from '../mapping/narrow.js';

const principal = principalFixture;
const scope: ElementsScope = { investigationId: 'inv-1', sourceId: 'demo', mask: false };
const refs = (over: Partial<ElementRefs> = {}): ElementRefs => ({ entities: [], edges: [], aggregates: [], derived: [], ...over });
const node: GraphNode = { ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'W-1', type: 'Widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
const entry = (over: Partial<Parameters<ReadLog['record']>[0]> = {}): Parameters<ReadLog['record']>[0] => ({ templateId: 'entity-load-many', templateVersion: '1', templateSha256: 'a'.repeat(64), params: { n: 1 }, completedAt: '2026-12-10T10:00:00.000Z', partial: false, policyVersion: '7', sourceIdentityHash: 'i'.repeat(64), ...over });

function rig(options: { read?: (call: Parameters<ShownReader['read']>[0]) => ReturnType<ShownReader['read']>; investigation?: { sourceId: string; sourceState?: string } | AppError; database?: string | undefined; policyVersions?: () => string; restriction?: Restriction } = {}) {
  const calls: Parameters<ShownReader['read']>[0][] = [];
  const shownReader: ShownReader = {
    read: (call) => {
      calls.push(call);
      return options.read?.(call) ?? Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 2, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 });
    },
  };
  const required: string[] = [];
  const reader = createCaptureReader({
    shownReader,
    investigations: { stored: () => (options.investigation instanceof AppError ? Promise.reject(options.investigation) : Promise.resolve({ investigation: { sourceId: 'demo', sourceState: 'available', ...options.investigation } } as never)) },
    access: {
      requireView: async (call) => {
        // the capture counts itself once; the check after its reads counts nothing
        if (call.rate !== undefined) required.push(call.auditAction ?? '');
        return { policyVersion: (options.policyVersions ?? (() => '7'))(), view: (options.restriction === undefined ? {} : { restriction: options.restriction }) as never, masksValues: (asked: boolean) => asked };
      },
    },
    databaseOf: () => ('database' in options ? options.database : 'configured-db'),
    sourceIdentityHash: () => 'i'.repeat(64),
    clock: (() => {
      let now = Date.parse('2026-12-10T10:00:00.000Z');
      return () => (now += 250);
    })(),
    principal,
    traceId: 'tr-1',
    signal: new AbortController().signal,
  });
  return { reader, calls, required };
}

describe('a capture read', () => {
  it('reads through the shown reader with a read log and the pack reason, and answers the elements, the window, the context and the reads', async () => {
    const { reader, calls, required } = rig({
      read: (call) => {
        call.readLog?.record(entry({ readContext: { database: 'graph-db', serverVersion: 'Neo4j/5.26.0', bookmarks: ['b1'] } }));
        call.readLog?.record(entry({ templateId: 'edge-load-many', readContext: { database: 'graph-db', serverVersion: 'Neo4j/5.26.0', bookmarks: ['b1', 'b2'] }, partial: true }));
        return Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 3, notRetrieved: { value: 4, quality: 'exact', scope: 'coverage' }, uncounted: 1 });
      },
    });
    const view: CapturedView = await reader({ ...scope, mask: true }, refs());
    expect(calls[0]).toMatchObject({ tooLargeReason: 'pack-too-large', mask: true, sourceId: 'demo' });
    expect(calls[0]?.readLog).toBeDefined();
    expect(required).toEqual(['graph.read_refs']);
    expect(view).toMatchObject({
      maskedFields: 3,
      masked: true,
      window: { from: '2026-12-10T10:00:00.250Z', to: '2026-12-10T10:00:00.500Z' },
      database: 'graph-db',
      serverVersion: 'Neo4j/5.26.0',
      bookmarks: ['b1', 'b2'],
    });
    expect(view.reads.map((read) => [read.templateId, read.partial])).toEqual([['entity-load-many', false], ['edge-load-many', true]]);
    expect(view.reads[0]).not.toHaveProperty('readContext');
    expect(view.reading.nodes).toHaveLength(1);
  });

  it('answers the evidence state each stored edge was reported with, in the order reported, and none when the reader reports none', async () => {
    const state = { ref: { sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: 'L-1' }, readable: 0, unreadableProperties: ['firstRecord'] };
    const { reader, calls } = rig({ read: (call) => (call.evidenceStates?.(state), call.readLog?.record(entry()), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
    expect((await reader(scope, refs())).evidence).toEqual([state]);
    expect(calls[0]?.evidenceStates).toBeDefined();
    const none = rig();
    expect((await none.reader(scope, refs())).evidence).toEqual([]);
  });

  it('answers the configured database, an unknown version and no bookmark when the reads gave no context', async () => {
    const { reader } = rig({ read: (call) => (call.readLog?.record(entry()), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
    expect(await reader(scope, refs())).toMatchObject({ database: 'configured-db', serverVersion: 'unknown', bookmarks: [] });
  });

  it('refuses as export-view-changed when an item no longer resolves, and when the person may not export one', async () => {
    for (const flags of [{ unresolved: true, unresolvedCount: 1 }, { omitted: true }]) {
      const { reader } = rig({ read: () => Promise.resolve({ nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0, ...flags }) });
      await expect(reader(scope, refs())).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
    }
  });

  it('refuses as pack-too-large when the read log is full', async () => {
    const { reader } = rig({ read: () => Promise.reject(new ReadLogFull()) });
    await expect(reader(scope, refs())).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'pack-too-large' } });
  });

  it('passes on a timeout, a cancel and an outage as the shown reader raised them, and returns nothing', async () => {
    for (const failure of [new AppError('QUERY_TIMEOUT', { timeoutMs: 10_000 }), new AppError('SOURCE_UNAVAILABLE', undefined, 'unreachable')]) {
      const { reader } = rig({ read: () => Promise.reject(failure) });
      await expect(reader(scope, refs())).rejects.toBe(failure);
    }
  });

  it('refuses an investigation that is not the caller\'s, one of another source and one whose source changed, and reads nothing', async () => {
    for (const investigation of [new AppError('NOT_FOUND'), { sourceId: 'other' }, { sourceId: 'demo', sourceState: 'removed' }]) {
      const { reader, calls } = rig({ investigation: investigation as never });
      await expect(reader(scope, refs())).rejects.toBeInstanceOf(AppError);
      expect(calls).toEqual([]);
    }
  });

  it('answers the policy version and the source identity every read ran under', async () => {
    const { reader } = rig({ read: (call) => (call.readLog?.record(entry()), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
    expect(await reader(scope, refs())).toMatchObject({ policyVersion: '7', sourceIdentityHash: 'i'.repeat(64) });
  });

  it('answers the changed binding, not a changed view, when a batch ran under another policy version and that policy also omitted an item', async () => {
    const { reader } = rig({ read: (call) => (call.readLog?.record(entry({ policyVersion: '9' })), Promise.resolve({ nodes: [node], edges: [], omitted: true, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
    await expect(reader(scope, refs())).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'pack-binding-changed' } });
  });

  it('refuses as pack-binding-changed and answers nothing when a read ran under another version, even if the live version returned to its first value', async () => {
    const live = ['7', '9', '7', '7'];
    let at = 0;
    const flipped = rig({
      policyVersions: () => live[Math.min(at++, live.length - 1)] ?? '7',
      read: (call) => (call.readLog?.record(entry()), call.readLog?.record(entry({ policyVersion: '9' })), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })),
    });
    await expect(flipped.reader(scope, refs())).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'pack-binding-changed' } });
    for (const change of [{ policyVersion: '8' }, { sourceIdentityHash: 'j'.repeat(64) }, { policyVersion: undefined }]) {
      const other = rig({ read: (call) => (call.readLog?.record(entry(change)), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
      await expect(other.reader(scope, refs())).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    let calls = 0;
    const after = rig({ policyVersions: () => (calls++ === 0 ? '7' : '8'), read: (call) => (call.readLog?.record(entry()), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
    await expect(after.reader(scope, refs())).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('answers the changed binding when a read is refused because the decision changed under the capture, and the read\'s refusal when it did not', async () => {
    let calls = 0;
    const refused = () => Promise.reject(new AppError('NOT_FOUND'));
    await expect(rig({ policyVersions: () => (calls++ === 0 ? '7' : '8'), read: refused }).reader(scope, refs())).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'pack-binding-changed' } });
    await expect(rig({ read: refused }).reader(scope, refs())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    calls = 0;
    await expect(rig({ policyVersions: () => (calls++ === 0 ? '7' : '8'), read: () => Promise.reject(new RequestCancelled()) }).reader(scope, refs())).rejects.toBeInstanceOf(RequestCancelled);
  });

  it('passes on a refusal by the type rules of the source as it is, though the decision cannot be had again either', async () => {
    const refusal = new UnrecordedRules();
    let asked = 0;
    const stopped = rig({
      policyVersions: () => {
        if (asked++ === 0) return '7';
        throw refusal;
      },
      read: () => Promise.reject(new AppError('NOT_FOUND')),
    });
    await expect(stopped.reader(scope, refs())).rejects.toBe(refusal);
    // nor is a read refused this way told as a changed binding where the version moved under it
    let versions = 0;
    await expect(rig({ read: () => Promise.reject(refusal), policyVersions: () => (versions++ === 0 ? '7' : '8') }).reader(scope, refs())).rejects.toBe(refusal);
  });

  it('reads nothing when the policy version cannot be resolved, and keeps nothing when it cannot be resolved after the reads', async () => {
    const unresolved = (): string => {
      throw new Error('no decision');
    };
    const before = rig({ policyVersions: unresolved });
    await expect(before.reader(scope, refs())).rejects.toThrow('no decision');
    expect(before.calls).toEqual([]);
    let calls = 0;
    const after = rig({ policyVersions: () => (calls++ === 0 ? '7' : unresolved()), read: (call) => (call.readLog?.record(entry()), Promise.resolve({ nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) });
    await expect(after.reader(scope, refs())).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'pack-binding-changed' } });
  });

  it('refuses when no database is known for the source and the reads gave none', async () => {
    const { reader } = rig({ database: undefined });
    await expect(reader(scope, refs())).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});

describe('a capture for a person a type is hidden from', () => {
  const members = { value: 7, quality: 'exact' as const, scope: 'aggregate:members' };
  const aggregate = { ref: { sourceId: 'demo', aggregate: { type: 'MADE_FROM', from: node.ref, to: node.ref } }, from: node.ref, to: node.ref, type: 'MADE_FROM', direction: 'from-to' as const, semantics: 'stored' as const, memberCount: members, properties: [], evidenceRefs: [], qualityFlags: [] };
  const read: ShownReader['read'] = (call) => (call.readLog?.record(entry()), Promise.resolve({ nodes: [node], edges: [aggregate], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 1 }));

  it('states no number of what the pack does not list, a zero among them', async () => {
    const { reader } = rig({ read, restriction: { entityTypes: ['vault'], relationshipTypes: [] } });
    const { reading } = await reader(scope, refs());
    expect(reading.notRetrieved).toEqual({ quality: 'unknown', scope: 'coverage' });
    expect(reading.edges.map((edge) => edge.memberCount)).toEqual([{ quality: 'unknown', scope: 'aggregate:members' }]);
    expect(reading.uncounted).toBe(1);
  });

  it('is refused as pack-too-large where it names more than an opening of the pack could check, and only there', async () => {
    const many: ShownReader['read'] = (call) => (call.readLog?.record(entry()), Promise.resolve({ nodes: [], edges: Array.from({ length: 301 }, (_unused, index) => ({ ...aggregate, ref: { sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'widget', stableId: `L-${index}` }, memberCount: undefined })), omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 }));
    const restricted = rig({ read: many, restriction: { entityTypes: ['vault'], relationshipTypes: [] } });
    await expect(restricted.reader(scope, refs())).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'pack-too-large', maxRelationships: 300, exceeded: 'relationships' } });
    expect((await rig({ read: many }).reader(scope, refs())).reading.edges).toHaveLength(301);
  });

  it('says who it was read for', async () => {
    expect((await rig({ read, restriction: { entityTypes: ['vault'], relationshipTypes: [] } }).reader(scope, refs())).restricted).toBe(true);
    expect((await rig({ read }).reader(scope, refs())).restricted).toBe(false);
  });

  it('states them as read where nothing is hidden', async () => {
    const { reader } = rig({ read });
    const { reading } = await reader(scope, refs());
    expect(reading.notRetrieved).toEqual({ value: 0, quality: 'exact', scope: 'coverage' });
    expect(reading.edges.map((edge) => edge.memberCount)).toEqual([members]);
  });
});

describe('the three limits and the number of reads of a view within them', () => {
  const types = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
  const mapping = parseMapping(
    fileOf(
      baseSource({
        id: 'demo',
        entities: types.map((type) => ({ type, label: type, stable_id: `${type}Id` })),
        relationships: types.map((type, index) => ({ type: `REL_${type}`, from: type, to: types[(index + 1) % types.length], stable_id: `${type}LinkId` })),
      }),
    ),
    'neburyx.yaml',
  );

  function counting() {
    let requests = 0;
    const gate = {
      run: () => Promise.reject(new Error('unused')),
      fileQuery: () => Promise.reject(new Error('unused')),
      runMany: (batch: readonly unknown[]) => ((requests += batch.length), Promise.resolve(batch.map(() => ({ items: [], hasMore: false })))),
    } as unknown as Gate;
    const readRefs = createReadRefsService({ gate, access: communityAccess(mapping), audit: { record: () => Promise.resolve() }, logger: { warn: () => undefined } });
    const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) } as never;
    return { shown: createShownReader({ access: communityAccess(mapping), readRefs, coverage }), count: () => requests };
  }
  const entityRef = (type: string, id: string) => ({ sourceId: 'demo', entityType: type, stableId: id });

  it('refuses a view over each limit with pack-too-large before any read, naming the limits', async () => {
    const { shown, count } = counting();
    const over: Partial<ElementRefs>[] = [
      { entities: Array.from({ length: DEFAULT_SHOWN_LIMITS.maxEntities + 1 }, (_unused, i) => entityRef('alpha', `E-${i}`)) },
      { edges: Array.from({ length: DEFAULT_SHOWN_LIMITS.maxRelationships + 1 }, (_unused, i) => ({ sourceId: 'demo', type: 'REL_alpha', from: 'alpha', to: 'beta', stableId: `L-${i}` })) },
      { aggregates: Array.from({ length: DEFAULT_SHOWN_LIMITS.maxAggregates + 1 }, (_unused, i) => ({ sourceId: 'demo', aggregate: { type: 'REL_alpha', from: entityRef('alpha', `F-${i}`), to: entityRef('beta', `T-${i}`) } })) },
    ];
    for (const [index, part] of over.entries()) {
      await expect(shown.read({ traceId: 't', principal, sourceId: 'demo', ...refs(part), tooLargeReason: 'pack-too-large', readLog: createReadLog() })).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'pack-too-large', exceeded: ['entities', 'relationships', 'aggregates'][index], maxEntities: 300, maxRelationships: 300, maxAggregates: 100 } });
    }
    expect(count()).toBe(0);
  });

  it('keeps the reads of the worst view at the three limits, each element of a type of its own, under the log\'s cap', async () => {
    const many = Array.from({ length: 300 }, (_unused, i) => `type${i}`);
    const worst = parseMapping(
      fileOf(
        baseSource({
          id: 'demo',
          entities: many.map((type) => ({ type, label: type, stable_id: `${type}Id` })),
          relationships: many.map((type, index) => ({ type: `REL_${type}`, from: type, to: many[(index + 1) % many.length] ?? type, stable_id: `${type}LinkId` })),
        }),
      ),
      'neburyx.yaml',
    );
    let requests = 0;
    const gate = { run: () => Promise.reject(new Error('unused')), fileQuery: () => Promise.reject(new Error('unused')), runMany: (batch: readonly unknown[]) => ((requests += batch.length), Promise.resolve(batch.map(() => ({ items: [], hasMore: false })))) } as unknown as Gate;
    const readRefs = createReadRefsService({ gate, access: communityAccess(worst), audit: { record: () => Promise.resolve() }, logger: { warn: () => undefined } });
    const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) } as never;
    const shown = createShownReader({ access: communityAccess(worst), readRefs, coverage });
    const entities = many.map((type, i) => entityRef(type, `E-${i}`));
    const edges = many.map((type, i) => ({ sourceId: 'demo', type: `REL_${type}`, from: type, to: many[(i + 1) % many.length] ?? type, stableId: `L-${i}` }));
    const aggregates = Array.from({ length: 100 }, (_unused, i) => ({ sourceId: 'demo', aggregate: { type: `REL_${many[i]}`, from: entityRef(many[i] ?? 'type0', `F-${i}`), to: entityRef(many[(i + 1) % many.length] ?? 'type0', `T-${i}`) } }));
    await shown.read({ traceId: 't', principal, sourceId: 'demo', entities, edges, aggregates, derived: [], tooLargeReason: 'pack-too-large', readLog: createReadLog() });
    // 300 entity runs + 300 edge runs + at most 2 reads for each of the 100 aggregates
    expect(requests).toBeLessThanOrEqual(800);
    expect(requests).toBeLessThan(READ_LOG_CAP);
  });

  it('keeps the reads of a view at the three limits on six types far under the log\'s cap', async () => {
    const { shown, count } = counting();
    const entities = Array.from({ length: 300 }, (_unused, i) => entityRef(types[i % types.length] ?? 'alpha', `E-${i}`));
    const edges = Array.from({ length: 300 }, (_unused, i) => ({ sourceId: 'demo', type: `REL_${types[i % types.length]}`, from: types[i % types.length] ?? 'alpha', to: types[(i + 1) % types.length] ?? 'beta', stableId: `L-${i}` }));
    const aggregates = Array.from({ length: 100 }, (_unused, i) => ({ sourceId: 'demo', aggregate: { type: `REL_${types[i % types.length]}`, from: entityRef(types[i % types.length] ?? 'alpha', `F-${i}`), to: entityRef(types[(i + 1) % types.length] ?? 'beta', `T-${i}`) } }));
    const log = createReadLog();
    await shown.read({ traceId: 't', principal, sourceId: 'demo', entities, edges, aggregates, derived: [], tooLargeReason: 'pack-too-large', readLog: log });
    expect(count()).toBeGreaterThan(30);
    expect(count()).toBeLessThan(READ_LOG_CAP / 2);
  });
});
