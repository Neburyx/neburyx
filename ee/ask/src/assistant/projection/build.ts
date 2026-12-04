import { parseProjection, isValidInstant, type CountLabel, type Coverage, type Projection, type ProjectionEdge, type ProjectionNode, type PropertyValue } from '@neburyx-kit/contracts';
import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import { EDGE_ROLE, NODE_ROLES, identifierValueKey, type ProjectionRoles, type ValueRelationshipRole } from './roles.js';
import { amountOf, instantOf, valueOf } from './values.js';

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
  readonly notProjected: { readonly aggregate: CountLabel; readonly derived: CountLabel };
  readonly identifierKeys: readonly IdentifierKeyReport[];
}

/** The request the projection is built for: only the bound request names the source. */
export interface BoundRequest {
  readonly sourceId: string;
}

export interface ProjectionInput {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly roles: ProjectionRoles;
  readonly coverage: Coverage;
}

export type ProjectionOutcome =
  | { readonly status: 'ok'; readonly projection: Projection; readonly report: ProjectionReport }
  | { readonly status: 'refused'; readonly code: 'invalid-projection' };

const exact = (value: number): CountLabel => ({ quality: 'exact', value, scope: 'input' });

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
  let aggregates = 0;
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
  for (const node of input.nodes) {
    if (node.ref.sourceId !== bound.sourceId) {
      otherSource += 1;
      continue;
    }
    const key = refKey(node.ref);
    if (nodes.has(key)) continue;
    const identifier = identifierByType.get(node.ref.entityType);
    const carried = identifier?.valueProperty === undefined ? undefined : identifierValueKey(identifier);
    const values = node.properties.map((property) => {
      const value = valueOf(property);
      return carried !== undefined && property.key === identifier?.valueProperty ? ({ ...value, key: carried.key } as PropertyValue) : value;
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
  for (const edge of input.edges) {
    if (edge.ref.sourceId !== bound.sourceId) {
      otherSource += 1;
      continue;
    }
    if (!('stableId' in edge.ref)) {
      if ('aggregate' in edge.ref) aggregates += 1;
      else derived += 1;
      continue;
    }
    if (!nodes.has(refKey(edge.from)) || !nodes.has(refKey(edge.to))) {
      withoutEnd += 1;
      continue;
    }
    const ref = { form: 'stored' as const, ...edge.ref };
    const key = JSON.stringify(ref);
    if (edges.has(key)) continue;
    const values = edge.properties.map(valueOf);
    count(values);
    const role = relationshipRoles.get(edge.type);
    const valueOfKey = (property: string | undefined): PropertyValue | undefined => (property === undefined ? undefined : values.find((value) => value.key === property));
    let observedAt = edge.observedAt !== undefined && isValidInstant(edge.observedAt) && /Z$/.test(edge.observedAt) ? edge.observedAt : undefined;
    if (role?.timeProperty !== undefined) {
      observedAt = instantOf(valueOfKey(role.timeProperty));
      if (observedAt === undefined) omittedTimes.add(role.timeProperty);
    }
    let amount: { value: string; unit: string } | undefined;
    if (role?.valueProperty !== undefined) {
      const unit = role.unit === undefined ? undefined : role.unit.kind === 'text' ? role.unit.text : (() => {
        const found = valueOfKey(role.unit.property);
        return found !== undefined && found.state === 'present' ? found.text : undefined;
      })();
      amount = amountOf(valueOfKey(role.valueProperty), unit);
      if (amount === undefined) omittedAmounts.add(role.valueProperty);
    }
    edges.set(key, {
      ref,
      from: edge.from,
      to: edge.to,
      direction: 'directed',
      ...(amount === undefined ? {} : { role: EDGE_ROLE, amount }),
      ...(observedAt === undefined ? {} : { observedAt }),
      values,
    } as ProjectionEdge);
  }

  const projection = { coverage: input.coverage, nodes: [...nodes.values()], edges: [...edges.values()], incompleteLinks: [] };
  const parsed = parseProjection(projection);
  if (!parsed.ok) return { status: 'refused', code: 'invalid-projection' };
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
      notProjected: { aggregate: exact(aggregates), derived: exact(derived) },
      identifierKeys: [...keyTypes.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, entry]) => ({ key, scope: entry.scope, entityTypes: [...entry.types].sort() })),
    },
  };
}
