import type { AgentRunResultResponse, GraphEdge, GraphNode } from '@neburyx/contracts';
import { shownTitle } from '../cut/cut-label.js';
import { nodeRefOfKey } from '../state/keys.js';
import { formatNumber } from '../workspace/scope-text.js';

type Lead = AgentRunResultResponse['leads'][number];
type LeadCount = Lead['count'];

/** What the display read returned for one reference of the result, under the viewer's mask: an entity, or a relationship with the ends it could read. A reference it did not return has no entry. */
export type DisplayEntry = { readonly kind: 'node'; readonly node: GraphNode } | { readonly kind: 'edge'; readonly edge: GraphEdge; readonly from?: GraphNode; readonly to?: GraphNode };

/** The display read of a result, by the reference as the route wrote it. */
export type LeadsDisplay = ReadonlyMap<string, DisplayEntry>;

export interface Citation {
  readonly number: number;
  readonly reference: string;
  readonly available: boolean;
}

/** A marker of the reason: one number, or a range of three or more consecutive numbers that are all available or all unavailable. */
export interface MarkerGroup {
  readonly first: number;
  readonly last: number;
  readonly available: boolean;
  readonly references: readonly string[];
}

/** An entity's type is the display name the profile gives it, and none where the profile is not read; a subject the read did not return keeps only that name, never a title. */
export type LeadHeading = { readonly available: true; readonly title: string; readonly type?: string; readonly masked: boolean } | { readonly available: false; readonly type?: string };

/** The display name of an entity type from the source profile. */
export type TypeNameOf = (entityType: string) => string | undefined;

export interface LeadCard {
  readonly rank: number;
  readonly heading: LeadHeading;
  /** The route's sentence as it returned it, the pack's pattern label where it gave one, and the lead's one partial flag. */
  readonly reason: { readonly text: string; readonly label?: string; readonly partial: boolean };
  readonly citations: readonly Citation[];
  readonly markers: readonly MarkerGroup[];
  readonly listed: number;
  readonly unavailable: number;
  /** The lead's own count as the route labels it, never below the references it lists. */
  readonly ownCount: string;
}

const RANGE_FROM = 3;

const titleOfNode = (node: GraphNode): string => (node.display.title === '' ? node.ref.stableId : shownTitle(node.display));

export function headingOf(subject: string, entry: DisplayEntry | undefined, typeNameOf: TypeNameOf): LeadHeading {
  if (entry === undefined) {
    const entityType = nodeRefOfKey(subject)?.entityType;
    const type = entityType === undefined ? undefined : typeNameOf(entityType);
    return type === undefined ? { available: false } : { available: false, type };
  }
  if (entry.kind === 'node') {
    const type = typeNameOf(entry.node.ref.entityType);
    return { available: true, title: titleOfNode(entry.node), ...(type === undefined ? {} : { type }), masked: entry.node.display.masked === true };
  }
  const end = (node: GraphNode | undefined, ref: GraphEdge['from']): string => (node === undefined ? ref.stableId : titleOfNode(node));
  const masked = entry.from?.display.masked === true || entry.to?.display.masked === true;
  return { available: true, title: `${end(entry.from, entry.edge.from)} → ${end(entry.to, entry.edge.to)}`, type: entry.edge.type, masked };
}

/** Consecutive numbers of the same availability: three or more as one range, fewer each alone. */
export function markerGroupsOf(citations: readonly Citation[]): MarkerGroup[] {
  const runs: Citation[][] = [];
  for (const citation of citations) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run !== undefined && last !== undefined && last.number + 1 === citation.number && last.available === citation.available) run.push(citation);
    else runs.push([citation]);
  }
  return runs.flatMap((run) => {
    const first = run[0];
    const last = run.at(-1);
    if (first === undefined || last === undefined) return [];
    if (run.length >= RANGE_FROM) return [{ first: first.number, last: last.number, available: first.available, references: run.map((each) => each.reference) }];
    return run.map((each) => ({ first: each.number, last: each.number, available: each.available, references: [each.reference] }));
  });
}

export const markerText = (group: MarkerGroup): string => (group.first === group.last ? `[${group.first}]` : `[${group.first}–${group.last}]`);

/** The number of references the lead lists, exact, and how many of them cannot be shown. */
export function citedElementsText(listed: number, unavailable: number): string {
  const base = `${formatNumber(listed)} cited element${listed === 1 ? '' : 's'} · exact`;
  if (unavailable === 0 || listed === 0) return base;
  return unavailable === listed ? `${base} · none available` : `${base} · ${formatNumber(unavailable)} not available`;
}

/**
 * The lead's own count as the route labels it: exact only where the route says so and it is not below what the lead lists; a lower bound below the listed references is raised to them, and an estimate below them is
 * said as that lower bound, so that one card never shows two numbers that contradict each other.
 */
export function leadCountText(count: LeadCount, listed: number): string {
  if (count.quality === 'unknown') return 'no count';
  if (count.quality === 'exact' && count.value >= listed) return `${formatNumber(count.value)} · exact`;
  if (count.quality === 'estimated' && count.value >= listed) return `~${formatNumber(count.value)} (estimated)`;
  return `≥ ${formatNumber(Math.max(count.value, listed))} · lower bound`;
}

/** The cards of the leads in rank order, their references numbered 1, 2, 3 … across the list; an element cited by two leads has a number in each. */
export function leadCardsOf(leads: readonly Lead[], display: LeadsDisplay, typeNameOf: TypeNameOf = () => undefined): LeadCard[] {
  let next = 1;
  return [...leads]
    .sort((left, right) => left.rank - right.rank)
    .map((lead) => {
      const citations = lead.references.map((reference) => ({ number: next++, reference, available: display.has(reference) }));
      const unavailable = citations.filter((citation) => !citation.available).length;
      return {
        rank: lead.rank,
        heading: headingOf(lead.subject, display.get(lead.subject), typeNameOf),
        reason: { text: lead.text, ...(lead.label === undefined ? {} : { label: lead.label }), partial: lead.partial },
        citations,
        markers: markerGroupsOf(citations),
        listed: citations.length,
        unavailable,
        ownCount: leadCountText(lead.count, citations.length),
      };
    });
}
