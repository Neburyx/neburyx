import './tracing-guard-load.js';
import { GET_ELEMENTS_OPERATION, type GetElementsRecorder, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { checkEvidenceRef, instantSchema, parseToolResult, propertyValueSchema, type ElementRef, type EvidenceRef, type ReadResult, type ToolResult } from '@neburyx-kit/contracts';
import { ExtensionRefusal, MAX_READ_REFS, type AuditSink, type ElementRefs, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import type { GateOperation, Projected } from '@neburyx/ee-ai-runtime';
import type { HostTool } from './host-dispatch.js';
import { getElementsSpec } from './starter-specs.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type Stored = Extract<EvidenceRef, { form: 'stored' }>;
type Via = Extract<EvidenceRef, { form: 'via' }>;
type Value = ReturnType<typeof propertyValueSchema.parse>;
type CountLabel = NonNullable<Projected['retrieved']>;

const NOT_AVAILABLE_CODE = 'not-available';
const OTHER_SOURCE_CODE = 'other-source';

export const entityKey = (ref: ElementRef): string => JSON.stringify(['n', ref.sourceId, ref.entityType, ref.stableId]);
const storedKey = (ref: { readonly sourceId: string; readonly type: string; readonly from: string; readonly to: string; readonly stableId: string }): string => JSON.stringify(['e', ref.sourceId, ref.type, ref.from, ref.to, ref.stableId]);
const aggregateKey = (sourceId: string, type: string, from: ElementRef, to: ElementRef): string => JSON.stringify(['a', sourceId, type, entityKey(from), entityKey(to)]);
const derivedKey = (sourceId: string, ruleId: string, ruleVersion: number, from: ElementRef, to: ElementRef): string => JSON.stringify(['d', sourceId, ruleId, ruleVersion, entityKey(from), entityKey(to)]);

/** What `bind` keeps for `project` of the same call: the references the caller named, in order, by identity, and the links through an intermediary. */
interface Carry {
  readonly wanted: readonly string[];
  readonly vias: readonly Via[];
}

const isCarry = (value: unknown): value is Carry => typeof value === 'object' && value !== null && 'wanted' in value && 'vias' in value;

export const edgeKeyOf = (edge: GraphEdge): string => {
  const { ref } = edge;
  if ('stableId' in ref) return storedKey(ref);
  if ('aggregate' in ref) return aggregateKey(ref.sourceId, ref.aggregate.type, ref.aggregate.from, ref.aggregate.to);
  return derivedKey(ref.sourceId, ref.derived.ruleId, edge.derivation?.ruleVersion ?? -1, ref.derived.from, ref.derived.to);
};

const textOf = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));

/** A value as the library states it: masked and absent values keep their key and carry no text; a value its own class does not take is stated as text, then as free text, and as unavailable when no class takes it. */
function valueOf(property: GraphNode['properties'][number]): Value {
  if (property.masked) return { key: property.key, state: 'masked' };
  if (property.value === undefined || property.value === null) return { key: property.key, state: 'unavailable', ...(property.truncated === undefined ? {} : { truncated: property.truncated }) };
  const text = textOf(property.value);
  for (const dataClass of [property.dataClass, 'text', 'other']) {
    const parsed = propertyValueSchema.safeParse({ key: property.key, state: 'present', dataClass, text, ...(dataClass === 'text' && property.truncated !== undefined ? { truncated: property.truncated } : {}) });
    if (parsed.success) return parsed.data;
  }
  return { key: property.key, state: 'unavailable' };
}

const instantOf = (value: string | undefined): string | undefined => (value !== undefined && instantSchema.safeParse(value).success ? value : undefined);

const membersLabel = (count: NonNullable<GraphEdge['memberCount']>): CountLabel => {
  const scope = 'members';
  if (count.quality === 'unknown' || count.value === undefined) return { quality: 'unknown', scope };
  if (count.quality === 'estimated') {
    const observedAt = instantOf(count.observedAt);
    return { quality: 'estimated', value: count.value, scope, ...(observedAt === undefined ? {} : { observedAt }) };
  }
  return { quality: count.quality, value: count.value, scope };
};

