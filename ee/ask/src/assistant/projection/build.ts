import { COUNT_SCOPES, INSTANT_PATTERN, compareDateTimes, parseProjection, isValidInstant, type CountLabel, type Coverage, type IncompleteLink, type Projection, type ProjectionEdge, type ProjectionNode, type PropertyValue } from '@neburyx-kit/contracts';
import type { GraphEdge, GraphNode, StoredEdgeRef } from '@neburyx/contracts';
import { EDGE_ROLE, NODE_ROLES, identifierValueKey, type IntermediaryRole, type ProjectionRoles, type UnitRole, type ValueRelationshipRole } from './roles.js';
import { amountOf, instantOf, rekey, valueOf, type WithCut } from './values.js';

interface KeyCount {
  readonly key: string;
  readonly count: CountLabel;
}

interface IdentifierKeyReport {
  readonly key: string;
  readonly scope: 'class' | 'type';
  readonly entityTypes: readonly string[];
}

/** What the projection left out or could not read, by property key (from the mapping, never a value), each count labelled. */
interface ProjectionReport {
  readonly maskedValues: readonly KeyCount[];
  readonly unavailableValues: readonly KeyCount[];
  readonly omittedAmounts: readonly KeyCount[];
  readonly omittedTimes: readonly KeyCount[];
  readonly edgesWithoutEnd: CountLabel;
  readonly elementsOfOtherSource: CountLabel;
  readonly notProjected: { readonly derived: CountLabel };
  /** Intermediaries that became no link: incomplete (with the reasons in `incompleteLinks`) or ambiguous (two or more legs of one declared type), and the legs left out with the ambiguous ones. */
  readonly skippedIntermediaries: { readonly incomplete: CountLabel; readonly ambiguous: CountLabel; readonly ambiguousLegsLeftOut: CountLabel };
  readonly identifierKeys: readonly IdentifierKeyReport[];
  readonly coverage: Coverage;
  /** True when the projection holds exactly as many elements or edges as a limit allows: it is then at the limit, not shown as complete. */
  readonly limitReached: boolean;
}

/** The request the projection is built for: only the bound request names the source. */
export interface BoundRequest {
  readonly sourceId: string;
}

export interface ProjectionInput {
  readonly nodes: readonly WithCut<GraphNode>[];
  readonly edges: readonly WithCut<GraphEdge>[];
  readonly roles: ProjectionRoles;
  /** What the reads the data came from say of their reach: the scope of the coverage, what the loaded entities have beyond what was retrieved (as the reads counted it, with its label) and how many loaded entities that could not be counted for. */
  readonly read: { readonly scope: Coverage['scope']; readonly notRetrieved: CountLabel; readonly uncounted: number };
  /** The effective limits of the analysis library; a projection over either is refused, never cut. */
  readonly limits: { readonly maxElements: number; readonly maxEdges: number };
  /** True when the page was stopped by its limit, so a leg missing from it may be on the next page. */
  readonly pageStopped?: boolean;
  /** True when the run has shown the entities have no relationship, so entities with none read are counted as the reads counted them. */
  readonly relationshipsKnownNone?: boolean;
}

export type ProjectionOutcome =
  | { readonly status: 'ok'; readonly projection: Projection; readonly report: ProjectionReport }
  | { readonly status: 'refused'; readonly code: 'unexpected-error'; readonly issues: readonly { readonly path: string; readonly code: string }[] }
  | { readonly status: 'refused'; readonly code: 'over-limit'; readonly counts: { readonly nodes: CountLabel; readonly edges: CountLabel; readonly maxElements: number; readonly maxEdges: number } };

const exact = (value: number): CountLabel => ({ quality: 'exact', value, scope: 'input' });
const INSTANT = new RegExp(INSTANT_PATTERN);
/** A time as a UTC instant of the contract, or none: a text that is not one is left out, never repaired. */
const instantText = (value: string | undefined): string | undefined => (value !== undefined && INSTANT.test(value) && isValidInstant(value) ? value : undefined);

