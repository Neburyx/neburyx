import { edgeSchema, nodeSchema, parseToolResult, type PropertyValue, type ToolResult } from '@neburyx-kit/contracts';
import type { Count, EdgeRef, ElementRef, GraphEdge, GraphNode, GraphProperty } from '@neburyx/contracts';
import { listOf, type Listed, type ListedElements } from '../summary/core.js';
import type { TypedRemainder } from '../case-summary/assemble.js';
import type { HostCount, ReadPart } from '@neburyx-kit/grounded-answers';
import { analysisInputSizeOf, analysisKeyScopesOf, analysisStopListedOf } from '@neburyx/ee-assistant-agent';
import { figure, phraseOf, QUALITY_WORDS } from './coverage.js';

type Ok = Extract<ToolResult, { status: 'ok' | 'partial' }>;
type Quality = Count['quality'];

/** What a starter tool gave, in the product's terms: the elements a read listed, or the findings of an analysis over the turn's input. */
export type StarterRead = ElementsRead | AnalysisRead;

/** What `get_elements` gave, in the product's terms. */
export interface ElementsRead {
  readonly kind: 'elements';
  readonly listed: ListedElements;
  readonly notRead: readonly { readonly code: string; readonly count?: { readonly quality: Quality; readonly value?: number; readonly scope?: string } }[];
  readonly partial: boolean;
  /** What the result says of the source it saw: the relationships loaded and the ones its loaded entities have beyond, each with its own quality and scope, never added to another count. */
  readonly coverage?: { readonly retrieved: CoverageCount; readonly notRetrieved: CoverageCount; readonly uncounted: number };
  /** Relationships read through an intermediary: they name no relationship of the source, so no line lists them. */
  readonly unlisted: number;
}

/** One finding of an analysis: the words of its line and the elements it names, which the line cites by their keys. */
interface AnalysisFinding {
  readonly words: string;
  readonly nodes: readonly ElementRef[];
  readonly edges: readonly EdgeRef[];
  /** Links of the finding through an intermediary: they name no relationship of the source, so no key stands for them. */
  readonly through: number;
  /** The figures the line writes, each exact as the result gives it. */
  readonly figures: readonly number[];
  /** The counts of the finding the line writes, each with the quality and scope the result gives it. */
  readonly labelled?: readonly { readonly name: string; readonly count: CoverageCount }[];
  /** A ranked node's score under its measure, as the line writes it. */
  readonly ranked?: { readonly measure: string; readonly score: string };
}

/** What an analysis tool gave over the turn's input: its findings and the counts of its result, each with the quality and scope the result gives it. An analysis lists no element of its own: the elements it names are those of the turn's reads. */
export interface AnalysisRead {
  readonly kind: 'analysis';
  readonly tool: string;
  readonly listed: ListedElements;
  readonly partial: boolean;
  readonly findings: readonly AnalysisFinding[];
  readonly counts: readonly { readonly name: string; readonly count: CoverageCount }[];
  /** The nodes and links the analysis used, when the step said them. */
  readonly input?: { readonly nodes: number; readonly edges: number };
  /** What the finding line says beside its counts: a part of the result that is not covered or found none, and the keys an identifier value was compared within. */
  readonly parts: readonly string[];
  /** The parts of the result, each with how far the analysis examined it: a sentence of absence that cites the analysis must name a part examined in full. */
  readonly examined: readonly ReadPart[];
  readonly notRead: ElementsRead['notRead'];
  readonly unlisted: number;
}

type Value = PropertyValue;
type MaskedBy = NonNullable<GraphProperty['maskedBy']>;

/** A count of the result's coverage: its quality and scope always, its value only when it has one. */
interface CoverageCount {
  readonly quality: Quality;
  readonly value?: number;
  readonly scope: string;
}

const coverageCountOf = (count: { readonly quality: Quality; readonly scope: string; readonly value?: number }): CoverageCount => (count.quality === 'unknown' || count.value === undefined ? { quality: 'unknown', scope: count.scope } : { quality: count.quality, value: count.value, scope: count.scope });

