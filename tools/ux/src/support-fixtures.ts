import { COVERAGE_SCOPE, sourceProfileSchema, type Count, type CoverageEntity, type CoverageResponse, type DegreePreview, type DerivedNeighborsResponse, type ElementRef, type GraphEdge, type GraphNode, type GraphProperty, type SourceProfile } from '@neburyx/contracts';

/**
 * The named states the table checks start from, made from the served profile so that every name comes from the pack: T1 every property kind with empty, personal, decimal and very
 * large values; T2 relationships observed just before, on and just after a time window's edge; T3 enough members of each type for the canvas's Group action, several
 * relationships between two types (a merged line) and one between two entities of one type where the profile maps one (wholly inside a card); T4 aggregate and rule-derived
 * relationships beside stored ones; T5 a relationship whose one end is not loaded; T6 T1 with the units of one property disagreeing between two of its types.
 */
export const FIXTURE_NAMES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];
export const isFixtureName = (name: unknown): name is FixtureName => typeof name === 'string' && (FIXTURE_NAMES as readonly string[]).includes(name);

export interface Fixture {
  readonly name: FixtureName;
  /** The profile served while the fixture holds: the source's own, but for T6 and a fixture asked with the personal amount. */
  readonly profile: SourceProfile;
  /** Whether the server serves `profile` in place of the source's own while the fixture holds. */
  readonly servesOwnProfile: boolean;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  /** The entities the draft loads: every node but the end T5 leaves out. */
  readonly loadedNodes: readonly GraphNode[];
  /** Relationships the source holds that the draft does not load: T5's one, which a preview counts, so the canvas draws a "not loaded" remainder. */
  readonly unloadedEdges: readonly GraphEdge[];
}

/**
 * The edges of the time window T2 tests, from 5 to 31 October 2026: the window starts at 00:00 UTC of its first day and ends, exclusive, at 00:00 UTC of the day after its
 * last. Relationships are observed a millisecond before each edge, on it and a millisecond after it.
 */
export const WINDOW_EDGE = '2026-10-05T00:00:00.000Z';
export const WINDOW_END = '2026-11-01T00:00:00.000Z';
const INSIDE_WINDOW = '2026-10-15T12:00:00.000Z';
const ENTITIES_PER_TYPE = 3;

/**
 * A personal number with a unit, added to the first type when a fixture is asked with it, so a group row's summary of personal data can be checked: A1, A2 and A3 hold
 * these values; A3's is masked by policy where the fixture masks the third entity's personal data.
 */
export const PERSONAL_AMOUNT = { key: 'syntheticPersonalAmount', label: 'Synthetic personal amount', unit: 'u9', values: [1250.5, 30, 100.25] } as const;
const PERSONAL_NAMES = ['Ana Silva', 'Ben Okafor', 'Chen Liu'];
const MASK = '•••';

type Kind = 'text' | 'number' | 'date' | 'dateTime' | 'boolean';
const ROTATION: readonly Kind[] = ['text', 'number', 'date', 'dateTime', 'boolean'];

/** What a value of a kind is for each of the three entities of a type: the third has none for most kinds, so a column holds an empty cell. */
const VALUES: Readonly<Record<Kind, readonly (unknown | undefined)[]>> = {
  text: ['alpha', 'Beta', undefined],
  // a decimal, an integer beyond 2^53 sent as decimal text, and zero
  number: [1250.5, '9007199254740993', 0],
  date: ['2026-10-01', '2026-10-03', undefined],
  dateTime: ['2026-10-01T09:40:00.000Z', '2026-10-03T18:05:30.000Z', undefined],
  boolean: [true, false, undefined],
};

const isKind = (declared: string | undefined): declared is Kind => declared === 'number' || declared === 'boolean' || declared === 'date' || declared === 'dateTime' || declared === 'text';

/** The kind of each property of each type: the declared one, else the next of the rotation, counted over the whole fixture so every kind occurs; one kind per property and type. */
function kindsOf(keysByType: readonly { readonly type: string; readonly keys: readonly string[]; readonly declared: Readonly<Record<string, string>> | undefined; readonly personal: readonly string[] }[]): ReadonlyMap<string, ReadonlyMap<string, Kind>> {
  let next = 0;
  return new Map(
    keysByType.map(({ type, keys, declared, personal }) => [
      type,
      new Map(
        keys.filter((key) => !personal.includes(key)).map((key): [string, Kind] => {
          const given = declared?.[key];
          if (isKind(given)) return [key, given];
          const kind = ROTATION[next % ROTATION.length] ?? 'text';
          next += 1;
          return [key, kind];
        }),
      ),
    ]),
  );
}

