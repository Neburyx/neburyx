import type { AuditSink, Count, DegreePreview, RankedReadOffer } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { Restriction } from '../mapping/narrow.js';
import type { Principal } from '../seams/seams.js';
import type { DegreePreviewService } from './degree-preview-service.js';

/** A relationship type read in one direction: the unit the degree preview counts. */
export interface RankedReadPair {
  readonly relationshipType: string;
  readonly direction: 'out' | 'in';
}

const RANKED_READ_REASON = 'ranked-read-too-costly';
const REFUSED_ACTION = 'graph.expand';

/** What a count proves of the relationships a ranking must match: its value when exact or a lower bound, the cap (the most the live read proved) when estimated, nothing when unknown. */
function provenFloor(count: Count, cap: number): number {
  if (count.quality === 'exact' || count.quality === 'lowerBound') return count.value ?? 0;
  return count.quality === 'estimated' ? cap : 0;
}

function floorOf(preview: DegreePreview, pair: RankedReadPair, cap: number): { readonly floor: number; readonly exact: boolean } {
  const entry = preview.byType.find((candidate) => candidate.relationshipType === pair.relationshipType && candidate.direction === pair.direction);
  return entry === undefined ? { floor: 0, exact: false } : { floor: provenFloor(entry.count, cap), exact: entry.count.quality === 'exact' };
}

/**
 * Decides from the degree counts whether a ranking is refused. The statement of a ranked page matches every relationship of the types it reads before it sorts and cuts, so the work follows the sum of the counts
 * of those types in the direction asked, an upper bound for any one neighbor type. A sum is compared on what the counts prove (`provenFloor`), so a capped or unknown count never refuses by guess. The offer is the ranking
 * limited to the relationship types whose own count is exact and within the bound, when there is one, otherwise the unranked page.
 */
export function rankedReadOffer(preview: DegreePreview, pairs: readonly RankedReadPair[], maxNeighbors: number, cap: number): RankedReadOffer | undefined {
  const floors = pairs.map((pair) => ({ pair, ...floorOf(preview, pair, cap) }));
  if (floors.reduce((sum, entry) => sum + entry.floor, 0) <= maxNeighbors) return undefined;
  const byType = new Map<string, { floor: number; exact: boolean }>();
  for (const entry of floors) {
    const held = byType.get(entry.pair.relationshipType);
    byType.set(entry.pair.relationshipType, { floor: (held?.floor ?? 0) + entry.floor, exact: (held?.exact ?? true) && entry.exact });
  }
  return [...byType.values()].some((entry) => entry.exact && entry.floor <= maxNeighbors) ? 'narrow-relationship-types' : 'unranked-expand';
}

export interface RankedReadGuard {
  check(request: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string; readonly entityType: string; readonly stableId: string; readonly mask: boolean; readonly signal?: AbortSignal; readonly pairs: readonly RankedReadPair[]; readonly maxNeighbors: number; readonly cap: number; readonly plannedFrom?: { readonly restriction?: Restriction | undefined } }): Promise<void>;
}

/**
 * Reads the degree of the anchor through the gate (the preview service: its own read slot and audit event) before a ranking is read, and refuses the ranking with `QUERY_BUDGET_EXCEEDED` when it is over the bound. A degree read
 * that fails (not found, refused, out of time, or any other source failure) leaves the ranking to run under the source's read budget; a cancel, a rate limit, a read whose event cannot be stored and a change of the person's access
 * end the request.
 */
export function createRankedReadGuard(deps: { readonly degrees: DegreePreviewService; readonly audit: AuditSink; readonly logger: { warn(fields: object, message: string): void } }): RankedReadGuard {
  return {
    async check(request) {
      let preview: DegreePreview;
      try {
        preview = await deps.degrees.preview({ traceId: request.traceId, principal: request.principal, sourceId: request.sourceId, entityType: request.entityType, stableId: request.stableId, mask: request.mask, ...(request.signal === undefined ? {} : { signal: request.signal }), ...(request.plannedFrom === undefined ? {} : { plannedFrom: request.plannedFrom }) });
      } catch (error) {
        if (!(error instanceof AppError) || error.code === 'AUDIT_UNAVAILABLE' || error.code === 'RATE_LIMITED' || error.code === 'CONFLICT') throw error;
        return;
      }
      const offer = rankedReadOffer(preview, request.pairs, request.maxNeighbors, request.cap);
      if (offer === undefined) return;
      await recordDelivery(deps.audit, { actorId: request.principal.id, actorRole: request.principal.role, action: REFUSED_ACTION, result: 'refused', sourceId: request.sourceId, resourceType: RANKED_READ_REASON, traceId: request.traceId }, deps.logger);
      throw new AppError('QUERY_BUDGET_EXCEEDED', { reason: RANKED_READ_REASON, offer });
    },
  };
}
