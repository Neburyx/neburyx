import { JUDGE_MODULE, checkedTextOf as checkedTextOfLibrary, parseJudged, type CheckedText, type CheckedTextFailure, type HeavyCheck, type HostDescription, type HostElement, type HostEvidence, type HostRead, type HostRankedProperty, type HostSentValue, type JudgeInput, type Judged } from '@neburyx-kit/grounded-answers';
import { SENSITIVE_TITLE_KEY, type EdgeRef, type SummarySentence } from '@neburyx/contracts';
import type { AssembledText } from './assemble.js';
import { judgeSentences } from './checks.js';

/** The check of the sentences of a reply, run by the check runner: inline when short, in a worker when long. */
export const judgeCheck: HeavyCheck<JudgeInput, Judged> = { name: 'judge-sentences', inline: (input) => judgeSentences(input.sentences, input.text, { tableRows: input.tableRows === true }), module: JUDGE_MODULE, parse: parseJudged };

/** The sentences the library kept, as the product's own: the library states a sentence's citations as read-only. */
export const plainSentences = (kept: readonly { readonly text: string; readonly cites: readonly string[] }[]): SummarySentence[] => kept.map((sentence) => ({ text: sentence.text, cites: [...sentence.cites] }));

/** The words of a text, lower case, once each. */
const wordsOf = (text: string): string[] => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])];

const COVERAGE_LINE = /^c\d+$/u;
const SENT_TITLE = /\| title: ("(?:[^"\\]|\\.)*")(?: \| id: ("(?:[^"\\]|\\.)*"))?/u;

type Held = AssembledText['keys'] extends ReadonlyMap<string, infer Value> ? Value : never;

