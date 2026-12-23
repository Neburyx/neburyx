import { JUDGE_MODULE, checkedTextOf as checkedTextOfLibrary, parseJudged, type CheckedText, type CheckedTextFailure, type CheckedTextOptions, type CheckOutcome, type HeavyCheck, type HostDescription, type HostApplicationRead, type HostElement, type HostEvidence, type HostRead, type HostRankedProperty, type HostSentValue, type JudgeInput, type Judged } from '@neburyx-kit/grounded-answers';
import { SENSITIVE_TITLE_KEY, type EdgeRef, type SummarySentence } from '@neburyx/contracts';
import { SAYS_CUT, cutsOf, type AssembledText } from './assemble.js';
import { judgeSentences } from './checks.js';
import { holdsName } from './withheld-names.js';

/** The check of the sentences of a reply, run by the check runner: inline when short, in a worker when long. */
/** The text the checks read, with the cut texts of its elements: what `withCutsSaid` reads after the library has judged. */
export type CutAwareText = CheckedText & { readonly cuts?: ReadonlyMap<string, readonly string[]>; /** The names of hidden types this draft may not use (`withheldNamesOf`). */ readonly withheld?: readonly string[] | undefined };

/**
 * The library cannot tell a value the gate cut to its byte limit from a whole one, so the product holds the rule: a kept sentence that states the text of a cut value of an element it cites must say that it is cut (the word
 * "cut" or "truncated"), and is removed with the reason `citation` when it does not. A sentence that does not state a cut text is not touched.
 */
export function withCutsSaid(judged: Judged, text: CheckedText): Judged {
  const { cuts } = text as CutAwareText;
  if (cuts === undefined) return judged;
  const unsaid = (sentence: Judged['kept'][number]): boolean => !SAYS_CUT.test(sentence.text) && sentence.cites.some((key) => (cuts.get(key) ?? []).some((cut) => sentence.text.includes(cut)));
  const dropped = judged.kept.filter(unsaid);
  if (dropped.length === 0) return judged;
  return { ...judged, kept: judged.kept.filter((sentence) => !unsaid(sentence)), removed: judged.removed + dropped.length, rejected: [...judged.rejected, ...dropped.map((sentence) => ({ text: sentence.text, reason: 'citation' as const }))] };
}