const propertyOf = (value: Value, maskedBy: MaskedBy): GraphProperty => {
  if (value.state === 'masked') return { key: value.key, dataClass: 'unknown', masked: true, maskedBy };
  const cut = 'truncated' in value && value.truncated !== undefined ? { truncated: value.truncated } : {};
  if (value.state === 'unavailable') return { key: value.key, dataClass: 'unknown', masked: false, ...cut };
  return { key: value.key, dataClass: value.dataClass, masked: false, value: value.text, ...cut };
};

const valuesOf = (values: readonly Value[], maskedBy: MaskedBy): readonly GraphProperty[] => values.map((value) => propertyOf(value, maskedBy));

const objectOf = (item: unknown): Record<string, unknown> => item as Record<string, unknown>;

/** The product's reference for the library's reference of a relationship, which carries a `form` the product has not. */
function edgeRefOf(ref: Record<string, unknown>): EdgeRef | undefined {
  switch (ref.form) {
    case 'stored': {
      const { form: _form, ...stored } = ref;
      return stored as EdgeRef;
    }
    case 'aggregate':
      return { sourceId: ref.sourceId, aggregate: { type: ref.type, from: ref.from, to: ref.to } } as EdgeRef;
    case 'derived':
      return { sourceId: ref.sourceId, derived: { ruleId: ref.ruleId, from: ref.from, to: ref.to } } as EdgeRef;
    default:
      return undefined;
  }
}

const memberCountOf = (value: unknown): Count => {
  const count = value as { quality: Quality; value?: number; scope?: string; observedAt?: string };
  return { quality: count.quality, ...(count.value === undefined ? {} : { value: count.value }), scope: 'members', ...(count.observedAt === undefined ? {} : { observedAt: count.observedAt }) } as Count;
};

function edgeOf(item: unknown, ref: EdgeRef, values: readonly Value[], maskedBy: MaskedBy): GraphEdge {
  const edge = objectOf(item);
  const elementRef = objectOf(edge.ref);
  const base = { ref, from: edge.from as ElementRef, to: edge.to as ElementRef, direction: 'from-to' as const, properties: [...valuesOf(values, maskedBy)], evidenceRefs: [], qualityFlags: [] };
  const times = { ...(typeof edge.observedAt === 'string' ? { observedAt: edge.observedAt } : {}), ...(typeof edge.validFrom === 'string' ? { validFrom: edge.validFrom } : {}), ...(typeof edge.validTo === 'string' ? { validTo: edge.validTo } : {}) };
  if ('aggregate' in ref) return { ...base, ...times, type: ref.aggregate.type, semantics: 'stored', memberCount: memberCountOf(edge.memberCount), ...(typeof edge.observedFirst === 'string' ? { observedFirst: edge.observedFirst } : {}), ...(typeof edge.observedLast === 'string' ? { observedLast: edge.observedLast } : {}) };
  if ('derived' in ref) return { ...base, ...times, type: ref.derived.ruleId, semantics: 'derived', derivation: { ruleId: ref.derived.ruleId, ruleVersion: Number(elementRef.ruleVersion ?? 0), supportingEdgeRefs: [] } };
  return { ...base, ...times, type: ref.type, semantics: 'stored' };
}

/** What a partial result left out, each with its own count where the result gives one. */
const notReadOf = (result: Ok): ElementsRead['notRead'] => (result.status === 'partial' ? result.omitted.map((entry) => ({ code: entry.code, ...(entry.count === undefined ? {} : { count: entry.count.quality === 'unknown' || !('value' in entry.count) ? { quality: 'unknown' as const, scope: entry.count.scope } : { quality: entry.count.quality as Quality, value: entry.count.value as number, scope: entry.count.scope } }) })) : []);

