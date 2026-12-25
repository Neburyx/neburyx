import { MAX_READ_REFS, sameAllowance, type EdgeRef, type ElementRef, type GraphNode, type LayoutDocument, type QueryContextDocument, type StoredCheckResult, type StoredElements } from '@neburyx/contracts';
import { setTimeout as sleep } from 'node:timers/promises';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from '../exports/limits.js';
import { AppError, RequestCancelled, RulesRefusal } from '../errors.js';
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
  /** Sets of items that are all read in the one request. */
  readonly sets: readonly StoredItems[];
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  /** The restriction of the decision that let the person at their work; the reads are of the same, or refused. */
  readonly restriction: Restriction;
  /** Aborted when the client gives up the request: the read in flight is cancelled, no other starts and the call ends as cancelled. */
  readonly signal?: AbortSignal;
  /** Told why the check did not finish, where that is why every set is withheld; `ranOutOfTime` tells its own deadline from a failure of the source. */
  readonly onUnchecked?: (failure: AppError) => void;
}

export interface VisibleItemsDeps {
  readonly access: Pick<SourceAccess, 'requireView' | 'sourceVersion'>;
  readonly readRefs: ReadRefsService;
  /** The deadline of one whole check. */
  readonly timeoutMs?: number;
  /** How long a chunk that found the source busy waits before it is asked again. */
  readonly busyPauseMs?: number;
}

/** Why the source gave no answer, as opposed to a refusal that must reach the person. */
const UNCHECKABLE = new Set(['SOURCE_UNAVAILABLE', 'SOURCE_BUSY', 'QUERY_TIMEOUT', 'QUERY_BUDGET_EXCEEDED']);

/** The reasons of an `INTERNAL_ERROR` that one record of the source can cause each time it is read. */
const UNREADABLE_RECORD: ReadonlySet<string> = new Set(['unreadable-node', 'unreadable-edge', 'read-failed', 'read-cut']);

/** What a reference check asks of the reads besides: the version its caller judged under, which the reads are to be of too, and that a record that cannot be read counts as the source giving no answer. */
interface ReferenceReads {
  readonly judgedUnder?: string;
  readonly unreadableIsNoAnswer?: boolean;
  /** That a record that cannot be read counts as one that did not come back, and the others are read all the same. */
  readonly unreadableIsNotBack?: boolean;
  /** The action a refusal of the source is recorded under, where the route that asks has one of its own. */
  readonly auditAction?: string;
  /** The mask the entities that come back are wanted under; absent, the person's own reads'. */
  readonly mask?: boolean;
}

/** The deadline of a whole check, long enough for the largest draft of entities and stored relationships and shorter than the usual limit of a proxy. */
const CHECK_DEADLINE_MS = 30_000;
const BUSY_PAUSE_MS = 500;

class CheckOutOfTime extends AppError {}

/** Whether a failure told by `onUnchecked` is the check's own deadline passing with no read of it having failed. */
export const ranOutOfTime = (failure: AppError): boolean => failure instanceof CheckOutOfTime;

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
    const from = add(edge.from.t, edge.from.id);
    const to = add(edge.to.t, edge.to.id);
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

type References = ReturnType<typeof referencesOf>;

const byKey = <T>(list: readonly T[], key: (item: T) => string): T[] => [...list].sort((a, b) => key(a).localeCompare(key(b)));

/** The references of one read by reference, each kind in the order of its types, so that the read makes as few statements as it can. */
function chunksOf({ entities, stored, aggregates, derived }: References): References[] {
  const ordered: References = {
    entities: byKey(entities, (ref) => ref.entityType),
    stored: byKey(stored, (ref) => JSON.stringify([ref.type, ref.from, ref.to])),
    aggregates: byKey(aggregates, (ref) => ref.aggregate.type),
    derived: byKey(derived, (ref) => ref.derived.ruleId),
  };
  const count = Math.ceil(Math.max(entities.length, stored.length, aggregates.length, derived.length) / MAX_READ_REFS);
  const at = <T>(list: readonly T[], index: number): T[] => list.slice(index * MAX_READ_REFS, (index + 1) * MAX_READ_REFS);
  return Array.from({ length: count }, (_unused, index) => ({ entities: at(ordered.entities, index), stored: at(ordered.stored, index), aggregates: at(ordered.aggregates, index), derived: at(ordered.derived, index) }));
}

