import { windowSchema, type LayoutDocument, type QueryContextDocument } from '@neburyx/contracts';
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

/** A time window holds numbers and dates alone, so it names nothing; anything else is left out, whatever it says. */
const isWindow = (value: unknown): boolean => value === null || value === undefined || windowSchema.safeParse(value).success;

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

  const shownKeys = new Set([...source.entities.flatMap(entityProjection), ...source.relationships.flatMap(relationshipProjection)]);

  const seesEdge = (edge: StoredEdge): boolean =>
    entityTypes.has(edge.from.t) && entityTypes.has(edge.to.t) && (edge.ruleId === undefined ? relationshipTypes.has(edge.t) : rules.has(edge.ruleId));

  /** The group as they may see it. The label of a grouping by property or by component is free text in the document, so it is answered as the grouping's own, whatever was written there. */
  function seenGroup(group: LayoutDocument['groups'][number]): LayoutDocument['groups'][number] | undefined {
    if (group.by === BY_ENTITY_TYPE) return entityTypes.has(group.label) ? group : undefined;
    if (group.by === BY_COMPONENT) return { ...group, label: BY_COMPONENT };
    const key = group.by.startsWith(BY_PROPERTY) ? group.by.slice(BY_PROPERTY.length) : undefined;
    return key !== undefined && shownKeys.has(key) ? { ...group, label: key } : undefined;
  }

  function seesFilter(entry: PropertyFilter): boolean {
    // the older shape names no type, so whether a hidden type was meant cannot be told: it is left out, whatever its key
    if (entry.on === undefined || entry.type === undefined) return false;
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
        const seen = members.length > 0 ? seenGroup(group) : undefined;
        return seen === undefined ? [] : [{ ...seen, members }];
      });
      const live = new Set(groups.map((group) => group.id));
      const nodes = document.nodes.filter((node) => entityTypes.has(node.t)).map((node) => (node.groupId === null || live.has(node.groupId) ? node : { ...node, groupId: null }));
      return { ...document, nodes, edges: document.edges.filter(seesEdge), groups };
    },
    queryContext(document) {
      const { filters } = document;
      return {
        ...document,
        loaded: { nodes: document.loaded.nodes.filter((node) => entityTypes.has(node.t)), edges: document.loaded.edges.filter(seesEdge) },
        expansions: document.expansions.filter(
          (expansion) =>
            entityTypes.has(expansion.from.t) && expansion.relTypes.every((type) => relationshipTypes.has(type) || rules.has(type)) && expansion.neighborTypes.every((type) => entityTypes.has(type)) && isWindow(expansion.window),
        ),
        filters: {
          entityTypes: filters.entityTypes.filter((type) => entityTypes.has(type)),
          relTypes: filters.relTypes.filter((type) => relationshipTypes.has(type) || rules.has(type)),
          time: isWindow(filters.time) ? filters.time : null,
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
