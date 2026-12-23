import { canonicalText } from '../questions/canonical.js';
import { decimalKey, temporalKey, type HostCount, type HostRead, type HostTypology, type RankedProperty, type ReadPart } from '@neburyx-kit/grounded-answers';
import { RELATIONSHIP_COUNT_LABEL, SENSITIVE_TITLE_KEY } from '@neburyx/contracts';
import type { ShownEnds } from '../summary/core.js';
import { edgeEnds, edgeTitle, endsTitleCut, refId, shownEdgeTitle } from '../summary/title.js';
import type { Count, ElementRef, GraphEdge, GraphNode, GraphProperty, SummaryReading } from '@neburyx/contracts';

/**
 * Bytes of UTF-8 text to a token, measured on the views and samples of `tools/summary-suite` (1.81 for 300 bare elements, the smallest of the samples up to 300 elements). The smallest ratio counts the most tokens, so
 * up to about 300 elements the estimate errs toward refusing a view; a much larger element cap under-counts slightly.
 */
export const BYTES_PER_TOKEN_ESTIMATE = 1.8;

export function estimateTokens(...parts: readonly string[]): number {
  const bytes = parts.reduce((sum, part) => sum + Buffer.byteLength(part, 'utf8'), 0);
  return Math.ceil(bytes / BYTES_PER_TOKEN_ESTIMATE);
}

interface KeyTitle {
  readonly title?: string;
}
type ElementKey = ({ readonly kind: 'entity'; readonly ref: ElementRef } & KeyTitle) | ({ readonly kind: 'relationship'; readonly ref: GraphEdge['ref'] } & KeyTitle);

/** The remainder a source read states, as the library takes it: the coverage of the read's record and the phrase its line writes for a figure that is not exact. The references the read listed are those of its elements. */
export interface TypedRemainder {
  readonly coverage: Extract<HostRead['record'], { readonly kind: 'read' }>['coverage'];
  readonly phrases?: NonNullable<HostRead['phrases']>;
}

/** What the gate cut in the title of one element, recorded from the structured read where the element was listed: the raw title the model reads, the form a citation shows (an ellipsis after each cut start), the limit the gate cut to and, for a relationship, its two ends with which of them were cut. A citation takes its flag and its ends from this and from nothing else. */
export interface CutFacts {
  readonly title: string;
  readonly shownTitle: string;
  readonly titleCut: { readonly limit: number };
  readonly shownEnds?: ShownEnds;
}

export interface AssembledText {
  readonly text: string;
  readonly keys: ReadonlyMap<string, ElementKey>;
  /** The line of each element, by key. */
  readonly lines: ReadonlyMap<string, string>;
  /** The member count each relationship line states, as the library takes it: the key of the line, the count's label and, when the count is not exact, the phrase the line wrote for it. */
  readonly counts?: readonly HostCount[];
  /** The keys of the lines the reads of a turn wrote (`s1`, …): those with no remainder stated are the application's own reads. */
  readonly readLineKeys?: readonly string[];
  /** The remainder each source read states, by the key of the read's own line (`s1`, …): the reads that state none have no entry. */
  readonly statedRemainders?: ReadonlyMap<string, TypedRemainder>;
  /** The parts of what an analysis examined, each with how far, by the key of each line it wrote: a sentence of absence that cites one must name a part examined in full. */
  readonly readParts?: ReadonlyMap<string, readonly ReadPart[]>;
  /** The typology lines of the reads, as the library takes them: each with its key and its whole line. */
  readonly typology?: readonly HostTypology[];
  /** Whether any line carries the value of a property of an element, masked or not, as opposed to its name, type and structure. */
  readonly carriesPropertyValues: boolean;
  /** The keys of the properties each element's line holds a value for, by the element's key: what the comparison check reads, so that it parses no line. */
  readonly propertyKeys?: ReadonlyMap<string, readonly string[]>;
  /** The keys of the elements each read listed, by the key of the read's own line (`s1`, …): a line of a read that listed an element states how many that read returned and did not show. */
  readonly readElements?: ReadonlyMap<string, readonly string[]>;
  /** The ends of each relationship a read listed, as pairs of an entity type and a stable id, by the relationship's key. */
  readonly relationshipEnds?: ReadonlyMap<string, readonly (readonly [string, string])[]>;
  /** The properties each element's ranking may rest on, by the element's key. */
  readonly rankedValues?: ReadonlyMap<string, readonly RankedProperty[]>;
  /** The key and the text of every value sent for each element, cited or not, as structured pairs (the title under `SENSITIVE_TITLE_KEY`): what a classifier of a stored answer reads, so that it parses no line. */
  readonly sentValues?: ReadonlyMap<string, readonly SentValue[]>;
  /** The sent values that are scores of an analysis and no value of the source, each as the element's key and the measure with a null character between. */
  readonly scored?: ReadonlySet<string>;
  /** What the lines write of the source beside the sent values: the names of `namesOfElement`, and the types a count of a read is by. */
  readonly dataNames?: ReadonlySet<string>;
  /** The cut facts of the elements whose title the gate cut, by key; none for an element that was whole. */
  readonly cutFacts?: ReadonlyMap<string, CutFacts>;
  /** The keys of the elements whose first sent value is their display title, held under `SENSITIVE_TITLE_KEY`: a property of that name is a property and is no title. */
  readonly titledKeys?: ReadonlySet<string>;
}