/** The elements of a result as the product lists them; the result says only that a value is masked, so the caller says who masked it. A result that is not one of `get_elements` is nothing. */
export function starterReadOf(text: string, maskedBy: MaskedBy = 'request'): ElementsRead | undefined {
  let parsed: ReturnType<typeof parseToolResult>;
  try {
    parsed = parseToolResult(JSON.parse(text));
  } catch {
    return undefined;
  }
  if (!parsed.ok || (parsed.value.status !== 'ok' && parsed.value.status !== 'partial')) return undefined;
  const result: Ok = parsed.value;
  const output = result.output as { nodes?: unknown[]; edges?: unknown[] };
  if (!Array.isArray(output.nodes) || !Array.isArray(output.edges)) return undefined;
  const items: Listed[] = [];
  for (const entry of output.nodes) {
    // a node or relationship that does not hold the library's shape is no result: the model is given a sentence, never a part of it
    const checked = nodeSchema.safeParse(entry);
    if (!checked.success) return undefined;
    const { ref } = checked.data;
    // what the read says of the person's rights is nothing: the evidence claims no right to export
    const node: GraphNode = { ref, display: { title: ref.stableId, type: ref.entityType }, properties: [...valuesOf(checked.data.values, maskedBy)], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: false } };
    items.push({ element: ref, type: ref.entityType, title: ref.stableId, node });
  }
  let unlisted = 0;
  for (const entry of output.edges) {
    const checkedEdge = edgeSchema.safeParse(entry);
    if (!checkedEdge.success) return undefined;
    const ref = edgeRefOf(objectOf(objectOf(entry).ref));
    if (ref === undefined) {
      unlisted += 1;
      continue;
    }
    const edge = edgeOf(entry, ref, 'values' in checkedEdge.data ? (checkedEdge.data.values as readonly Value[]) : [], maskedBy);
    items.push({ element: ref, type: edge.type, title: `${edge.type}: ${edge.from.stableId} to ${edge.to.stableId}`, edge });
  }
  return { kind: 'elements', listed: listOf(items), notRead: notReadOf(result), partial: result.status === 'partial', unlisted, ...(result.coverage === undefined ? {} : { coverage: { retrieved: coverageCountOf(result.coverage.retrieved), notRetrieved: coverageCountOf(result.coverage.notRetrieved), uncounted: result.coverage.uncounted } }) };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const elementRefOf = (value: unknown): ElementRef | undefined => (isRecord(value) && typeof value.sourceId === 'string' && typeof value.entityType === 'string' && typeof value.stableId === 'string' ? { sourceId: value.sourceId, entityType: value.entityType, stableId: value.stableId } : undefined);
const isQuality = (value: unknown): value is Quality => typeof value === 'string' && Object.hasOwn(QUALITY_WORDS, value);
const countOfResult = (value: unknown): CoverageCount | undefined => (isRecord(value) && isQuality(value.quality) && typeof value.scope === 'string' ? coverageCountOf({ quality: value.quality, scope: value.scope, ...(typeof value.value === 'number' ? { value: value.value } : {}) }) : undefined);
/** A score as the line writes it and the check holds it: four significant figures. */
const scoreText = (score: number): string => String(Number(score.toPrecision(4)));

function cyclesOf(output: Readonly<Record<string, unknown>>): AnalysisFinding[] {
  return (Array.isArray(output.cycles) ? output.cycles : []).filter(isRecord).map((cycle) => {
    const nodes = (Array.isArray(cycle.nodes) ? cycle.nodes : []).flatMap((node) => elementRefOf(node) ?? []);
    const refs = (Array.isArray(cycle.edges) ? cycle.edges : []).filter(isRecord).map((edge) => edgeRefOf(edge));
    // a cycle's length is the cycle's own, not a count over the input: the line writes it and no count of a scope is given for it
    const length = typeof cycle.length === 'number' ? cycle.length : nodes.length;
    return { words: `cycle of length ${figure(length)}`, nodes, edges: refs.flatMap((ref) => ref ?? []), through: refs.filter((ref) => ref === undefined).length, figures: [] };
  });
}

