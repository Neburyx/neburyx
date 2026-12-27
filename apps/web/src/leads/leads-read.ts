import { MAX_READ_REFS, readViewKeys, type AgentRunResultResponse, type ElementRef, type ElementRefs, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import type { Held } from '../access/gate.js';
import type { Made } from '../access/held-made.js';
import { readKeptResult } from '../access/kept-reads.js';
import { recordedRefs } from '../access/refs-held.js';
import type { ClientState } from '../state/client-state.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { reasonOf } from '../failure-words.js';
import { AGGREGATE_REFS_WAIT_MS, boundedRead, READ_WAIT_MS } from '../api/read-wait.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { DisplayEntry, LeadsDisplay } from './lead-model.js';

export interface LeadsTarget {
  readonly investigationId: string;
  readonly runId: string;
  readonly sourceId: string;
  readonly mask: boolean;
  /** What the result on screen was made under: its citations are read only while it stands. Where a record is watched, nothing is read without it. */
  readonly made?: Made;
}

/** The answers of the result route, told apart; each is one state of the view, and none is a raw error. `sourceId` and `mask` are the ones the display was read for. */
export type LeadsAnswer =
  | { readonly kind: 'ready'; readonly sourceId: string; readonly mask: boolean; readonly held: Held<LeadsContent> }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'no-longer-valid' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'could-not-read' };

export interface LeadsContent {
  readonly result: AgentRunResultResponse;
  readonly display: LeadsDisplay;
}

/** An answer as it is drawn, once it may be. */
export type LeadsDrawn = ({ readonly kind: 'ready'; readonly sourceId: string; readonly mask: boolean } & LeadsContent) | Exclude<LeadsAnswer, { readonly kind: 'ready' }>;

/** The refusals that say the source or its gate cannot answer now, so that trying again later can help. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set(['SOURCE_UNAVAILABLE', 'SOURCE_BUSY', 'RATE_LIMITED', 'AUDIT_UNAVAILABLE', 'QUERY_TIMEOUT']);

export function answerOfFailure(failure: ApiFailure): Exclude<LeadsAnswer, { kind: 'ready' }> {
  if (failure.code === 'NOT_FOUND') return { kind: 'not-found' };
  if (failure.code === 'CONFLICT' && reasonOf(failure) === 'record-no-longer-valid') return { kind: 'no-longer-valid' };
  if (UNAVAILABLE_CODES.has(failure.code)) return { kind: 'unavailable' };
  return { kind: 'could-not-read' };
}

const EMPTY: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };

type Chunk = ElementRefs;

/** The references split by kind into reads of at most the route's maximum of each kind; the order is kept inside a kind. */
function chunksOf(refs: ElementRefs): Chunk[] {
  const pieces = <T>(list: readonly T[]): T[][] => Array.from({ length: Math.ceil(list.length / MAX_READ_REFS) }, (_, index) => list.slice(index * MAX_READ_REFS, (index + 1) * MAX_READ_REFS));
  return [
    ...pieces(refs.entities).map((entities) => ({ ...EMPTY, entities })),
    ...pieces(refs.edges).map((edges) => ({ ...EMPTY, edges })),
    ...pieces(refs.aggregates).map((aggregates) => ({ ...EMPTY, aggregates })),
    ...pieces(refs.derived).map((derived) => ({ ...EMPTY, derived })),
  ];
}

interface Read {
  readonly nodes: Map<string, GraphNode>;
  readonly edges: Map<string, GraphEdge>;
}

/** Reads every chunk once and the failed ones once more, each alone; says whether every chunk was read in the end. */
async function readChunks(client: Pick<ApiClient, 'readRefs'>, request: LeadsTarget, chunks: readonly Chunk[], read: Read): Promise<boolean> {
  const readOne = async (chunk: Chunk): Promise<boolean> => {
    // a chunk holds one kind of reference: one read of the source, or two for aggregates
    const wait = chunk.aggregates.length > 0 ? AGGREGATE_REFS_WAIT_MS : READ_WAIT_MS;
    const answer = await boundedRead((signal) => client.readRefs({ sourceId: request.sourceId, ...(request.mask ? { mask: true } : {}), ...chunk }, signal), undefined, wait);
    if (!answer.ok) return false;
    for (const node of answer.value.nodes) read.nodes.set(elementKey(node.ref), node);
    for (const edge of answer.value.edges) read.edges.set(edgeKey(edge.ref), edge);
    return true;
  };
  const failed: Chunk[] = [];
  for (const chunk of chunks) if (!(await readOne(chunk))) failed.push(chunk);
  let whole = true;
  for (const chunk of failed) if (!(await readOne(chunk))) whole = false;
  return whole;
}

/** The reference a key of the route names, read for the investigation's source only; a key it cannot read is shown as unavailable, never guessed. */
function refsOfKey(key: string, sourceId: string): ElementRefs | undefined {
  const read = readViewKeys([key], sourceId);
  return read.ok ? read.refs : undefined;
}

const ownKeyOf = (refs: ElementRefs): string | undefined => {
  const [entity] = refs.entities;
  if (entity !== undefined) return elementKey(entity);
  const [edge] = [...refs.edges, ...refs.aggregates, ...refs.derived];
  return edge === undefined ? undefined : edgeKey(edge);
};