/** One value sent to the model: the key of its property, its text as the line holds it, and whether the gate had masked it (a masked text is the mask, not the value). */
export interface SentValue {
  readonly key: string;
  readonly text: string;
  readonly masked: boolean;
  /** Set when the gate cut the text to its byte limit: the text is the start of the value, never the whole of it. */
  readonly truncated?: { readonly limit: number };
}

/** What a line writes after a text the gate cut to its byte limit, and for a value it left out. The model is told in its instructions that the first means the text is only the start, and the second that no value is shown. */
const LIMIT_FORMAT = new Intl.NumberFormat('en-US');
const limitText = (limit: number): string => LIMIT_FORMAT.format(limit);
export const cutMark = (limit: number): string => `(cut at ${limitText(limit)} bytes)`;
export const leftOutMark = (limit: number): string => `(left out: longer than ${limitText(limit)} bytes)`;

/** The word a sentence uses to say that a value it states is cut. */
export const SAYS_CUT = /\b(?:cut|truncated)\b/iu;

/** The cut texts each element sent, by key: the texts a sentence that cites the element must not state as whole. */
export function cutsOf(sentValues: ReadonlyMap<string, readonly SentValue[]> | undefined, cutFacts?: ReadonlyMap<string, CutFacts>): ReadonlyMap<string, readonly string[]> | undefined {
  if (sentValues === undefined) return undefined;
  const cuts = new Map<string, readonly string[]>();
  for (const [key, values] of sentValues) {
    const texts = values.flatMap((value) => (value.truncated === undefined || value.masked || value.text === '' ? [] : [value.text]));
    if (texts.length > 0) cuts.set(key, texts);
  }
  // the raw start of each cut end of a relationship, from the facts recorded with the read: never from a projected property
  for (const [key, facts] of cutFacts ?? []) {
    const ends = facts.shownEnds === undefined ? [] : [facts.shownEnds.from, facts.shownEnds.to].flatMap((end) => (end.cut && end.text !== '' ? [end.text] : []));
    if (ends.length > 0) cuts.set(key, [...(cuts.get(key) ?? []), ...ends]);
  }
  return cuts.size === 0 ? undefined : cuts;
}

/** The text a value is written with, as a person would read it: a string as it is, any other value as JSON. */
const valueText = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? '');

/** The values sent for an element: each property that has one, and the title. */
export function sentValuesOf(properties: readonly GraphProperty[], title?: string, titleCut?: { readonly limit: number }): SentValue[] {
  return [
    ...(title === undefined ? [] : [{ key: SENSITIVE_TITLE_KEY, text: title, masked: false, ...(titleCut === undefined ? {} : { truncated: titleCut }) }]),
    ...properties.flatMap((property) => (property.value === undefined ? [] : [{ key: property.key, text: valueText(property.value), masked: property.masked, ...(property.truncated === undefined ? {} : { truncated: property.truncated }) }])),
  ];
}

/** A title as a line writes it: quoted, and followed by the mark when the gate cut it. */
export const titleText = (title: string, cut: { readonly limit: number } | undefined): string => (cut === undefined ? JSON.stringify(title) : `${JSON.stringify(title)} ${cutMark(cut.limit)}`);

/**
 * What a ranking may rest on, by the data class the gate returned with each property and never by a name: a number as exact decimal text, a date, a local time or an instant as the key of the contract's moment, each only when it is shown, not masked and valid in its class.
 * Every property is held by its key and class, so that all of them take part in naming a property; the value only when it can be ranked. A masked property, one that is not shown and one of a class that has no order are held with no value, and no value of them is held.
 */
