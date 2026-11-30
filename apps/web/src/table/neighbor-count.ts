import { loadedNeighborCountsOf, tableEntityKey, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { elementKey } from '../state/keys.js';

/** The loaded-neighbour count of each loaded entity by the rule the table's copy and file share, keyed as the table keys its rows. */
export function loadedNeighborCounts(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): ReadonlyMap<string, number> {
  const counts = loadedNeighborCountsOf(new Set(nodes.map((node) => tableEntityKey(node.ref))), edges);
  return new Map(nodes.map((node) => [elementKey(node.ref), counts.get(tableEntityKey(node.ref)) ?? 0]));
}