const sizeOf = ({ entities, stored, aggregates, derived }: References): number => entities.length + stored.length + aggregates.length + derived.length;

/** A chunk as two of half its references, for one that one request had no time for. */
function halvesOf(chunk: References): [References, References] {
  let left = Math.ceil(sizeOf(chunk) / 2);
  const split = <T>(list: readonly T[]): [T[], T[]] => {
    const taken = Math.min(left, list.length);
    left -= taken;
    return [list.slice(0, taken), list.slice(taken)];
  };
  const [entities, moreEntities] = split(chunk.entities);
  const [stored, moreStored] = split(chunk.stored);
  const [aggregates, moreAggregates] = split(chunk.aggregates);
  const [derived, moreDerived] = split(chunk.derived);
  return [
    { entities, stored, aggregates, derived },
    { entities: moreEntities, stored: moreStored, aggregates: moreAggregates, derived: moreDerived },
  ];
}

/** The entity an investigation started from, as one of the items to judge; none where the person does not see its type. */
export function startOf(references: StoredReferences, { sourceId, startingEntityType: type, startingStableId: stored }: InvestigationRow, restricted: RestrictedView | undefined) {
  return type === null || stored === null || restricted?.seesEntityType(type) === false ? null : { entityType: type, stableId: references.entityId(sourceId, type, stored) };
}

/** What one statement of each kind of a check is reckoned to take; a statement of entities or of stored relationships reads up to a page of one type. */
const STATEMENT_MS = { entities: 25, stored: 25, aggregate: 25, derived: 25 } as const;

/** The time the check of these items is reckoned to take, from the statements it would run; `page` is the most references one statement reads. */
export function checkCostOf(sourceId: string, items: StoredItems, page: number): number {
  const { entities, stored, aggregates, derived } = referencesOf(sourceId, items);
  const runs = <T>(list: readonly T[], key: (ref: T) => string): number => {
    const sizes = new Map<string, number>();
    for (const ref of list) sizes.set(key(ref), (sizes.get(key(ref)) ?? 0) + 1);
    return [...sizes.values()].reduce((total, size) => total + Math.ceil(size / Math.min(page, MAX_READ_REFS)), 0);
  };
  return (
    runs(entities, (ref) => ref.entityType) * STATEMENT_MS.entities +
    runs(stored, (ref) => JSON.stringify([ref.type, ref.from, ref.to])) * STATEMENT_MS.stored +
    aggregates.length * STATEMENT_MS.aggregate +
    derived.length * STATEMENT_MS.derived
  );
}

/** Each distinct reference of several sets. */
function together(sets: readonly References[]): References {
  const distinct = <T>(lists: readonly (readonly T[])[], key: (ref: T) => string): T[] => [...new Map(lists.flat().map((ref) => [key(ref), ref])).values()];
  return {
    entities: distinct(sets.map((set) => set.entities), (ref) => entityKey(ref.entityType, ref.stableId)),
    stored: distinct(sets.map((set) => set.stored), refKey),
    aggregates: distinct(sets.map((set) => set.aggregates), refKey),
    derived: distinct(sets.map((set) => set.derived), refKey),
  };
}

/** What did not come back of the references asked about, or why the source could not be asked. */
type ReadAgain = { readonly failure: AppError } | { readonly gone: ReadonlySet<string>; readonly goneEdges: ReadonlySet<string>; readonly nodes: readonly GraphNode[] };

