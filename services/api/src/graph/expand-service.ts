import type { Count, ExpandFilter, ExpandPage, ExpandPageWindow, ExpandRank, ExpandResponse, GraphEdge, GraphNode, Window } from '@neburyx/contracts';
import { AppError, RulesRefusal } from '../errors.js';
import type { EntityReader } from '../entities/entity-reader.js';
import { canonicalJson } from '../gate/cursor/binding.js';
import type { ExpansionPage } from '../gate/normalize/expansion.js';
import { EXPAND_COUNT_ID, type ExpandCountItem } from '../gate/templates/expand-count.js';
import { EXPAND_NEIGHBORS_ID, expandNeighborsTemplate } from '../gate/templates/expand-neighbors.js';
import { expandBranchesOf, undeclaredFilter, undeclaredRank, type ExpandDirection } from '../gate/templates/expand-statement.js';
import type { Gate, GatePage, GateRequest, SourceAllowlist } from '../gate/types.js';
import type { SourceAccess } from '../investigations/source-access.js';
import { RANKED_READ_MAX_NEIGHBORS } from '../mapping/budgets.js';
import type { SourceModel } from '../mapping/model.js';
import type { Principal } from '../seams/seams.js';
import { expandWindowInstantsOf } from './expand-window.js';
import type { RankedReadGuard, RankedReadPair } from './ranked-read-guard.js';

interface ExpandServiceRequest {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly relTypes?: readonly string[];
  readonly neighborTypes: readonly string[];
  readonly direction: ExpandDirection;
  readonly filters?: readonly ExpandFilter[];
  readonly rank?: ExpandRank;
  readonly window?: Window;
  readonly limit?: number;
  readonly cursors?: Readonly<Record<string, string>>;
  readonly mask: boolean;
  /** Aborted when the client gives up the request. */
  readonly signal?: AbortSignal;
}

export interface ExpandService {
  expand(request: ExpandServiceRequest): Promise<ExpandResponse>;
}

const SCOPE = 'expand:page';

const isExpansionPage = (item: unknown): item is ExpansionPage =>
  typeof item === 'object' && item !== null && 'anchorFound' in item && typeof item.anchorFound === 'boolean' && 'nodes' in item && Array.isArray(item.nodes) && 'edges' in item && Array.isArray(item.edges) && 'warnings' in item && Array.isArray(item.warnings);

/** What each asked neighbor type reads: the relationship types that apply to it (all of them when the request names none), or nothing when none of those named joins the two types. */
function plansOf(allowlist: SourceAllowlist, request: ExpandServiceRequest): readonly { readonly neighborType: string; readonly relTypes: readonly string[] | undefined; readonly reads: boolean }[] {
  const plans = request.neighborTypes.map((neighborType) => {
    const branches = expandBranchesOf(allowlist, request.entityType, neighborType, undefined, request.direction);
    if (branches.length === 0) throw new AppError('INVALID_REQUEST');
    const joined = new Set(branches.map((branch) => branch.type));
    if (request.relTypes === undefined) return { neighborType, relTypes: undefined, joined };
    const applicable = request.relTypes.filter((type) => joined.has(type));
    return { neighborType, relTypes: applicable, joined };
  });
  if (request.relTypes !== undefined && request.relTypes.some((type) => !plans.some((plan) => plan.joined.has(type)))) throw new AppError('INVALID_REQUEST');
  return plans.map((plan) => ({ neighborType: plan.neighborType, relTypes: plan.relTypes, reads: plan.relTypes === undefined || plan.relTypes.length > 0 }));
}

function totalOf(page: ExpansionPage, first: boolean, hasMore: boolean, scope = SCOPE): Count {
  if (!first || hasMore) return { quality: 'unknown', scope };
  const clean = Object.values(page.dropped).every((count) => count === 0 || count === undefined);
  return { value: page.returned, quality: clean ? 'exact' : 'lowerBound', scope };
}

const COUNT_SCOPE = 'expand:count';
const ENDS_OVER_BOUND_SCOPE = 'expand:ends-over-bound';
/** The scope of every count that comes from a read a window applied to: a number for the window, never the degree of the entity. */
const WINDOW_SCOPE = 'expand:window';

