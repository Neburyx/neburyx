import { MAX_DRAFT_DOCUMENT_BYTES } from '@neburyx/contracts';
import { canonicalText } from '../mapping/hash.js';
import type { Documents } from './visible-items.js';

type Layout = Documents['layout'];
type QueryContext = Documents['queryContext'];
type Node = QueryContext['loaded']['nodes'][number];
type Edge = QueryContext['loaded']['edges'][number];
type Group = Layout['groups'][number];
type Property = QueryContext['filters']['properties'][number];

const nodeKey = (node: Node): string => JSON.stringify([node.t, node.id]);
const edgeKey = (edge: Edge): string => JSON.stringify([edge.t, edge.from.t, edge.from.id, edge.to.t, edge.to.id, edge.id ?? null, edge.ruleId ?? null]);
const propertyKey = (entry: Property): string => JSON.stringify([entry.on ?? null, entry.type ?? null, entry.key]);
const groupKey = (group: Group): string => group.id;

/** Those of `whole` that are not in `seen`, the two told apart by `key`. */
const leftOut = <T>(whole: readonly T[], seen: readonly T[], key: (item: T) => string): readonly T[] => {
  const shown = new Set(seen.map(key));
  return whole.filter((item) => !shown.has(key(item)));
};

/** What was sent, with each kept item after the sent one it follows in `order`, else before the one it precedes, and in place of anything sent under its key. */
const placed = <T>(order: readonly T[], sent: readonly T[], kept: readonly T[], key: (item: T) => string): T[] => {
  const unplaced = new Map(kept.map((item) => [key(item), item]));
  const taken = new Set(unplaced.keys());
  const given = sent.filter((item) => !taken.has(key(item)));
  const anchors = new Set(given.map(key));
  const before = new Map<string, T[]>();
  const after = new Map<string, T[]>();
  let leading: T[] = [];
  let last: string | undefined;
  for (const item of order) {
    const id = key(item);
    const held = unplaced.get(id);
    if (held !== undefined) {
      unplaced.delete(id);
      const followers = last === undefined ? leading : (after.get(last) ?? []);
      followers.push(held);
      if (last !== undefined) after.set(last, followers);
    } else if (anchors.has(id)) {
      if (last === undefined && leading.length > 0) {
        before.set(id, leading);
        leading = [];
      }
      last = id;
    }
  }
  const merged = given.flatMap((item) => {
    const id = key(item);
    const around = [...(before.get(id) ?? []), item, ...(after.get(id) ?? [])];
    before.delete(id);
    after.delete(id);
    return around;
  });
  return [...merged, ...leading, ...unplaced.values()];
};

/**
 * `placed` by the order of the named view the draft is based on, for what the view holds, and by the stored order for the rest. A save that restores what the view shows so restores the view, and the
 * answer says it is saved as it would with nothing kept, also where an item was taken out and put back in between.
 */
const beside = <T>(stored: readonly T[], sent: readonly T[], kept: readonly T[], key: (item: T) => string, view: readonly T[] = []): T[] => {
  const viewed = new Set(view.map(key));
  const rest = placed(stored, sent, kept.filter((item) => !viewed.has(key(item))), key);
  return placed(view, rest, kept.filter((item) => viewed.has(key(item))), key);
};

/** The stored items without those past the room that what is kept has, one document's worth for each document, so that a stored draft cannot grow without end as what a person is shown changes. */
function withinRoom(): <T>(stored: readonly T[], shown: readonly T[], key: (item: T) => string) => T[] {
  let room = MAX_DRAFT_DOCUMENT_BYTES;
  return <T>(stored: readonly T[], shown: readonly T[], key: (item: T) => string): T[] => {
    const over = new Set<string>();
    for (const item of leftOut(stored, shown, key).toReversed()) {
      const bytes = Buffer.byteLength(JSON.stringify(item));
      if (bytes > room) over.add(key(item));
      else room -= bytes;
    }
    return stored.filter((item) => !over.has(key(item)));
  };
}

function trimmed({ layout, queryContext }: Documents, seen: Documents): Documents {
  const inLayout = withinRoom();
  const nodes = inLayout(layout.nodes, seen.layout.nodes, nodeKey);
  const gone = new Set(leftOut(layout.nodes, nodes, nodeKey).map(nodeKey));
  const edges = inLayout(layout.edges, seen.layout.edges, edgeKey);
  // a group they were shown none of takes its room whole, and one they were shown part of by each member they were not
  const groups = inLayout(layout.groups, seen.layout.groups, groupKey).map((group) => {
    const shown = seen.layout.groups.find((candidate) => candidate.id === group.id);
    const members = shown === undefined ? group.members : inLayout(group.members, shown.members, nodeKey);
    return { ...group, members: members.filter((member) => !gone.has(nodeKey(member))) };
  });
  const inContext = withinRoom();
  const { loaded, filters } = queryContext;
  const before = seen.queryContext;
  return {
    layout: { ...layout, nodes, edges, groups },
    queryContext: {
      ...queryContext,
      loaded: { nodes: inContext(loaded.nodes, before.loaded.nodes, nodeKey), edges: inContext(loaded.edges, before.loaded.edges, edgeKey) },
      expansions: inContext(queryContext.expansions, before.expansions, canonicalText),
      filters: {
        ...filters,
        entityTypes: inContext(filters.entityTypes, before.filters.entityTypes, String),
        relTypes: inContext(filters.relTypes, before.filters.relTypes, String),
        properties: inContext(filters.properties, before.filters.properties, canonicalText),
      },
    },
  };
}

/** The named view the draft is based on: its documents, and its layout as the person would be shown it. */
export interface BasedOn {
  readonly stored: Documents;
  readonly shown: Layout;
}