function rankingOf(output: Readonly<Record<string, unknown>>): AnalysisFinding[] {
  const measure = typeof output.measure === 'string' ? output.measure : 'measure';
  const ranked = (Array.isArray(output.ranking) ? output.ranking : []).filter(isRecord).flatMap((row): AnalysisFinding[] => {
    const node = elementRefOf(row.node);
    if (node === undefined || typeof row.rank !== 'number' || typeof row.score !== 'number') return [];
    const score = scoreText(row.score);
    return [{ words: `rank ${figure(row.rank)} by ${measure}, score ${score}${typeof row.group === 'string' ? `, in group ${row.group}` : ''}`, nodes: [node], edges: [], through: 0, figures: [row.rank], ranked: { measure, score } }];
  });
  const groups = (Array.isArray(output.groups) ? output.groups : []).filter(isRecord).flatMap((group): AnalysisFinding[] => {
    if (typeof group.id !== 'string' || typeof group.size !== 'number') return [];
    const members = (Array.isArray(group.members) ? group.members : []).flatMap((member) => elementRefOf(member) ?? []);
    return [{ words: `group ${group.id} of ${figure(group.size)} members${members.length < group.size ? `, ${figure(members.length)} listed` : ''}`, nodes: members, edges: [], through: 0, figures: members.length < group.size ? [group.size, members.length] : [group.size] }];
  });
  return [...ranked, ...groups];
}

/** The name of a count as a line writes it: `inLinks` gives `links in`. */
const COUNT_NAMES: Readonly<Record<string, string>> = { inLinks: 'links in', outLinks: 'links out' };
const countNameOf = (name: string): string => COUNT_NAMES[name] ?? name.replace(/([a-z])([A-Z])/gu, '$1 $2').toLowerCase();

/** The counts of one entry of a result, each with its own quality and scope; an entry that is not a count is left out. */
const labelledOf = (counts: unknown): { readonly name: string; readonly count: CoverageCount }[] =>
  (Array.isArray(counts) ? counts : []).filter(isRecord).flatMap((entry) => {
    const count = countOfResult(entry.count);
    return typeof entry.name === 'string' && count !== undefined ? [{ name: countNameOf(entry.name), count }] : [];
  });

/** The counts of a finding as its line writes them: the figure, and the quality when it is not exact. */
const labelledWords = (counts: readonly { readonly name: string; readonly count: CoverageCount }[]): string =>
  counts.map(({ name, count }) => (count.value === undefined ? `${name} ${QUALITY_WORDS.unknown}` : `${name} ${phraseOf(count.quality, count.value)}${count.quality === 'exact' ? '' : ` (${QUALITY_WORDS[count.quality]})`}`)).join(', ');

/** An amount as the projection converted it: its value and unit, written as the result gives them; anything else is no amount. */
const amountOf = (value: unknown): string | undefined => (isRecord(value) && typeof value.value === 'string' && typeof value.unit === 'string' ? `${value.value} ${value.unit}` : undefined);

function flowOf(output: Readonly<Record<string, unknown>>): AnalysisFinding[] {
  const fan = (field: string, words: string): AnalysisFinding[] =>
    (Array.isArray(output[field]) ? output[field] : []).filter(isRecord).flatMap((entry) => {
      const node = elementRefOf(entry.node);
      if (node === undefined) return [];
      const labelled = labelledOf(entry.counts);
      return [{ words: `${words}${entry.status === 'undetermined' ? ' undetermined' : ''}${labelled.length === 0 ? '' : `: ${labelledWords(labelled)}`}`, nodes: [node], edges: [], through: 0, figures: [], labelled }];
    });
  const moves = (Array.isArray(output.rapidMovement) ? output.rapidMovement : []).filter(isRecord).flatMap((entry): AnalysisFinding[] => {
    const node = elementRefOf(entry.node);
    const moved = amountOf(entry.moved);
    if (node === undefined || moved === undefined) return [];
    const labelled = labelledOf(entry.counts);
    return [{ words: `rapid movement of ${moved}${labelled.length === 0 ? '' : `: ${labelledWords(labelled)}`}`, nodes: [node], edges: [], through: 0, figures: [], labelled }];
  });
  return [...fan('fanIn', 'fan-in'), ...fan('fanOut', 'fan-out'), ...moves];
}

