import { compareDateTimes, type ElementRef, type Projection, type ToolResult } from '@neburyx-kit/contracts';

export type FanSide = 'in' | 'out';

/** The counterparties of each fan a result found, by its side and centre. */
export type FanMembers = ReadonlyMap<string, readonly ElementRef[]>;

export const fanKey = (side: FanSide, centre: ElementRef): string => JSON.stringify([side, centre.sourceId, centre.entityType, centre.stableId]);

const sameElement = (a: ElementRef, b: ElementRef): boolean => a.sourceId === b.sourceId && a.entityType === b.entityType && a.stableId === b.stableId;

const citedKey = (ref: unknown): string => JSON.stringify(ref, (_key, value: unknown) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : value));

/**
 * The counterparties of the fans of a flow result, from the projection it ran on. The windowed fan counts a relationship whose own time is inside the window, and a folded one through each of its listed members whose time is; its
 * evidence cites each such relationship or member. The result's citations list the links of every fan at once, so the projection's ends say which fan each belongs to: the other end of a cited link is a counterparty of each end's fan.
 */
export function fanMembersOf(projection: Projection, result: ToolResult, window: { readonly start?: string; readonly end?: string }): FanMembers {
  if (result.status !== 'ok' && result.status !== 'partial') return new Map();
  const cited = new Set(result.citations.flatMap((citation) => (citation.kind === 'element' ? [citedKey(citation.ref)] : [])));
  const members = new Map<string, ElementRef[]>();
  const add = (side: FanSide, centre: ElementRef, other: ElementRef): void => {
    const key = fanKey(side, centre);
    const list = members.get(key) ?? [];
    if (!list.some((each) => sameElement(each, other))) list.push(other);
    members.set(key, list);
  };
  const inWindow = (at: string | undefined): at is string => at !== undefined && (window.start === undefined || compareDateTimes(at, window.start) >= 0) && (window.end === undefined || compareDateTimes(at, window.end) <= 0);
  for (const edge of projection.edges) {
    if (sameElement(edge.from, edge.to)) continue;
    const links = 'memberCount' in edge ? (edge.members ?? []) : [edge];
    if (!links.some((link) => inWindow(link.observedAt) && cited.has(citedKey(link.ref)))) continue;
    add('in', edge.to, edge.from);
    add('out', edge.from, edge.to);
  }
  return members;
}
