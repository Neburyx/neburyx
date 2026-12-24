import { MAX_READ_REFS, type EdgeRef, type ElementRef, type LayoutDocument, type QueryContextDocument } from '@neburyx/contracts';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from '../exports/limits.js';
import { AppError, RequestCancelled } from '../errors.js';
import { DEFAULT_BUDGETS } from '../gate/budgets.js';
import { READ_REFS_AUDIT_ACTION, type ReadRefsService } from '../graph/read-refs-service.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { restrictionKeyOf, type Restriction } from '../mapping/narrow.js';
import type { Principal } from '../seams/seams.js';
import type { RestrictedView } from './restricted-view.js';
import type { SourceAccess } from './source-access.js';
import type { StoredReferences } from './stored-references.js';

type StoredEdge = QueryContextDocument['loaded']['edges'][number];
type StoredNode = QueryContextDocument['loaded']['nodes'][number];

/** The stored work whose items are to be read again, with its references as the API returns them now. */
export interface StoredItems {
  readonly start: { readonly entityType: string; readonly stableId: string } | null;
  readonly layout?: LayoutDocument;
  readonly queryContext?: QueryContextDocument;
}

export interface Documents {
  readonly layout: LayoutDocument;
  readonly queryContext: QueryContextDocument;
}

/** Which of the stored items the person still gets an answer for, or `withheld` where that cannot be told: then nothing that was stored about the source is sent. */
export type StillSeen = 'withheld' | { entity(entityType: string, stableId: string): boolean; edge(edge: StoredEdge): boolean };

export interface SeenCall {
  /** Sets of items judged each against the limits, and all read in the one request. */
  readonly sets: readonly StoredItems[];
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  /** The restriction of the decision that let the person at their work; the reads are of the same, or refused. */
  readonly restriction: Restriction;
  /** Told why the source could not be asked, where that is why every set is withheld. */
  readonly onUnchecked?: (failure: AppError) => void;
}

export interface VisibleItemsDeps {
  readonly access: Pick<SourceAccess, 'requireView'>;
  readonly readRefs: ReadRefsService;
  readonly timeoutMs?: number;
}

/** Why the source gave no answer, as opposed to a refusal that must reach the person. */
const UNCHECKABLE = new Set(['SOURCE_UNAVAILABLE', 'SOURCE_BUSY', 'QUERY_TIMEOUT', 'QUERY_BUDGET_EXCEEDED']);

const entityKey = (entityType: string, stableId: string): string => JSON.stringify([entityType, stableId]);
const storedEdgeKey = (edge: StoredEdge): string => {
  const ends = [edge.from.t, edge.from.id, edge.to.t, edge.to.id];
  if (edge.id !== undefined) return JSON.stringify(['stored', edge.t, edge.from.t, edge.to.t, edge.id]);
  return JSON.stringify(edge.ruleId === undefined ? ['aggregate', edge.t, ...ends] : ['derived', edge.ruleId, ...ends]);
};
const refKey = (ref: EdgeRef): string => {
  if ('stableId' in ref) return JSON.stringify(['stored', ref.type, ref.from, ref.to, ref.stableId]);
  const { from, to } = 'derived' in ref ? ref.derived : ref.aggregate;
  const ends = [from.entityType, from.stableId, to.entityType, to.stableId];
  return JSON.stringify('derived' in ref ? ['derived', ref.derived.ruleId, ...ends] : ['aggregate', ref.aggregate.type, ...ends]);
};

/** Every distinct reference the items name: the entities of each place a draft names one, and its relationships by their three forms. */
function referencesOf(sourceId: string, { start, layout, queryContext }: StoredItems) {
  const entities = new Map<string, ElementRef>();
  const add = (t: string, id: string): ElementRef => {
    const ref = { sourceId, entityType: t, stableId: id };
    entities.set(entityKey(t, id), ref);
    return ref;
  };
  if (start !== null) add(start.entityType, start.stableId);
  const nodes: StoredNode[] = [
    ...(layout?.nodes ?? []),
    ...(layout?.groups.flatMap((group) => group.members) ?? []),
    ...(queryContext?.loaded.nodes ?? []),
    ...(queryContext?.expansions.map((expansion) => expansion.from) ?? []),
  ];
  for (const node of nodes) add(node.t, node.id);

  const edges = new Map<string, EdgeRef>();
  for (const edge of [...(layout?.edges ?? []), ...(queryContext?.loaded.edges ?? [])]) {
    const from = { sourceId, entityType: edge.from.t, stableId: edge.from.id };
    const to = { sourceId, entityType: edge.to.t, stableId: edge.to.id };
    if (edge.id !== undefined) edges.set(storedEdgeKey(edge), { sourceId, type: edge.t, from: edge.from.t, to: edge.to.t, stableId: edge.id });
    else edges.set(storedEdgeKey(edge), edge.ruleId === undefined ? { sourceId, aggregate: { type: edge.t, from, to } } : { sourceId, derived: { ruleId: edge.ruleId, from, to } });
  }
  const all = [...edges.values()];
  return {
    entities: [...entities.values()],
    stored: all.filter((ref) => 'stableId' in ref),
    aggregates: all.filter((ref) => 'aggregate' in ref),
    derived: all.filter((ref) => 'derived' in ref),
  };
}

const chunkAt = <T>(list: readonly T[], at: number): T[] => list.slice(at * MAX_READ_REFS, (at + 1) * MAX_READ_REFS);

type References = ReturnType<typeof referencesOf>;

const withinLimits = ({ entities, stored, aggregates, derived }: References): boolean => entities.length <= MAX_EXPORT_ENTITIES && stored.length <= MAX_EXPORT_RELATIONSHIPS && aggregates.length + derived.length <= MAX_EXPORT_AGGREGATES;