function properties(keys: readonly string[], kinds: ReadonlyMap<string, Kind> | undefined, personal: readonly string[], index: number, mask: boolean, byPolicy = false, oneRow = false): GraphProperty[] {
  // the third entity can be masked while the others are not: by a policy, which puts the whole view under the mask, or without that mark, which leaves the others as they are
  const rowMask = byPolicy ? 'policy' : oneRow ? 'request' : undefined;
  return keys.flatMap((key): GraphProperty[] => {
    if (key === PERSONAL_AMOUNT.key) {
      if (rowMask !== undefined && index === ENTITIES_PER_TYPE - 1) return [{ key, value: MASK, dataClass: 'number', masked: true, maskedBy: rowMask }];
      return [mask ? { key, value: MASK, dataClass: 'number', masked: true, maskedBy: 'request' } : { key, value: PERSONAL_AMOUNT.values[index] ?? 0, dataClass: 'number', masked: false }];
    }
    if (personal.includes(key)) {
      const name = PERSONAL_NAMES[index] ?? 'Ana Silva';
      if (rowMask !== undefined && index === ENTITIES_PER_TYPE - 1) return [{ key, value: MASK, dataClass: 'name', masked: true, maskedBy: rowMask }];
      return [mask ? { key, value: MASK, dataClass: 'name', masked: true, maskedBy: 'request' } : { key, value: name, dataClass: 'name', masked: false }];
    }
    const kind = kinds?.get(key) ?? 'text';
    const value = VALUES[kind][index];
    return value === undefined ? [] : [{ key, value, dataClass: kind, masked: false }];
  });
}

/** A title the type builds from personal data, filled as the gate fills it: each placeholder's value, or the mask where that value is masked; none when a value is missing. */
function personalTitle(template: string, held: readonly GraphProperty[]): string | undefined {
  let complete = true;
  const title = template.replace(/\{([^{}]*)\}/g, (_, key: string) => {
    const property = held.find((candidate) => candidate.key === key);
    if (property === undefined) complete = false;
    return property?.masked === true ? MASK : String(property?.value ?? '');
  });
  return complete ? title : undefined;
}

type Row = SourceProfile['relationshipTypes'][number];

const storedRows = (profile: SourceProfile): readonly Row[] => profile.relationshipTypes.filter((row) => !row.aggregate && row.stableIdProperty !== null && row.from !== row.to);