function sharedOf(output: Readonly<Record<string, unknown>>): AnalysisFinding[] {
  // a group's shared value is a value of the source: the line names the group's elements and its counts, and the value stays on the identifiers' own lines
  return (Array.isArray(output.groups) ? output.groups : []).filter(isRecord).flatMap((group): AnalysisFinding[] => {
    const actors = (Array.isArray(group.actors) ? group.actors : []).flatMap((ref) => elementRefOf(ref) ?? []);
    const identifiers = (Array.isArray(group.identifiers) ? group.identifiers : []).flatMap((ref) => elementRefOf(ref) ?? []);
    if (actors.length === 0) return [];
    const labelled = labelledOf(group.counts);
    return [{ words: `${group.basis === 'value' ? 'actors sharing an identifier value' : 'actors sharing an identifier'}${labelled.length === 0 ? '' : `: ${labelledWords(labelled)}`}`, nodes: [...actors, ...identifiers], edges: [], through: 0, figures: [], labelled }];
  });
}

/** The skipped entries of a result as counts of the finding line, each with its own label. */
const skippedOf = (value: unknown, part: string): { readonly name: string; readonly count: CoverageCount }[] =>
  (Array.isArray(value) ? value : []).filter(isRecord).flatMap((entry) => {
    const count = countOfResult(entry.count);
    return typeof entry.code === 'string' && count !== undefined ? [{ name: `${part}skipped (${codeWords(entry.code)})`, count }] : [];
  });

/**
 * What the finding line says of one part of `flow_summary`: a part that did not run or stopped with neither a finding nor a count is not covered, and gives no count, no zero and no "none"; one that stopped after findings or with a count keeps them, partial, with its omissions;
 * one that completed with no finding found none in the input, exact within the input.
 */
function flowPart(name: string, prefix: string, found: number, ran: boolean, omitted: readonly { readonly code: string; readonly count?: unknown }[]): Parts {
  const stops = omitted.filter((entry) => entry.code.startsWith(prefix));
  if (stops.length > 0 && found === 0 && stops.every((entry) => entry.count === undefined) && !ran) return { parts: [`${name}: not covered (${stops.map((entry) => codeWords(entry.code)).join(', ')})`], counts: [], examined: [{ name, examined: 'none' }] };
  if (stops.length > 0) return { parts: [], counts: [], examined: [{ name, examined: 'partial' }] };
  return { parts: found === 0 ? [`${name}: none found in the input`] : [], counts: [{ name, count: { quality: 'exact', value: found, scope: 'input' } }], examined: [{ name, examined: 'full' }] };
}

/** The counts of an analysis's result the finding line writes, by name: never a count the result does not give. */
const ANALYSIS_COUNTS: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  find_cycles: [['cycleCount', 'cycles']],
  rank_and_group: [['nodeCount', 'nodes ranked over'], ['rankedCount', 'nodes ranked'], ['groupCount', 'groups']],
};

/** The one part of the result of an analysis with no parts of its own, as a sentence of absence names it. */
const ANALYSIS_PARTS: Readonly<Record<string, string>> = { find_cycles: 'cycle', rank_and_group: 'group' };

type Parts = { readonly parts: readonly string[]; readonly counts: readonly { readonly name: string; readonly count: CoverageCount }[]; readonly examined: readonly ReadPart[] };