/** The relationships a first page that holds everything stands for, when the count could not be read: one for a stored relationship and the members of an aggregate; a lower bound when a member count or a row is not exact. */
function relationshipsOn(page: ExpansionPage, hasMore: boolean, scope = COUNT_SCOPE): Count {
  if (hasMore) return { quality: 'unknown', scope };
  const clean = Object.values(page.dropped).every((count) => count === 0 || count === undefined) && page.edges.every((edge) => edge.memberCount === undefined || edge.memberCount.quality === 'exact');
  return { value: page.edges.reduce((sum, edge) => sum + (edge.memberCount?.value ?? 1), 0), quality: clean ? 'exact' : 'lowerBound', scope };
}

/** How a window applies to the page of one neighbor type: to every relationship type it reads, to some or to none, and to which it does not apply. */
function windowOf(branches: readonly { readonly type: string; readonly observedAt: string | undefined }[]): { readonly applied: ExpandPageWindow['applied']; readonly notAppliedTo: string[] } {
  const timed = branches.filter((branch) => branch.observedAt !== undefined);
  const notAppliedTo = [...new Set(branches.filter((branch) => branch.observedAt === undefined).map((branch) => branch.type))];
  return { applied: timed.length === 0 ? 'none' : timed.length === branches.length ? 'full' : 'partial', notAppliedTo };
}

