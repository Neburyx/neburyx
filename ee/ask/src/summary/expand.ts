import type { ExpandResponse, GraphNode } from '@neburyx/contracts';
import { SummaryBuilder, listOf, type ListedElements } from './core.js';
import type { Count } from '@neburyx/contracts';
import { remainderSentence } from './counts.js';
import { SHOWN_NAMES, addNamed, anchorItem, edgeItem, nodeItem, nodeMap } from './shared.js';
import { refId, shownNodeTitle } from './title.js';

export function expandListed(result: ExpandResponse): ListedElements {
  const nodes = nodeMap(result.nodes);
  return listOf([anchorItem(result.ref, nodes), ...result.nodes.map(nodeItem), ...result.edges.map((edge) => edgeItem(edge, nodes))]);
}

export function summarizeExpand(result: ExpandResponse): ReturnType<SummaryBuilder['finish']> {
  const builder = new SummaryBuilder(expandListed(result));
  const nodes = nodeMap(result.nodes);
  const anchor = anchorItem(result.ref, nodes);
  const shownAnchor = anchor.shownTitle ?? anchor.title;
  const anchorId = refId(result.ref);
  for (const page of result.pages) {
    const neighbors = result.nodes.filter((node) => node.display.type === page.neighborType && refId(node.ref) !== anchorId);
    const named: GraphNode[] = neighbors.slice(0, SHOWN_NAMES);
    addNamed(
      builder,
      (list, count, whole) => (whole ? (count === 1 ? `The ${page.neighborType} neighbor of ${shownAnchor} is ${list}.` : `${list} are ${page.neighborType} neighbors of ${shownAnchor}.`) : `${page.neighborType} neighbors of ${shownAnchor} include ${list}.`),
      named.map((node) => ({ title: shownNodeTitle(node), ref: node.ref })),
      !page.hasMore && neighbors.length <= SHOWN_NAMES,
      [result.ref],
    );
  }
  if (result.pages.length === 0) builder.add(`No neighbors of ${shownAnchor} were returned.`, [result.ref]);
  return builder.finish(result.pages.length === 0 ? undefined : remainderSentence(combinedTotal(result.pages.map((page) => page.matchingTotal)), result.pages.reduce((sum, page) => sum + page.returned, 0)));
}

/** The total of several pages: exact when every page's is, estimated as soon as one is an estimate (it can be too high, so the sum is no bound), a lower bound only when every other one is, and unknown as soon as one has no value. */
function combinedTotal(counts: readonly Count[]): Count {
  if (counts.some((count) => count.value === undefined)) return { quality: 'unknown', scope: 'expansion' };
  const value = counts.reduce((sum, count) => sum + (count.value ?? 0), 0);
  const quality = counts.some((count) => count.quality === 'estimated') ? 'estimated' : counts.some((count) => count.quality === 'lowerBound') ? 'lowerBound' : 'exact';
  return { quality, value, scope: 'expansion' };
}