/**
 * The count of an aggregate as the gate gave it, in the library's scope of members: its quality unchanged, and no value when the quality is `unknown`. The gate names the scope in its own words (`aggregate:members`), which the library's
 * projection refuses. An estimate keeps its date only when that is a valid instant.
 */
function membersLabel(count: GraphEdge['memberCount']): CountLabel {
  const scope = COUNT_SCOPES.members;
  if (count === undefined || count.quality === 'unknown' || count.value === undefined) return { quality: 'unknown', scope };
  if (count.quality === 'estimated') {
    const observedAt = instantText(count.observedAt);
    return { quality: 'estimated', value: count.value, scope, ...(observedAt === undefined ? {} : { observedAt }) };
  }
  return { quality: count.quality, value: count.value, scope };
}

const WEAKNESS: Record<CountLabel['quality'], number> = { exact: 0, lowerBound: 1, estimated: 2, unknown: 3 };

/** The physical relationships the projection rests on, by the kit's rule: a stored edge counts 1, an aggregate its member count, a link through an intermediary its two legs, an incomplete link none. The weakest quality of any part is the quality of the whole, and an unknown part makes the whole unknown. What the loaded entities have beyond that is what the reads counted, plus the legs an incomplete link lacks and one for each relationship read whose end was not, as a lower bound: never an exact total. */
function coverageOf(read: ProjectionInput['read'], edges: readonly ProjectionEdge[], notProjected: number, noRelationshipRead: boolean): Coverage {
  let total = 0;
  let weakest: CountLabel['quality'] = 'exact';
  for (const edge of edges) {
    if (edge.ref.form === 'stored') total += 1;
    else if (edge.ref.form === 'via') total += 2;
    else if ('memberCount' in edge) {
      const label = edge.memberCount;
      total += 'value' in label ? label.value : 0;
      if (WEAKNESS[label.quality] > WEAKNESS[weakest]) weakest = label.quality;
    }
  }
  const retrieved: CountLabel = weakest === 'unknown' ? { quality: 'unknown', scope: read.scope } : { quality: weakest, value: total, scope: read.scope };
  const beyond = read.notRetrieved;
  // entities read with no relationship read at all: the reads never asked for theirs, so nothing is known of them, never an exact nothing
  const notRetrieved: CountLabel =
    beyond.quality === 'unknown' || beyond.value === undefined || noRelationshipRead
      ? { quality: 'unknown', scope: 'not-retrieved' }
      : { quality: beyond.quality === 'estimated' ? 'estimated' : beyond.quality === 'exact' && notProjected === 0 ? 'exact' : 'lowerBound', value: beyond.value + notProjected, scope: 'not-retrieved' };
  return { scope: read.scope, retrieved, notRetrieved, uncounted: read.uncounted };
}

const lowerBound = (value: number): CountLabel => ({ quality: 'lowerBound', value, scope: 'input' });

/** Which leg of a returned intermediary a stored edge is: a first leg runs into it and a second runs out of it. */
function legRoleOf(edge: WithCut<GraphEdge>, intermediaries: ReadonlyMap<string, { readonly role: IntermediaryRole }>): { readonly intermediary: string; readonly which: 'first' | 'second' } | undefined {
  const into = intermediaries.get(refKey(edge.to));
  if (into !== undefined && edge.type === into.role.firstLeg) return { intermediary: refKey(edge.to), which: 'first' };
  const out = intermediaries.get(refKey(edge.from));
  if (out !== undefined && edge.type === out.role.secondLeg) return { intermediary: refKey(edge.from), which: 'second' };
  return undefined;
}

