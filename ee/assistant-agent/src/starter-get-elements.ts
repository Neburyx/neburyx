import './tracing-guard-load.js';
import { GET_ELEMENTS_OPERATION, type GetElementsRecorder, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { instantSchema, propertyValueSchema, type Coverage, type ElementRef, type EvidenceRef, type ReadResult, type ToolResult } from '@neburyx-kit/contracts';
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

const entityKey = (ref: ElementRef): string => JSON.stringify(['n', ref.sourceId, ref.entityType, ref.stableId]);
const storedKey = (ref: { readonly sourceId: string; readonly type: string; readonly from: string; readonly to: string; readonly stableId: string }): string => JSON.stringify(['e', ref.sourceId, ref.type, ref.from, ref.to, ref.stableId]);
const aggregateKey = (sourceId: string, type: string, from: ElementRef, to: ElementRef): string => JSON.stringify(['a', sourceId, type, entityKey(from), entityKey(to)]);
const derivedKey = (sourceId: string, ruleId: string, from: ElementRef, to: ElementRef): string => JSON.stringify(['d', sourceId, ruleId, entityKey(from), entityKey(to)]);

/** What `bind` keeps for `project` of the same call: the references the caller named, in order, by identity, and the links through an intermediary. */
interface Carry {
  readonly wanted: readonly string[];
  readonly vias: readonly Via[];
}

const edgeKeyOf = (edge: GraphEdge): string => {
  const { ref } = edge;
  if ('stableId' in ref) return storedKey(ref);
  if ('aggregate' in ref) return aggregateKey(ref.sourceId, ref.aggregate.type, ref.aggregate.from, ref.aggregate.to);
  return derivedKey(ref.sourceId, ref.derived.ruleId, ref.derived.from, ref.derived.to);
};

const textOf = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));

/** A value of the source as the library states it: masked and absent values keep their key and carry no text, and a value the library's own check will not take is stated as free text. */
function valueOf(property: GraphNode['properties'][number]): Value {
  if (property.masked) return { key: property.key, state: 'masked' };
  if (property.value === undefined || property.value === null) return { key: property.key, state: 'unavailable' };
  const text = textOf(property.value);
  const typed = ['number', 'boolean', 'date', 'dateTime', 'localDateTime', 'time', 'localTime', 'duration', 'point', 'list', 'text', 'other'].includes(property.dataClass) ? property.dataClass : 'text';
  for (const dataClass of [typed, 'other']) {
    const parsed = propertyValueSchema.safeParse({ key: property.key, state: 'present', dataClass, text });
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

function edgeElement(edge: GraphEdge): Element | undefined {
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
  return { ref: { form: 'derived', sourceId: ref.sourceId, ruleId: ref.derived.ruleId, ruleVersion: edge.derivation?.ruleVersion ?? 0, from: ref.derived.from, to: ref.derived.to }, ...shared } as Element;
}

const nodeElement = (node: GraphNode): Element => ({ ref: node.ref, values: node.properties.map(valueOf) });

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

const NO_ELEMENTS_COVERAGE: Coverage = { scope: 'input', retrieved: exactLabel(0), notRetrieved: { quality: 'unknown', scope: 'not-retrieved' }, uncounted: 0 };

/**
 * The tool of the turn with the source check the reader cannot make for it: a reference of another source is never read (the reader refuses any call that names one), and the result says so with its own count and the reason "other source",
 * apart from the count of references not available, which a reference of the bound source can be told apart from only by probing the source. A call whose references are all of another source reads nothing.
 */
function withSourceCheck(inner: ToolImplementation, sourceId: string, record: GetElementsRecorder): ToolImplementation {
  return {
    ...inner,
    run: async (args, ...rest) => {
      const entities = Array.isArray(args.entities) ? (args.entities as readonly ElementRef[]) : [];
      const relationships = Array.isArray(args.relationships) ? (args.relationships as readonly EvidenceRef[]) : [];
      const keptEntities = entities.filter((entity) => inSource(entity, sourceId));
      const keptRelationships = relationships.filter((relationship) => inSource(relationship, sourceId));
      const other = entities.length - keptEntities.length + relationships.length - keptRelationships.length;
      if (other === 0) return inner.run(args, ...rest);
      const entry = { code: OTHER_SOURCE_CODE, count: exactLabel(other) };
      if (keptEntities.length + keptRelationships.length === 0) {
        const { readKey, coverageKey } = record({ listed: [], coverage: NO_ELEMENTS_COVERAGE });
        return { status: 'partial', output: { nodes: [], edges: [] }, citations: [{ kind: 'read', key: readKey }, { kind: 'coverage', key: coverageKey }], coverage: NO_ELEMENTS_COVERAGE, omitted: [entry] } as ToolResult;
      }
      const result = await inner.run({ ...args, entities: keptEntities, relationships: keptRelationships }, ...rest);
      if (result.status === 'ok') return { ...result, status: 'partial', omitted: [entry] } as ToolResult;
      if (result.status === 'partial') return { ...result, omitted: [...result.omitted, entry] };
      return result;
    },
  };
}

/**
 * The `get_elements` operation over the investigation-scoped element read. The source is the one the host bound: a reference of another source is never read and is counted apart, with its reason. Every other reference the caller may not read, or that does not exist, is left out
 * and counted in one figure, so a probe learns nothing about what exists. A link through an intermediary is read as the intermediary and both legs, and is returned only when all three are.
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
          const key = derivedKey(relationship.sourceId, relationship.ruleId, relationship.from, relationship.to);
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
      const carry = answer.carry as Carry;
      const nodes = new Map(answer.reading.nodes.map((node) => [entityKey(node.ref), node]));
      const edges = new Map(answer.reading.edges.map((edge) => [edgeKeyOf(edge), edge]));
      const elements: Element[] = [];
      let missing = 0;
      for (const key of new Set(carry.wanted)) {
        const node = nodes.get(key);
        const edge = edges.get(key);
        if (node !== undefined) elements.push(nodeElement(node));
        else if (edge !== undefined) {
          const element = edgeElement(edge);
          if (element === undefined) missing += 1;
          else elements.push(element);
        } else missing += 1;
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
 * The evidence of a turn: each result of `get_elements` is stored under a read key and a coverage key, which its citations name. A turn that has no durable audit writer stores nothing and gives no answer: the call ends refused with `AUDIT_UNAVAILABLE`
 * (the step event of every step is written on the same writer and is refused the same way).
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

/** The tool of the turn: the library's `get_elements` spec, its recorder, the source check to wrap the built tool in and the count its step event records beside the hashed arguments. */
export function getElementsTool(options: { readonly sourceId: string; readonly record: GetElementsRecorder }) {
  return {
    spec: getElementsSpec({ record: options.record }),
    wrap: (implementation: ToolImplementation): ToolImplementation => withSourceCheck(implementation, options.sourceId, options.record),
    counts: ((args) => ({ references: (Array.isArray(args.entities) ? args.entities.length : 0) + (Array.isArray(args.relationships) ? args.relationships.length : 0) })) satisfies NonNullable<HostTool['counts']>,
  };
}
