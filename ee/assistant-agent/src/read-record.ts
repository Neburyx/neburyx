import type { ElementRefs } from '@neburyx/contracts';
import type { ToolResult } from '@neburyx-kit/contracts';

/** The references of the elements the registered reads of one turn returned, kept in memory for the unit the caller supplies (the turn today) so that an analysis may read them again through the gate. References only: never a value, never stored, never logged. */
export interface ReadRecord {
  add(refs: ElementRefs): void;
  refs(): ElementRefs;
}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

export function createReadRecord(): ReadRecord {
  const held = { entities: new Map<string, ElementRefs['entities'][number]>(), edges: new Map<string, ElementRefs['edges'][number]>(), aggregates: new Map<string, ElementRefs['aggregates'][number]>(), derived: new Map<string, ElementRefs['derived'][number]>() };
  return {
    add(refs) {
      for (const kind of ['entities', 'edges', 'aggregates', 'derived'] as const) for (const ref of refs[kind]) (held[kind] as Map<string, unknown>).set(canonical(ref), ref);
    },
    refs: () => ({ entities: [...held.entities.values()], edges: [...held.edges.values()], aggregates: [...held.aggregates.values()], derived: [...held.derived.values()] }),
  };
}

/** The gate references the element citations of a tool result name: an entity, a stored relationship, an aggregate or a derived one. A link through an intermediary names no gate reference of its own and is left out. */
export function refsOfCitations(result: ToolResult): ElementRefs {
  const refs: { entities: ElementRefs['entities'][number][]; edges: ElementRefs['edges'][number][]; aggregates: ElementRefs['aggregates'][number][]; derived: ElementRefs['derived'][number][] } = { entities: [], edges: [], aggregates: [], derived: [] };
  if (result.status !== 'ok' && result.status !== 'partial') return refs;
  for (const citation of result.citations) {
    if (citation.kind !== 'element') continue;
    const { ref } = citation;
    if (!('form' in ref)) refs.entities.push({ sourceId: ref.sourceId, entityType: ref.entityType, stableId: ref.stableId });
    else if (ref.form === 'stored') refs.edges.push({ sourceId: ref.sourceId, type: ref.type, from: ref.from, to: ref.to, stableId: ref.stableId });
    else if (ref.form === 'aggregate') refs.aggregates.push({ sourceId: ref.sourceId, aggregate: { type: ref.type, from: ref.from, to: ref.to } });
    else if (ref.form === 'derived') refs.derived.push({ sourceId: ref.sourceId, derived: { ruleId: ref.ruleId, from: ref.from, to: ref.to } });
  }
  return refs;
}
