import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import { StateError } from './errors.js';
import { queryKeyText, sourcesOfEdge, sourcesOfNode, type QueryKey } from './keys.js';
import { createStore, readable, type ReadableStore } from './store.js';

export interface GraphResult {
  readonly sourceId: string;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

export interface ServerState {
  readonly results: ReadonlyMap<string, GraphResult>;
}

export interface ServerStore {
  readonly view: ReadableStore<ServerState>;
  put(key: QueryKey, result: GraphResult): void;
  get(key: QueryKey): GraphResult | undefined;
  /** Drops every result of a source but those of `kept`, which names them by the text of their keys. */
  dropSource(sourceId: string, kept?: ReadonlySet<string>): void;
  drop(keys: readonly QueryKey[]): void;
  /** Drops every result read with another masking setting than its source now has. */
  dropOtherMasks(maskFor: (sourceId: string) => boolean): void;
  /** Keeps a source's masked values masked and no longer says that a policy did it. */
  unmarkPolicy(sourceId: string): void;
}

export function createServerStore(): ServerStore {
  const store = createStore<ServerState>({ results: new Map() });
  const masks = new Map<string, boolean>();
  return {
    view: readable(store),
    put(key, result) {
      const named = [...result.nodes.flatMap(sourcesOfNode), ...result.edges.flatMap(sourcesOfEdge)];
      if (key.sourceId !== result.sourceId || named.some((sourceId) => sourceId !== result.sourceId)) throw new StateError('SOURCE_MISMATCH');
      masks.set(queryKeyText(key), key.mask);
      store.setState({ results: new Map(store.getState().results).set(queryKeyText(key), result) });
    },
    get: (key) => store.getState().results.get(queryKeyText(key)),
    dropSource(sourceId, spared) {
      const kept = [...store.getState().results].filter(([text, result]) => result.sourceId !== sourceId || spared?.has(text) === true);
      for (const text of [...masks.keys()]) if (!kept.some(([held]) => held === text)) masks.delete(text);
      if (kept.length !== store.getState().results.size) store.setState({ results: new Map(kept) });
    },
    drop(keys) {
      const dropped = new Set(keys.map(queryKeyText));
      const kept = [...store.getState().results].filter(([text]) => !dropped.has(text));
      for (const text of dropped) masks.delete(text);
      if (kept.length !== store.getState().results.size) store.setState({ results: new Map(kept) });
    },
    dropOtherMasks(maskFor) {
      const kept = [...store.getState().results].filter(([text, result]) => masks.get(text) === maskFor(result.sourceId));
      for (const text of [...masks.keys()]) if (!kept.some(([held]) => held === text)) masks.delete(text);
      if (kept.length !== store.getState().results.size) store.setState({ results: new Map(kept) });
    },
    unmarkPolicy(sourceId) {
      let changed = false;
      const unmarked = <T extends GraphNode | GraphEdge>(item: T): T => {
        if (!item.properties.some((property) => property.maskedBy === 'policy')) return item;
        changed = true;
        return { ...item, properties: item.properties.map((property) => (property.maskedBy === 'policy' ? { ...property, maskedBy: 'request' as const } : property)) };
      };
      const results = new Map([...store.getState().results].map(([text, result]) => [text, result.sourceId === sourceId ? { ...result, nodes: result.nodes.map(unmarked), edges: result.edges.map(unmarked) } : result]));
      if (changed) store.setState({ results });
    },
  };
}