/** Reads references again in one request against the rate, under one deadline: a chunk that finds the source busy is asked again, and one that one request had no time for is asked in halves. */
async function readAgain(deps: VisibleItemsDeps, call: Omit<SeenCall, 'sets' | 'onUnchecked'> & ReferenceReads, asked: References): Promise<ReadAgain> {
  const { traceId, principal, sourceId } = call;
  const timeoutMs = deps.timeoutMs ?? CHECK_DEADLINE_MS;
  const busyPauseMs = deps.busyPauseMs ?? BUSY_PAUSE_MS;
  const gone = new Set<string>();
  const goneEdges = new Set<string>();
  const nodes: GraphNode[] = [];
  const queue = chunksOf(asked);
  if (queue.length === 0) return { gone, goneEdges, nodes };
  const unchecked = async (failure: AppError): Promise<ReadAgain> => {
    // what is served in place of the read is sent like any answer: the rules are confirmed for it, which a read cut by the deadline did not do
    await deps.access.sourceVersion({ principal, sourceId });
    return { failure };
  };
  const { view, policyVersion, masksValues } = await deps.access.requireView({ traceId, principal, sourceId, auditAction: call.auditAction ?? READ_REFS_AUDIT_ACTION, rate: 'count' });
  if (restrictionKeyOf(view.restriction) !== restrictionKeyOf(call.restriction) || (call.judgedUnder !== undefined && !sameAllowance(call.judgedUnder, policyVersion))) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
  const plannedFrom = { restriction: view.restriction, mask: masksValues(call.mask === true), policyVersion };
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = call.signal === undefined ? deadline : AbortSignal.any([deadline, call.signal]);
  let busy: AppError | undefined;
  let unreadable: AppError | undefined;
  for (let chunk = queue[0]; chunk !== undefined; chunk = queue[0]) {
    if (call.signal?.aborted === true) throw new RequestCancelled();
    if (deadline.aborted) return unchecked(busy ?? unreadable ?? new CheckOutOfTime('QUERY_TIMEOUT', { timeoutMs }));
    try {
      const request = { sourceId, ...(call.mask === undefined ? {} : { mask: call.mask }), entities: chunk.entities, edges: chunk.stored, aggregates: chunk.aggregates, derived: chunk.derived };
      const { nodes: found, missing } = await deps.readRefs.read({ traceId, principal, request, signal, countRate: false, plannedFrom, presenceOnly: true });
      // an answer that comes after the deadline or the client's cancellation is not taken
      if (signal.aborted) continue;
      nodes.push(...found);
      for (const ref of missing.entities) gone.add(entityKey(ref.entityType, ref.stableId));
      for (const ref of missing.edges) goneEdges.add(refKey(ref));
      queue.shift();
      busy = undefined;
    } catch (error) {
      // the deadline or the client cut the read: the top of the loop tells which
      if (error instanceof RequestCancelled && signal.aborted) continue;
      if (call.unreadableIsNotBack === true && error instanceof AppError && UNREADABLE_RECORD.has(error.reason ?? '')) {
        unreadable = error;
        busy = undefined;
        // one record refuses every read that asks for it: the chunk is halved until it is asked alone
        if (sizeOf(chunk) > 1) queue.splice(0, 1, ...halvesOf(chunk));
        else {
          for (const ref of chunk.entities) gone.add(entityKey(ref.entityType, ref.stableId));
          for (const ref of [...chunk.stored, ...chunk.aggregates, ...chunk.derived]) goneEdges.add(refKey(ref));
          queue.shift();
        }
        continue;
      }
      if (!(error instanceof AppError) || error instanceof RulesRefusal || !(UNCHECKABLE.has(error.code) || (call.unreadableIsNoAnswer === true && UNREADABLE_RECORD.has(error.reason ?? '')))) throw error;
      if (error.code === 'SOURCE_BUSY') {
        busy = error;
        await sleep(busyPauseMs, undefined, { signal }).catch(() => undefined);
      } else if (error.reason === 'request-deadline' && sizeOf(chunk) > 1) queue.splice(0, 1, ...halvesOf(chunk));
      else return unchecked(error);
    }
  }
  return { gone, goneEdges, nodes };
}

/**
 * Reads stored items again through the gate, for a person something is hidden from: a node may have gained a hidden label since it was stored. The reads are of the decision the caller began with (another one is
 * `CONFLICT`), and masked as the person's own reads are. Only whether each item comes back is kept. Answers one entry for each set, in order; a check that did not finish withholds every set.
 */