/** The fixture of a name for a source's profile, its entities read under the mask or not. */
export function makeFixture(name: FixtureName, sourceId: string, given: unknown, mask: boolean, maskedByPolicy = false, personalAmount = false, maskedRow = false): Fixture {
  const base = sourceProfileSchema.parse(given);
  // a second stored type where the pack maps one, else an aggregated one, so the set holds two relationship types
  const [first, storedSecond] = storedRows(base);
  const second = storedSecond ?? base.relationshipTypes.find((row) => row.aggregate && row.from !== row.to && row.type !== first?.type);
  const types = [...new Set([first?.from, first?.to, second?.from, second?.to].filter((type): type is string => type !== undefined))];
  const units = name === 'T6' ? disagreeingUnits(base, types) : base;
  const profile = personalAmount ? withPersonalAmount(units, types[0]) : units;
  const typeOf = new Map(profile.entityTypes.map((entry) => [entry.type, entry]));
  const kinds = kindsOf(types.map((type) => ({ type, keys: typeOf.get(type)?.properties ?? [], declared: typeOf.get(type)?.filterKinds, personal: typeOf.get(type)?.pii ?? [] })));
  const nodes = types.flatMap((type) =>
    Array.from({ length: ENTITIES_PER_TYPE }, (_, index): GraphNode => {
      const entry = typeOf.get(type);
      const stableId = `${name.toLowerCase()}-${index + 1}`;
      const held = properties(entry?.properties ?? [], kinds.get(type), entry?.pii ?? [], index, mask, maskedByPolicy, maskedRow);
      return {
        ref: { sourceId, entityType: type, stableId },
        display: { title: (entry?.titleUsesPii === true ? personalTitle(entry.title, held) : undefined) ?? `${entry?.displayName ?? type} ${stableId}`, type },
        properties: held,
        qualityFlags: [],
        provenanceRefs: [],
        authorization: { canInspect: true, canExport: true },
      };
    }),
  );
  const ref = (type: string, index: number) => ({ sourceId, entityType: type, stableId: `${name.toLowerCase()}-${index}` });
  const stored = (row: Row, from: number, to: number, at: number, observedAt?: string): GraphEdge => {
    const observed = observedAt ?? `2026-10-0${(at % 5) + 1}T12:00:00.000Z`;
    const keys = row.properties.filter((key) => key !== row.stableIdProperty && key !== row.observedAt);
    return {
      ref: { sourceId, type: row.type, from: row.from, to: row.to, stableId: `${name.toLowerCase()}-${row.type.toLowerCase()}-${at}` },
      from: ref(row.from, from),
      to: ref(row.to, to),
      type: row.type,
      direction: 'from-to',
      semantics: 'stored',
      properties: [...(row.stableIdProperty === null ? [] : [{ key: row.stableIdProperty, value: `${name}-${at}`, dataClass: 'text' as const, masked: false }]), ...(row.observedAt === null ? [] : [{ key: row.observedAt, value: observed, dataClass: 'dateTime' as const, masked: false }]), ...properties(keys, kindsOf([{ type: row.type, keys, declared: row.filterKinds, personal: [] }]).get(row.type), [], at % ENTITIES_PER_TYPE, mask)],
      evidenceRefs: [],
      observedAt: observed,
      qualityFlags: [],
    };
  };
  const edges: GraphEdge[] = [];
  const around = (edge: string): string[] => [-1, 0, 1].map((step) => new Date(Date.parse(edge) + step).toISOString());
  if (first !== undefined) {
    const times = name === 'T2' ? around(WINDOW_EDGE) : [];
    // several between the same two types: drawn as one merged line when both are collapsed
    edges.push(stored(first, 1, 1, 1, times[0]), stored(first, 2, 1, 2, times[1]), stored(first, 3, 2, 3, times[2]));
    // T2's far edge: A1, A2 and A3 to B3, a millisecond before the end, on it and after it
    if (name === 'T2') edges.push(...around(WINDOW_END).map((time, at) => stored(first, at + 1, 3, at + 6, time)));
  }
  const aggregated = (row: Row, from: number, to: number): GraphEdge => ({ ref: { sourceId, aggregate: { type: row.type, from: ref(row.from, from), to: ref(row.to, to) } }, memberCount: { value: 3, quality: 'exact', scope: 'members' }, from: ref(row.from, from), to: ref(row.to, to), type: row.type, direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] });
  // inside T2's window, so only the first type's relationships meet its edges
  if (second !== undefined) edges.push(...(second.aggregate ? [aggregated(second, 1, 1), aggregated(second, 2, 2)] : [stored(second, 1, 1, 4, name === 'T2' ? INSIDE_WINDOW : undefined), stored(second, 2, 2, 5, name === 'T2' ? INSIDE_WINDOW : undefined)]));
  // T3: a relationship between two entities of one type, wholly inside that type's card when the canvas collapses it: stored where the pack maps one, else aggregate, else rule-derived
  if (name === 'T3') edges.push(...insideOneType(profile, sourceId, name, types, stored).slice(0, 1));
  // one relationship per reference: an aggregate T4 adds may be one the set holds already
  if (name === 'T4') edges.push(...sourceOnly(profile, sourceId, name, types).filter((added) => !edges.some((held) => JSON.stringify(held.ref) === JSON.stringify(added.ref))));
  // T5 leaves out the end of the last relationship: it is loaded, but cannot be drawn
  const lastEnd = name === 'T5' ? edges.at(-1)?.to : undefined;
  const loadedNodes = lastEnd === undefined ? nodes : nodes.filter((node) => !(node.ref.entityType === lastEnd.entityType && node.ref.stableId === lastEnd.stableId));
  // T5: A2 to B3 is held by the source and not loaded
  const unloadedEdges = name === 'T5' && first !== undefined ? [stored(first, 2, 3, 6)] : [];
  return { name, profile, servesOwnProfile: name === 'T6' || personalAmount, nodes, edges, loadedNodes, unloadedEdges };
}

