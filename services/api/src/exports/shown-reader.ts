import { COVERAGE_MAX_ENTITIES, COVERAGE_SCOPE, MAX_READ_REFS, combineCoverage, maskedFieldCountOf, type AggregateEdgeRef, type CapturedEdgeEvidence, type Count, type CoverageEntity, type DerivedEdgeRef, type ElementRef, type GraphEdge, type GraphNode, type StoredEdgeRef } from '@neburyx/contracts';
import { AppError, RequestCancelled } from '../errors.js';
import { canonicalJson } from '../gate/cursor/binding.js';
import { DEFAULT_BUDGETS } from '../gate/budgets.js';
import type { ReadLog } from '../gate/read-log.js';
import type { PlannedFrom } from '../gate/types.js';
import type { CoverageService } from '../graph/coverage-service.js';
import { READ_REFS_AUDIT_ACTION, type ReadRefsService } from '../graph/read-refs-service.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { Principal } from '../seams/seams.js';
import { unknownCount } from './unlisted-figures.js';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from './limits.js';

interface ShownReference {
  readonly entities: readonly ElementRef[];
  readonly edges: readonly StoredEdgeRef[];
  readonly aggregates: readonly AggregateEdgeRef[];
  readonly derived: readonly DerivedEdgeRef[];
}

interface ShownReadCall extends ShownReference {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly mask?: boolean;
  readonly signal?: AbortSignal;
  /** A log the reads of this call are added to, for a capture. */
  readonly readLog?: ReadLog;
  /** Told the evidence state of each stored edge read, for a capture. */
  readonly evidenceStates?: (state: CapturedEdgeEvidence) => void;
  /** The reason a view over a limit is refused with; absent, the export's. */
  readonly tooLargeReason?: 'export-too-large' | 'pack-too-large';
  /** The view and the masking a caller planned from; absent, the reading takes them as it begins. */
  readonly plannedFrom?: PlannedFrom & { readonly mask: boolean };
}

interface ShownRead {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  /** True when something was left out because the person may not export it; nothing says what or how many. */
  readonly omitted: boolean;
  /** True when a reference asked for came back with no item (it no longer resolves, or the read left it out). */
  readonly unresolved: boolean;
  /** How many distinct references asked for came back with no item, counted before the export right leaves anything out; 0 for a person something is hidden from, for whom `unresolved` may then be true beside it. */
  readonly unresolvedCount: number;
  /** How many distinct fields in the read items are masked. */
  readonly maskedFields: number;
  readonly notRetrieved: Count;
  /** How many of the exported entities the coverage count could not count (no cached preview), summed over the chunks. */
  readonly uncounted: number;
}

export interface ShownReaderLimits {
  readonly maxEntities: number;
  readonly maxRelationships: number;
  readonly maxAggregates: number;
  readonly batch: number;
  readonly requestTimeoutMs: number;
  readonly coverageChunk: number;
}

export const DEFAULT_SHOWN_LIMITS: ShownReaderLimits = {
  maxEntities: MAX_EXPORT_ENTITIES,
  maxRelationships: MAX_EXPORT_RELATIONSHIPS,
  maxAggregates: MAX_EXPORT_AGGREGATES,
  batch: MAX_READ_REFS,
  requestTimeoutMs: DEFAULT_BUDGETS.requestTimeoutMs,
  coverageChunk: COVERAGE_MAX_ENTITIES,
};

export interface ShownReader {
  read(call: ShownReadCall): Promise<ShownRead>;
}

interface Deps {
  readonly access: Pick<SourceAccess, 'requireView'>;
  readonly readRefs: ReadRefsService;
  readonly coverage: CoverageService;
  readonly limits?: ShownReaderLimits;
}

const EMPTY_COUNT: Count = { value: 0, quality: 'exact', scope: COVERAGE_SCOPE };

function distinct<T>(list: readonly T[]): T[] {
  const seen = new Map<string, T>();
  for (const entry of list) seen.set(canonicalJson(entry), entry);
  return [...seen.values()];
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < list.length; index += size) out.push(list.slice(index, index + size));
  return out;
}

const entityKey = (ref: ElementRef): string => `${ref.entityType}\u0000${ref.stableId}`;

/** What a loaded relationship counts for each of its ends, and how sure that count is. */
function loadedCounts(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): CoverageEntity[] {
  const loaded = new Map<string, { relationships: number; quality: CoverageEntity['loadedQuality'] }>();
  for (const node of nodes) loaded.set(entityKey(node.ref), { relationships: 0, quality: 'exact' });
  const weaker = (held: CoverageEntity['loadedQuality'], next: CoverageEntity['loadedQuality']): CoverageEntity['loadedQuality'] => (held === 'unknown' || next === 'unknown' ? 'unknown' : held === 'estimated' || next === 'estimated' ? 'estimated' : 'exact');
  for (const edge of edges) {
    const member = edge.memberCount;
    const count = member === undefined ? 1 : (member.value ?? 0);
    const quality: CoverageEntity['loadedQuality'] = member === undefined || member.quality === 'exact' ? 'exact' : member.quality === 'estimated' ? 'estimated' : 'unknown';
    for (const end of [edge.from, edge.to]) {
      const held = loaded.get(entityKey(end));
      if (held === undefined) continue;
      held.relationships += count;
      held.quality = weaker(held.quality, quality);
    }
  }
  return nodes.map((node) => {
    const held = loaded.get(entityKey(node.ref));
    return { ref: node.ref, loadedRelationships: held?.relationships ?? 0, loadedQuality: held?.quality ?? 'exact' };
  });
}