/** The amount and the time a role reads from a set of values: the declared time property when there is one (never the fallback then), else the time given. An amount or time that cannot be formed is counted by its property key, and a value that was read as the amount but could not form one is kept as `unavailable`, so it is never taken for a value. */
function readRole(
  role: { readonly valueProperty?: string; readonly timeProperty?: string; readonly unit?: UnitRole } | undefined,
  values: readonly PropertyValue[],
  fallbackTime: string | undefined,
  omittedAmounts: Tally,
  omittedTimes: Tally,
): { readonly amount?: { value: string; unit: string }; readonly observedAt?: string; readonly values: readonly PropertyValue[] } {
  const valueOfKey = (property: string | undefined): PropertyValue | undefined => (property === undefined ? undefined : values.find((value) => value.key === property));
  let observedAt = fallbackTime;
  if (role?.timeProperty !== undefined) {
    observedAt = instantOf(valueOfKey(role.timeProperty));
    if (observedAt === undefined) omittedTimes.add(role.timeProperty);
  }
  let amount: { value: string; unit: string } | undefined;
  let kept = values;
  if (role?.valueProperty !== undefined) {
    const unit = role.unit === undefined ? undefined : role.unit.kind === 'text' ? role.unit.text : textOfPresent(valueOfKey(role.unit.property));
    amount = amountOf(valueOfKey(role.valueProperty), unit);
    if (amount === undefined) {
      omittedAmounts.add(role.valueProperty);
      const property = role.valueProperty;
      kept = values.map((value): PropertyValue => (value.key === property && value.state === 'present' ? { key: property, state: 'unavailable' } : value));
    }
  }
  return { ...(amount === undefined ? {} : { amount }), ...(observedAt === undefined ? {} : { observedAt }), values: kept };
}

const textOfPresent = (value: PropertyValue | undefined): string | undefined => (value !== undefined && value.state === 'present' ? value.text : undefined);

/** A stored relationship that is a leg of an intermediary. */
interface Leg {
  readonly edge: WithCut<GraphEdge>;
  readonly ref: StoredEdgeRef;
}

class Tally {
  private readonly counts = new Map<string, number>();
  add(key: string): void {
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }
  list(): KeyCount[] {
    return [...this.counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, count]) => ({ key, count: exact(count) }));
  }
}

const refKey = (ref: { readonly sourceId: string; readonly entityType: string; readonly stableId: string }): string => JSON.stringify([ref.sourceId, ref.entityType, ref.stableId]);

/**
 * Turns what the gate returned for the bound request into the input of an analysis. Roles come from the mapping; nothing is guessed from a name. An element of another source is left out and counted, an edge whose end was not returned is left out and
 * counted, and aggregate and derived edges are not projected here. A result the library's own schema refuses is refused, never cut.
 */