/** A word that denies or negates: a sentence without one says nothing is absent. */
const DENIAL = /(?<![\p{L}\p{N}_-])(?:no|none|nothing|neither|nor|zero|not|never|without|absent|missing|lacks?|lacking)(?![\p{L}\p{N}_-])|n['\u2019]t(?![\p{L}])/iu;

/** A text as lower-case words: the capitals inside a key and the underscores are word breaks, as the library reads a part's name. */
const flatWords = (text: string): string => text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replaceAll('_', ' ').toLowerCase().replace(/\s+/gu, ' ');

/** Whether a part's name occurs in a sentence as a whole phrase, in its singular or its plural. */
function namesPart(name: string, sentence: string): boolean {
  const word = flatWords(name).trim();
  if (word === '') return false;
  const escape = (part: string): string => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ /gu, '\\s+');
  const noun = word.endsWith('y') ? `(?:${escape(word)}|${escape(word.slice(0, -1))}ies)` : `${escape(word)}(?:s|es)?`;
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${noun}(?![\\p{L}\\p{N}_-])`, 'iu').test(flatWords(sentence));
}

/**
 * The library holds an absence to the parts of a line only when the sentence cites that line, so a sentence of absence could name a part that was not examined in full and cite another line. The product closes that: a kept
 * sentence that denies something and names a part of a line with parts that it does not cite is judged again as if it cited that line too, and is removed, with the reason the library gives, when it is not kept then.
 */
export function withPartsCited(judged: Judged, text: CheckedText, options: { readonly tableRows?: boolean } = {}): Judged {
  const { readParts } = text;
  if (readParts === undefined || readParts.size === 0) return judged;
  const rejected: Judged['rejected'][number][] = [];
  const kept = judged.kept.filter((sentence) => {
    if (!DENIAL.test(sentence.text)) return true;
    const uncited = [...readParts].filter(([key, parts]) => !sentence.cites.includes(key) && parts.some((part) => namesPart(part.name, sentence.text))).map(([key]) => key);
    if (uncited.length === 0) return true;
    // inline, outside the check runner: one sentence that denies and names a part, judged once; goes when the library brings uncited parted lines into its absence rule
    const again = judgeSentences([{ text: sentence.text, cites: [...sentence.cites, ...uncited] }], text, { tableRows: options.tableRows === true });
    if (again.kept.length === 1) return true;
    rejected.push({ text: sentence.text, reason: again.rejected[0]?.reason ?? 'citation' });
    return false;
  });
  if (rejected.length === 0) return judged;
  return { ...judged, kept, removed: judged.removed + rejected.length, rejected: [...judged.rejected, ...rejected] };
}

/** A sentence that names a hidden type is removed as an unsupported one is, and is not listed among those rejected: what the model is told of removals then repeats no name, and gives no reason that only a hidden type has. */
function withoutWithheld(judged: Judged, text: CheckedText): Judged {
  const { withheld } = text as CutAwareText;
  const kept = judged.kept.filter((sentence) => !holdsName(sentence.text, withheld));
  return kept.length === judged.kept.length ? judged : { ...judged, kept, removed: judged.removed + judged.kept.length - kept.length };
}

/** The outcome of a judging, with `withPartsCited`, `withCutsSaid` and the removal of hidden names applied to what it kept. */
export const judgedWithCuts = (outcome: CheckOutcome<Judged>, text: CheckedText, options: { readonly tableRows?: boolean } = {}): CheckOutcome<Judged> => (outcome.status === 'refused' ? outcome : { status: 'done', value: withoutWithheld(withCutsSaid(withPartsCited(outcome.value, text, options), text), text) });

export const judgeCheck: HeavyCheck<JudgeInput, Judged> = { name: 'judge-sentences', inline: (input) => judgeSentences(input.sentences, input.text, { tableRows: input.tableRows === true }), module: JUDGE_MODULE, parse: parseJudged };

/** The sentences the library kept, as the product's own: the library states a sentence's citations as read-only. */
export const plainSentences = (kept: readonly { readonly text: string; readonly cites: readonly string[] }[]): SummarySentence[] => kept.map((sentence) => ({ text: sentence.text, cites: [...sentence.cites] }));

/** The words of a text, lower case, once each. */
const wordsOf = (text: string): string[] => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])];

const COVERAGE_LINE = /^c\d+$/u;
const SENT_TITLE = /\| title: ("(?:[^"\\]|\\.)*")(?: \(cut at \d{1,3}(?:,\d{3})* bytes\))?(?: \| id: ("(?:[^"\\]|\\.)*"))?/u;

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

/** The typed evidence of a text for the library: its element lines, the member counts, the reads that state a remainder and the coverage line as typed reads, the reads that state none as application reads, the typology lines and the descriptions. The one place the product builds it. */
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
  const stated = assembled.statedRemainders ?? new Map();
  const partsOf = (key: string): { readonly parts?: HostRead['parts'] } => {
    const parts = assembled.readParts?.get(key);
    return parts === undefined ? {} : { parts };
  };
  const listedOf = (key: string, path: (at: number) => string): HostApplicationRead['listed'][number][] =>
    (assembled.readElements?.get(key) ?? []).map((element, at) => {
      const held = assembled.keys.get(element);
      // an element the text does not hold cannot be listed: the refusal is the library's own for it
      if (held === undefined) throw new CheckedTextRefused({ kind: 'adapter', problem: 'unresolved-reference', key, path: path(at) });
      return held.kind === 'entity' ? held.ref : evidenceRefOf(held.ref);
    });
  const reads = [...stated].map(([key, remainder], position): HostRead => {
    const line = assembled.lines.get(key) ?? '';
    const phrases = remainder.phrases === undefined ? {} : { phrases: remainder.phrases };
    // a coverage line (`c1`) lists no element
    if (COVERAGE_LINE.test(key)) return { record: { kind: 'coverage', key, coverage: remainder.coverage }, line, ...phrases };
    return { record: { kind: 'read', key, listed: listedOf(key, (at) => `reads.${position}.record.listed.${at}`), coverage: remainder.coverage }, line, ...phrases, ...partsOf(key) };
  });
  const applicationReads = (assembled.readLineKeys ?? []).filter((key) => !stated.has(key)).map((key, position): HostApplicationRead => ({ key, line: assembled.lines.get(key) ?? '', listed: listedOf(key, (at) => `applicationReads.${position}.listed.${at}`), ...partsOf(key) }));
  return {
    text: assembled.text,
    elements,
    ...(reads.length === 0 ? {} : { reads }),
    ...(applicationReads.length === 0 ? {} : { applicationReads }),
    ...(assembled.counts === undefined || assembled.counts.length === 0 ? {} : { counts: assembled.counts }),
    ...(assembled.typology === undefined || assembled.typology.length === 0 ? {} : { typology: assembled.typology }),
    ...(descriptions.length === 0 ? {} : { descriptions }),
    ...(instructions === undefined ? {} : { knownWords: wordsOf(instructions) }),
  };
}

/**
 * What the checks read of the text, without the references each key stands for, which a worker thread would have to copy; with the instructions, the words the model was told to use. Built by the library from the elements of the
 * text; its evidence is refused by throwing `CheckedTextRefused`.
 */
export function checkedTextOf(assembled: AssembledText, instructions?: string, descriptions: readonly HostDescription[] = [], options?: CheckedTextOptions): CutAwareText {
  const built = checkedTextOfLibrary(evidenceOf(assembled, instructions, descriptions), options);
  if (!built.ok) throw new CheckedTextRefused(built.failure);
  const { value } = built;
  return {
    text: value.text,
    keys: value.keys,
    lines: value.lines,
    inexactCounts: withLegacyViewPhrase(value.inexactCounts, assembled),
    unknownCountKeys: value.unknownCountKeys,
    readKeys: new Set(value.readKeys ?? []),
    ...(value.descriptionKeys === undefined ? {} : { descriptionKeys: value.descriptionKeys }),
    ...(value.elementTypes === undefined ? {} : { elementTypes: value.elementTypes }),
    ...(value.knownWords === undefined ? {} : { knownWords: value.knownWords }),
    ...(value.elementNames === undefined ? {} : { elementNames: value.elementNames }),
    ...(assembled.propertyKeys === undefined || value.propertyKeys === undefined ? {} : { propertyKeys: value.propertyKeys }),
    readElements: new Map(value.readElements ?? []),
    ...(value.elementEnds === undefined ? {} : { elementEnds: value.elementEnds }),
    ...(value.rankedValues === undefined ? {} : { rankedValues: value.rankedValues }),
    ...(assembled.sentValues === undefined || value.elementValues === undefined ? {} : { elementValues: value.elementValues }),
    ...(value.remainders === undefined ? {} : { remainders: value.remainders }),
    ...(value.omittedRemainders === undefined ? {} : { omittedRemainders: value.omittedRemainders }),
    ...(value.lineCounts === undefined ? {} : { lineCounts: value.lineCounts }),
    ...(value.readParts === undefined ? {} : { readParts: value.readParts }),
    ...(value.scopeWords === undefined ? {} : { scopeWords: value.scopeWords }),
    ...(value.comparisons === undefined ? {} : { comparisons: value.comparisons }),
    ...(cutsOf(assembled.sentValues, assembled.cutFacts) === undefined ? {} : { cuts: cutsOf(assembled.sentValues, assembled.cutFacts) }),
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
