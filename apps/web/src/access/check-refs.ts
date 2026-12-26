import { aggregateEdgeRefSchema, derivedEdgeRefSchema, elementRefSchema, MAX_READ_REFS, statesNumber, storedEdgeRefSchema, type EdgeRef, type ElementRef, type ElementRefs } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { reasonOf } from '../failure-words.js';
import { AGGREGATE_REFS_WAIT_MS, boundedRead } from '../api/read-wait.js';

/** The most a check reads; a result that names more cannot be checked. */
const MOST_ENTITIES = 300;
const MOST_RELATIONSHIPS = 300;
const MOST_AGGREGATE_AND_DERIVED = 100;

/** The references a held result cites or names, wherever it holds them, each once. */
export function namedRefs(value: unknown): ElementRefs {
  const found = { entities: new Map<string, ElementRefs['entities'][number]>(), edges: new Map<string, ElementRefs['edges'][number]>(), aggregates: new Map<string, ElementRefs['aggregates'][number]>(), derived: new Map<string, ElementRefs['derived'][number]>() };
  const take = <T>(into: Map<string, T>, parsed: { readonly success: boolean; readonly data?: T }): boolean => {
    if (!parsed.success || parsed.data === undefined) return false;
    into.set(JSON.stringify(parsed.data), parsed.data);
    return true;
  };
  const walk = (entry: unknown): void => {
    if (entry === null || typeof entry !== 'object') return;
    if ('sourceId' in entry) {
      void (take(found.entities, elementRefSchema.safeParse(entry)) || take(found.edges, storedEdgeRefSchema.safeParse(entry)) || take(found.aggregates, aggregateEdgeRefSchema.safeParse(entry)) || take(found.derived, derivedEdgeRefSchema.safeParse(entry)));
    }
    Object.values(entry).forEach(walk);
  };
  walk(value);
  return { entities: [...found.entities.values()], edges: [...found.edges.values()], aggregates: [...found.aggregates.values()], derived: [...found.derived.values()] };
}

/** Whether a sentence the model wrote may still be said where nothing it counted can be counted again: it cites an element and states no number besides the names of those it cites. */
export const stillSayable = (text: string, cites: readonly (ElementRef | EdgeRef)[], titles: readonly string[] = []): boolean => cites.length > 0 && !statesNumber(text, cites, titles);

/** `moved`: read under another access than the one expected. `unresolved`: something is not there, or a limit or the deadline is passed. `failed`: a read did not answer. */
export type RefsCheck = 'passed' | 'unresolved' | 'moved' | 'failed';

export interface RefsToCheck {
  readonly sourceId: string;
  readonly mask: boolean;
  readonly refs: ElementRefs;
  /** The access tag `/v1/me` gave the source just before. */
  readonly access: string | undefined;
}

export async function checkRefs(client: ApiClient, { sourceId, mask, refs, access }: RefsToCheck): Promise<RefsCheck> {
  const all = [...refs.entities, ...refs.edges, ...refs.aggregates, ...refs.derived];
  if (refs.entities.length > MOST_ENTITIES || refs.edges.length > MOST_RELATIONSHIPS || refs.aggregates.length + refs.derived.length > MOST_AGGREGATE_AND_DERIVED) return 'unresolved';
  if (all.some((ref) => ref.sourceId !== sourceId)) return 'unresolved';
  const calls = Math.max(...[refs.entities, refs.edges, refs.aggregates, refs.derived].map((list) => Math.ceil(list.length / MAX_READ_REFS)));
  const part = <T>(list: readonly T[], call: number): T[] => list.slice(call * MAX_READ_REFS, (call + 1) * MAX_READ_REFS);
  // one deadline for the whole check, however many calls it takes
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), AGGREGATE_REFS_WAIT_MS);
  try {
    for (let call = 0; call < calls; call += 1) {
      const request = { sourceId, ...(mask ? { mask: true } : {}), entities: part(refs.entities, call), edges: part(refs.edges, call), aggregates: part(refs.aggregates, call), derived: part(refs.derived, call) };
      const answer = await boundedRead((signal) => client.readRefs(request, signal), deadline.signal, AGGREGATE_REFS_WAIT_MS);
      if (deadline.signal.aborted) return 'unresolved';
      if (!answer.ok) {
        if (answer.failure.code === 'QUERY_TIMEOUT') return 'unresolved';
        // the server says the access changed under the read: the same as reads that carry another tag
        return reasonOf(answer.failure) === 'read-access-changed' ? 'moved' : 'failed';
      }
      if (answer.value.access !== access) return 'moved';
      if (answer.value.missing.entities.length > 0 || answer.value.missing.edges.length > 0) return 'unresolved';
    }
    return 'passed';
  } finally {
    clearTimeout(timer);
  }
}