function insideOneType(profile: SourceProfile, sourceId: string, name: FixtureName, types: readonly string[], stored: (row: Row, from: number, to: number, at: number) => GraphEdge): GraphEdge[] {
  const end = (type: string, index: number) => ({ sourceId, entityType: type, stableId: `${name.toLowerCase()}-${index}` });
  const own = (row: { readonly from: string; readonly to: string }): boolean => row.from === row.to && types.includes(row.from);
  const storedRow = profile.relationshipTypes.find((row) => own(row) && !row.aggregate && row.stableIdProperty !== null);
  const aggregateRow = profile.relationshipTypes.find((row) => own(row) && row.aggregate);
  const rule = profile.derivedRules.find(own);
  return [
    ...(storedRow === undefined ? [] : [stored(storedRow, 1, 2, 9)]),
    ...(aggregateRow === undefined ? [] : [{ ref: { sourceId, aggregate: { type: aggregateRow.type, from: end(aggregateRow.from, 1), to: end(aggregateRow.to, 2) } }, memberCount: { value: 2, quality: 'exact' as const, scope: 'members' }, from: end(aggregateRow.from, 1), to: end(aggregateRow.to, 2), type: aggregateRow.type, direction: 'from-to' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] }]),
    ...(rule === undefined ? [] : [{ ref: { sourceId, derived: { ruleId: rule.id, from: end(rule.from, 1), to: end(rule.to, 2) } }, from: end(rule.from, 1), to: end(rule.to, 2), type: rule.id, direction: 'from-to' as const, semantics: 'derived' as const, derivation: { ruleId: rule.id, ruleVersion: rule.ruleVersion, supportingEdgeRefs: [] }, properties: [], evidenceRefs: [], qualityFlags: [] }]),
  ];
}

/** An aggregate relationship between two loaded entities of a row the profile aggregates, and a rule-derived one of the profile's first rule, where they fit the loaded types. */
function sourceOnly(profile: SourceProfile, sourceId: string, name: FixtureName, types: readonly string[]): GraphEdge[] {
  const end = (type: string, index: number) => ({ sourceId, entityType: type, stableId: `${name.toLowerCase()}-${index}` });
  const aggregate = profile.relationshipTypes.find((row) => row.aggregate && types.includes(row.from) && types.includes(row.to));
  const rule = profile.derivedRules.find((entry) => types.includes(entry.from) && types.includes(entry.to));
  return [
    ...(aggregate === undefined ? [] : [{ ref: { sourceId, aggregate: { type: aggregate.type, from: end(aggregate.from, 1), to: end(aggregate.to, aggregate.from === aggregate.to ? 2 : 1) } }, memberCount: { value: 4, quality: 'exact' as const, scope: 'members' }, from: end(aggregate.from, 1), to: end(aggregate.to, aggregate.from === aggregate.to ? 2 : 1), type: aggregate.type, direction: 'from-to' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] }]),
    ...(rule === undefined ? [] : [{ ref: { sourceId, derived: { ruleId: rule.id, from: end(rule.from, 1), to: end(rule.to, rule.from === rule.to ? 3 : 1) } }, from: end(rule.from, 1), to: end(rule.to, rule.from === rule.to ? 3 : 1), type: rule.id, direction: 'from-to' as const, semantics: 'derived' as const, derivation: { ruleId: rule.id, ruleVersion: rule.ruleVersion, supportingEdgeRefs: [] }, properties: [], evidenceRefs: [], qualityFlags: [] }]),
  ];
}

/**
 * The profile with one property of two of the fixture's types given a different unit by each, labelled the same, so the loaded rows disagree on it: the first property two of
 * them list, or else the first plain property of the first type (not personal, not its stable ID or state, of no declared kind), listed by the second type too.
 */