function distinct<T>(values: readonly T[], keyOf: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = keyOf(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function usesMasked(source: SourceModel, neighborType: string, { filters, rank }: Pick<ExpandServiceRequest, 'filters' | 'rank'>): boolean {
  const pii = source.entities.find((entity) => entity.type === neighborType)?.pii ?? [];
  return [...(filters ?? []), ...(rank === undefined ? [] : [rank])].some((used) => used.on === 'neighbor' && pii.includes(used.property));
}

export function createExpandService(deps: { readonly gate: Gate; readonly access: SourceAccess; readonly entities: EntityReader; readonly rankedReads: RankedReadGuard; readonly now?: () => Date }): ExpandService {
  const now = deps.now ?? (() => new Date());
  return {
    async expand(request) {
      const asked = { traceId: request.traceId, principal: request.principal, sourceId: request.sourceId, auditAction: expandNeighborsTemplate.auditAction };
      const { view, masksValues } = await deps.access.requireView({ ...asked, rate: 'count' });
      deps.access.noteHidden(asked, view, { entityTypes: [request.entityType, ...request.neighborTypes], ...(request.relTypes === undefined ? {} : { relationshipTypes: request.relTypes }) });
      const { source, allowlist } = view;
      // every read of the request is made as it was planned, or refused
      const planned = { restriction: view.restriction, mask: masksValues(request.mask) };
      if (!allowlist.entityLabels.has(request.entityType)) throw new AppError('INVALID_REQUEST');
      if (request.neighborTypes.length === 0 || new Set(request.neighborTypes).size !== request.neighborTypes.length) throw new AppError('INVALID_REQUEST');
      if (request.relTypes !== undefined && new Set(request.relTypes).size !== request.relTypes.length) throw new AppError('INVALID_REQUEST');
      if (Object.keys(request.cursors ?? {}).some((type) => !request.neighborTypes.includes(type))) throw new AppError('INVALID_REQUEST');
      const limit = request.limit ?? source.budgets.defaultPage;
      const plans = plansOf(allowlist, request);
      const reading = plans.filter((plan) => plan.reads);
      // a filter applies to every neighbor type asked, so one type that does not declare its property refuses the request before any of them is read
      if (reading.some((plan) => {
        const branches = expandBranchesOf(allowlist, request.entityType, plan.neighborType, plan.relTypes, request.direction);
        return (request.filters !== undefined && undeclaredFilter(allowlist, plan.neighborType, branches, request.filters) !== undefined) || (request.rank !== undefined && undeclaredRank(allowlist, plan.neighborType, branches, request.rank));
      })) throw new AppError('INVALID_REQUEST');
      // the window is resolved once for the request, so that every page of it holds the same two instants, and is given to the types that have a relationship type with an observed time
      const instants = request.window === undefined ? undefined : expandWindowInstantsOf(request.window, now());
      const windows = new Map(reading.map((plan) => [plan.neighborType, windowOf(expandBranchesOf(allowlist, request.entityType, plan.neighborType, plan.relTypes, request.direction))] as const));
      const windowFor = (plan: (typeof reading)[number]): Record<string, string> => (instants !== undefined && windows.get(plan.neighborType)?.applied !== 'none' ? { ...instants } : {});
      const gateRequests = reading.map((plan): GateRequest => {
        const cursor = request.cursors?.[plan.neighborType];
        return {
          traceId: request.traceId,
          principal: request.principal,
          sourceId: request.sourceId,
          templateId: EXPAND_NEIGHBORS_ID,
          params: { entityType: request.entityType, stableId: request.stableId, neighborType: plan.neighborType, ...(plan.relTypes === undefined ? {} : { relTypes: plan.relTypes }), direction: request.direction, sort: 'observed', ...(request.filters === undefined ? {} : { filters: request.filters }), ...(request.rank === undefined ? {} : { rank: request.rank }), ...windowFor(plan) },
          limit,
          mask: request.mask,
          plannedFrom: planned,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
          ...(cursor === undefined ? {} : { cursor }),
        };
      });
      // a filter or a ranking by a masked property is refused by the gate, so no degree is read for one
      const masked = planned.mask && reading.some((plan) => usesMasked(source, plan.neighborType, request));
      // a ranking matches every relationship of the types it reads before it cuts, on every page, so it is decided before any ranking statement runs, from the degree read through the gate
      if (request.rank !== undefined && !masked) {
        const pairs = distinct<RankedReadPair>(
          reading.flatMap((plan) => expandBranchesOf(allowlist, request.entityType, plan.neighborType, plan.relTypes, request.direction).map((branch): RankedReadPair => ({ relationshipType: branch.type, direction: branch.direction }))),
          (pair) => `${pair.relationshipType}:${pair.direction}`,
        );
        await deps.rankedReads.check({ traceId: request.traceId, principal: request.principal, sourceId: request.sourceId, entityType: request.entityType, stableId: request.stableId, mask: request.mask, pairs, maxNeighbors: source.budgets.rankedReadMaxNeighbors ?? RANKED_READ_MAX_NEIGHBORS, cap: source.budgets.heavyOpThreshold, plannedFrom: planned, ...(request.signal === undefined ? {} : { signal: request.signal }) });
      }
      let pages: readonly GatePage[];
      try {
        pages = await deps.gate.runMany(gateRequests);
      } catch (error) {
        if (error instanceof AppError && error.code === 'ACCESS_DENIED') throw new AppError('NOT_FOUND');
        throw error;
      }
      const items = pages.map((page) => {
        const [item] = page.items;
        if (!isExpansionPage(item)) throw new AppError('INTERNAL_ERROR');
        return item;
      });
      const anchorFound = items.some((item) => item.anchorFound);
      const anchor: GraphNode[] = anchorFound ? [] : [await deps.entities.read({ traceId: request.traceId, principal: request.principal, sourceId: request.sourceId, entityType: request.entityType, stableId: request.stableId, mask: request.mask, plannedFrom: planned, ...(request.signal === undefined ? {} : { signal: request.signal }) })];
      // the count of what a filter matches is a read of its own, after the pages: it is exact or it is `unknown`, and a count that fails never fails a page
      const counted = new Map<string, { readonly count: Count; readonly undated?: number }>();
      const countWarnings: string[] = [];
      // a count read follows a refined first page: always when filters are asked, and, for a window, when the first page is cut (a page that holds everything is its own count)
      const needsCount = (plan: (typeof reading)[number], index: number): boolean =>
        request.cursors?.[plan.neighborType] === undefined && (request.filters !== undefined || (windowFor(plan)['windowFrom'] !== undefined && pages[index]?.hasMore === true));
      // one after another, as the pages are, so that a request holds one read slot at a time and a source is not asked for several counts at once
      for (const [index, plan] of reading.entries()) {
        if (!needsCount(plan, index)) continue;
        try {
          const answer = await deps.gate.run({
            traceId: request.traceId,
            principal: request.principal,
            sourceId: request.sourceId,
            templateId: EXPAND_COUNT_ID,
            params: { entityType: request.entityType, stableId: request.stableId, neighborType: plan.neighborType, ...(plan.relTypes === undefined ? {} : { relTypes: plan.relTypes }), direction: request.direction, ...(request.filters === undefined ? {} : { filters: request.filters }), ...windowFor(plan) },
            limit: 1,
            mask: request.mask,
            plannedFrom: planned,
            ...(request.signal === undefined ? {} : { signal: request.signal }),
          });
          const read = answer.items[0] as Partial<ExpandCountItem> | undefined;
          if (typeof read?.total !== 'number') throw new AppError('INTERNAL_ERROR');
          const windowed = windowFor(plan)['windowFrom'] !== undefined;
          counted.set(plan.neighborType, { count: { value: read.total, quality: 'exact', scope: windowed ? WINDOW_SCOPE : COUNT_SCOPE }, ...(windowed && typeof read.undated === 'number' ? { undated: read.undated } : {}) });
        } catch (error) {
          // a cancel is not an AppError and ends the request; a refusal or a failure of the count read leaves the page as it is, told in a warning
          if (!(error instanceof AppError) || error instanceof RulesRefusal) throw error;
          // a count read whose event could not be stored is no ordinary count failure: the page already read is refused with it
          if (error.code === 'AUDIT_UNAVAILABLE') throw error;
          // nor is a change of access: the request was planned from a view the person no longer has
          if (error.code === 'CONFLICT') throw error;
          if (error.code === 'ACCESS_DENIED') throw new AppError('NOT_FOUND');
          countWarnings.push(request.filters === undefined ? `The relationships to ${plan.neighborType} in the window could not be counted.` : `The relationships to ${plan.neighborType} that match the filters could not be counted.`);
        }
      }
      const byType = new Map(reading.map((plan, index) => [plan.neighborType, { item: items[index], page: pages[index] }] as const));
      const expandPages: ExpandPage[] = plans.map((plan) => {
        const read = byType.get(plan.neighborType);
        const item = read?.item;
        const page = read?.page;
        if (item === undefined || page === undefined) return { neighborType: plan.neighborType, returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: SCOPE }, pageIndex: 1 };
        // a page that says there is more and gives no way to ask for it is never shown as the end: either the gate withheld the cursor of a position over the value bound or the identifier cap, and the page says so, or it is an error
        if (page.hasMore && page.nextCursor === undefined && page.cursorWithheld !== true) throw new AppError('INTERNAL_ERROR');
        const hasMore = page.hasMore;
        const first = request.cursors?.[plan.neighborType] === undefined;
        const windowInfo = windows.get(plan.neighborType);
        const windowed = windowFor(plan)['windowFrom'] !== undefined;
        const scope = windowed ? WINDOW_SCOPE : undefined;
        const counting = counted.get(plan.neighborType);
        const refined = request.filters !== undefined || windowed;
        const matchingTotal = refined && first ? (counting?.count ?? relationshipsOn(item, hasMore, scope ?? COUNT_SCOPE)) : totalOf(item, first, hasMore, scope ?? SCOPE);
        const windowPage: ExpandPageWindow | undefined = request.window === undefined || windowInfo === undefined ? undefined : { ...windowInfo, ...(counting?.undated === undefined ? {} : { undatedLeftOut: counting.undated }) };
        return { neighborType: plan.neighborType, returned: item.returned, hasMore, matchingTotal, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }), ...(page.cursorWithheld === true ? { nextPageWithheld: true as const } : {}), ...(item.endsOverBound > 0 ? { endsOverBound: { value: item.endsOverBound, quality: 'exact' as const, scope: ENDS_OVER_BOUND_SCOPE }, unreferencedLinks: [...item.unreferencedLinks] } : {}), ...(windowPage === undefined ? {} : { window: windowPage }), ...(page.pageIndex === undefined ? {} : { pageIndex: page.pageIndex }) };
      });
      const nodes = distinct([...anchor, ...items.flatMap((item) => item.nodes)], (node) => canonicalJson(node.ref));
      const edges = distinct<GraphEdge>(items.flatMap((item) => item.edges), (edge) => canonicalJson(edge.ref));
      const warnings = [...new Set([...items.flatMap((item) => item.warnings), ...countWarnings])];
      return { ref: { sourceId: request.sourceId, entityType: request.entityType, stableId: request.stableId }, pageSize: limit, ...(instants === undefined ? {} : { window: { from: instants.windowFrom, to: instants.windowTo } }), nodes, edges, pages: expandPages, warnings } satisfies ExpandResponse;
    },
  };
}