/** The reader parses the whole result against the library's schema, which is the check of the shapes built here. */
export function edgeElement(edge: GraphEdge): Element {
  const { ref } = edge;
  const shared = {
    from: edge.from,
    to: edge.to,
    direction: 'directed' as const,
    ...(instantOf(edge.observedAt) === undefined ? {} : { observedAt: instantOf(edge.observedAt) }),
    ...(instantOf(edge.validFrom) === undefined ? {} : { validFrom: instantOf(edge.validFrom) }),
    ...(instantOf(edge.validTo) === undefined ? {} : { validTo: instantOf(edge.validTo) }),
    values: edge.properties.map(valueOf),
  };
  if ('stableId' in ref) return { ref: { form: 'stored', ...ref }, ...shared } as Element;
  if ('aggregate' in ref) {
    const { type, from, to } = ref.aggregate;
    return {
      ref: { form: 'aggregate', sourceId: ref.sourceId, type, from, to },
      ...shared,
      ...(instantOf(edge.observedFirst) === undefined ? {} : { observedFirst: instantOf(edge.observedFirst) }),
      ...(instantOf(edge.observedLast) === undefined ? {} : { observedLast: instantOf(edge.observedLast) }),
      memberCount: edge.memberCount === undefined ? { quality: 'unknown', scope: 'members' } : membersLabel(edge.memberCount),
      memberData: 'none',
    } as Element;
  }
  const { derivation } = edge;
  if (derivation === undefined) throw new Error('a derived relationship has a derivation');
  return { ref: { form: 'derived', sourceId: ref.sourceId, ruleId: ref.derived.ruleId, ruleVersion: derivation.ruleVersion, from: ref.derived.from, to: ref.derived.to }, ...shared } as Element;
}

export const nodeElement = (node: GraphNode): Element => ({ ref: node.ref, values: node.properties.map(valueOf) });

/** The end of a leg that is not the intermediary; none when the leg does not meet it. */
function farEnd(leg: GraphEdge, intermediary: string): ElementRef | undefined {
  if (entityKey(leg.to) === intermediary) return leg.from;
  if (entityKey(leg.from) === intermediary) return leg.to;
  return undefined;
}

function exactLabel(value: number): CountLabel {
  return { quality: 'exact', value, scope: 'input' };
}

type Reference = ElementRef | EvidenceRef;

/** Whether every source a reference names is the bound one: a link through an intermediary is of one source only when its intermediary and both legs are. */
function inSource(reference: Reference, sourceId: string): boolean {
  if (!('form' in reference)) return reference.sourceId === sourceId;
  if (reference.form === 'stored') return reference.sourceId === sourceId;
  if (reference.form === 'aggregate' || reference.form === 'derived') return [reference.sourceId, reference.from.sourceId, reference.to.sourceId].every((id) => id === sourceId);
  return [reference.sourceId, reference.intermediary.sourceId, reference.firstLeg.sourceId, reference.secondLeg.sourceId].every((id) => id === sourceId);
}

const INVALID_ARGUMENTS: ToolResult = { status: 'failed', code: 'invalid-arguments' };
const INVALID_RESULT: ToolResult = { status: 'failed', code: 'invalid-result' };

/**
 * The reader refuses any call that names a `sourceId` other than the bound one, so a reference of another source has to be removed before the read. It is counted with its own reason, apart from the references not available,
 * which a reference of the bound source can be told apart from only by probing the source. A call with nothing of the bound source is refused before any read. A link through an intermediary that breaks the library's own rules is refused too.
 */