/**
 * The groups as sent, with what the person was not shown of the stored ones: a whole group, or the members of one. A shown node that was in a group they were not shown returns to it while it is still in
 * none; and where the stored draft holds it no longer, or in a group since, to the one the named view has it in.
 */
function keptGroups(whole: Layout, seen: Layout, sent: Layout, view: BasedOn | undefined): Pick<Layout, 'nodes' | 'groups'> {
  const hidden = new Set(leftOut(whole.nodes, seen.nodes, nodeKey).map(nodeKey));
  const ungrouped = new Set(sent.nodes.filter((node) => node.groupId === null).map(nodeKey));
  const stored = new Map(whole.nodes.map((node) => [nodeKey(node), node.groupId]));
  const rejoined = new Map<string, string>();
  const withheld = new Map<string, Group>();
  const withhold = (group: Group, members: readonly Node[], returning: readonly Node[]): void => {
    if (members.length === 0) return;
    for (const member of returning) rejoined.set(nodeKey(member), group.id);
    const held = withheld.get(group.id);
    withheld.set(group.id, { ...(held ?? group), members: [...(held?.members ?? []), ...members] });
  };
  for (const group of whole.groups) {
    const shown = seen.groups.find((candidate) => candidate.id === group.id);
    if (shown === undefined) {
      const members = group.members.filter((member) => hidden.has(nodeKey(member)) || ungrouped.has(nodeKey(member)));
      withhold(
        group,
        members,
        members.filter((member) => !hidden.has(nodeKey(member))),
      );
    } else withhold(group, leftOut(group.members, shown.members, nodeKey), []);
  }
  for (const group of view === undefined ? [] : leftOut(view.stored.layout.groups, view.shown.groups, groupKey)) {
    // null is a node the stored draft already holds in no group
    const returning = group.members.filter((member) => ungrouped.has(nodeKey(member)) && !rejoined.has(nodeKey(member)) && stored.get(nodeKey(member)) !== null);
    withhold(group, returning, returning);
  }
  const groups = [...sent.groups];
  const unsent: Group[] = [];
  const membersOf = (list: readonly Group[] | undefined, id: string): readonly Node[] | undefined => list?.find((candidate) => candidate.id === id)?.members;
  for (const group of withheld.values()) {
    const at = groups.findIndex((candidate) => groupKey(candidate) === group.id);
    const held = groups[at];
    const members = beside(membersOf(whole.groups, group.id) ?? [], held?.members ?? [], group.members, nodeKey, membersOf(view?.stored.layout.groups, group.id));
    if (held === undefined) unsent.push({ ...group, members });
    else groups[at] = { ...held, members };
  }
  return {
    nodes: sent.nodes.map((node) => ({ ...node, groupId: rejoined.get(nodeKey(node)) ?? node.groupId })),
    groups: beside(whole.groups, groups, unsent, groupKey, view?.stored.layout.groups),
  };
}

/**
 * The draft to store when a person something is hidden from saves: what they sent, and beside it everything stored that they were not shown, unchanged, which what they sent cannot change. `seen` is the
 * stored draft as they were shown it, in stored references; `keep` passes the kept property filters by the rule every stored filter passes. Where nothing was left out, what was sent is what is stored.
 */
export function keepLeftOut(stored: Documents, seen: Documents, sent: Documents, keep: (filters: QueryContext['filters']) => QueryContext['filters'], view?: BasedOn): Documents {
  const whole = trimmed(stored, seen);
  const { nodes, groups } = keptGroups(whole.layout, seen.layout, sent.layout, view);
  const kept = <T>(stored: readonly T[], shown: readonly T[], given: readonly T[], key: (item: T) => string, order?: readonly T[]): T[] => beside(stored, given, leftOut(stored, shown, key), key, order);
  const viewed = view?.stored.queryContext;
  const before = whole.queryContext;
  const shownBefore = seen.queryContext;
  const given = sent.queryContext;
  // a property filter they set takes the place of one kept for the same property
  const set = new Set(given.filters.properties.map(propertyKey));
  const keptProperties = keep({ ...before.filters, properties: [...leftOut(before.filters.properties, shownBefore.filters.properties, canonicalText)] }).properties.filter((entry) => !set.has(propertyKey(entry)));
  return {
    layout: {
      ...sent.layout,
      nodes: kept(whole.layout.nodes, seen.layout.nodes, nodes, nodeKey, view?.stored.layout.nodes),
      edges: kept(whole.layout.edges, seen.layout.edges, sent.layout.edges, edgeKey, view?.stored.layout.edges),
      groups,
    },
    queryContext: {
      ...given,
      loaded: {
        nodes: kept(before.loaded.nodes, shownBefore.loaded.nodes, given.loaded.nodes, nodeKey, viewed?.loaded.nodes),
        edges: kept(before.loaded.edges, shownBefore.loaded.edges, given.loaded.edges, edgeKey, viewed?.loaded.edges),
      },
      expansions: kept(before.expansions, shownBefore.expansions, given.expansions, canonicalText, viewed?.expansions),
      filters: {
        ...given.filters,
        // a stored time filter they were not shown stays until they set one of their own
        time: shownBefore.filters.time === null && given.filters.time === null ? before.filters.time : given.filters.time,
        entityTypes: kept(before.filters.entityTypes, shownBefore.filters.entityTypes, given.filters.entityTypes, String, viewed?.filters.entityTypes),
        relTypes: kept(before.filters.relTypes, shownBefore.filters.relTypes, given.filters.relTypes, String, viewed?.filters.relTypes),
        properties: beside(before.filters.properties, given.filters.properties, keptProperties, canonicalText, viewed?.filters.properties),
      },
    },
  };
}