function disagreeingUnits(profile: SourceProfile, types: readonly string[]): SourceProfile {
  const listed = new Map<string, string[]>();
  for (const entry of profile.entityTypes) if (types.includes(entry.type)) for (const key of entry.properties) listed.set(key, [...(listed.get(key) ?? []), entry.type]);
  const shared = [...listed].find(([, holders]) => holders.length >= 2);
  const [a, b] = types;
  const first = profile.entityTypes.find((entry) => entry.type === a);
  const plain = first?.properties.find((key) => !first.pii.includes(key) && key !== first.stableIdProperty && key !== first.stateProperty && first.filterKinds?.[key] === undefined);
  const chosen: readonly [string, string, string] | undefined = shared === undefined ? (plain === undefined || a === undefined || b === undefined ? undefined : [plain, a, b]) : [shared[0], shared[1][0] ?? '', shared[1][1] ?? ''];
  if (chosen === undefined) return profile;
  const [key, one, other] = chosen;
  return {
    ...profile,
    entityTypes: profile.entityTypes.map((entry) => (entry.type === one || entry.type === other ? { ...entry, properties: entry.properties.includes(key) ? entry.properties : [...entry.properties, key], propertyDisplay: { ...entry.propertyDisplay, [key]: { label: key, unit: entry.type === one ? 'u1' : 'u2' } }, filterKinds: { ...entry.filterKinds, [key]: 'number' } } : entry)),
  };
}

type EntityRef = Pick<ElementRef, 'entityType' | 'stableId'>;
const sameEntity = (one: EntityRef, other: EntityRef): boolean => one.entityType === other.entityType && one.stableId === other.stableId;

/**
 * What the source answers a degree preview of one entity with while a fixture holds: every mapped relationship of the fixture at that entity, the ones the draft does not
 * load included, so T5's A2 shows more neighbors than are loaded and the canvas draws a "not loaded" remainder. A degree count counts an aggregate by its members and a
 * relationship from the entity to itself at both of its ends, as the client counts what is loaded. Rule-derived relationships are not mapped ones and are not counted.
 */
export function previewOf(fixture: Fixture, ref: EntityRef): DegreePreview {
  const exact = (value: number) => ({ value, quality: 'exact' as const, scope: 'relationships' });
  const byType = new Map<string, { readonly direction: 'out' | 'in'; readonly neighbor: string; count: number }>();
  const byNeighbor = new Map<string, number>();
  let total = 0;
  for (const edge of [...fixture.edges, ...fixture.unloadedEdges]) {
    if (edge.semantics === 'derived') continue;
    const weight = 'aggregate' in edge.ref ? (edge.memberCount?.value ?? 1) : 1;
    for (const direction of ['out', 'in'] as const) {
      if (!sameEntity(direction === 'out' ? edge.from : edge.to, ref)) continue;
      const neighbor = direction === 'out' ? edge.to.entityType : edge.from.entityType;
      const key = `${edge.type} ${direction}`;
      const held = byType.get(key) ?? { direction, neighbor, count: 0 };
      held.count += weight;
      byType.set(key, held);
      byNeighbor.set(neighbor, (byNeighbor.get(neighbor) ?? 0) + weight);
      total += weight;
    }
  }
  return {
    ref: { sourceId: fixture.nodes[0]?.ref.sourceId ?? '', ...ref },
    total: exact(total),
    byType: [...byType].map(([key, entry]) => ({ relationshipType: key.split(' ')[0] ?? '', direction: entry.direction, count: exact(entry.count), neighborTypes: [entry.neighbor] })),
    byNeighborType: [...byNeighbor].map(([entityType, count]) => ({ entityType, count: exact(count) })),
    warnings: [],
    pageSize: 25,
    heavyOpThreshold: 500,
  };
}

/** The profile with the personal amount listed last by one type, personal, a number, labelled with its unit; the first personal property stays first. */
function withPersonalAmount(profile: SourceProfile, type: string | undefined): SourceProfile {
  const { key, label, unit } = PERSONAL_AMOUNT;
  return {
    ...profile,
    entityTypes: profile.entityTypes.map((entry) => (entry.type === type ? { ...entry, properties: [...entry.properties, key], pii: [...entry.pii, key], filterKinds: { ...entry.filterKinds, [key]: 'number' }, propertyDisplay: { ...entry.propertyDisplay, [key]: { label, unit } } } : entry)),
  };
}

/**
 * A rule-derived relationship as a run from one of its ends gives it: a run starts at the entity it was asked about, so a relationship that ends there is turned, its
 * supports listed in path order from that entity. Undefined when neither end is that entity.
 */
