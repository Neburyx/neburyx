import { ASSISTANT_VIEW_KEYS_MAX, ExtensionRefusal, MAX_READ_REFS, type AggregateEdgeRef, type DerivedEdgeRef, type ElementRefs, type ExtensionRequest, type GraphEdge, type GraphNode, type GraphProperty, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { readAnalysisInput as readWith, type AnalysisInputOptions } from './analysis-input.js';
import type { ProjectionRoles } from './projection/roles.js';

interface Shape {
  readonly name: string;
  readonly party: string;
  readonly ident: string;
  readonly rel: string;
  readonly number: string;
}

const SHAPES: readonly Shape[] = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', rel: 'USES', number: 'num' },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', rel: 'HOLDS', number: 'val' },
];

class AppError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const SOURCE = 'src';
const LIMITS = { maxElements: 5000, maxEdges: 5000 };
const COUNT = (value: number) => ({ quality: 'exact' as const, value, scope: 'page' });
const entityKey = (type: string, id: string): string => JSON.stringify(['node', SOURCE, type, id]);

const prop = (key: string, value: unknown, masked = false): GraphProperty => ({ key, value, dataClass: 'text', masked });
const node = (type: string, id: string, properties: GraphProperty[] = []): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: type, stableId: id },
  display: { title: id, type },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const edge = (type: string, from: GraphNode, to: GraphNode, id: string): GraphEdge => ({
  ref: { sourceId: SOURCE, type, from: from.ref.entityType, to: to.ref.entityType, stableId: id },
  from: from.ref,
  to: to.ref,
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});

const rolesOf = (s: Shape): ProjectionRoles => ({ actors: [s.party], identifiers: [{ entityType: s.ident, valueProperty: s.number }], relationships: [] });
const reading = (nodes: GraphNode[], edges: GraphEdge[] = [], extra: Partial<SummaryReading> = {}): SummaryReading => ({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: COUNT(0), uncounted: 0, ...extra });

interface Rig {
  readonly request: ExtensionRequest;
  readonly asked: ElementRefs[];
}
function rigOf(answer: (refs: ElementRefs, call: number) => SummaryReading, member: 'readElements' | 'readSourceElements' | 'none' = 'readElements'): Rig {
  const asked: ElementRefs[] = [];
  const read = async (_scope: unknown, refs: ElementRefs): Promise<SummaryReading> => {
    asked.push(refs);
    return answer(refs, asked.length - 1);
  };
  const members = member === 'none' ? {} : { [member]: read };
  return { request: { principalId: 'p', principalRole: 'investigator', traceId: 't', signal: new AbortController().signal, ...members } as unknown as ExtensionRequest, asked };
}
const readAnalysisInput = (options: Omit<AnalysisInputOptions, 'charge'> & { readonly charge?: () => boolean }) => readWith({ charge: () => true, ...options });
const INVESTIGATION = { sourceId: SOURCE, investigationId: 'inv', mask: false };

