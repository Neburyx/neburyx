import { tableEntityKey, type ElementRef, type GraphEdge, type GraphNode } from '@neburyx/contracts';

type Ref = Pick<ElementRef, 'entityType' | 'stableId'>;

/** The key of a relationship by its reference, the same for an answer and for the request that names it. */
export const servedEdgeKey = (ref: GraphEdge['ref']): string => JSON.stringify(ref);

/**
 * What the support server has answered of each entity and relationship, with the mask it answered under, as the page holds it: a first answer is kept when a later run names the same item again,
 * and a read again replaces it. A table export reads its rows from here, as the API reads them again from the source, so the file holds what the page was shown.
 */
export function createServed() {
  let nodes = new Map<string, unknown>();
  let edges = new Map<string, unknown>();
  const nodeKey = (mask: boolean, ref: Ref): string => `${String(mask)}|${tableEntityKey(ref)}`;
  return {
    /** An answer that adds items, as a run or an opened entity does: an item the page already holds stays as it was first answered. */
    added(mask: boolean, answeredNodes: readonly unknown[], answeredEdges: readonly unknown[] = []): void {
      for (const node of answeredNodes) {
        const key = nodeKey(mask, (node as GraphNode).ref);
        if (!nodes.has(key)) nodes.set(key, node);
      }
      for (const edge of answeredEdges) {
        const key = servedEdgeKey((edge as GraphEdge).ref);
        if (!edges.has(key)) edges.set(key, edge);
      }
    },
    /** A read again of entities, which replaces what the page held of them. */
    reread(mask: boolean, answeredNodes: readonly unknown[]): void {
      for (const node of answeredNodes) nodes.set(nodeKey(mask, (node as GraphNode).ref), node);
    },
    node: (mask: boolean, ref: Ref): GraphNode | undefined => nodes.get(nodeKey(mask, ref)) as GraphNode | undefined,
    edge: (ref: GraphEdge['ref']): GraphEdge | undefined => edges.get(servedEdgeKey(ref)) as GraphEdge | undefined,
    /** A new investigation starts afresh, so an item answered for an earlier one is not taken for one of its own. */
    clear(): void {
      nodes = new Map();
      edges = new Map();
    },
  };
}

export type Served = ReturnType<typeof createServed>;
