import { useMemo } from 'react';
import { useVisibleGraph } from '../state/context.js';
import { partitionEdges, type LoadedGraph } from '../state/loaded-graph.js';

/** What the table lists: the entities and relationships the canvas draws. Members of a collapsed group are among them; a relationship with an end that is not shown is not. */
export function useShownRows(): Pick<LoadedGraph, 'nodes' | 'edges'> {
  const visible = useVisibleGraph();
  return useMemo(() => ({ nodes: visible.nodes, edges: partitionEdges(visible).drawable }), [visible]);
}