export function buildProjection(bound: BoundRequest, input: ProjectionInput): ProjectionOutcome {
  const { roles } = input;
  const masked = new Tally();
  const unavailable = new Tally();
  const omittedAmounts = new Tally();
  const omittedTimes = new Tally();
  let otherSource = 0;
  let withoutEnd = 0;
  let derived = 0;
  const count = (values: readonly PropertyValue[]): void => {
    for (const value of values) {
      if (value.state === 'masked') masked.add(value.key);
      else if (value.state === 'unavailable') unavailable.add(value.key);
    }
  };

  const identifierByType = new Map(roles.identifiers.map((role) => [role.entityType, role]));
  const actors = new Set(roles.actors);
  const keyTypes = new Map<string, { scope: 'class' | 'type'; types: Set<string> }>();
  const nodes = new Map<string, ProjectionNode>();
  const intermediaryByType = new Map((roles.intermediaries ?? []).map((role) => [role.entityType, role]));
  const intermediaryNodes = new Map<string, { node: WithCut<GraphNode>; role: IntermediaryRole }>();
  for (const node of input.nodes) {
    if (node.ref.sourceId !== bound.sourceId) {
      otherSource += 1;
      continue;
    }
    const key = refKey(node.ref);
    if (nodes.has(key) || intermediaryNodes.has(key)) continue;
    const intermediary = intermediaryByType.get(node.ref.entityType);
    if (intermediary !== undefined) {
      intermediaryNodes.set(key, { node, role: intermediary });
      continue;
    }
    const identifier = identifierByType.get(node.ref.entityType);
    const carried = identifier?.valueProperty === undefined ? undefined : identifierValueKey(identifier);
    const values = node.properties.map((property) => {
      const value = valueOf(property);
      return carried !== undefined && property.key === identifier?.valueProperty ? rekey(value, carried.key) : value;
    });
    count(values);
    if (carried !== undefined && identifier !== undefined) {
      const entry = keyTypes.get(carried.key) ?? { scope: carried.scope, types: new Set<string>() };
      entry.types.add(identifier.entityType);
      keyTypes.set(carried.key, entry);
    }
    const role = identifier !== undefined ? NODE_ROLES.identifier : actors.has(node.ref.entityType) ? NODE_ROLES.actor : undefined;
    nodes.set(key, { ref: node.ref, ...(role === undefined ? {} : { role }), values });
  }

  const relationshipRoles = new Map<string, ValueRelationshipRole>(roles.relationships.map((role) => [role.type, role]));
  const edges = new Map<string, ProjectionEdge>();
  const legsOf = new Map<string, { first: Map<string, Leg>; second: Map<string, Leg> }>();
  for (const edge of input.edges) {
    if (edge.ref.sourceId !== bound.sourceId) {
      otherSource += 1;
      continue;
    }
    if ('derived' in edge.ref) {
      derived += 1;
      continue;
    }
    if ('aggregate' in edge.ref) {
      if (!nodes.has(refKey(edge.from)) || !nodes.has(refKey(edge.to))) {
        withoutEnd += 1;
        continue;
      }
      const { type, from, to } = edge.ref.aggregate;
      const ref = { form: 'aggregate' as const, sourceId: edge.ref.sourceId, type, from, to };
      const key = JSON.stringify(ref);
      if (edges.has(key)) continue;
      const values = edge.properties.map(valueOf);
      count(values);
      const firstText = instantText(edge.observedFirst);
      const lastText = instantText(edge.observedLast);
      const inverted = firstText !== undefined && lastText !== undefined && compareDateTimes(firstText, lastText) > 0;
      const first = inverted ? undefined : firstText;
      const last = inverted ? undefined : lastText;
      const aggregateEdge: ProjectionEdge = {
        ref,
        from: edge.from,
        to: edge.to,
        direction: 'directed',
        ...(relationshipRoles.get(type)?.valueProperty === undefined ? {} : { role: EDGE_ROLE }),
        ...(first === undefined ? {} : { observedFirst: first }),
        ...(last === undefined ? {} : { observedLast: last }),
        memberCount: membersLabel(edge.memberCount),
        memberData: 'none',
        values,
      };
      edges.set(key, aggregateEdge);
      continue;
    }
    const legOf = legRoleOf(edge, intermediaryNodes);
    if (legOf !== undefined) {
      const bucket = legsOf.get(legOf.intermediary) ?? { first: new Map<string, Leg>(), second: new Map<string, Leg>() };
      bucket[legOf.which].set(JSON.stringify(edge.ref), { edge, ref: edge.ref });
      legsOf.set(legOf.intermediary, bucket);
      continue;
    }
    if (!nodes.has(refKey(edge.from)) || !nodes.has(refKey(edge.to))) {
      withoutEnd += 1;
      continue;
    }
    const ref = { form: 'stored' as const, ...edge.ref };
    const key = JSON.stringify(ref);
    if (edges.has(key)) continue;
    const role = relationshipRoles.get(edge.type);
    const read = readRole(role, edge.properties.map(valueOf), instantText(edge.observedAt), omittedAmounts, omittedTimes);
    count(read.values);
    const storedEdge: ProjectionEdge = {
      ref,
      from: edge.from,
      to: edge.to,
      direction: 'directed',
      ...(role?.valueProperty === undefined ? {} : { role: EDGE_ROLE }),
      ...(read.amount === undefined ? {} : { amount: read.amount }),
      ...(read.observedAt === undefined ? {} : { observedAt: read.observedAt }),
      values: [...read.values],
    };
    edges.set(key, storedEdge);
  }

  const incompleteLinks: IncompleteLink[] = [];
  let incomplete = 0;
  let ambiguous = 0;
  let ambiguousLegs = 0;
  let missingLegs = 0;
  const reason = input.pageStopped === true ? 'page-partial' : 'leg-missing';
  for (const [key, { node, role }] of [...intermediaryNodes.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const legs = legsOf.get(key);
    const first = legs === undefined ? [] : [...legs.first.values()];
    const second = legs === undefined ? [] : [...legs.second.values()];
    if (first.length > 1 || second.length > 1) {
      ambiguous += 1;
      ambiguousLegs += first.length + second.length;
      continue;
    }
    const [firstLeg] = first;
    const [secondLeg] = second;
    const farFirst = firstLeg === undefined ? undefined : nodes.get(refKey(firstLeg.edge.from));
    const farSecond = secondLeg === undefined ? undefined : nodes.get(refKey(secondLeg.edge.to));
    if (firstLeg === undefined || secondLeg === undefined || farFirst === undefined || farSecond === undefined) {
      incomplete += 1;
      missingLegs += (firstLeg === undefined ? 1 : 0) + (secondLeg === undefined ? 1 : 0);
      incompleteLinks.push({ intermediary: node.ref, reasons: [firstLeg !== undefined && secondLeg !== undefined ? 'leg-missing' : reason] });
      continue;
    }
    const all = node.properties.map(valueOf);
    const named = [role.valueProperty, role.timeProperty, role.unit?.kind === 'property' ? role.unit.property : undefined].filter((name): name is string => name !== undefined);
    const read = readRole(role, all.filter((value) => named.includes(value.key)), undefined, omittedAmounts, omittedTimes);
    count(read.values);
    const ref = { form: 'via' as const, sourceId: bound.sourceId, intermediary: node.ref, firstLeg: { form: 'stored' as const, ...firstLeg.ref }, secondLeg: { form: 'stored' as const, ...secondLeg.ref } };
    const link: ProjectionEdge = {
      ref,
      from: firstLeg.edge.from,
      to: secondLeg.edge.to,
      direction: 'directed',
      role: EDGE_ROLE,
      ...(read.amount === undefined ? {} : { amount: read.amount }),
      ...(read.observedAt === undefined ? {} : { observedAt: read.observedAt }),
      values: [...read.values],
    };
    edges.set(JSON.stringify(ref), link);
  }

  const coverage = coverageOf(input.read, [...edges.values()], missingLegs + withoutEnd, nodes.size > 0 && input.edges.length === 0 && input.relationshipsKnownNone !== true);
  const byKey = <T>(items: readonly T[], keyOf: (item: T) => string): T[] => [...items].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
  const projection = {
    coverage,
    nodes: byKey([...nodes.values()], (n) => refKey(n.ref)),
    edges: byKey([...edges.values()], (e) => JSON.stringify(e.ref)),
    incompleteLinks: byKey(incompleteLinks, (l) => refKey(l.intermediary)),
  };
  const parsed = parseProjection(projection);
  if (!parsed.ok) return { status: 'refused', code: 'unexpected-error', issues: parsed.issues.map((issue) => ({ path: issue.path, code: issue.code })) };
  const { limits } = input;
  const nodeCount = parsed.value.nodes.length;
  const edgeCount = parsed.value.edges.length;
  if (nodeCount > limits.maxElements || edgeCount > limits.maxEdges) {
    return { status: 'refused', code: 'over-limit', counts: { nodes: exact(nodeCount), edges: exact(edgeCount), maxElements: limits.maxElements, maxEdges: limits.maxEdges } };
  }
  return {
    status: 'ok',
    projection: parsed.value,
    report: {
      maskedValues: masked.list(),
      unavailableValues: unavailable.list(),
      omittedAmounts: omittedAmounts.list(),
      omittedTimes: omittedTimes.list(),
      edgesWithoutEnd: exact(withoutEnd),
      elementsOfOtherSource: exact(otherSource),
      notProjected: { derived: exact(derived) },
      skippedIntermediaries: { incomplete: input.pageStopped === true ? lowerBound(incomplete) : exact(incomplete), ambiguous: exact(ambiguous), ambiguousLegsLeftOut: exact(ambiguousLegs) },
      coverage,
      limitReached: nodeCount === limits.maxElements || edgeCount === limits.maxEdges,
      identifierKeys: [...keyTypes.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, entry]) => ({ key, scope: entry.scope, entityTypes: [...entry.types].sort() })),
    },
  };
}