export function createShownReader(deps: Deps): ShownReader {
  const limits = deps.limits ?? DEFAULT_SHOWN_LIMITS;
  const bindingOf = async (call: ShownReadCall): Promise<PlannedFrom & { readonly mask: boolean }> => {
    const { view, masksValues } = await deps.access.requireView({ traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, auditAction: READ_REFS_AUDIT_ACTION });
    return { restriction: view.restriction, mask: masksValues(call.mask === true) };
  };

  return {
    async read(call) {
      const entities = distinct(call.entities);
      const edges = distinct(call.edges);
      const aggregates = distinct(call.aggregates);
      const derived = distinct(call.derived);
      const exceeded = entities.length > limits.maxEntities ? 'entities' : edges.length > limits.maxRelationships ? 'relationships' : aggregates.length + derived.length > limits.maxAggregates ? 'aggregates' : undefined;
      if (exceeded !== undefined) {
        throw new AppError('INVALID_REQUEST', { reason: call.tooLargeReason ?? 'export-too-large', maxEntities: limits.maxEntities, maxRelationships: limits.maxRelationships, maxAggregates: limits.maxAggregates, exceeded });
      }

      // the whole reading is of one view and one masking: every batch and every coverage chunk is held to it, so no answer mixes two decisions
      const plannedFrom = call.plannedFrom ?? (await bindingOf(call));
      const deadline = AbortSignal.timeout(limits.requestTimeoutMs);
      const signal = call.signal === undefined ? deadline : AbortSignal.any([call.signal, deadline]);
      const timedOut = (): AppError => new AppError('QUERY_TIMEOUT', { timeoutMs: limits.requestTimeoutMs });
      const givenUp = (): boolean => call.signal?.aborted === true;
      const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
        // a client that has given up starts no further read
        if (givenUp()) throw new RequestCancelled();
        if (deadline.aborted && call.signal?.aborted !== true) throw timedOut();
        try {
          return await work();
        } catch (error) {
          if (error instanceof RequestCancelled && deadline.aborted && call.signal?.aborted !== true) throw timedOut();
          throw error;
        }
      };

      const nodes: GraphNode[] = [];
      const items: GraphEdge[] = [];
      const parts = {
        entities: chunks(entities, limits.batch),
        edges: chunks(edges, limits.batch),
        aggregates: chunks(aggregates, limits.batch),
        derived: chunks(derived, limits.batch),
      };
      const calls = Math.max(parts.entities.length, parts.edges.length, parts.aggregates.length, parts.derived.length);
      for (let index = 0; index < calls; index += 1) {
        const answer = await guarded(() =>
          deps.readRefs.read({
            traceId: call.traceId,
            principal: call.principal,
            signal,
            countRate: false,
            plannedFrom,
            ...(call.readLog === undefined ? {} : { readLog: call.readLog }),
            ...(call.evidenceStates === undefined ? {} : { evidenceStates: call.evidenceStates }),
            request: { sourceId: call.sourceId, ...(call.mask === undefined ? {} : { mask: call.mask }), entities: parts.entities[index] ?? [], edges: parts.edges[index] ?? [], aggregates: parts.aggregates[index] ?? [], derived: parts.derived[index] ?? [] },
          }),
        );
        nodes.push(...answer.nodes);
        items.push(...answer.edges);
      }

      const exportable = nodes.filter((node) => node.authorization.canExport);
      const refused = new Set(nodes.filter((node) => !node.authorization.canExport).map((node) => entityKey(node.ref)));
      const relationships = items.filter((edge) => !refused.has(entityKey(edge.from)) && !refused.has(entityKey(edge.to)));
      const omitted = exportable.length !== nodes.length || relationships.length !== items.length;

      const unresolved = nodes.length < entities.length || items.length < edges.length + aggregates.length + derived.length;
      // no figure of what was not returned for a person a type is hidden from: it would count what is hidden with what is gone
      const unresolvedCount = plannedFrom.restriction !== undefined ? 0 : Math.max(0, entities.length - nodes.length) + Math.max(0, edges.length + aggregates.length + derived.length - items.length);

      let notRetrieved = plannedFrom.restriction === undefined ? EMPTY_COUNT : unknownCount(EMPTY_COUNT);
      let uncounted = 0;
      if (exportable.length > 0) {
        const wanted = loadedCounts(exportable, relationships);
        const answers: Count[] = [];
        for (const chunk of chunks(wanted, limits.coverageChunk)) {
          const answered = await guarded(() => deps.coverage.coverage({ traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, mask: call.mask === true, entities: chunk, countRate: false, plannedFrom }));
          answers.push(answered.notRetrieved);
          uncounted += answered.uncounted;
        }
        notRetrieved = combineCoverage(answers);
      }

      return { nodes: exportable, edges: relationships, omitted, unresolved, unresolvedCount, maskedFields: maskedFieldCountOf(exportable, relationships), notRetrieved, uncounted };
    },
  };
}
