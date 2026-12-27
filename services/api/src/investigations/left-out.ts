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

/** What was sent, with the kept ones in place of anything sent under their keys. */
const beside = <T>(sent: readonly T[], kept: readonly T[], key: (item: T) => string): T[] => {
  const taken = new Set(kept.map(key));
  return [...sent.filter((item) => !taken.has(key(item))), ...kept];
};

/**
 * The stored items without those past the room that what is kept has, one document's worth, so that a stored draft cannot grow without end as what a person is shown changes. The newest of what is kept
 * goes: it is written after what was sent, so what has been kept longest is last.
 */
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
  const groups = inLayout(layout.groups, seen.layout.groups, groupKey).map((group) => ({ ...group, members: group.members.filter((member) => !gone.has(nodeKey(member))) }));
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

/** The groups as sent, with what the person was not shown of the stored ones: a whole group, or the members of one. A shown node that was in a group they were not shown returns to it while it is still in none. */
function keptGroups(whole: Layout, seen: Layout, sent: Layout): Pick<Layout, 'nodes' | 'groups'> {
  const hidden = new Set(leftOut(whole.nodes, seen.nodes, nodeKey).map(nodeKey));
  const ungrouped = new Set(sent.nodes.filter((node) => node.groupId === null).map(nodeKey));
  const groups = [...sent.groups];
  const rejoined = new Map<string, string>();
  for (const group of whole.groups) {
    const shown = seen.groups.find((candidate) => candidate.id === group.id);
    let members: readonly Node[];
    if (shown === undefined) {
      members = group.members.filter((member) => hidden.has(nodeKey(member)) || ungrouped.has(nodeKey(member)));
      for (const member of members) if (!hidden.has(nodeKey(member))) rejoined.set(nodeKey(member), group.id);
    } else {
      members = leftOut(group.members, shown.members, nodeKey);
    }
    if (members.length === 0) continue;
    const at = groups.findIndex((candidate) => groupKey(candidate) === group.id);
    const held = groups[at];
    if (held === undefined) groups.push({ ...group, members: [...members] });
    else groups[at] = { ...held, members: beside(held.members, members, nodeKey) };
  }
  return { nodes: sent.nodes.map((node) => ({ ...node, groupId: rejoined.get(nodeKey(node)) ?? node.groupId })), groups };
}

/**
 * The draft to store when a person something is hidden from saves: what they sent, and beside it everything stored that they were not shown, unchanged, which what they sent cannot change. `seen` is the
 * stored draft as they were shown it, in stored references; `keep` passes the kept property filters by the rule every stored filter passes. Where nothing was left out, what was sent is what is stored.
 */
export function keepLeftOut(stored: Documents, seen: Documents, sent: Documents, keep: (filters: QueryContext['filters']) => QueryContext['filters']): Documents {
  const whole = trimmed(stored, seen);
  const { nodes, groups } = keptGroups(whole.layout, seen.layout, sent.layout);
  const kept = <T>(stored: readonly T[], shown: readonly T[], given: readonly T[], key: (item: T) => string): T[] => beside(given, leftOut(stored, shown, key), key);
  const before = whole.queryContext;
  const shownBefore = seen.queryContext;
  const given = sent.queryContext;
  const keptProperties = keep({ ...before.filters, properties: [...leftOut(before.filters.properties, shownBefore.filters.properties, canonicalText)] }).properties;
  return {
    layout: {
      ...sent.layout,
      nodes: beside(nodes, leftOut(whole.layout.nodes, seen.layout.nodes, nodeKey), nodeKey),
      edges: kept(whole.layout.edges, seen.layout.edges, sent.layout.edges, edgeKey),
      groups,
    },
    queryContext: {
      ...given,
      loaded: { nodes: kept(before.loaded.nodes, shownBefore.loaded.nodes, given.loaded.nodes, nodeKey), edges: kept(before.loaded.edges, shownBefore.loaded.edges, given.loaded.edges, edgeKey) },
      expansions: kept(before.expansions, shownBefore.expansions, given.expansions, canonicalText),
      filters: {
        ...given.filters,
        // a stored time filter they were not shown stays until they set one of their own
        time: shownBefore.filters.time === null && given.filters.time === null ? before.filters.time : given.filters.time,
        entityTypes: kept(before.filters.entityTypes, shownBefore.filters.entityTypes, given.filters.entityTypes, String),
        relTypes: kept(before.filters.relTypes, shownBefore.filters.relTypes, given.filters.relTypes, String),
        properties: beside(given.filters.properties, keptProperties, propertyKey),
      },
    },
  };
}