/** The parts of a `flow_summary` result: fan-in and fan-out, then rapid movement, each covered, found none or not covered, and the links each skipped, counted by code and never shown. */
function flowParts(output: Readonly<Record<string, unknown>>, result: Ok): Parts {
  const omitted = result.status === 'partial' ? result.omitted : [];
  const length = (field: string): number => {
    const list = output[field];
    return Array.isArray(list) ? list.length : 0;
  };
  const skipped = isRecord(output.skipped) ? output.skipped : {};
  // fan-in and fan-out run as one part, and each is named apart so that a sentence of absence can name either
  const fan = flowPart('fan-in and fan-out', 'fan-', length('fanIn') + length('fanOut'), Array.isArray(skipped.fan) && skipped.fan.length > 0, omitted);
  const moves = flowPart('rapid movement', 'rapid-movement-', length('rapidMovement'), Array.isArray(skipped.rapidMovement) && skipped.rapidMovement.length > 0, omitted);
  return { parts: [...fan.parts, ...moves.parts], counts: [...fan.counts, ...moves.counts, ...skippedOf(skipped.fan, 'fan-in and fan-out '), ...skippedOf(skipped.rapidMovement, 'rapid movement ')], examined: [...fan.examined.flatMap((part) => [{ ...part, name: 'fan-in' }, { ...part, name: 'fan-out' }]), ...moves.examined] };
}

/** The parts of a `shared_identifiers` result: the keys an identifier value was compared within, each with its scope and never a value, or that no value was mapped; and the identifiers each skipped, counted by code. */
function sharedParts(output: Readonly<Record<string, unknown>>, sentences: readonly string[]): Parts {
  const scopes = analysisKeyScopesOf(sentences);
  const parts = scopes === undefined ? [] : scopes.length === 0 || output.valueKeyConfigured === false ? ['no identifier value mapped: groups by shared identifier only'] : [`values compared only within: ${scopes.join('; ')}`];
  const stopListed = analysisStopListedOf(sentences);
  const skipped = skippedOf(output.skipped, '');
  // an identifier left out for the stop list, or skipped, was not examined: the shared identifiers were then examined in part only
  const whole = stopListed === undefined && skipped.length === 0;
  return { parts, counts: [...(stopListed === undefined ? [] : [{ name: 'identifiers on a stop list', count: stopListed }]), ...skipped], examined: [{ name: 'shared identifier', examined: whole ? 'full' : 'partial' }] };
}

/** The findings of an analysis result, in the product's terms; a result that is no usable result of an analysis tool is nothing. `sentences` are the step's own sentences after the result, read for the input's size only. */
export function analysisReadOf(tool: string, text: string, sentences: readonly string[]): AnalysisRead | undefined {
  let parsed: ReturnType<typeof parseToolResult>;
  try {
    parsed = parseToolResult(JSON.parse(text));
  } catch {
    return undefined;
  }
  if (!parsed.ok || (parsed.value.status !== 'ok' && parsed.value.status !== 'partial')) return undefined;
  const result: Ok = parsed.value;
  const output = result.output;
  if (!isRecord(output)) return undefined;
  const findings = tool === 'find_cycles' ? cyclesOf(output) : tool === 'rank_and_group' ? rankingOf(output) : tool === 'flow_summary' ? flowOf(output) : tool === 'shared_identifiers' ? sharedOf(output) : undefined;
  if (findings === undefined) return undefined;
  const fixed = (ANALYSIS_COUNTS[tool] ?? []).flatMap(([field, name]) => {
    const count = countOfResult(output[field]);
    return count === undefined ? [] : [{ name, count }];
  });
  const extra: Parts = tool === 'flow_summary' ? flowParts(output, result) : tool === 'shared_identifiers' ? sharedParts(output, sentences) : { parts: [], counts: [], examined: [{ name: ANALYSIS_PARTS[tool] ?? tool, examined: 'full' }] };
  const input = analysisInputSizeOf(sentences);
  const partial = result.status === 'partial';
  // a result cut short examined none of its parts in full
  const examined = extra.examined.map((part): ReadPart => (partial && part.examined === 'full' ? { ...part, examined: 'partial' } : part));
  return { kind: 'analysis', tool, listed: listOf([]), partial, findings, counts: [...fixed, ...extra.counts], parts: extra.parts, examined, ...(input === undefined ? {} : { input }), notRead: notReadOf(result), unlisted: findings.reduce((sum, finding) => sum + finding.through, 0) };
}

