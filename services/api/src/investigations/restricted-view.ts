import type { LayoutDocument, QueryContextDocument } from '@neburyx/contracts';
import { sourceViewOf } from '../gate/source-view.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import type { Restriction } from '../mapping/narrow.js';
import { entityProjection, relationshipProjection } from '../mapping/projection.js';
import { reasonFor } from './mapping-change.js';

/** The title a person reads for an investigation whose generated title names a type they do not see. */
export const WITHHELD_TITLE = 'Investigation';

/** The grouping descriptors a stored layout holds, as the web client writes them. */
const BY_ENTITY_TYPE = 'entityType';
const BY_COMPONENT = 'component';
const BY_PROPERTY = 'property:';

const NUMBERED_ID = /^(.*:)(\d+)$/;

export const numberingOf = (id: string): { readonly kind: string; readonly number: number } | undefined => {
  const [, kind, number] = NUMBERED_ID.exec(id) ?? [];
  return kind === undefined ? undefined : { kind, number: Number(number) };
};

/** New ids for the numbered ones of `kinds`: each kind takes the numbers from 1 up that no id of `taken` holds, in the order of the numbers it had. Any other id stays. */
export function renumbering(ids: readonly string[], kinds: ReadonlySet<string | undefined>, taken: ReadonlySet<string> = new Set()): (id: string) => string {
  const numbered = ids.flatMap((id) => {
    const numbering = numberingOf(id);
    return numbering !== undefined && kinds.has(numbering.kind) ? [{ id, ...numbering }] : [];
  });
  const next = new Map<string, string>();
  const last = new Map<string, number>();
  for (const { id, kind } of numbered.sort((a, b) => a.number - b.number)) {
    let number = (last.get(kind) ?? 0) + 1;
    while (taken.has(`${kind}${number}`)) number += 1;
    last.set(kind, number);
    next.set(id, `${kind}${number}`);
  }
  return (id) => next.get(id) ?? id;
}

/** A number in a group's id counts the groups before it: where one was taken out, those of its kind are numbered again, so that no number tells of it. */
export function renumbered(stored: LayoutDocument, shown: LayoutDocument): LayoutDocument {
  const kept = new Set(shown.groups.map((group) => group.id));
  const lost = new Set(stored.groups.flatMap((group) => (kept.has(group.id) ? [] : [numberingOf(group.id)?.kind])));
  const now = renumbering(shown.groups.map((group) => group.id), lost);
  return {
    ...shown,
    nodes: shown.nodes.map((node) => (node.groupId === null ? node : { ...node, groupId: now(node.groupId) })),
    groups: shown.groups.map((group) => ({ ...group, id: now(group.id) })),
  };
}

/** Stored work as a person with a restriction is shown it. Nothing stored changes. */
export interface RestrictedView {
  /** The mapping of the source without what the person does not see. */
  readonly source: SourceModel;
  seesEntityType(type: string): boolean;
  layout(document: LayoutDocument): LayoutDocument;
  queryContext(document: QueryContextDocument): QueryContextDocument;
}

type StoredEdge = QueryContextDocument['loaded']['edges'][number];
type PropertyFilter = QueryContextDocument['filters']['properties'][number];

/** Whether a stored value of no fixed shape holds one of the names, as a text or a key at any depth. */
const mentions = (value: unknown, names: ReadonlySet<string>): boolean =>
  typeof value === 'string' ? names.has(value) : typeof value === 'object' && value !== null && Object.entries(value).some(([key, inner]) => names.has(key) || mentions(inner, names));

/** The properties a mapping gives the type a typed filter names. */
const keysOn = (source: SourceModel, on: 'entity' | 'relationship', type: string): string[] =>
  on === 'entity' ? source.entities.filter((entity) => entity.type === type).flatMap(entityProjection) : source.relationships.filter((row) => row.type === type).flatMap(relationshipProjection);

/**
 * What the narrowed mapping declares is all that is kept: a type the mapping no longer names cannot be told from a hidden one, so it is left out as one. No count, field or message says that anything was.
 */