export function rankedOf(properties: readonly GraphProperty[]): RankedProperty[] {
  return properties.map((property): RankedProperty => {
    const orderable = !property.masked && property.truncated === undefined && property.value !== undefined && ORDERED.has(property.dataClass);
    const value = !orderable ? undefined : property.dataClass === 'number' ? decimalKey(property.value) : typeof property.value === 'string' ? temporalKey(property.dataClass, property.value) : undefined;
    return { key: property.key, dataClass: property.dataClass, ...(value === undefined ? {} : { value }) };
  });
}

const ORDERED: ReadonlySet<string> = new Set(['number', 'date', 'dateTime', 'localDateTime']);

/** The keys of the properties that hold a value, a masked form included. */
export const valueKeysOf = (properties: readonly GraphProperty[]): string[] => properties.filter((property) => property.value !== undefined).map((property) => property.key);

/** What a line writes of an element beside its values: its type, a relationship's ends, the name of every property, with or without a value, and the rule that derived it. */
export const namesOfElement = (element: GraphNode | GraphEdge): readonly string[] => [
  ...('display' in element ? [element.display.type] : [element.type, element.from.entityType, element.from.stableId, element.to.entityType, element.to.stableId]),
  ...element.properties.map((property) => property.key),
  ...('derivation' in element && element.derivation !== undefined ? [element.derivation.ruleId] : []),
];

/** A count as a ready phrase with its quality, so the model copies a label and computes none. */
export function countPhrase(count: Count): string {
  if (count.quality === 'unknown' || count.value === undefined) return 'not known';
  switch (count.quality) {
    case 'exact':
      return `${count.value} (exact)`;
    case 'estimated':
      return `~${count.value} (estimated)`;
    case 'lowerBound':
      return `≥ ${count.value} (lower bound)`;
  }
}

/** A count as the library's label: the same quality, value and scope. A count with no value is an unknown one, as `countPhrase` reads it. */
export function countLabelOf(count: Count): HostCount['label'] {
  if (count.quality === 'unknown' || count.value === undefined) return { quality: 'unknown', scope: count.scope };
  return { quality: count.quality, value: count.value, scope: count.scope };
}

export function propertiesOf(properties: readonly GraphProperty[], marksMasked = false): { readonly text: string; readonly carriesValue: boolean } {
  let carriesValue = false;
  const parts = properties.map((property) => {
    if (property.value === undefined) return `${property.key}: ${property.truncated !== undefined ? leftOutMark(property.truncated.limit) : marksMasked && property.masked ? '(masked)' : '(not shown)'}`;
    carriesValue = true;
    return `${property.key}: ${JSON.stringify(property.value)}${property.masked ? ' (masked)' : ''}${property.truncated === undefined ? '' : ` ${cutMark(property.truncated.limit)}`}`;
  });
  return { text: parts.join('; '), carriesValue };
}

const times = (edge: GraphEdge): string[] => {
  const parts: string[] = [];
  if (edge.observedAt !== undefined) parts.push(`observed at ${JSON.stringify(edge.observedAt)}`);
  if (edge.observedFirst !== undefined || edge.observedLast !== undefined) parts.push(`observed ${JSON.stringify(edge.observedFirst ?? '?')} to ${JSON.stringify(edge.observedLast ?? '?')}`);
  if (edge.validFrom !== undefined || edge.validTo !== undefined) parts.push(`valid ${JSON.stringify(edge.validFrom ?? '?')} to ${JSON.stringify(edge.validTo ?? '?')}`);
  return parts;
};

/** What follows a relationship's type and ends in its line, in the order the view writes it: how the source holds it, its times, the rule that derived it, its member count as a ready phrase, and its projected properties. */
export interface EdgeDetail {
  readonly parts: readonly string[];
  readonly carriesValue: boolean;
  /** The member count as typed evidence, without the key of its line: its label and, when it is not exact, the phrase of the line. */
  readonly count?: Omit<HostCount, 'key'>;
}

export function edgeDetailOf(edge: GraphEdge, marksMasked = false): EdgeDetail {
  const properties = propertiesOf(edge.properties, marksMasked);
  const parts: string[] = [edge.semantics, ...times(edge)];
  if (edge.derivation !== undefined) parts.push(`derived by rule ${JSON.stringify(edge.derivation.ruleId)} version ${edge.derivation.ruleVersion}`);
  if (edge.memberCount !== undefined) {
    const phrase = countPhrase(edge.memberCount);
    parts.push(`${RELATIONSHIP_COUNT_LABEL}: ${phrase}`);
  }
  if (properties.text !== '') parts.push(properties.text);
  const count = edge.memberCount === undefined ? undefined : { label: countLabelOf(edge.memberCount), ...(edge.memberCount.value !== undefined && (edge.memberCount.quality === 'estimated' || edge.memberCount.quality === 'lowerBound') ? { phrase: countPhrase(edge.memberCount) } : {}) };
  return { parts, carriesValue: properties.carriesValue, ...(count === undefined ? {} : { count }) };
}