/** The entity an investigation started from, as one of the items to judge; none where the person does not see its type. */
export function startOf(references: StoredReferences, { sourceId, startingEntityType: type, startingStableId: stored }: InvestigationRow, restricted: RestrictedView | undefined) {
  return type === null || stored === null || restricted?.seesEntityType(type) === false ? null : { entityType: type, stableId: references.entityId(sourceId, type, stored) };
}

/** Whether the items are few enough to be read again in one request; more are withheld whole. */
export const canBeSeen = (sourceId: string, items: StoredItems): boolean => withinLimits(referencesOf(sourceId, items));

/** Each distinct reference of several sets. */
function together(sourceId: string, sets: readonly References[]): References {
  const distinct = <T>(lists: readonly (readonly T[])[], key: (ref: T) => string): T[] => [...new Map(lists.flat().map((ref) => [key(ref), ref])).values()];
  return {
    entities: distinct(sets.map((set) => set.entities), (ref) => entityKey(ref.entityType, ref.stableId)),
    stored: distinct(sets.map((set) => set.stored), refKey),
    aggregates: distinct(sets.map((set) => set.aggregates), refKey),
    derived: distinct(sets.map((set) => set.derived), refKey),
  };
}

/**
 * Reads stored items again through the gate, for a person something is hidden from: a node may have gained a hidden label since it was stored. The reads are one request against the rate, under one deadline,
 * of the decision the caller began with (another one is `CONFLICT`), and masked as the person's own reads are. Only whether each item comes back is kept. Answers one entry for each set, in order.
 */
export function createVisibleItems(deps: VisibleItemsDeps): (call: SeenCall) => Promise<readonly StillSeen[]> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_BUDGETS.requestTimeoutMs;
  return async (call) => {
    const { traceId, principal, sourceId } = call;
    const sets = call.sets.map((items) => referencesOf(sourceId, items));
    const within = sets.map(withinLimits);
    const nothing = (): readonly StillSeen[] => sets.map(() => 'withheld');
    const unchecked = (failure: AppError): readonly StillSeen[] => {
      call.onUnchecked?.(failure);
      return nothing();
    };
    const asked = together(sourceId, sets.filter((_set, index) => within[index] === true));

    const gone = new Set<string>();
    const goneEdges = new Set<string>();
    const calls = Math.ceil(Math.max(asked.entities.length, asked.stored.length, asked.aggregates.length, asked.derived.length) / MAX_READ_REFS);
    if (calls > 0) {
      const { view, policyVersion, masksValues } = await deps.access.requireView({ traceId, principal, sourceId, auditAction: READ_REFS_AUDIT_ACTION, rate: 'count' });
      if (restrictionKeyOf(view.restriction) !== restrictionKeyOf(call.restriction)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
      const plannedFrom = { restriction: view.restriction, mask: masksValues(false), policyVersion };
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        for (let at = 0; at < calls; at += 1) {
          if (signal.aborted) return unchecked(new AppError('QUERY_TIMEOUT'));
          const request = { sourceId, entities: chunkAt(asked.entities, at), edges: chunkAt(asked.stored, at), aggregates: chunkAt(asked.aggregates, at), derived: chunkAt(asked.derived, at) };
          const { missing } = await deps.readRefs.read({ traceId, principal, request, signal, countRate: false, plannedFrom });
          for (const ref of missing.entities) gone.add(entityKey(ref.entityType, ref.stableId));
          for (const ref of missing.edges) goneEdges.add(refKey(ref));
        }
      } catch (error) {
        if (error instanceof AppError && UNCHECKABLE.has(error.code)) return unchecked(error);
        if (error instanceof RequestCancelled && signal.aborted) return unchecked(new AppError('QUERY_TIMEOUT'));
        throw error;
      }
    }
    const entity = (entityType: string, stableId: string): boolean => !gone.has(entityKey(entityType, stableId));
    const seen: StillSeen = {
      entity,
      edge: (edge) => entity(edge.from.t, edge.from.id) && entity(edge.to.t, edge.to.id) && !goneEdges.has(storedEdgeKey(edge)),
    };
    return within.map((fits) => (fits ? seen : 'withheld'));
  };
}

const NO_FILTERS: QueryContextDocument['filters'] = { entityTypes: [], relTypes: [], time: null, properties: [] };

/** The documents with what did not come back taken out: its relationships, its place in a group, a group it leaves empty and the expansions from it. */
export function onlySeen(documents: Documents, seen: StillSeen): Documents {
  const { layout, queryContext } = documents;
  if (seen === 'withheld') {
    return {
      layout: { ...layout, nodes: [], edges: [], groups: [] },
      queryContext: { ...queryContext, loaded: { nodes: [], edges: [] }, expansions: [], filters: NO_FILTERS },
    };
  }
  const kept = (node: StoredNode): boolean => seen.entity(node.t, node.id);
  const groups = layout.groups.flatMap((group) => {
    const members = group.members.filter(kept);
    return members.length > 0 ? [{ ...group, members }] : [];
  });
  const live = new Set(groups.map((group) => group.id));
  return {
    layout: {
      ...layout,
      nodes: layout.nodes.filter(kept).map((node) => (node.groupId === null || live.has(node.groupId) ? node : { ...node, groupId: null })),
      edges: layout.edges.filter((edge) => seen.edge(edge)),
      groups,
    },
    queryContext: {
      ...queryContext,
      loaded: { nodes: queryContext.loaded.nodes.filter(kept), edges: queryContext.loaded.edges.filter((edge) => seen.edge(edge)) },
      expansions: queryContext.expansions.filter((expansion) => kept(expansion.from)),
    },
  };
}
