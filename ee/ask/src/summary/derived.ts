import type { DerivedEdgeDetail, DerivedNeighborsResponse, GraphNode } from '@neburyx/contracts';
import { SummaryBuilder, listOf, type Listed, type ListedElements } from './core.js';
import { SHOWN_NAMES, addNamed, anchorItem, edgeItem, nodeItem, nodeMap } from './shared.js';
import { refId, shownNodeTitle } from './title.js';

export function derivedRuleListed(result: DerivedNeighborsResponse): ListedElements {
  const nodes = nodeMap(result.results.flatMap((entry) => entry.nodes));
  return listOf([anchorItem(result.ref, nodes), ...result.results.flatMap((entry) => [...entry.nodes.map(nodeItem), ...entry.edges.map((edge) => edgeItem(edge, nodes))])]);
}

export function summarizeDerivedRule(result: DerivedNeighborsResponse): ReturnType<SummaryBuilder['finish']> {
  const builder = new SummaryBuilder(derivedRuleListed(result));
  const allNodes = nodeMap(result.results.flatMap((entry) => entry.nodes));
  const anchor = anchorItem(result.ref, allNodes);
  const shownAnchor = anchor.shownTitle ?? anchor.title;
  const anchorId = refId(result.ref);
  for (const entry of result.results) {
    const nodes = nodeMap(entry.nodes);
    const label = `Rule ${entry.ruleId} (version ${entry.ruleVersion})`;
    if (entry.count.quality === 'exact' && entry.count.value === 0) {
      builder.add(`${label} found nothing linked to ${shownAnchor}.`, [result.ref]);
      continue;
    }
    // a rule with no count of at least one claims nothing: what the result does not show is not said
    if (entry.count.value === undefined || entry.count.value < 1) continue;
    const ends: GraphNode[] = [];
    for (const edge of entry.edges) {
      if (edge.semantics !== 'derived') continue;
      const other = refId(edge.from) === anchorId ? edge.to : edge.from;
      const node = nodes.get(refId(other));
      if (node !== undefined && !ends.includes(node)) ends.push(node);
    }
    if (ends.length === 0) {
      builder.add(`${label} links ${shownAnchor} to other entities.`, [result.ref]);
      continue;
    }
    addNamed(
      builder,
      (list, _count, whole) => (whole ? `${label} links ${shownAnchor} to ${list}.` : `${label} links ${shownAnchor} to, among others, ${list}.`),
      ends.slice(0, SHOWN_NAMES).map((node) => ({ title: shownNodeTitle(node), ref: node.ref })),
      entry.count.quality === 'exact' && entry.count.value === ends.length && ends.length <= SHOWN_NAMES,
      [result.ref],
    );
  }
  return builder.finish();
}

type DerivedEnd = DerivedEdgeDetail['from'];

export function derivedEdgeListed(detail: DerivedEdgeDetail): ListedElements {
  // an end the gate cut keeps its start as the title and is shown with an ellipsis; a blank title is the stable ID only when nothing was cut
  const title = (end: DerivedEnd): string => (end.title.trim() === '' && end.truncated === undefined ? end.ref.stableId : end.title);
  const shown = (end: DerivedEnd): string => (end.truncated === undefined ? title(end) : `${title(end)}…`);
  const cutOf = (...ends: DerivedEnd[]): { readonly limit: number } | undefined => ends.find((end) => end.truncated !== undefined)?.truncated;
  const named = (element: Listed['element'], type: string, text: string, shownText: string, cut: { readonly limit: number } | undefined, ends?: readonly [DerivedEnd, DerivedEnd]): Listed => ({ element, type, title: text, ...(cut === undefined ? {} : { shownTitle: shownText, titleCut: cut, ...(ends === undefined ? {} : { shownEnds: { head: `${type}: `, from: { text: title(ends[0]), cut: ends[0].truncated !== undefined }, to: { text: title(ends[1]), cut: ends[1].truncated !== undefined } } }) }) });
  const items: Listed[] = [
    named(detail.from.ref, detail.from.type, title(detail.from), shown(detail.from), detail.from.truncated),
    named(detail.to.ref, detail.to.type, title(detail.to), shown(detail.to), detail.to.truncated),
    named(detail.ref, detail.type, `${detail.type}: ${title(detail.from)} → ${title(detail.to)}`, `${detail.type}: ${shown(detail.from)} → ${shown(detail.to)}`, cutOf(detail.from, detail.to), [detail.from, detail.to]),
  ];
  for (const group of detail.supports.groups) {
    for (const support of group.supports) {
      items.push(named(support.ref, support.type, `${support.type}: ${title(support.from)} → ${title(support.to)}`, `${support.type}: ${shown(support.from)} → ${shown(support.to)}`, cutOf(support.from, support.to), [support.from, support.to]));
    }
  }
  return listOf(items);
}

const shownOf = (item: Listed | undefined): string | undefined => (item === undefined ? undefined : (item.shownTitle ?? item.title));

export function summarizeDerivedEdge(detail: DerivedEdgeDetail): ReturnType<SummaryBuilder['finish']> {
  const listed = derivedEdgeListed(detail);
  const builder = new SummaryBuilder(listed);
  const from = shownOf(listed.get(refId(detail.from.ref))) ?? detail.from.ref.stableId;
  const to = shownOf(listed.get(refId(detail.to.ref))) ?? detail.to.ref.stableId;
  builder.add(`${from} and ${to} are linked by rule ${detail.rule.id} (version ${detail.rule.version}).`, [detail.from.ref, detail.to.ref, detail.ref]);
  return builder.finish();
}
