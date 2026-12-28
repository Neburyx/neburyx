import { patternStepBaseSchema } from '@neburyx/contracts';
import { z } from 'zod';
import { isTaggedInteger } from '../gate/templates/stable-id.js';
import { FILE_QUERY_ID } from '../gate/file-query.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { SEARCH_EXACT_ID } from '../gate/templates/search-exact.js';
import { SEARCH_FACETS_ID } from '../gate/templates/search-facets.js';
import { SEARCH_PREFIX_ID } from '../gate/templates/search-prefix.js';
import { SEARCH_RELATED_ID } from '../gate/templates/search-related.js';
import type { EntityModel, SourceModel } from '../mapping/model.js';
import { plainNode, plainRelationship } from './normalize-fixtures.js';
import { searchModelOf, type StoredNode, type StoredRelationship } from './search-fixtures.js';

/** What every value of an entity type's records holds, and no other value does. */
const entityMark = (at: number): string => `Qv${at}x`;
/** What every value and element ID of a relationship mapping row's records holds. */
const relationshipMark = (at: number): string => `Qr${at}x`;

export interface RecordRef {
  readonly entityType: string;
  readonly stableId: string;
}

export interface Link {
  readonly type: string;
  readonly from: RecordRef;
  readonly to: RecordRef;
  /** Absent where the mapping row gives its relationships no ID, so they are read as an aggregate. */
  readonly stableId?: string;
}

export interface MappingGraph {
  readonly records: readonly RecordRef[];
  readonly links: readonly Link[];
  /** The stable ID of a record of an entity type, the first of its two unless the second is asked for. */
  readonly idOf: (entityType: string, record?: 1 | 2) => string;
  /** The stable ID of the first record of a mapping row, where its relationships have one. */
  readonly relationshipIdOf: (row: number) => string;
  /** The values, IDs and element IDs that only the records of an entity type hold, and those of the relationships that end at one. */
  readonly marksOf: (entityType: string) => readonly string[];
  /** Answers each read with the records its statement asks for, and leaves out those it refuses. */
  readonly respond: (call: ExecuteCall) => Promise<ExecuteOutcome>;
}

interface Stored {
  readonly node: StoredNode;
  readonly entityType: string;
}

const SEARCHES: ReadonlySet<string> = new Set([SEARCH_EXACT_ID, SEARCH_PREFIX_ID, SEARCH_FACETS_ID, SEARCH_RELATED_ID, 'relationship-evidence']);