function withSourceCheck(inner: ToolImplementation, sourceId: string): ToolImplementation {
  return {
    ...inner,
    run: async (args, ...rest) => {
      // the schema of the tool has checked both lists
      const entities = (Array.isArray(args.entities) ? args.entities : []) as readonly ElementRef[];
      const relationships = (Array.isArray(args.relationships) ? args.relationships : []) as readonly EvidenceRef[];
      if (relationships.some((relationship) => checkEvidenceRef(relationship).some((issue) => issue.code !== 'leg-source-mismatch'))) return INVALID_ARGUMENTS;
      const keptEntities = entities.filter((entity) => inSource(entity, sourceId));
      const keptRelationships = relationships.filter((relationship) => inSource(relationship, sourceId));
      const other = entities.length - keptEntities.length + relationships.length - keptRelationships.length;
      if (other === 0) return inner.run(args, ...rest);
      if (keptEntities.length + keptRelationships.length === 0) return { status: 'refused', code: OTHER_SOURCE_CODE };
      const result = await inner.run({ ...args, entities: keptEntities, relationships: keptRelationships }, ...rest);
      const entry = { code: OTHER_SOURCE_CODE, count: exactLabel(other) };
      if (result.status === 'partial') return { ...result, omitted: [...result.omitted, entry] };
      if (result.status !== 'ok') return result;
      const parsed = parseToolResult({ ...result, status: 'partial', omitted: [entry] });
      return parsed.ok ? parsed.value : INVALID_RESULT;
    },
  };
}

/** For a person a type is hidden from: a reference that was not returned leaves no figure and no mark of a partial read, so that one of a hidden element reads as one never named. */
function withoutNotAvailable(inner: ToolImplementation): ToolImplementation {
  return {
    ...inner,
    run: async (args, ...rest) => {
      const result = await inner.run(args, ...rest);
      if (result.status !== 'partial' || !result.omitted.some((entry) => entry.code === NOT_AVAILABLE_CODE)) return result;
      const omitted = result.omitted.filter((entry) => entry.code !== NOT_AVAILABLE_CODE);
      const { status: _status, omitted: _omitted, ...read } = result;
      const parsed = parseToolResult(omitted.length === 0 ? { ...read, status: 'ok' } : { ...read, status: 'partial', omitted });
      return parsed.ok ? parsed.value : INVALID_RESULT;
    },
  };
}

const returnedOf = (result: ToolResult | undefined): number => (result?.status === 'ok' || result?.status === 'partial' ? result.citations.filter((citation) => citation.kind === 'element').length : 0);

/**
 * The `get_elements` operation over the investigation-scoped element read. A reference the caller may not read or that does not exist is left out and counted in one figure, so a probe learns nothing about what exists.
 * A link through an intermediary is read as the intermediary and both legs, and is returned only when all three are.
 */