/**
 * The one text a summary call is given, built from what the gate returned: entities keyed `n1`…, relationships keyed `e1`…, in the order of their references so the same input gives the same text.
 * Strings are quoted, so what an element says stays a value on its own line. An end of a relationship that was not read has no key and cannot be cited.
 */
export function assembleText(reading: SummaryReading): AssembledText {
  const keys = new Map<string, ElementKey>();
  const lines = new Map<string, string>();
  let carriesPropertyValues = false;
  const propertyKeys = new Map<string, readonly string[]>();
  const rankedValues = new Map<string, readonly RankedProperty[]>();
  const relationshipEnds = new Map<string, readonly (readonly [string, string])[]>();
  const sentValues = new Map<string, readonly SentValue[]>();
  const titledKeys = new Set<string>();
  const dataNames = new Set([...reading.nodes, ...reading.edges].flatMap(namesOfElement));
  const cutFacts = new Map<string, CutFacts>();
  const counts: HostCount[] = [];
  const nodes = [...reading.nodes].sort((a, b) => canonicalText(a.ref).localeCompare(canonicalText(b.ref)));
  const edges = [...reading.edges].sort((a, b) => canonicalText(a.ref).localeCompare(canonicalText(b.ref)));
  const byRef = new Map(nodes.map((node) => [refId(node.ref), node]));
  const nodeKeys = new Map<string, string>();
  const out: string[] = ['Entities:'];
  nodes.forEach((node: GraphNode, index) => {
    const key = `n${index + 1}`;
    keys.set(key, { kind: 'entity', ref: node.ref });
    nodeKeys.set(canonicalText(node.ref), key);
    const properties = propertiesOf(node.properties);
    carriesPropertyValues ||= properties.carriesValue;
    propertyKeys.set(key, valueKeysOf(node.properties));
    rankedValues.set(key, rankedOf(node.properties));
    sentValues.set(key, sentValuesOf(node.properties, node.display.title, node.display.truncated));
    titledKeys.add(key);
    if (node.display.truncated !== undefined) cutFacts.set(key, { title: node.display.title, shownTitle: `${node.display.title}…`, titleCut: node.display.truncated });
    const line = `${key} | ${JSON.stringify(node.display.type)} | title: ${titleText(node.display.title, node.display.truncated)} | id: ${JSON.stringify(node.ref.stableId)}${properties.text === '' ? '' : ` | ${properties.text}`}`;
    lines.set(key, line);
    out.push(line);
  });
  if (nodes.length === 0) out.push('(none)');
  out.push('Relationships:');
  const endOf = (ref: ElementRef): string => nodeKeys.get(canonicalText(ref)) ?? `an end that was not read (${JSON.stringify(ref.entityType)} ${JSON.stringify(ref.stableId)})`;
  edges.forEach((edge, index) => {
    const key = `e${index + 1}`;
    keys.set(key, { kind: 'relationship', ref: edge.ref });
    relationshipEnds.set(key, [[edge.from.entityType, edge.from.stableId], [edge.to.entityType, edge.to.stableId]]);
    const detail = edgeDetailOf(edge);
    carriesPropertyValues ||= detail.carriesValue;
    propertyKeys.set(key, valueKeysOf(edge.properties));
    rankedValues.set(key, rankedOf(edge.properties));
    sentValues.set(key, sentValuesOf(edge.properties));
    // a relationship whose end the gate cut: its cut ends are recorded from this reading, so a citation of the edge alone keeps them
    const titleCut = endsTitleCut(edge.from, edge.to, byRef);
    if (titleCut !== undefined) cutFacts.set(key, { title: edgeTitle(edge, byRef), shownTitle: shownEdgeTitle(edge, byRef), titleCut, shownEnds: edgeEnds(edge, byRef) });
    if (detail.count !== undefined) counts.push({ key, ...detail.count });
    const line = [key, JSON.stringify(edge.type), `${endOf(edge.from)} -> ${endOf(edge.to)}`, ...detail.parts].join(' | ');
    lines.set(key, line);
    out.push(line);
  });
  if (edges.length === 0) out.push('(none)');
  if (reading.unresolved > 0) out.push(`${reading.unresolved} references could not be read.`);
  return { text: out.join('\n'), keys, lines, counts, carriesPropertyValues, propertyKeys, relationshipEnds, rankedValues, sentValues, titledKeys, dataNames, ...(cutFacts.size === 0 ? {} : { cutFacts }) };
}