const REFUSED = /NOT [A-Za-z0-9_]+:`([^`]+)`/g;

const WHEN = { $type: 'dateTime', value: '2026-03-01T10:00:00Z' };

const propertiesOf = (entity: EntityModel): readonly string[] => [
  ...new Set([
    ...entity.search,
    ...entity.reference,
    ...entity.pii,
    ...entity.filterable,
    ...(entity.sortable ?? []),
    ...entity.titleProperties,
    ...entity.display.keyProperties,
    ...(entity.display.stateProperty === undefined ? [] : [entity.display.stateProperty]),
    ...(entity.identifierValueProperty === undefined ? [] : [entity.identifierValueProperty]),
  ]),
];

const textsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(textsOf) : [];
};

const plain = ({ label, properties, elementId }: StoredNode) => plainNode([label], properties, elementId);

/** The properties of an entity type that a search finds records by and that are neither its ID nor personal data. */
export const sharedBy = (entity: EntityModel): readonly string[] => [...entity.search, ...entity.reference].filter((property) => property !== entity.stableId && !entity.pii.includes(property));

/** Where a linked graph lets the first record of a type hold the ID of a related record, in a property the mapping reads for records that refer to another. */
export const valueLinksOf = (source: SourceModel): readonly { readonly holder: string; readonly other: string; readonly property: string }[] =>
  source.entities.flatMap((entity) => {
    const property = entity.reference.find((candidate) => candidate !== entity.stableId && !entity.pii.includes(candidate));
    const row = source.relationships.find((candidate) => (candidate.from === entity.type) !== (candidate.to === entity.type));
    return property === undefined || row === undefined ? [] : [{ holder: entity.type, other: row.from === entity.type ? row.to : row.from, property }];
  });

/** The statements a stand-in source was asked and does not answer. */
export const unanswered = new Set<string>();

const endsSchema = z.array(z.object({ stableId: z.unknown() }));
const stepsSchema = z.array(patternStepBaseSchema.pick({ relationshipTypes: true, direction: true, arrivesAt: true }).extend({ closesAtAnchor: z.boolean().optional() }).loose());

/**
 * A graph made from a mapping alone: two records of every entity type, and for every relationship row one from each record of its start to the first record of its end, so that two records of a type share a neighbor. Every name in it comes from
 * the mapping.
 */
export function mappingGraph(source: SourceModel, { crowded = false, alike = false, linked = false }: { readonly crowded?: boolean; readonly alike?: boolean; readonly linked?: boolean } = {}): MappingGraph {
  // the part of a value that tells two records of a type apart, which alike records do not have
  const own = (record: number): string => (alike ? 'alike' : String(record));
  // what a count read finds where a result is too large to give at once
  const found = crowded ? 1_000_000 : 0;
  const links = linked ? valueLinksOf(source) : [];
  const firstIdOf = (entityType: string): string => `${entityMark(source.entities.findIndex((candidate) => candidate.type === entityType))}1`;
  const nodes: Stored[] = source.entities.flatMap((entity, at) =>
    [1, 2].map((record) => {
      const id = `${entityMark(at)}${record}`;
      const copies = Object.fromEntries(links.filter((link) => record === 1 && link.holder === entity.type).map((link) => [link.property, firstIdOf(link.other)]));
      const others = Object.fromEntries(propertiesOf(entity).map((property) => [property, `${entityMark(at)}-${own(record)}-${property}`]));
      return { entityType: entity.type, node: { elementId: `4:${entityMark(at)}:${record}`, label: entity.label, properties: { ...others, ...copies, [entity.stableId]: id } } };
    }),
  );
  const recordOf = (entityType: string, record: 1 | 2): StoredNode => {
    const found = nodes.filter((each) => each.entityType === entityType)[record - 1];
    if (found === undefined) throw new Error('the mapping names a type it does not declare');
    return found.node;
  };

  const relationships: StoredRelationship[] = source.relationships.flatMap((row, at) => {
    const pairs: (readonly [StoredNode, StoredNode])[] = [
      [recordOf(row.from, 1), recordOf(row.to, 1)],
      [recordOf(row.from, 2), recordOf(row.to, 1)],
      ...(row.from === row.to ? [[recordOf(row.from, 1), recordOf(row.to, 2)] as const] : []),
    ];
    return pairs.map(([from, to], record) => {
      const id = `${relationshipMark(at)}${record + 1}`;
      const named = [...row.evidence, ...row.filterable, ...(row.sortable ?? [])];
      const properties = {
        ...Object.fromEntries(named.map((property) => [property, `${relationshipMark(at)}-${own(record + 1)}-${property}`])),
        ...(row.observedAt === undefined ? {} : { [row.observedAt]: WHEN }),
        ...(row.stableId === undefined ? {} : { [row.stableId]: id }),
      };
      return { elementId: `5:${id}`, type: row.type, from, to, properties };
    });
  });

  const labelOfType = new Map(source.entities.map((entity) => [entity.type, entity.label]));
  const idOfType = new Map(source.entities.map((entity) => [entity.type, entity.stableId]));
  const typeOfElement = new Map(nodes.map((each) => [each.node.elementId, each.entityType]));
  const search = searchModelOf(nodes.map((each) => each.node), () => undefined, relationships);

  /** What a statement may answer with: no node of a label it refuses, and no relationship of a type it does not name. */
  function asked(call: ExecuteCall) {
    const refused = new Set([...call.cypher.matchAll(REFUSED)].map((match) => match[1] ?? ''));
    const named = new Set(textsOf(call.parameters));
    const usable = relationships.filter((each) => !refused.has(each.from.label) && !refused.has(each.to.label) && (call.cypher.includes(`\`${each.type}\``) || named.has(each.type)));
    const nodeWith = (stableId: unknown, label?: string): StoredNode | undefined => {
      const id = isTaggedInteger(stableId) ? stableId.value : stableId;
      const holding = nodes.filter(({ node }) => !refused.has(node.label) && (label === undefined || node.label === label) && Object.values(node.properties).includes(id));
      // a value may be another record's ID too, and the record whose ID it is comes first
      return (holding.find(({ entityType, node }) => node.properties[idOfType.get(entityType) ?? ''] === id) ?? holding[0])?.node;
    };
    const otherEnd = (each: StoredRelationship, node: StoredNode): StoredNode | undefined => (each.from === node ? each.to : each.to === node ? each.from : undefined);
    const typeOf = (node: StoredNode): string => typeOfElement.get(node.elementId) ?? '';
    return { usable, nodeWith, otherEnd, typeOf };
  }

  /** The two records a read of what joins two of them names. */
  const endsOf = (call: ExecuteCall): (StoredNode | undefined)[] => endsSchema.parse(call.parameters['ends']).map((end) => asked(call).nodeWith(end.stableId));

  const edge = (each: StoredRelationship) => plainRelationship(each.type, plain(each.from), plain(each.to), each.properties, each.elementId);
  const rows = (found: readonly Record<string, unknown>[]): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: found });

  /** A chain of one or two relationships from one record to another, as a path. */
  function chains(call: ExecuteCall, from: StoredNode, length: 1 | 2) {
    const { usable, otherEnd } = asked(call);
    const firsts = usable.flatMap((first) => {
      const mid = otherEnd(first, from);
      return mid === undefined ? [] : [{ first, mid }];
    });
    if (length === 1) return firsts.map(({ first, mid }) => ({ end: mid, segments: [{ relationship: edge(first), end: plain(mid) }] }));
    return firsts.flatMap(({ first, mid }) =>
      usable.flatMap((second) => {
        const end = otherEnd(second, mid);
        return end === undefined || end === from || second === first ? [] : [{ end, segments: [{ relationship: edge(first), end: plain(mid) }, { relationship: edge(second), end: plain(end) }] }];
      }),
    );
  }

  const path = (start: StoredNode, segments: readonly unknown[]) => ({ $type: 'path', start: plain(start), segments });

  function pattern(call: ExecuteCall): Record<string, unknown>[] {
    const { usable, nodeWith, otherEnd, typeOf } = asked(call);
    const steps = stepsSchema.parse(call.parameters['steps']);
    const anchor = nodeWith(call.parameters['stableId']);
    if (anchor === undefined) return [];
    let found: { readonly through: StoredNode[]; readonly relationships: StoredRelationship[] }[] = [{ through: [anchor], relationships: [] }];
    for (const step of steps) {
      found = found.flatMap(({ through, relationships: walked }) => {
        const near = through[through.length - 1] ?? anchor;
        return usable.flatMap((each) => {
          const far = otherEnd(each, near);
          // a walk, not a path: two records of a type cannot make a chain of distinct ones long enough, and what is asked here is only which records a row may hold
          const fits = far !== undefined && step.relationshipTypes.includes(each.type) && typeOf(far) === step.arrivesAt && !walked.includes(each) && (step.closesAtAnchor !== true || far === anchor) && (step.direction === 'both' || (step.direction === 'out' ? each.from === near : each.to === near));
          return fits ? [{ through: [...through, far], relationships: [...walked, each] }] : [];
        });
      });
    }
    return found.map(({ through, relationships: walked }) => {
      const end = through[through.length - 1] ?? anchor;
      const endType = typeOf(end);
      const key = source.entities.find((entity) => entity.type === endType)?.stableId ?? '';
      const row: Record<string, unknown> = { a: plain(anchor), bounded: false, stopListed: false, heavy: [], x: plain(end), endKey: end.properties[key], endElement: end.elementId, endType, mid: through.slice(1, -1).map(plain), hops: steps.length };
      walked.forEach((each, at) => (row[`r${at + 1}`] = edge(each)));
      return row;
    });
  }

  /** A query of the operator's own folder: every record of the first label it matches, under the name it gives them. */
  function fileQuery(call: ExecuteCall): Record<string, unknown>[] {
    const [, name = '', label = ''] = /\(([A-Za-z0-9_]+):`?([A-Za-z0-9_]+)`?/.exec(call.cypher) ?? [];
    return nodes.filter(({ node }) => node.label === label).map(({ node }) => ({ [name]: plain(node) }));
  }

  function answer(call: ExecuteCall): Record<string, unknown>[] {
    const { usable, nodeWith, otherEnd, typeOf } = asked(call);
    const { templateId: id, parameters } = call;
    if (id === FILE_QUERY_ID) return fileQuery(call);
    const labelled = /^MATCH \([a-z]+:`([^`]+)`\)/.exec(call.cypher)?.[1];
    if (id === 'entity-load') {
      const found = nodeWith(parameters['stableId'], labelled);
      return found === undefined ? [] : [{ n: plain(found) }];
    }
    if (id === 'entity-load-many') {
      const refs = endsSchema.parse(parameters['refs']);
      return refs.flatMap((ref, i) => {
        const found = nodeWith(ref.stableId, labelled);
        return found === undefined ? [] : [{ i, dup: false, n: plain(found), id: ref.stableId }];
      });
    }
    if (id.startsWith('degree-preview')) {
      const columns = [...(/RETURN (.*)$/su.exec(call.cypher)?.[1] ?? '').matchAll(/\b([cpt]\d+)\b/g)].map((match) => match[1] ?? '');
      return nodeWith(parameters['stableId'], labelled) === undefined ? [] : [Object.fromEntries([...new Set(columns)].map((column) => [column, column.startsWith('c') ? 1 : null]))];
    }
    if (id === 'edge-load') {
      return usable.filter((each) => Object.values(each.properties).includes(parameters['stableId'])).map((each) => ({ r: edge(each), a: plain(each.from), b: plain(each.to) }));
    }
    if (id === 'edge-load-many') {
      const refs = z.array(z.unknown()).parse(parameters['refs']);
      return refs.flatMap((ref, i) => usable.filter((each) => textsOf(ref).includes(String(each.properties[source.relationships.find((row) => row.type === each.type)?.stableId ?? '']))).slice(0, 1).map((each) => ({ i, dup: false, r: edge(each), a: plain(each.from), b: plain(each.to) })));
    }
    if (id === 'expand-neighbors') {
      const anchor = nodeWith(parameters['stableId'], labelled);
      if (anchor === undefined) return [];
      return usable.flatMap<Record<string, unknown>>((each) => {
        const neighbor = otherEnd(each, anchor);
        if (neighbor === undefined || typeOf(neighbor) !== parameters['neighborType']) return [];
        const row = source.relationships.find((candidate) => candidate.type === each.type);
        const shared = { a: plain(anchor), m: plain(neighbor), ts: row?.observedAt === undefined ? null : WHEN, rtype: each.type, dir: each.from === anchor ? 'out' : 'in', flag: null };
        const stable = row?.stableId === undefined ? undefined : each.properties[row.stableId];
        if (stable === undefined) return [{ ...shared, rel: null, phase: 1, id: neighbor.properties[source.entities.find((entity) => entity.type === typeOf(neighbor))?.stableId ?? ''], ntype: typeOf(neighbor), members: 1, first: shared.ts }];
        return [{ ...shared, rel: edge(each), phase: 2, id: stable, ntype: null, members: null, first: null }];
      });
    }
    if (id === 'derived-rule-run') {
      const start = nodeWith(parameters['stableId']);
      return start === undefined ? [] : chains(call, start, 2).filter(({ end }) => typeOf(end) === typeOf(start)).map(({ segments }) => ({ p: path(start, segments) }));
    }
    if (id === 'derived-edge-support') {
      const [from, to] = endsOf(call);
      return from === undefined || to === undefined ? [] : chains(call, from, 2).filter(({ end }) => end === to).map(({ segments }) => ({ p: path(from, segments) }));
    }
    if (id === 'shortest-paths') {
      const [from, to] = endsOf(call);
      if (from === undefined || to === undefined) return [];
      return [...chains(call, from, 1), ...chains(call, from, 2)].filter(({ end }) => end === to).slice(0, 1).map(({ segments }) => ({ a: plain(from), b: plain(to), p: path(from, segments) }));
    }
    if (id === 'shortest-paths-count') return [{ toFound: true, fromDegree: found, toDegree: found }];
    if (id === 'shared-attribute-count') return [{ matches: found, anchorBounded: false, skipped: false }];
    if (id === 'linked-entities-count') return [{ matches: found, frontierBounded: false, supernodeSkipped: false }];
    if (id === 'pattern-count') return [{ matches: found, bounded: false, stopListed: false, supernodes: 0 }];
    if (id === 'pattern') return pattern(call);
    if (id === 'shared-attribute') {
      const anchor = nodeWith(parameters['stableId']);
      if (anchor === undefined) return [];
      return usable.flatMap((first) => {
        const attribute = otherEnd(first, anchor);
        if (attribute === undefined) return [];
        return usable.flatMap((second) => {
          const match = otherEnd(second, attribute);
          return match === undefined || match === anchor || typeOf(match) !== typeOf(anchor) ? [] : [{ a: plain(anchor), skipped: false, bounded: false, b: plain(match), xs: [plain(attribute)], ras: [edge(first)], rbs: [edge(second)], shared: 1, evidenceCut: false }];
        });
      });
    }
    if (id === 'linked-entities') {
      const anchor = nodeWith(parameters['stableId']);
      if (anchor === undefined) return [];
      // the statement itself names the target: the far end of two hops, else the neighbor it takes as one
      const target = /\(x:`([^`]+)`\)/.exec(call.cypher)?.[1] ?? /\(n:`([^`]+)`\) WHERE n <> a RETURN n, r, true/.exec(call.cypher)?.[1];
      const reached = (end: StoredNode | undefined): end is StoredNode => end !== undefined && end !== anchor && end.label === target;
      const shared = { a: plain(anchor), bounded: false, heavy: [], stopListed: false };
      return usable.flatMap((first) => {
        const near = otherEnd(first, anchor);
        if (near === undefined) return [];
        const further = usable.flatMap((second) => {
          const far = second === first ? undefined : otherEnd(second, near);
          return reached(far) ? [{ ...shared, x: plain(far), mid: plain(near), r1: edge(first), r2: edge(second), hops: 2, members1: [edge(first)], members2: [edge(second)], membersCut: false }] : [];
        });
        return reached(near) ? [{ ...shared, x: plain(near), mid: null, r1: edge(first), r2: null, hops: 1, members1: [edge(first)], members2: [], membersCut: false }, ...further] : further;
      });
    }
    if (id === 'aggregate-presence') {
      const [a, b] = endsOf(call);
      return a !== undefined && b !== undefined && usable.some((each) => otherEnd(each, a) === b) ? [{ present: 1 }] : [];
    }
    if (id === 'entity-related-context') {
      const exact = endsSchema.parse(parameters['exact']).map((ref) => nodeWith(ref.stableId));
      return endsSchema.parse(parameters['hits']).flatMap((ref, hi) => {
        const hit = nodeWith(ref.stableId);
        if (hit === undefined) return [];
        const rows = exact.flatMap((other, ei) => usable.filter((each) => other !== undefined && otherEnd(each, hit) === other).map((each) => ({ hi, ei, rtype: each.type, dir: each.from === hit ? 'out' : 'in' })));
        return rows.slice(0, 1);
      });
    }
    if (id === 'aggregate-sample' || id === 'aggregate-summary') {
      const [a, b] = endsOf(call);
      if (a === undefined || b === undefined) return [];
      return id === 'aggregate-summary' ? [{ members: 1, first: WHEN, last: WHEN }] : [{ a: plain(a), b: plain(b), sample: [{ t: WHEN }] }];
    }
    // a read it cannot answer would show nothing whether or not something was hidden
    unanswered.add(id);
    throw new Error(`the stand-in source does not answer ${id}`);
  }

  const refOf = (node: StoredNode): RecordRef => {
    const entityType = typeOfElement.get(node.elementId) ?? '';
    return { entityType, stableId: String(node.properties[source.entities.find((entity) => entity.type === entityType)?.stableId ?? '']) };
  };

  return {
    records: nodes.map(({ node }) => refOf(node)),
    links: relationships.map((each) => {
      const idProperty = source.relationships.find((row) => row.type === each.type && row.from === refOf(each.from).entityType && row.to === refOf(each.to).entityType)?.stableId;
      return { type: each.type, from: refOf(each.from), to: refOf(each.to), ...(idProperty === undefined ? {} : { stableId: String(each.properties[idProperty]) }) };
    }),
    idOf: (entityType, record = 1) => String(recordOf(entityType, record).properties[source.entities.find((entity) => entity.type === entityType)?.stableId ?? '']),
    relationshipIdOf: (row) => `${relationshipMark(row)}1`,
    marksOf: (entityType) => {
      if (!labelOfType.has(entityType)) throw new Error('the mapping does not declare the type');
      // a relationship with no ID is read as an aggregate, which shows no value of its own
      return [entityMark(source.entities.findIndex((entity) => entity.type === entityType)), ...source.relationships.flatMap((row, at) => (row.stableId !== undefined && (row.from === entityType || row.to === entityType) ? [relationshipMark(at)] : []))];
    },
    respond: (call) => (SEARCHES.has(call.templateId) ? search(call) : rows(answer(call))),
  };
}
