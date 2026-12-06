import type { EdgeRef, ElementRef, GraphEdge, GraphNode } from '@neburyx/contracts';

/** What names a node in a sentence: its title as the result has it, or its stable ID when the title is empty. No property is read. */
export function nodeTitle(node: GraphNode): string {
  // the start the gate cut is the title, even when it is only blank space: the stable ID is not what was cut
  return node.display.title.trim() === '' && node.display.truncated === undefined ? node.ref.stableId : node.display.title;
}

const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, inner]) => [key, sorted(inner)])) : value);

/** A string that is equal for equal references, node or relationship, whatever the order of their fields. */
export function refId(ref: ElementRef | EdgeRef): string {
  return JSON.stringify(sorted(ref));
}

/** The title of an end of a relationship: the title of a listed node, or the stable ID of the reference when the result lists no node for it. */
export function endTitle(ref: ElementRef, nodes: ReadonlyMap<string, GraphNode>): string {
  const node = nodes.get(refId(ref));
  return node === undefined ? ref.stableId : nodeTitle(node);
}

/** The title of a relationship: its type with the titles of its two ends. */
export function edgeTitle(edge: GraphEdge, nodes: ReadonlyMap<string, GraphNode>): string {
  return `${edge.type}: ${endTitle(edge.from, nodes)} → ${endTitle(edge.to, nodes)}`;
}

const ELLIPSIS = '…';

/** The title of a node as a person reads it where the gate cut it to its byte limit: the cut start, then an ellipsis. A title that was not cut is `nodeTitle`. */
export function shownNodeTitle(node: GraphNode): string {
  return node.display.truncated === undefined ? nodeTitle(node) : `${nodeTitle(node)}${ELLIPSIS}`;
}

/** The title of an end of a relationship as `shownNodeTitle` writes it; the stable ID, with no ellipsis, when the result lists no node for it. */
export function shownEndTitle(ref: ElementRef, nodes: ReadonlyMap<string, GraphNode>): string {
  const node = nodes.get(refId(ref));
  return node === undefined ? ref.stableId : shownNodeTitle(node);
}

/** The title of a relationship as `edgeTitle` writes it, with each end whose title the gate cut shown by `shownNodeTitle`. */
export function shownEdgeTitle(edge: GraphEdge, nodes: ReadonlyMap<string, GraphNode>): string {
  return `${edge.type}: ${shownEndTitle(edge.from, nodes)} → ${shownEndTitle(edge.to, nodes)}`;
}

/** The parts of the title of a relationship `edgeTitle` writes, with which ends the gate cut. */
export function edgeEnds(edge: Pick<GraphEdge, 'type' | 'from' | 'to'>, nodes: ReadonlyMap<string, GraphNode>): { readonly head: string; readonly from: { readonly text: string; readonly cut: boolean }; readonly to: { readonly text: string; readonly cut: boolean } } {
  const end = (ref: ElementRef) => ({ text: endTitle(ref, nodes), cut: nodes.get(refId(ref))?.display.truncated !== undefined });
  return { head: `${edge.type}: `, from: end(edge.from), to: end(edge.to) };
}

/** The limit the gate cut a title to, from the first of the two ends of a relationship whose title it cut; none when neither end was cut or the result lists no node for an end. */
export function endsTitleCut(from: ElementRef, to: ElementRef, nodes: ReadonlyMap<string, GraphNode>): { readonly limit: number } | undefined {
  return nodes.get(refId(from))?.display.truncated ?? nodes.get(refId(to))?.display.truncated;
}