interface KeysRead {
  readonly owned: ReadonlyMap<string, string>;
  readonly read: Read;
  readonly whole: boolean;
}

/** Reads the references the keys name, each once, and the ends of the relationships among them that the read did not return. */
async function readKeys(client: Pick<ApiClient, 'readRefs'>, request: LeadsTarget, keys: readonly string[]): Promise<KeysRead> {
  const owned = new Map<string, string>();
  const seen = new Set<string>();
  const asked: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };
  for (const key of new Set(keys)) {
    const refs = refsOfKey(key, request.sourceId);
    const own = refs === undefined ? undefined : ownKeyOf(refs);
    if (refs === undefined || own === undefined) continue;
    if (!seen.has(own)) {
      seen.add(own);
      asked.entities.push(...refs.entities);
      asked.edges.push(...refs.edges);
      asked.aggregates.push(...refs.aggregates);
      asked.derived.push(...refs.derived);
    }
    owned.set(key, own);
  }
  const read: Read = { nodes: new Map(), edges: new Map() };
  const cited = await readChunks(client, request, chunksOf(asked), read);
  const ends = new Map<string, ElementRef>();
  for (const edge of read.edges.values()) for (const end of [edge.from, edge.to]) if (!read.nodes.has(elementKey(end))) ends.set(elementKey(end), end);
  const endsRead = ends.size === 0 || (await readChunks(client, request, chunksOf({ ...EMPTY, entities: [...ends.values()] }), read));
  return { owned, read, whole: cited && endsRead };
}

function entryOf(own: string, read: Read): DisplayEntry | undefined {
  const node = read.nodes.get(own);
  if (node !== undefined) return { kind: 'node', node };
  const edge = read.edges.get(own);
  if (edge === undefined) return undefined;
  const from = read.nodes.get(elementKey(edge.from));
  const to = read.nodes.get(elementKey(edge.to));
  return { kind: 'edge', edge, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/**
 * Reads the display of every reference the leads cite, through the application's read by references, for the investigation's source and under the viewer's mask, in chunks of at most the route's maximum, and
 * the ends of the relationships among them so that a relationship is titled by its ends as they are now. A reference the read did not return, or whose chunk could not be read, has no entry.
 */
export async function readLeadsDisplay(client: Pick<ApiClient, 'readRefs'>, request: LeadsTarget, keys: readonly string[]): Promise<LeadsDisplay> {
  const { owned, read } = await readKeys(client, request, keys);
  const display = new Map<string, DisplayEntry>();
  for (const [key, own] of owned) {
    const entry = entryOf(own, read);
    if (entry !== undefined) display.set(key, entry);
  }
  return display;
}

/** What an add puts on the canvas: the cited elements the read returned, and the ends a cited relationship needs to be drawn. */
export interface CitedRead {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

/** Reads the cited elements for an add, every chunk or nothing: undefined when any chunk could not be read, so that nothing partial reaches the canvas. A reference the source no longer returns is left out. */
export async function readCited(state: ClientState, client: ApiClient, request: LeadsTarget, keys: readonly string[]): Promise<CitedRead | undefined> {
  const refs = recordedRefs(state, client, () => request.made);
  const { owned, read, whole } = await readKeys(refs, request, keys);
  if (!whole || !(await refs.stands())) return undefined;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const own of new Set(owned.values())) {
    const entry = entryOf(own, read);
    if (entry?.kind === 'node') nodes.set(own, entry.node);
    if (entry?.kind !== 'edge') continue;
    edges.set(own, entry.edge);
    for (const end of [entry.from, entry.to]) if (end !== undefined) nodes.set(elementKey(end.ref), end);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** One element read again for its card: its entry, gone when the source no longer returns it under this mask, or failed when it could not be read. */
export type ElementAnswer = { readonly kind: 'ready'; readonly entry: DisplayEntry } | { readonly kind: 'gone' } | { readonly kind: 'failed' };

export async function readElement(state: ClientState, client: ApiClient, request: LeadsTarget, key: string): Promise<ElementAnswer> {
  const refs = recordedRefs(state, client, () => request.made);
  const { owned, read, whole } = await readKeys(refs, request, [key]);
  if (!(await refs.stands())) return { kind: 'failed' };
  const own = owned.get(key);
  const entry = own === undefined ? undefined : entryOf(own, read);
  if (entry !== undefined) return { kind: 'ready', entry };
  return whole ? { kind: 'gone' } : { kind: 'failed' };
}

/** Asks the result route, then reads the display of what it cites under the viewer's mask. Nothing of it is kept anywhere: each display asks again. */
export async function readLeads(state: ClientState, client: ApiClient, request: LeadsTarget): Promise<LeadsAnswer> {
  const answer = await readKeptResult<LeadsDisplay>(state, client, request.sourceId, request.investigationId, request.runId, (result, refs) => readLeadsDisplay(refs, request, result.leads.flatMap((lead) => [lead.subject, ...lead.references])), new Map());
  if (!answer.ok) return answerOfFailure(answer.failure);
  return { kind: 'ready', sourceId: request.sourceId, mask: request.mask, held: answer.value };
}