export function createVisibleItems(deps: VisibleItemsDeps): (call: SeenCall) => Promise<readonly StillSeen[]> {
  return async (call) => {
    const sets = call.sets.map((items) => referencesOf(call.sourceId, items));
    // a person's own work opens and saves although one record of it cannot be read
    const read = await readAgain(deps, { ...call, unreadableIsNotBack: true }, together(sets));
    if ('failure' in read) {
      call.onUnchecked?.(read.failure);
      return sets.map(() => 'withheld');
    }
    const entity = (entityType: string, stableId: string): boolean => !read.gone.has(entityKey(entityType, stableId));
    const seen: StillSeen = {
      entity,
      edge: (edge) => entity(edge.from.t, edge.from.id) && entity(edge.to.t, edge.to.id) && !read.goneEdges.has(storedEdgeKey(edge)),
    };
    return sets.map(() => seen);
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

const limitPassedBy = ({ entities, stored, aggregates, derived }: References) =>
  entities.length > MAX_EXPORT_ENTITIES ? 'entities' : stored.length > MAX_EXPORT_RELATIONSHIPS ? 'relationships' : aggregates.length + derived.length > MAX_EXPORT_AGGREGATES ? 'aggregates' : undefined;

/** The elements an aggregated or derived edge is of; a stored edge is named by its own ID. */
export function endsOf(ref: EdgeRef): readonly ElementRef[] {
  if ('stableId' in ref) return [];
  const { from, to } = 'derived' in ref ? ref.derived : ref.aggregate;
  return [from, to];
}

/** The references of a set given as the API returned them, each once; an aggregated or derived edge needs both its ends too. */
function referencesIn({ entities, relationships }: StoredElements): References {
  const ends = relationships.flatMap(endsOf);
  const listed = (ref: EdgeRef): References => ({
    entities: [],
    stored: 'stableId' in ref ? [ref] : [],
    aggregates: 'aggregate' in ref ? [ref] : [],
    derived: 'derived' in ref ? [ref] : [],
  });
  return together([{ entities: [...entities, ...ends], stored: [], aggregates: [], derived: [] }, ...relationships.map(listed)]);
}

/** A set that names no element: there is nothing to read for it, so a caller that asks whether all of it is still seen answers that itself. */
export const namesNothing = ({ entities, relationships }: StoredElements): boolean => entities.length === 0 && relationships.length === 0;

/** The limit of a check that a copy passes, so that it could never be found `checked`; `undefined` for one within them. */
export const checkLimitPassed = (copy: StoredElements): 'entities' | 'relationships' | 'aggregates' | undefined => limitPassedBy(referencesIn(copy));

/** A source that could not be asked at that moment, where a later read may be answered. */
const UNREACHABLE = new Set(['SOURCE_UNAVAILABLE', 'SOURCE_BUSY']);

/**
 * As `createVisibleItems`, for copies that hold references and no documents: for each, whether everything it holds still comes back. A copy that holds something of another source, or more than the limits, is `unchecked` and is not read; one that
 * holds no reference is `unchecked` too, since nothing was read for it. The limits are those of one copy; with `oneRecord`, more copies than the record may hold reject the call with nothing read.
 */
export function createReferenceCheck(deps: VisibleItemsDeps): (call: Omit<SeenCall, 'sets'> & Omit<ReferenceReads, 'unreadableIsNoAnswer' | 'unreadableIsNotBack'> & { readonly copies: readonly StoredElements[]; readonly oneRecord?: { readonly mostCopies: number }; readonly onRead?: (nodes: readonly GraphNode[]) => void }) => Promise<readonly StoredCheckResult[]> {
  return async (call) => {
    // before the references are made distinct: the same element of another source would be lost in one of this source
    const held = call.copies.map((copy) => ([...copy.entities, ...copy.relationships, ...copy.relationships.flatMap(endsOf)].some((ref) => ref.sourceId !== call.sourceId) ? undefined : referencesIn(copy)));
    if (call.oneRecord !== undefined && call.copies.length > call.oneRecord.mostCopies) throw new AppError('CONFLICT', { reason: 'record-no-longer-valid' });
    const sets = held.map((set) => (set !== undefined && limitPassedBy(set) === undefined ? set : undefined));
    const read = await readAgain(deps, { ...call, unreadableIsNoAnswer: true }, together(sets.filter((set) => set !== undefined)));
    if ('failure' in read) call.onUnchecked?.(read.failure);
    else call.onRead?.(read.nodes);
    return sets.map((set): StoredCheckResult => {
      if (set === undefined) return 'unchecked';
      if (set.entities.length + set.stored.length + set.aggregates.length + set.derived.length === 0) return 'unchecked';
      if ('failure' in read) return UNREACHABLE.has(read.failure.code) ? 'unreachable' : 'unchecked';
      const gone = set.entities.some((ref) => read.gone.has(entityKey(ref.entityType, ref.stableId))) || [...set.stored, ...set.aggregates, ...set.derived].some((ref) => read.goneEdges.has(refKey(ref)));
      return gone ? 'unchecked' : 'checked';
    });
  };
}