export function getElementsOperation(): GateOperation {
  return {
    descriptor: GET_ELEMENTS_OPERATION,
    bound: { kind: 'refs', max: MAX_READ_REFS },
    bind: (parameters) => {
      const entities = new Map<string, ElementRef>();
      const edges = new Map<string, Stored>();
      const aggregates = new Map<string, ElementRefs['aggregates'][number]>();
      const derived = new Map<string, ElementRefs['derived'][number]>();
      const wanted: string[] = [];
      const vias: Via[] = [];
      // the reader has checked the parameters against the operation's schema
      const named = parameters as { readonly entities?: readonly ElementRef[]; readonly relationships?: readonly EvidenceRef[] };
      for (const entity of named.entities ?? []) {
        entities.set(entityKey(entity), entity);
        wanted.push(entityKey(entity));
      }
      for (const relationship of named.relationships ?? []) {
        if (relationship.form === 'stored') {
          const { form: _form, ...ref } = relationship;
          edges.set(storedKey(ref), relationship);
          wanted.push(storedKey(ref));
        } else if (relationship.form === 'aggregate') {
          const key = aggregateKey(relationship.sourceId, relationship.type, relationship.from, relationship.to);
          aggregates.set(key, { sourceId: relationship.sourceId, aggregate: { type: relationship.type, from: relationship.from, to: relationship.to } });
          wanted.push(key);
        } else if (relationship.form === 'derived') {
          const key = derivedKey(relationship.sourceId, relationship.ruleId, relationship.ruleVersion, relationship.from, relationship.to);
          derived.set(key, { sourceId: relationship.sourceId, derived: { ruleId: relationship.ruleId, from: relationship.from, to: relationship.to } });
          wanted.push(key);
        } else {
          vias.push(relationship);
          entities.set(entityKey(relationship.intermediary), relationship.intermediary);
          for (const leg of [relationship.firstLeg, relationship.secondLeg]) {
            const { form: _form, ...ref } = leg;
            edges.set(storedKey(ref), leg);
          }
        }
      }
      const toStoredRef = ({ form: _form, ...ref }: Stored): ElementRefs['edges'][number] => ref;
      const carry: Carry = { wanted, vias };
      return {
        kind: 'elements',
        refs: { entities: [...entities.values()], edges: [...edges.values()].map(toStoredRef), aggregates: [...aggregates.values()], derived: [...derived.values()] },
        carry,
      };
    },
    project: (answer) => {
      if (answer.kind !== 'elements') return { elements: [] };
      if (!isCarry(answer.carry)) throw new Error('the projection of get_elements is given what its bind kept');
      const { carry } = answer;
      const nodes = new Map(answer.reading.nodes.map((node) => [entityKey(node.ref), node]));
      const edges = new Map(answer.reading.edges.map((edge) => [edgeKeyOf(edge), edge]));
      const elements: Element[] = [];
      let missing = 0;
      for (const key of new Set(carry.wanted)) {
        const node = nodes.get(key);
        const edge = edges.get(key);
        if (node !== undefined) elements.push(nodeElement(node));
        else if (edge !== undefined) elements.push(edgeElement(edge));
        else missing += 1;
      }
      for (const via of carry.vias) {
        const intermediary = entityKey(via.intermediary);
        const first = edges.get(storedKey({ ...via.firstLeg }));
        const second = edges.get(storedKey({ ...via.secondLeg }));
        const from = first === undefined ? undefined : farEnd(first, intermediary);
        const to = second === undefined ? undefined : farEnd(second, intermediary);
        if (!nodes.has(intermediary) || from === undefined || to === undefined) missing += 1;
        else elements.push({ ref: via, from, to, direction: 'directed' } as Element);
      }
      const notRead: { code: string; count: CountLabel }[] = [];
      if (missing > 0) notRead.push({ code: NOT_AVAILABLE_CODE, count: exactLabel(missing) });
      return { elements, retrieved: exactLabel(elements.length), scope: 'input', replacesGateNotes: true, notRead };
    },
  };
}

/**
 * The evidence of one turn: each result of `get_elements` is stored under a read key and a coverage key, unique within this store, which its citations name; the answer check of a turn reads this store only.
 * A turn with no durable audit writer stores nothing and gives no answer (`AUDIT_UNAVAILABLE`), as the step event of every step is refused on the same writer.
 */
export function createEvidenceStore(durable: () => AuditSink | undefined) {
  const records: { readonly readKey: string; readonly coverageKey: string; readonly input: Parameters<GetElementsRecorder>[0] }[] = [];
  const record: GetElementsRecorder = (input) => {
    if (durable() === undefined) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    const number = records.length + 1;
    const keys = { readKey: `read-${number}`, coverageKey: `coverage-${number}` };
    records.push({ ...keys, input });
    return keys;
  };
  return { record, records: (): readonly (typeof records)[number][] => [...records] };
}

export function getElementsTool(options: { readonly sourceId: string; readonly record: GetElementsRecorder; readonly countsReturned?: boolean }) {
  const countsReturned = options.countsReturned === true;
  const namedOf = (args: Readonly<Record<string, unknown>>): number => (Array.isArray(args.entities) ? args.entities.length : 0) + (Array.isArray(args.relationships) ? args.relationships.length : 0);
  return {
    spec: getElementsSpec({ record: options.record }),
    wrap: (implementation: ToolImplementation): ToolImplementation => withSourceCheck(countsReturned ? withoutNotAvailable(implementation) : implementation, options.sourceId),
    /** The keys asked for: an element read by reference is one row at most. */
    rowsAtMost: namedOf satisfies NonNullable<HostTool['rowsAtMost']>,
    counts: ((args, result) => ({ references: countsReturned ? returnedOf(result) : namedOf(args) })) satisfies NonNullable<HostTool['counts']>,
  };
}
