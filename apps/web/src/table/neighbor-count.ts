import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import { elementKey } from '../state/keys.js';

/**
 * The distinct loaded entities each loaded entity is joined to by a loaded relationship that is not rule-derived, hidden and filtered items included, as the inspector leaves
 * rule-derived relationships out of its counts. An entity is not its own neighbour, and an end that is not loaded is not counted.
 */
export function loadedNeighborCounts(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): ReadonlyMap<string, number> {
  const loaded = new Set(nodes.map((node) => elementKey(node.ref)));
  const neighbors = new Map<string, Set<string>>();
  const join = (one: string, other: string): void => {
    const held = neighbors.get(one) ?? new Set<string>();
    held.add(other);
    neighbors.set(one, held);
  };
  for (const edge of edges) {
    if (edge.semantics === 'derived') continue;
    const from = elementKey(edge.from);
    const to = elementKey(edge.to);
    if (from === to || !loaded.has(from) || !loaded.has(to)) continue;
    join(from, to);
    join(to, from);
  }
  return new Map([...loaded].map((key) => [key, neighbors.get(key)?.size ?? 0]));
}