function restrictedViewOf(full: SourceModel, restriction: Restriction): RestrictedView {
  const { source } = sourceViewOf(full, restriction);
  const entityTypes = new Set(source.entities.map((entity) => entity.type));
  const relationshipTypes = new Set(source.relationships.map((row) => row.type));
  const rules = new Set(source.derived.map((rule) => rule.id));

  const hiddenEntities = full.entities.filter((entity) => !entityTypes.has(entity.type));
  const shownRows = new Set(source.relationships);
  const hiddenRows = full.relationships.filter((row) => !shownRows.has(row));
  const hiddenNames = new Set([
    ...restriction.entityTypes,
    ...restriction.relationshipTypes,
    ...hiddenEntities.map((entity) => entity.type),
    ...hiddenRows.map((row) => row.type).filter((type) => !relationshipTypes.has(type)),
    ...full.derived.map((rule) => rule.id).filter((id) => !rules.has(id)),
  ]);
  const shownKeys = new Set([...source.entities.flatMap(entityProjection), ...source.relationships.flatMap(relationshipProjection)]);
  const hiddenKeys = new Set([...hiddenEntities.flatMap(entityProjection), ...hiddenRows.flatMap(relationshipProjection)]);

  const seesEdge = (edge: StoredEdge): boolean =>
    entityTypes.has(edge.from.t) && entityTypes.has(edge.to.t) && (edge.ruleId === undefined ? relationshipTypes.has(edge.t) : rules.has(edge.ruleId));

  function seesGroup(group: LayoutDocument['groups'][number]): boolean {
    if (hiddenNames.has(group.label)) return false;
    if (group.by === BY_ENTITY_TYPE) return entityTypes.has(group.label);
    if (group.by.startsWith(BY_PROPERTY)) return shownKeys.has(group.by.slice(BY_PROPERTY.length));
    return group.by === BY_COMPONENT;
  }

  function seesFilter(entry: PropertyFilter): boolean {
    // the older shape names no type: it is kept only when no hidden type could have been meant
    if (entry.on === undefined || entry.type === undefined) return shownKeys.has(entry.key) && !hiddenKeys.has(entry.key);
    if (!(entry.on === 'entity' ? entityTypes : relationshipTypes).has(entry.type)) return false;
    // what the policy takes away from a type that stays is left out without a word; what the mapping itself dropped is still reported
    if (keysOn(full, entry.on, entry.type).includes(entry.key) && !keysOn(source, entry.on, entry.type).includes(entry.key)) return false;
    return reasonFor(full, entry) !== undefined || reasonFor(source, entry) === undefined;
  }

  return {
    source,
    seesEntityType: (type) => entityTypes.has(type),
    layout(document) {
      const groups = document.groups.flatMap((group) => {
        const members = group.members.filter((member) => entityTypes.has(member.t));
        return members.length > 0 && seesGroup(group) ? [{ ...group, members }] : [];
      });
      const live = new Set(groups.map((group) => group.id));
      const nodes = document.nodes.filter((node) => entityTypes.has(node.t)).map((node) => (node.groupId === null || live.has(node.groupId) ? node : { ...node, groupId: null }));
      return renumbered(document, { ...document, nodes, edges: document.edges.filter(seesEdge), groups });
    },
    queryContext(document) {
      const { filters } = document;
      return {
        ...document,
        loaded: { nodes: document.loaded.nodes.filter((node) => entityTypes.has(node.t)), edges: document.loaded.edges.filter(seesEdge) },
        expansions: document.expansions.filter(
          (expansion) =>
            entityTypes.has(expansion.from.t) && expansion.relTypes.every((type) => relationshipTypes.has(type) || rules.has(type)) && expansion.neighborTypes.every((type) => entityTypes.has(type)) && !mentions(expansion.window, hiddenNames),
        ),
        filters: {
          entityTypes: filters.entityTypes.filter((type) => entityTypes.has(type)),
          relTypes: filters.relTypes.filter((type) => relationshipTypes.has(type) || rules.has(type)),
          time: mentions(filters.time, hiddenNames) ? null : filters.time,
          properties: filters.properties.filter(seesFilter),
        },
      };
    },
  };
}

/** The view of stored work on a source for a person with a restriction there; none for a person with none, and none for a source that is no longer configured, which has no mapping to narrow. */
export function restrictedViewFor(mapping: MappingModel, sourceId: string, restriction: Restriction | undefined): RestrictedView | undefined {
  const source = mapping.sources.find((candidate) => candidate.id === sourceId);
  return source === undefined || restriction === undefined ? undefined : restrictedViewOf(source, restriction);
}