/** The text of a title quoted in a line, or nothing. */
function unquoted(quoted: string | undefined): string | undefined {
  try {
    const value: unknown = quoted === undefined ? undefined : JSON.parse(quoted);
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The title of an element: the one it came with, or the one its line writes. */
const titleSentOf = (held: Held, line: string): string | undefined => held.title ?? unquoted(SENT_TITLE.exec(line)?.[1]);

/** The names of an element as its line sent them, once each: its title and its id only where the line writes it as `| id: "…"`. */
function namesSentOf(held: Held, line: string): string[] {
  const title = titleSentOf(held, line);
  const id = held.kind === 'entity' && SENT_TITLE.exec(line)?.[2] === JSON.stringify(held.ref.stableId) ? [held.ref.stableId] : [];
  return [...new Set([...(title === undefined ? [] : [title]), ...id])];
}

/** The library refused the evidence of a check: it names the problem, the key and the place in the evidence, never a value. Thrown, so that every caller's own failure boundary ends the request as it ends any other unexpected failure. */
export class CheckedTextRefused extends Error {
  readonly failure: CheckedTextFailure;
  constructor(failure: CheckedTextFailure) {
    super(failure.kind === 'adapter' ? `the evidence of a check was refused: ${failure.problem} (${failure.key}, ${failure.path})` : `the evidence of a check was refused by the contracts: ${failure.issues.map((issue) => `${issue.code} (${issue.path})`).join(', ')}`);
    this.name = 'CheckedTextRefused';
    this.failure = failure;
  }
}

/** A relationship's reference in the library's form, which tells a relationship from an entity by its `form`. A derived reference carries no version in the product, so none is told apart. */
function evidenceRefOf(ref: EdgeRef): HostElement['ref'] {
  if ('aggregate' in ref) return { form: 'aggregate', sourceId: ref.sourceId, type: ref.aggregate.type, from: ref.aggregate.from, to: ref.aggregate.to };
  if ('derived' in ref) return { form: 'derived', sourceId: ref.sourceId, ruleId: ref.derived.ruleId, ruleVersion: 0, from: ref.derived.from, to: ref.derived.to };
  return { form: 'stored', sourceId: ref.sourceId, type: ref.type, from: ref.from, to: ref.to, stableId: ref.stableId };
}

/** The properties of an element as the library states them: the value as its line sent it, a masked one as its mask, a property that is not shown as unavailable, each with the class the gate returned. */
function propertiesOfElement(assembled: AssembledText, key: string): { readonly values: readonly HostSentValue[]; readonly ranked: readonly HostRankedProperty[]; readonly title?: string } {
  const sent = assembled.sentValues?.get(key) ?? [];
  const classOf = new Map((assembled.rankedValues?.get(key) ?? []).map((property) => [property.key, property.dataClass] as const));
  const [first, ...rest] = sent;
  const holdsTitle = assembled.titledKeys?.has(key) === true && first !== undefined && first.key === SENSITIVE_TITLE_KEY;
  const title = holdsTitle ? first.text : undefined;
  const values = (holdsTitle ? rest : sent).map((value): HostSentValue => ({ key: value.key, text: value.text, masked: value.masked, dataClass: classOf.get(value.key) ?? 'text' }));
  const ranked = (assembled.rankedValues?.get(key) ?? []).map((property): HostRankedProperty => {
    const shown = values.find((value) => value.key === property.key);
    if (shown === undefined) return { key: property.key, state: 'unavailable', dataClass: property.dataClass };
    return shown.masked ? { key: property.key, state: 'masked', dataClass: property.dataClass } : { key: property.key, state: 'present', dataClass: property.dataClass, text: shown.text };
  });
  return { values, ranked, ...(title === undefined ? {} : { title }) };
}

/** The typed evidence of a text for the library: its element lines, the member counts, the typology lines and the descriptions it states. The one place the product builds it. */
export function evidenceOf(assembled: AssembledText, instructions?: string, descriptions: readonly HostDescription[] = []): HostEvidence {
  const elements = [...assembled.keys].map(([key, held]): HostElement => {
    const line = assembled.lines.get(key) ?? '';
    const properties = propertiesOfElement(assembled, key);
    const names = namesSentOf(held, line);
    const type = held.kind === 'entity' ? held.ref.entityType : 'aggregate' in held.ref ? held.ref.aggregate.type : 'derived' in held.ref ? held.ref.derived.ruleId : held.ref.type;
    const ends = held.kind === 'entity' ? undefined : (assembled.relationshipEnds?.get(key) ?? []).map(([entityType, id]) => [entityType, id] as const);
    return {
      key,
      line,
      ref: held.kind === 'entity' ? held.ref : evidenceRefOf(held.ref),
      type,
      names,
      ...(properties.title === undefined ? {} : { title: properties.title }),
      ...(ends === undefined ? {} : { ends }),
      ...(assembled.sentValues === undefined ? {} : { values: properties.values }),
      ...(assembled.rankedValues === undefined ? {} : { properties: properties.ranked }),
    };
  });
  const reads = [...(assembled.statedRemainders ?? [])].map(([key, remainder], position): HostRead => {
    const line = assembled.lines.get(key) ?? '';
    const phrases = remainder.phrases === undefined ? {} : { phrases: remainder.phrases };
    // a coverage line (`c1`) lists no element
    if (COVERAGE_LINE.test(key)) return { record: { kind: 'coverage', key, coverage: remainder.coverage }, line, ...phrases };
    const listed = (assembled.readElements?.get(key) ?? []).map((element, at) => {
      const held = assembled.keys.get(element);
      // an element the text does not hold cannot be listed: the refusal is the library's own for it
      if (held === undefined) throw new CheckedTextRefused({ kind: 'adapter', problem: 'unresolved-reference', key, path: `reads.${position}.record.listed.${at}` });
      return held.kind === 'entity' ? held.ref : evidenceRefOf(held.ref);
    });
    return { record: { kind: 'read', key, listed, coverage: remainder.coverage }, line, ...phrases };
  });
  return {
    text: assembled.text,
    elements,
    ...(reads.length === 0 ? {} : { reads }),
    ...(assembled.counts === undefined || assembled.counts.length === 0 ? {} : { counts: assembled.counts }),
    ...(assembled.typology === undefined || assembled.typology.length === 0 ? {} : { typology: assembled.typology }),
    ...(descriptions.length === 0 ? {} : { descriptions }),
    ...(instructions === undefined ? {} : { knownWords: wordsOf(instructions) }),
  };
}

/**
 * What the checks read of the text, without the references each key stands for, which a worker thread would have to copy; with the instructions, the words the model was told to use. Built by the library from the elements of the
 * text; its evidence is refused by throwing `CheckedTextRefused`. The lines, the count labels and the reads of the text, which a view or a tool answer assembles beyond its elements, are the text's own and are passed on as the text holds them.
 */
export function checkedTextOf(assembled: AssembledText, instructions?: string, descriptions: readonly HostDescription[] = []): CheckedText {
  const built = checkedTextOfLibrary(evidenceOf(assembled, instructions, descriptions));
  if (!built.ok) throw new CheckedTextRefused(built.failure);
  const { value } = built;
  const legacy = legacyReadFields(assembled, value.keys);
  return {
    text: value.text,
    keys: new Map([...value.keys, ...legacy.keys]),
    lines: new Map([...value.lines, ...legacy.lines]),
    inexactCounts: [...withLegacyViewPhrase(value.inexactCounts, assembled), ...legacy.inexactCounts],
    unknownCountKeys: new Set([...value.unknownCountKeys, ...legacy.unknownCountKeys]),
    readKeys: new Set([...(value.readKeys ?? []), ...legacy.readKeys]),
    ...(value.descriptionKeys === undefined ? {} : { descriptionKeys: value.descriptionKeys }),
    ...(value.elementTypes === undefined ? {} : { elementTypes: value.elementTypes }),
    ...(value.knownWords === undefined ? {} : { knownWords: value.knownWords }),
    ...(value.elementNames === undefined ? {} : { elementNames: value.elementNames }),
    ...(assembled.propertyKeys === undefined || value.propertyKeys === undefined ? {} : { propertyKeys: value.propertyKeys }),
    readElements: new Map([...(value.readElements ?? []), ...legacy.readElements]),
    ...(value.elementEnds === undefined ? {} : { elementEnds: value.elementEnds }),
    ...(value.rankedValues === undefined ? {} : { rankedValues: value.rankedValues }),
    ...(assembled.sentValues === undefined || value.elementValues === undefined ? {} : { elementValues: value.elementValues }),
  };
}

/**
 * What the library does not hold, which is the lines of the reads whose remainder the product does not state as typed evidence (a typology read's own line, the notes of a person or of a summary, a read that found nothing, one that states no remainder, one that is a file query or a degree preview,
 * and a count that is not exact with nothing left to retrieve): their keys, lines, listed elements, unknown-count keys and the phrases of their counts, taken from the assembly, for exactly those keys and for no other.
 */
export function legacyReadFields(assembled: AssembledText, held: ReadonlyMap<string, unknown>): { readonly keys: Map<string, true>; readonly lines: Map<string, string>; readonly readKeys: string[]; readonly readElements: Map<string, readonly string[]>; readonly unknownCountKeys: string[]; readonly inexactCounts: { readonly phrase: string; readonly value: string }[] } {
  const untyped = (assembled.readLineKeys ?? []).filter((key) => !held.has(key));
  const counts = untyped.flatMap((key) => {
    const count = assembled.readCounts?.get(key);
    return count === undefined ? [] : [[key, count] as const];
  });
  return {
    keys: new Map(untyped.map((key) => [key, true] as const)),
    lines: new Map(untyped.map((key) => [key, assembled.lines.get(key) ?? ''] as const)),
    readKeys: untyped,
    readElements: new Map(untyped.flatMap((key) => (assembled.readElements?.has(key) === true ? [[key, assembled.readElements.get(key) ?? []] as const] : []))),
    unknownCountKeys: counts.filter(([, count]) => count === 'unknown').map(([key]) => key),
    inexactCounts: counts.flatMap(([, count]) => (count === 'unknown' ? [] : [count])),
  };
}

/** The library holds the phrase of the view's estimate as the line writes it (`~1,234`); the check finds the form the product has always asked a reply to copy (`~ 1,234`, spaced), so that entry, and no other, is given in that form. */
function withLegacyViewPhrase(counts: readonly { readonly phrase: string; readonly value: string }[], assembled: AssembledText): { readonly phrase: string; readonly value: string }[] {
  const view = assembled.statedRemainders?.get('c1');
  const written = view?.phrases?.notRetrieved;
  const remainder = view?.coverage.notRetrieved;
  if (remainder === undefined || remainder.quality !== 'estimated' || written === undefined || !written.startsWith('~')) return [...counts];
  const at = counts.findIndex((count) => count.phrase === written && count.value === String(remainder.value));
  return counts.map((count, index) => (index === at ? { phrase: `~ ${written.slice(1)}`, value: count.value } : count));
}