describe.each(SHAPES)('the authorized input of an analysis, %s', (s) => {
  const entities = (count: number): string[] => Array.from({ length: count }, (_, index) => entityKey(s.party, `a${index}`));
  const answerNodes = (refs: ElementRefs): SummaryReading => reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId)));

  it('fails when a key of the view is not one of the four forms the client writes, and reads nothing', async () => {
    const rig = rigOf(answerNodes);
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: ['not a key'], roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'view-keys' });
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [JSON.stringify(['node', 'other-source', s.party, 'x'])], roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'view-keys' });
    expect(rig.asked).toHaveLength(0);
  });

  it('fails when the request has no investigation reader or the scope has no investigation, and the source-only reader is never used', async () => {
    const none = rigOf(answerNodes, 'none');
    expect(await readAnalysisInput({ request: none.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'not-readable' });
    const wrong = rigOf(answerNodes, 'readSourceElements');
    expect(await readAnalysisInput({ request: wrong.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'not-readable' });
    expect(await readAnalysisInput({ request: wrong.request, scope: { sourceId: SOURCE, mask: true }, viewKeys: entities(2), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'not-readable' });
    const unbound = rigOf(answerNodes);
    expect(await readAnalysisInput({ request: unbound.request, scope: { sourceId: SOURCE, mask: true }, viewKeys: entities(2), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'not-readable' });
    expect([wrong.asked.length, unbound.asked.length]).toEqual([0, 0]);
  });

  it('refuses a view over the turn\'s view cap before it reads anything, and takes one at the cap', async () => {
    const rig = rigOf(answerNodes);
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(ASSISTANT_VIEW_KEYS_MAX + 1), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'view-keys' });
    expect(rig.asked).toHaveLength(0);
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(ASSISTANT_VIEW_KEYS_MAX), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ status: 'ok', retrieval: { references: ASSISTANT_VIEW_KEYS_MAX, reads: 3 } });
  });

  it('makes no call and says the input is empty when there is nothing to read', async () => {
    const rig = rigOf(answerNodes);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [], roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ status: 'empty', retrieval: { references: 0, reads: 0, nodes: 0, edges: 0 } });
    expect(rig.asked).toHaveLength(0);
  });

  it('stops at the ceiling: a call the turn may not make is not made, and what was not asked for is counted as unread', async () => {
    const rig = rigOf(answerNodes);
    const charge = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(250), roles: rolesOf(s), limits: LIMITS, charge });
    expect(rig.asked).toHaveLength(1);
    expect(result).toMatchObject({ status: 'ok', retrieval: { references: 250, reads: 1, nodes: 100, unread: 150, notRetrieved: { quality: 'lowerBound', value: 0, scope: 'not-retrieved' } } });
    const none = await readAnalysisInput({ request: rigOf(answerNodes).request, scope: INVESTIGATION, viewKeys: entities(10), roles: rolesOf(s), limits: LIMITS, charge: () => false });
    expect(none).toMatchObject({ status: 'stopped', reason: 'budget', retrieval: { reads: 0, unread: 10 } });
  });

  it('stops when the turn is cancelled, and keeps the counts of a cancel that happens during a read', async () => {
    const controller = new AbortController();
    controller.abort();
    const early = rigOf(answerNodes);
    expect(await readAnalysisInput({ request: early.request, scope: INVESTIGATION, viewKeys: entities(3), roles: rolesOf(s), limits: LIMITS, signal: controller.signal })).toMatchObject({ status: 'stopped', reason: 'cancelled', retrieval: { reads: 0, unread: 3 } });
    const live = new AbortController();
    const rig = rigOf(() => {
      live.abort();
      throw new Error('stopped');
    });
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(3), roles: rolesOf(s), limits: LIMITS, signal: live.signal })).toMatchObject({ status: 'stopped', reason: 'cancelled', retrieval: { reads: 1, unread: 0, failed: 3, stoppedBy: 'cancelled' } });
  });

  it('lets an audit failure and a refusal of the source reach the turn, as the gate raises them and as the extension does, and gives any other failure as unexpected', async () => {
    for (const code of ['AUDIT_UNAVAILABLE', 'NOT_FOUND'] as const) {
      for (const make of [() => new AppError(code), () => new ExtensionRefusal({ code })]) {
        const rig = rigOf(() => {
          throw make();
        });
        await expect(readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).rejects.toMatchObject({ code });
      }
    }
    const lookalike = rigOf(() => {
      throw Object.assign(new Error('refused'), { code: 'NOT_FOUND' });
    });
    expect(await readAnalysisInput({ request: lookalike.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ status: 'failed', code: 'unexpected-error' });
    const broken = rigOf(() => {
      throw new Error('boom');
    });
    expect(await readAnalysisInput({ request: broken.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ status: 'failed', code: 'unexpected-error', retrieval: { reads: 1, unread: 0, failed: 1, nodes: 0 } });
  });

  it('passes on a failure of the type rules, with the turn still running and when the turn has stopped during the read', async () => {
    const rules = Object.assign(new Error('the rules could not be read'), { rulesFailure: 'unread' });
    for (const stopsFirst of [false, true]) {
      const live = new AbortController();
      const rig = rigOf(() => {
        if (stopsFirst) live.abort();
        throw rules;
      });
      await expect(readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS, signal: live.signal })).rejects.toBe(rules);
    }
  });

  it('refuses the input, with nothing of its first call, when access changes between two of its calls, as the gate raises it and as the extension does', async () => {
    for (const make of [() => Object.assign(new AppError('CONFLICT'), { details: { reason: 'read-access-changed' } }), () => new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' })]) {
      const rig = rigOf((refs, call) => {
        if (call === 1) throw make();
        return answerNodes(refs);
      });
      await expect(readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(MAX_READ_REFS + 1), roles: rolesOf(s), limits: LIMITS })).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(rig.asked).toHaveLength(2);
    }
  });

  it('refuses an input over the limit of the runner, with the counts, and builds nothing', async () => {
    const rig = rigOf(answerNodes);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(5), roles: rolesOf(s), limits: { maxElements: 3, maxEdges: 10 } });
    expect(result).toMatchObject({ status: 'refused', code: 'limit-elements', counts: { maxElements: 3, maxEdges: 10 } });
  });

  it('reads the view and the earlier reads by reference in chunks of at most the limit of a read, each element once', async () => {
    const rig = rigOf(answerNodes);
    const recorded: ElementRefs = { entities: Array.from({ length: 60 }, (_, index) => ({ sourceId: SOURCE, entityType: s.party, stableId: `a${index + 90}` })), edges: [], aggregates: [], derived: [] };
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(120), recorded, roles: rolesOf(s), limits: LIMITS });
    expect(rig.asked.map((chunk) => chunk.entities.length)).toEqual([MAX_READ_REFS, 50]);
    expect(rig.asked.every((chunk) => chunk.entities.length <= MAX_READ_REFS)).toBe(true);
    expect(new Set(rig.asked.flatMap((chunk) => chunk.entities.map((ref) => ref.stableId))).size).toBe(150);
    expect(result).toMatchObject({ status: 'ok', retrieval: { references: 150, reads: 2, nodes: 150, edges: 0 } });
  });

  it('keeps a masked value masked, and builds the projection from what the gate returned only', async () => {
    const withIdentifier = (refs: ElementRefs): SummaryReading =>
      reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId, ref.entityType === s.ident ? [prop(s.number, null, true)] : [])));
    const rig = rigOf(withIdentifier);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [entityKey(s.party, 'a1'), entityKey(s.ident, 'i1')], roles: rolesOf(s), limits: LIMITS });
    if (result.status !== 'ok') throw new Error('not ok');
    expect(result.report.maskedValues.reduce((total, entry) => total + ('value' in entry.count ? entry.count.value : 0), 0)).toBe(1);
    expect(JSON.stringify(result.projection)).not.toContain('"text"');
  });

  it('sums what the reads did not retrieve, as weak as the weakest, and counts what did not resolve and what the person may not export', async () => {
    const answers = [reading([node(s.party, 'a1')], [], { notRetrieved: COUNT(2), uncounted: 1, unresolved: 3 }), reading([node(s.party, 'a2')], [], { notRetrieved: COUNT(3), uncounted: 2, omitted: true })];
    const rig = rigOf((_refs, call) => answers[call] ?? reading([]));
    const keys = [...Array.from({ length: MAX_READ_REFS }, (_, index) => entityKey(s.party, `z${index}`)), entityKey(s.party, 'last')];
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ retrieval: { notRetrieved: { quality: 'estimated', value: 5, scope: 'not-retrieved' }, uncounted: 3, unresolved: 3, leftOutForExport: true } });
    const unknown = rigOf(() => reading([node(s.party, 'a1')], [], { notRetrieved: { quality: 'unknown', scope: 'page' } }));
    expect(await readAnalysisInput({ request: unknown.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'unknown' } } });
  });

  it('reports an unexpected failure to its fault hook as a value-free line: where it failed, the error\'s kind or the projection\'s issues, never a message or a value', async () => {
    const faults: unknown[] = [];
    const broken = rigOf(() => {
      throw new TypeError('a message that holds V-0042');
    });
    expect(await readAnalysisInput({ request: broken.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS, onFault: (fault) => void faults.push(fault) })).toMatchObject({ status: 'failed', code: 'unexpected-error' });
    expect(faults).toEqual([{ at: 'read', error: 'TypeError' }]);
    const a = node(s.party, 'a1');
    const b = node(s.party, 'b1');
    const bad: GraphEdge = { ...edge(s.rel, a, b, 'x'), ref: { sourceId: SOURCE, aggregate: { type: s.rel, from: a.ref, to: b.ref } }, memberCount: { quality: 'exact', value: -1, scope: 'aggregate:members' } };
    const refused = rigOf(() => reading([a, b], [bad]));
    expect(await readAnalysisInput({ request: refused.request, scope: INVESTIGATION, viewKeys: [entityKey(s.party, 'a1'), entityKey(s.party, 'b1')], roles: rolesOf(s), limits: LIMITS, onFault: (fault) => void faults.push(fault) })).toMatchObject({ status: 'failed', code: 'unexpected-error' });
    expect(faults[1]).toMatchObject({ at: 'projection', issues: expect.arrayContaining([{ path: 'edges.0.memberCount.value', code: expect.any(String) }]) });
    expect(JSON.stringify(faults)).not.toMatch(/V-0042|a1|b1/);
  });

  describe('a relationship whose ends the reads did not return', () => {
    const a = node(s.party, 'a1');
    const b = node(s.party, 'b1');
    const aggregateOf = (from: GraphNode, to: GraphNode): GraphEdge => ({ ...edge(s.rel, from, to, 'x'), ref: { sourceId: SOURCE, aggregate: { type: s.rel, from: from.ref, to: to.ref } }, memberCount: { quality: 'exact', value: 2, scope: 'aggregate:members' } });
    const aggregateKey = (from: GraphNode, to: GraphNode) => JSON.stringify(['edge', SOURCE, 'aggregate', s.rel, entityKey(s.party, from.ref.stableId), entityKey(s.party, to.ref.stableId)]);
    // the gate answers each read with what it was asked for: the aggregate, or the entities by their IDs
    const gate = () => rigOf((refs) => reading(refs.entities.flatMap((ref) => [a, b].filter((each) => each.ref.stableId === ref.stableId)), refs.aggregates.length > 0 ? [aggregateOf(a, b), aggregateOf(b, a)] : []));

    it('brings them: its ends are read through the gate, charged as one more read, and the relationship is projected', async () => {
      const rig = gate();
      const charge = vi.fn(() => true);
      const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [aggregateKey(a, b), aggregateKey(b, a)], roles: rolesOf(s), limits: LIMITS, charge });
      expect(rig.asked.map((refs) => [refs.aggregates.length, refs.entities.map((ref) => ref.stableId).sort()])).toEqual([[2, []], [0, ['a1', 'b1']]]);
      expect(charge).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ status: 'ok', retrieval: { reads: 2, nodes: 2, edges: 2 }, report: { edgesWithoutEnd: { quality: 'exact', value: 0 } } });
      expect(result.status === 'ok' ? result.projection.edges : []).toHaveLength(2);
    });

    it('counts what it could not project when the budget left no read for its ends, never as none', async () => {
      const rig = gate();
      const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [aggregateKey(a, b), aggregateKey(b, a)], roles: rolesOf(s), limits: LIMITS, charge: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
      expect(rig.asked).toHaveLength(1);
      expect(result).toMatchObject({ retrieval: { reads: 1, unread: 2, stoppedBy: 'budget' } });
      expect(result.status === 'ok' ? result.report.edgesWithoutEnd : undefined).toEqual({ quality: 'exact', value: 2, scope: 'input' });
    });
  });

  describe('entities read with no relationship', () => {
    const a = node(s.party, 'a1');
    const keys = [entityKey(s.party, 'a1')];
    const exactRead = (refs: ElementRefs) => ({ ...reading(refs.entities.length > 0 ? [a] : [], []), notRetrieved: { quality: 'exact' as const, value: 0, scope: 'page' } });

    it('say nothing is known of their relationships, never an exact nothing, when the run has not shown they have none', async () => {
      const result = await readAnalysisInput({ request: rigOf(exactRead).request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS });
      expect(result).toMatchObject({ status: 'ok', projection: { coverage: { notRetrieved: { quality: 'unknown' } } } });
      expect(result.status === 'ok' ? result.retrieval.relationshipsKnownNone : 'not ok').toBeUndefined();
    });

    it('keep the reads\' exact count, and say the run knows they have none, when the run widened them to none', async () => {
      const result = await readAnalysisInput({ request: rigOf(exactRead).request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS, relationshipsKnownNone: true });
      expect(result).toMatchObject({ status: 'ok', retrieval: { relationshipsKnownNone: true }, projection: { coverage: { notRetrieved: { quality: 'exact', value: 0 } } } });
    });
  });

  it('projects the relationships the gate returned, from the same read as the nodes', async () => {
    const a = node(s.party, 'a1');
    const i = node(s.ident, 'i1');
    const rig = rigOf(() => reading([a, i], [edge(s.rel, a, i, 'e1')]));
    const keys = [entityKey(s.party, 'a1'), entityKey(s.ident, 'i1')];
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ status: 'ok', retrieval: { nodes: 2, edges: 1 } });
  });

  describe('the coverage of the read', () => {
    const keysOf = (count: number): string[] => [...Array.from({ length: count }, (_, index) => entityKey(s.party, `c${index}`))];
    const answers = (items: SummaryReading[]) => rigOf((_refs, call) => items[call] ?? reading([]));
    const nodeFor = (id: string) => node(s.party, id);
    const COUNT_OF = (quality: 'exact' | 'estimated' | 'lowerBound' | 'unknown', value?: number) => ({ quality, scope: 'page', ...(value === undefined ? {} : { value }) });

    it('joins two chunks that both have something left as an estimate and never as an exact sum, and keeps one positive chunk exact', async () => {
      const both = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT(2) }), reading([nodeFor('b')], [], { notRetrieved: COUNT(3) })]);
      expect(await readAnalysisInput({ request: both.request, scope: INVESTIGATION, viewKeys: keysOf(MAX_READ_REFS + 1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'estimated', value: 5 } } });
      const one = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT(0) }), reading([nodeFor('b')], [], { notRetrieved: COUNT(3) })]);
      expect(await readAnalysisInput({ request: one.request, scope: INVESTIGATION, viewKeys: keysOf(MAX_READ_REFS + 1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'exact', value: 3 } } });
    });

    it('keeps an estimate an estimate and never turns it into a lower bound it has no floor for, and an unknown chunk leaves the floor of the others', async () => {
      const estimate = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT_OF('estimated', 4) }), reading([nodeFor('b')], [], { notRetrieved: COUNT(1) })]);
      expect(await readAnalysisInput({ request: estimate.request, scope: INVESTIGATION, viewKeys: keysOf(MAX_READ_REFS + 1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'estimated', value: 5 } } });
      const lone = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT_OF('estimated', 4) })]);
      expect(await readAnalysisInput({ request: lone.request, scope: INVESTIGATION, viewKeys: keysOf(1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'estimated', value: 4 } } });
      const unknown = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT(2) }), reading([nodeFor('b')], [], { notRetrieved: COUNT_OF('unknown') })]);
      expect(await readAnalysisInput({ request: unknown.request, scope: INVESTIGATION, viewKeys: keysOf(MAX_READ_REFS + 1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'lowerBound', value: 2 } } });
    });

    it('does not add the references never asked for to the count of what was not retrieved, and reports them on their own', async () => {
      const rig = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT(0) })]);
      const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keysOf(MAX_READ_REFS * 2 + 5), roles: rolesOf(s), limits: LIMITS, charge: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
      expect(result).toMatchObject({ status: 'ok', retrieval: { unread: MAX_READ_REFS + 5, notRetrieved: { quality: 'lowerBound', value: 0 } } });
    });

    it('marks a read that left references unresolved, or elements the person may not export, as stopped: the coverage is a lower bound and a missing leg of an intermediary is a lower bound of skipped links', async () => {
      const middle = `${s.party}_m`;
      const roles = { ...rolesOf(s), intermediaries: [{ entityType: middle, firstLeg: `${s.rel}_in`, secondLeg: `${s.rel}_out` }] };
      const far = node(s.party, 'far');
      const via = node(middle, 'via');
      const lone = edge(`${s.rel}_in`, far, via, 'leg1');
      const keys = [entityKey(s.party, 'far'), entityKey(middle, 'via')];
      for (const extra of [{ unresolved: 1 }, { omitted: true }, {}] as const) {
        const rig = rigOf(() => reading([far, via], [lone], extra));
        const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keys, roles, limits: LIMITS });
        if (result.status !== 'ok') throw new Error('not ok');
        const stopped = Object.keys(extra).length > 0;
        expect(result.report.skippedIntermediaries.incomplete.quality).toBe(stopped ? 'lowerBound' : 'exact');
        expect(result.projection.incompleteLinks.map((entry) => entry.reasons)).toEqual([[stopped ? 'page-partial' : 'leg-missing']]);
        expect(result.projection.coverage.notRetrieved).toMatchObject({ quality: 'lowerBound', value: 1 });
      }
    });

    it('carries the reads\' counts of unresolved and unexported through an empty result, and says a read stopped before its first call is not an empty input', async () => {
      const rig = answers([reading([], [], { unresolved: 2, omitted: true })]);
      expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keysOf(2), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ status: 'empty', retrieval: { reads: 1, unresolved: 2, leftOutForExport: true } });
      const spent = answers([]);
      expect(await readAnalysisInput({ request: spent.request, scope: INVESTIGATION, viewKeys: keysOf(2), roles: rolesOf(s), limits: LIMITS, charge: () => false })).toMatchObject({ status: 'stopped', reason: 'budget', retrieval: { reads: 0, unread: 2 } });
      expect(spent.asked).toHaveLength(0);
    });

    it('keeps the coverage and the counts of the chunks that were read when a later chunk fails, and counts the failed chunk as failed and the rest as unread', async () => {
      const rig = rigOf((refs, call) => {
        if (call === 1) throw new Error('second chunk broke');
        return reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId)), [], { notRetrieved: COUNT(4), uncounted: 2, unresolved: 1 });
      });
      const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keysOf(250), roles: rolesOf(s), limits: LIMITS });
      expect(result).toEqual({
        status: 'failed',
        code: 'unexpected-error',
        retrieval: { references: 250, reads: 2, nodes: 100, edges: 0, unresolved: 1, leftOutForExport: false, unread: 50, failed: 100, notRetrieved: { quality: 'lowerBound', value: 4, scope: 'not-retrieved' }, uncounted: 2 },
      });
    });

    it('reports a link returned in another chunk than an end of it as an unknown count, never as a sum the chunks cannot support', async () => {
      const a = nodeFor('left');
      const b = nodeFor('right');
      const joined = edge(s.rel, a, b, 'link-1');
      const split = answers([reading([a], [joined], { notRetrieved: COUNT(0) }), reading([b], [], { notRetrieved: COUNT(1) })]);
      const keys = [...keysOf(MAX_READ_REFS - 1), entityKey(s.party, 'left'), entityKey(s.party, 'right')];
      expect(await readAnalysisInput({ request: split.request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS })).toMatchObject({ status: 'ok', retrieval: { reads: 2, edges: 1, notRetrieved: { quality: 'unknown', scope: 'not-retrieved' } } });
      const together = answers([reading([a, b], [joined], { notRetrieved: COUNT(0) }), reading([nodeFor('other')], [], { notRetrieved: COUNT(0) })]);
      const same = [...keysOf(MAX_READ_REFS - 2), entityKey(s.party, 'left'), entityKey(s.party, 'right'), entityKey(s.party, 'other')];
      expect(await readAnalysisInput({ request: together.request, scope: INVESTIGATION, viewKeys: same, roles: rolesOf(s), limits: LIMITS })).toMatchObject({ status: 'ok', retrieval: { reads: 2, notRetrieved: { quality: 'exact', value: 0 } } });
    });

    it('says why the reads ended when a read limit stopped a later chunk, and frees the slot of every call that was charged', async () => {
      const rig = answers([reading([nodeFor('a')], [], { notRetrieved: COUNT(0) })]);
      const release = vi.fn();
      const charge = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keysOf(MAX_READ_REFS + 5), roles: rolesOf(s), limits: LIMITS, charge, release });
      expect(result).toMatchObject({ status: 'ok', retrieval: { reads: 1, unread: 5, stoppedBy: 'budget' } });
      expect(release).toHaveBeenCalledTimes(1);
      const broken = rigOf(() => {
        throw new Error('read broke');
      });
      const freed = vi.fn();
      await readAnalysisInput({ request: broken.request, scope: INVESTIGATION, viewKeys: keysOf(1), roles: rolesOf(s), limits: LIMITS, release: freed });
      expect(freed).toHaveBeenCalledTimes(1);
    });

    it('takes at most the reader\'s combined cap of aggregate and derived references in one call, and no more than a read takes of the other kinds', async () => {
      const end = (id: string) => ({ sourceId: SOURCE, entityType: s.party, stableId: id });
      const aggregate = (id: number): AggregateEdgeRef => ({ sourceId: SOURCE, aggregate: { type: s.rel, from: end(`f${id}`), to: end(`t${id}`) } });
      const derived = (id: number): DerivedEdgeRef => ({ sourceId: SOURCE, derived: { ruleId: 'rule', from: end(`f${id}`), to: end(`t${id}`) } });
      const recorded: ElementRefs = { entities: [], edges: [], aggregates: Array.from({ length: 100 }, (_unused, index) => aggregate(index)), derived: Array.from({ length: 100 }, (_unused, index) => derived(index)) };
      const rig = rigOf(() => reading([]));
      await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [], recorded, roles: rolesOf(s), limits: LIMITS });
      expect(rig.asked.map((chunk) => chunk.aggregates.length + chunk.derived.length)).toEqual([100, 100]);
      expect(rig.asked.flatMap((chunk) => chunk.aggregates)).toHaveLength(100);
      expect(rig.asked.flatMap((chunk) => chunk.derived)).toHaveLength(100);
    });

    it('counts a value cut to a limit as unavailable, never as the whole', async () => {
      const cut = { ...prop(s.number, 'abcdefgh'), truncated: { limit: 3 } };
      const rig = rigOf(() => reading([node(s.ident, 'i1', [cut])]));
      const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [entityKey(s.ident, 'i1')], roles: rolesOf(s), limits: LIMITS });
      if (result.status !== 'ok') throw new Error('not ok');
      expect(result.report.unavailableValues.reduce((total, entry) => total + ('value' in entry.count ? entry.count.value : 0), 0)).toBe(1);
    });
  });
});