const codeWords = (code: string): string => code.replaceAll('-', ' ');

/** One count of what the result did not read: its own quality and scope, never added to another. */
interface Omission {
  readonly code: string;
  readonly label: HostCount['label'];
}

const omissionsOf = (read: StarterRead): readonly Omission[] =>
  read.notRead.map((entry) => ({ code: entry.code, label: entry.count === undefined || entry.count.quality === 'unknown' || entry.count.value === undefined ? { quality: 'unknown', scope: entry.count?.scope ?? 'not-retrieved' } : { quality: entry.count.quality, value: entry.count.value, scope: entry.count.scope ?? 'not-retrieved' } }) as Omission);

const figureOf = (label: HostCount['label']): string => (label.quality === 'unknown' || !('value' in label) ? QUALITY_WORDS.unknown : phraseOf(label.quality, label.value));

const coverageWords = (name: string, count: CoverageCount): string => (count.value === undefined ? `${name}: ${QUALITY_WORDS.unknown}` : `${name}: ${phraseOf(count.quality, count.value)} · ${QUALITY_WORDS[count.quality]}`);

/** The coverage of the result as the finding line writes it: relationships retrieved and not yet retrieved, each with its quality, and the entities the remainder could not be counted for. */
const coverageParts = (read: ElementsRead): readonly string[] =>
  read.coverage === undefined ? [] : [coverageWords('relationships retrieved', read.coverage.retrieved), coverageWords('relationships not yet retrieved', read.coverage.notRetrieved), ...(read.coverage.uncounted === 0 ? [] : [`${figure(read.coverage.uncounted)} loaded ${read.coverage.uncounted === 1 ? 'entity' : 'entities'} not counted`])];

/** A count of an analysis as its line writes it: exact within the input only when the result says exact, and every other count with its own quality. */
const analysisCountWords = (name: string, count: CoverageCount): string => (count.value === undefined ? `${name}: ${QUALITY_WORDS.unknown}` : `${name}: ${phraseOf(count.quality, count.value)} · ${count.quality === 'exact' ? 'exact within the input' : QUALITY_WORDS[count.quality]}`);

/**
 * The findings of an analysis as the finding line writes them: exact within the input for a whole result; for a partial one (a limit, a list cut for display, a read budget), the findings listed are only a lower bound of those
 * in the input, so the count is written and held as a lower bound.
 */
const findingsLabel = (read: AnalysisRead): HostCount['label'] => ({ quality: read.partial ? 'lowerBound' : 'exact', value: read.findings.length, scope: 'input' });
const findingsWords = (read: AnalysisRead): string => {
  const noun = read.findings.length === 1 ? 'finding' : 'findings';
  return read.partial ? `${phraseOf('lowerBound', read.findings.length)} ${noun} · partial · ${QUALITY_WORDS.lowerBound}` : `${figure(read.findings.length)} ${noun} · exact within the input`;
};

/** The finding line of an analysis: its findings and the input's size, exact within the input, each count of the result with its own label, and each omission by its code, with its count only where the result gives one. */
function analysisFinding(read: AnalysisRead): string {
  const omitted = omissionsOf(read).map((entry) => (entry.label.quality === 'unknown' ? `left out (${codeWords(entry.code)})` : `${figureOf(entry.label)} left out (${codeWords(entry.code)}) · ${QUALITY_WORDS[entry.label.quality]}`));
  const input = read.input === undefined ? [] : [`input: ${figure(read.input.nodes)} nodes and ${figure(read.input.edges)} links · exact within the input`];
  const through = read.unlisted === 0 ? [] : [`${read.unlisted === 1 ? 'one link through an intermediary' : 'links through an intermediary'} not listed`];
  return [findingsWords(read), ...input, ...read.counts.map((entry) => analysisCountWords(entry.name, entry.count)), ...read.parts, ...omitted, ...through].join(' · ');
}

