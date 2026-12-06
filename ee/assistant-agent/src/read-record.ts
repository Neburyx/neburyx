import { entityViewKey, type ElementRefs } from '@neburyx/contracts';
import type { ReadResult, ToolResult } from '@neburyx-kit/contracts';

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

const KINDS = ['entities', 'edges', 'aggregates', 'derived'] as const;

export function createReadRecord(): ReadRecord {
  const held = new Map<string, { readonly kind: (typeof KINDS)[number]; readonly ref: unknown }>();
  return {
    add(refs) {
      for (const kind of KINDS) for (const ref of refs[kind]) held.set(`${kind}:${canonical(ref)}`, { kind, ref });
    },
    refs: () => ({
      entities: refsOf(held, 'entities', (ref): ref is ElementRefs['entities'][number] => isRef(ref) && 'entityType' in ref),
      edges: refsOf(held, 'edges', (ref): ref is ElementRefs['edges'][number] => isRef(ref) && 'type' in ref),
      aggregates: refsOf(held, 'aggregates', (ref): ref is ElementRefs['aggregates'][number] => isRef(ref) && 'aggregate' in ref),
      derived: refsOf(held, 'derived', (ref): ref is ElementRefs['derived'][number] => isRef(ref) && 'derived' in ref),
    }),
  };
}

const isRef = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null;

function refsOf<T>(held: ReadonlyMap<string, { readonly kind: string; readonly ref: unknown }>, kind: string, guard: (ref: unknown) => ref is T): T[] {
  return [...held.values()].filter((entry) => entry.kind === kind).map((entry) => entry.ref).filter(guard);
}

type CitedRef = Extract<Extract<ToolResult, { status: 'ok' }>['citations'][number], { kind: 'element' }>['ref'];

/** The gate references of element references as the library names them: an entity, a stored relationship, an aggregate or a derived one. A link through an intermediary names no gate reference of its own and is left out. */
function gateRefsOf(named: readonly CitedRef[]): ElementRefs {
  const refs: { entities: ElementRefs['entities'][number][]; edges: ElementRefs['edges'][number][]; aggregates: ElementRefs['aggregates'][number][]; derived: ElementRefs['derived'][number][] } = { entities: [], edges: [], aggregates: [], derived: [] };
  for (const ref of named) {
    if (!('form' in ref)) refs.entities.push({ sourceId: ref.sourceId, entityType: ref.entityType, stableId: ref.stableId });
    else if (ref.form === 'stored') refs.edges.push({ sourceId: ref.sourceId, type: ref.type, from: ref.from, to: ref.to, stableId: ref.stableId });
    else if (ref.form === 'aggregate') refs.aggregates.push({ sourceId: ref.sourceId, aggregate: { type: ref.type, from: ref.from, to: ref.to } });
    else if (ref.form === 'derived') refs.derived.push({ sourceId: ref.sourceId, derived: { ruleId: ref.ruleId, from: ref.from, to: ref.to } });
  }
  return refs;
}

/** The gate references the element citations of a tool result name; a link through an intermediary names none. */
export function refsOfCitations(result: ToolResult): ElementRefs {
  if (result.status !== 'ok' && result.status !== 'partial') return { entities: [], edges: [], aggregates: [], derived: [] };
  return gateRefsOf(result.citations.flatMap((citation) => (citation.kind === 'element' ? [citation.ref] : [])));
}

/** The gate references of the elements a read through the gate returned. */
export function refsOfRead(result: ReadResult): ElementRefs {
  return result.status === 'ok' || result.status === 'partial' ? gateRefsOf(result.elements.map((element) => element.ref)) : { entities: [], edges: [], aggregates: [], derived: [] };
}

/** The keys of gate references in the view-key format of the run record (`packages/contracts/src/view-keys.ts`), each once. */
export function viewKeysOf(refs: ElementRefs): string[] {
  return [
    ...new Set([
      ...refs.entities.map((ref) => entityViewKey(ref)),
      ...refs.edges.map((ref) => JSON.stringify(['edge', ref.sourceId, 'stored', ref.type, ref.from, ref.to, ref.stableId])),
      ...refs.aggregates.map((ref) => JSON.stringify(['edge', ref.sourceId, 'aggregate', ref.aggregate.type, entityViewKey(ref.aggregate.from), entityViewKey(ref.aggregate.to)])),
      ...refs.derived.map((ref) => JSON.stringify(['edge', ref.sourceId, 'derived', ref.derived.ruleId, entityViewKey(ref.derived.from), entityViewKey(ref.derived.to)])),
    ]),
  ];
}