function derivedFrom(edge: GraphEdge, at: EntityRef): GraphEdge | undefined {
  if (!('derived' in edge.ref) || edge.derivation === undefined) return undefined;
  if (sameEntity(edge.from, at)) return edge;
  if (!sameEntity(edge.to, at)) return undefined;
  const { derived } = edge.ref;
  return { ...edge, ref: { ...edge.ref, derived: { ...derived, from: derived.to, to: derived.from } }, from: edge.to, to: edge.from, derivation: { ...edge.derivation, supportingEdgeRefs: [...edge.derivation.supportingEdgeRefs].reverse() } };
}

/** Every relationship of the fixture a read again can be asked for: each rule-derived one under the reference a run from either of its ends gives it. */
export function readableEdgesOf(fixture: Fixture): readonly GraphEdge[] {
  const turned = fixture.edges.flatMap((edge) => {
    const other = edge.from.entityType === edge.to.entityType ? derivedFrom(edge, edge.to) : undefined;
    return other === undefined || other === edge ? [] : [other];
  });
  return [...fixture.edges, ...turned];
}

/**
 * What the source answers a rule-derived neighbor run of one entity with while a fixture holds: one result for each rule that starts at the entity's type, as a run that read
 * every other end does, with the supports each relationship names and the entities at their ends. Undefined when some rule applies, none reached anything and the entity
 * does not exist, where the API reads the entity and finds it missing; with no rule for the type the API answers without reading it.
 */
export function derivedNeighborsOf(fixture: Fixture, ref: ElementRef): DerivedNeighborsResponse | undefined {
  const held = [...fixture.edges, ...fixture.unloadedEdges];
  const results = fixture.profile.derivedRules
    .filter((rule) => rule.from === ref.entityType)
    .map((rule) => {
      const derived = fixture.edges.flatMap((edge) => {
        const found = edge.derivation?.ruleId === rule.id ? derivedFrom(edge, ref) : undefined;
        return found === undefined ? [] : [found];
      });
      const named = new Set(derived.flatMap((edge) => edge.derivation?.supportingEdgeRefs ?? []).map((supporting) => JSON.stringify(supporting)));
      const edges = [...held.filter((edge) => edge.semantics !== 'derived' && named.has(JSON.stringify(edge.ref))), ...derived];
      const nodes = fixture.nodes.filter((node) => edges.some((edge) => sameEntity(edge.from, node.ref) || sameEntity(edge.to, node.ref)));
      return { ruleId: rule.id, ruleVersion: rule.ruleVersion, count: { value: derived.length, quality: 'exact' as const, scope: 'derived:neighbors' }, nodes, edges, warnings: [] };
    });
  if (results.length > 0 && results.every((result) => result.nodes.length === 0) && !fixture.nodes.some((node) => sameEntity(node.ref, ref))) return undefined;
  return { ref, results };
}

/**
 * What the source answers a coverage call with while a fixture holds, summed as the service sums it. The service reads the totals from its degree cache, which only a preview
 * fills, so an entity counts only once a preview of it was served.
 */
export function coverageOf(fixture: Fixture, entities: readonly CoverageEntity[], previewed: (ref: EntityRef) => boolean): CoverageResponse {
  const unknown: Count = { quality: 'unknown', scope: COVERAGE_SCOPE };
  const parts = entities.map((entity) => ({ entity, total: previewed(entity.ref) ? previewOf(fixture, entity.ref).total.value : undefined }));
  const uncounted = parts.filter((part) => part.total === undefined).length;
  const remainders = parts.flatMap(({ entity, total }) => (total === undefined || entity.loadedQuality === 'unknown' ? [] : [{ value: Math.max(0, total - entity.loadedRelationships), clamped: entity.loadedRelationships > total, exact: entity.loadedQuality === 'exact' }]));
  const floor = Math.max(0, ...remainders.filter((remainder) => !remainder.clamped && remainder.exact).map((remainder) => remainder.value));
  if (remainders.length < parts.length) return { notRetrieved: floor > 0 ? { value: floor, quality: 'lowerBound', scope: COVERAGE_SCOPE } : unknown, uncounted };
  const sum = remainders.reduce((total, remainder) => total + remainder.value, 0);
  const weakened = remainders.filter((remainder) => remainder.value > 0).length > 1 || remainders.some((remainder) => remainder.clamped || !remainder.exact);
  return { notRetrieved: { value: sum, quality: weakened ? 'estimated' : 'exact', scope: COVERAGE_SCOPE }, uncounted };
}