/** The finding line of a read: the elements it lists, exact, and each omission with its own label. */
export function starterFinding(read: StarterRead): string {
  if (read.kind === 'analysis') return analysisFinding(read);
  const omitted = omissionsOf(read).map((entry) => (entry.label.quality === 'unknown' ? `not yet retrieved (${codeWords(entry.code)}): ${QUALITY_WORDS.unknown}` : `${figureOf(entry.label)} not yet retrieved (${codeWords(entry.code)}) · ${QUALITY_WORDS[entry.label.quality]}`));
  return [`${figure(read.listed.size)} shown${read.partial ? ' · partial' : ''} · ${QUALITY_WORDS.exact}`, ...coverageParts(read), ...omitted, ...(read.unlisted === 0 ? [] : [`${read.unlisted === 1 ? 'one relationship through an intermediary' : 'relationships through an intermediary'} not listed`])].join(' · ');
}

const coverageLabels = (read: ElementsRead): readonly HostCount['label'][] =>
  read.coverage === undefined ? [] : [read.coverage.retrieved, read.coverage.notRetrieved].map((count) => (count.value === undefined || count.quality === 'unknown' ? { quality: 'unknown' as const, scope: count.scope } : { quality: count.quality, value: count.value, scope: count.scope }));

/** The count entries of the counts a finding's line writes, each with the label the result gives it and, when it is not exact, the phrase the line writes it with. */
export function analysisFindingCounts(finding: AnalysisRead['findings'][number], key: string): readonly HostCount[] {
  return (finding.labelled ?? []).map(({ count }): HostCount => {
    const label: HostCount['label'] = count.value === undefined || count.quality === 'unknown' ? { quality: 'unknown', scope: count.scope } : { quality: count.quality, value: count.value, scope: count.scope };
    return { key, label, ...(label.quality === 'unknown' || label.quality === 'exact' ? {} : { phrase: figureOf(label) }) };
  });
}

/** The count entries of the figures the finding line writes, each with the label the line gives it. */
export function starterCounts(read: StarterRead, key: string): readonly HostCount[] {
  const omissions = omissionsOf(read).map((entry) => ({ key, label: entry.label, ...(entry.label.quality === 'unknown' || entry.label.quality === 'exact' ? {} : { phrase: figureOf(entry.label) }) }));
  if (read.kind === 'analysis') {
    const exact = (value: number): HostCount => ({ key, label: { quality: 'exact', value, scope: 'input' } });
    const labelled = read.counts.map(({ count }): HostCount => {
      const label: HostCount['label'] = count.value === undefined || count.quality === 'unknown' ? { quality: 'unknown', scope: count.scope } : { quality: count.quality, value: count.value, scope: count.scope };
      return { key, label, ...(label.quality === 'unknown' || label.quality === 'exact' ? {} : { phrase: figureOf(label) }) };
    });
    const findings = findingsLabel(read);
    return [{ key, label: findings, ...(findings.quality === 'exact' ? {} : { phrase: figureOf(findings) }) }, ...(read.input === undefined ? [] : [exact(read.input.nodes), exact(read.input.edges)]), ...labelled, ...omissions];
  }
  return [
    { key, label: { quality: 'exact', value: read.listed.size, scope: 'page' } },
    ...coverageLabels(read).map((label) => ({ key, label, ...(label.quality === 'unknown' || label.quality === 'exact' ? {} : { phrase: figureOf(label) }) })),
    ...(read.coverage === undefined || read.coverage.uncounted === 0 ? [] : [{ key, label: { quality: 'exact' as const, value: read.coverage.uncounted, scope: 'uncounted' } }]),
    ...omissions,
  ];
}
