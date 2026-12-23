import type { Listed } from '../summary/core.js';
import { tableTitle, ASSISTANT_CITATION_TITLE_MAX, ASSISTANT_READ_FINDING_MAX, ASSISTANT_TABLE_ROWS_MAX, type AssistantTable, type AskRunResult, type GraphEdge, type GraphNode, type GraphProperty, type SummaryReading, type AssistantFailureKind, type AssistantTurnAnswer, type SummarySentence, type EdgeRef, type ElementRef } from '@neburyx/contracts';
import type { CheckedText, HostCount, HostTypology, RankedProperty, ReadPart } from '@neburyx-kit/grounded-answers';
import { type AssembledText, type CutFacts, countLabelOf, cutMark, type TypedRemainder, edgeDetailOf, namesOfElement, propertiesOf, rankedOf, sentValuesOf, valueKeysOf, type SentValue } from '../case-summary/assemble.js';
import { retrievalLine, viewCoverageOf } from '../case-summary/coverage.js';
import type { DraftedOrAlternative } from '../case-summary/draft.js';
import type { ShownEnds } from '../summary/core.js';
import { checkedTextOf, type CutAwareText } from '../case-summary/judge.js';
import { dataOf, withheldNamesOf } from '../case-summary/withheld-names.js';
import { ASSISTANT_CHECKS } from './check-options.js';
import { provenanceOf, type Provenance } from './sensitive-items.js';
import { listedElements } from '../summary/index.js';
import { countOf, coverageOf, degreeCountsOf, figure, inexactCountOf, remainderOf } from './coverage.js';
import { exactSetCount, rowsPhrase, subjectPluralOf, subjectTypeOf, tableFactsOf } from './table.js';
import { noteOfTable, unitsOfTable } from './blocks.js';
import type { NoteSentence, StepScope } from './tool-step.js';
import { descriptionCitationsOf, descriptionsOf, noDescriptionReplyOf, noDescriptionSentence, typeLinesOf, undescribedNamesOf, undescribedOf } from './type-lines.js';
import { refId } from '../summary/title.js';
import { analysisFindingCounts, starterCounts, starterFinding, type StarterRead } from './starter-read.js';


export interface ReadDone {
  readonly tool: string;
  /** The plain-words label of the intent that was read, when it has one: the reads text says `read of <label>`. */
  readonly label?: string;
  readonly result?: AskRunResult;
  /** The lines of the typology, for the read of that tool: operator text, which the answer may cite by the keys `t1`, `t2`, … */
  readonly typology?: readonly string[];
  /** The model-written sentences of an application read (the person's AI notes, or the AI case summary), with the elements each rests on, and how many entries of the notes were not read. */
  readonly written?: { readonly sentences: readonly NoteSentence[]; readonly notRead: number };
  /** What a starter tool of the host dispatch returned, in the product's own terms; the tool's result is never an Ask run result. */
  readonly starter?: StarterRead;
}

export interface ToolAnswerInput {
  readonly scope: StepScope;
  readonly message: string;
  /** The reads of the turn in order: the tool and what it returned, or nothing for a read that found nothing. */
  readonly reads: readonly ReadDone[];
  /** What the view showed, when the turn read it: its elements keep the keys the view read gave them. */
  readonly view?: { readonly assembled: AssembledText; readonly reading: SummaryReading };
}

export type ToolAnswerOutcome =
  | { readonly kind: 'sentences'; readonly provenance: Provenance; readonly sentences: readonly SummarySentence[]; readonly citations: Extract<AssistantTurnAnswer, { status: 'answered'; blocks: unknown }>['citations']; readonly coverage: { readonly retrieval: string; readonly summary: string }; readonly model: string; readonly calls: number; readonly noDescription?: string; readonly pointer?: string; readonly lastCallNote?: string }
  /** The answer as a table (the router chose the form): rows that each cite an element a read returned. */
  | { readonly kind: 'table'; readonly provenance: Provenance; readonly table: AssistantTable; readonly citations: Extract<AssistantTurnAnswer, { status: 'answered'; blocks: unknown }>['citations']; readonly coverage: { readonly retrieval: string; readonly summary: string }; readonly model: string; readonly calls: number; readonly noDescription?: string; readonly pointer?: string; readonly lastCallNote?: string }
  /** The question is about types the mapping does not describe: the fixed sentence the server wrote and the names of the profile. */
  | { readonly kind: 'noDescription'; readonly sentence: string; readonly names: readonly string[]; readonly calls: number }
  | { readonly kind: 'unsupported'; readonly calls: number }
  | { readonly kind: 'limit'; readonly limit: 'calls' | 'time' | 'input'; readonly calls: number }
  | { readonly kind: 'failed'; readonly why: AssistantFailureKind; readonly calls: number };

type ElementKey = NonNullable<ReturnType<AssembledText['keys']['get']>>;

export const failureOf = (kind: string): AssistantFailureKind => (kind === 'timeout' ? 'timeout' : kind === 'rate-limited' ? 'rate-limit' : 'service');

/** A bracketed group of keys, of which those that hold a note's sentence (`a`) are taken out of a sentence's text: the group goes when it holds nothing else, and keeps the other keys otherwise, so that the checks take them out as they take out the keys of elements. */
const KEY_GROUP_OF_TEXT = /\s*[(\[]\s*[nerastm]\d+(?:\s*(?:,|;|and|&)\s*[nerastm]\d+)*\s*[)\]]/gu;

const withoutNoteKeys = (text: string): string =>
  text.replace(KEY_GROUP_OF_TEXT, (group) => {
    const keys = group.match(/[nerastm]\d+/gu) ?? [];
    if (!keys.some((key) => key.startsWith('a'))) return group;
    const others = keys.filter((key) => !key.startsWith('a'));
    return others.length === 0 ? '' : ` (${others.join(', ')})`;
  });

/**
 * What an `a` key stands for in the checks: the keys of the elements its sentence rests on, as in the view call, so that the text of a note is never a source of a name, a figure or a claim; a key of a note the step did not return stays
 * and fails the check that every key was returned. A key written in a bracketed group is taken out of the text, and one written elsewhere is a name no line holds and removes the sentence.
 */
export function withElementsOfNotes(sentences: readonly SummarySentence[], noteElements: ReadonlyMap<string, readonly string[]>): readonly SummarySentence[] {
  if (noteElements.size === 0) return sentences;
  return sentences.map((sentence) => {
    const cites = [...new Set(sentence.cites.flatMap((cite) => noteElements.get(cite) ?? [cite]))];
    return { text: withoutNoteKeys(sentence.text), cites };
  });
}

const withoutHalfPair = (text: string): string => (/[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text);

/**
 * The title a citation carries: the element's own, cut to what the contract allows (its length in UTF-16 code units, as the schema counts it) without splitting a surrogate pair, and none when it is blank.
 * A title the gate cut (`gateCut`) is shortened to the longest start that fits with one ellipsis after it, so the shortened title still shows that it is only a start.
 */
export function citationTitleOf(title: string | undefined, gateCut = false, ends?: ShownEnds): string | undefined {
  if (title === undefined || title.trim() === '') return undefined;
  if (title.length <= ASSISTANT_CITATION_TITLE_MAX) return title;
  if (gateCut) return (ends === undefined ? undefined : endsWithin(ends, ASSISTANT_CITATION_TITLE_MAX)) ?? `${withoutHalfPair(title.slice(0, ASSISTANT_CITATION_TITLE_MAX - 1))}…`;
  return withoutHalfPair(title.slice(0, ASSISTANT_CITATION_TITLE_MAX));
}

const EDGE_JOIN = ' → ';

/** One end of a relationship title as it is shown (its text, then an ellipsis when the gate cut it) in `room` units: the text is shortened first, so the ellipsis stays and nothing of the source text is taken for it. */
function endShown(end: ShownEnds['from'], room: number): string {
  const mark = end.cut ? '…' : '';
  return end.text.length + mark.length <= room ? `${end.text}${mark}` : `${withoutHalfPair(end.text.slice(0, Math.max(0, room - mark.length)))}${mark}`;
}

/** A relationship title made from its parts to at most `max` units, with each end given its share and each cut end keeping its ellipsis; undefined when the head leaves no room. */
function endsWithin(ends: ShownEnds, max: number): string | undefined {
  // the heading is shortened first when it would take the room the ends need: each end keeps at least 16 units
  const head = withoutHalfPair(ends.head.slice(0, Math.max(0, max - EDGE_JOIN.length - 32)));
  const room = max - head.length - EDGE_JOIN.length;
  if (room < 4) return undefined;
  const half = Math.floor(room / 2);
  const size = (end: ShownEnds['from']): number => end.text.length + (end.cut ? 1 : 0);
  const firstRoom = size(ends.from) <= half ? size(ends.from) : size(ends.to) <= half ? room - size(ends.to) : half;
  return `${head}${endShown(ends.from, firstRoom)}${EDGE_JOIN}${endShown(ends.to, room - Math.min(size(ends.from), firstRoom))}`;
}

/** The citation of an element: its title as a citation shows it, and the flag that the gate cut it with the gate's own limit, both from the cut facts recorded with the read the element came from; an element whose facts are none is whole. */
function elementCitation(key: string, element: ElementKey, facts: CutFacts | undefined): { readonly key: string; readonly kind: 'entity' | 'relationship'; readonly ref: ElementKey['ref']; readonly title?: string; readonly titleCut?: { readonly limitBytes: number } } {
  const title = facts === undefined ? citationTitleOf(element.title) : citationTitleOf(facts.shownTitle, true, facts.shownEnds);
  return { key, kind: element.kind, ref: element.ref, ...(title === undefined ? {} : { title }), ...(title === undefined || facts === undefined ? {} : { titleCut: { limitBytes: facts.titleCut.limit } }) };
}

/** The finding of a read as a citation carries it: cut to what the contract allows, with an ellipsis, without splitting a surrogate pair. */
export function findingCitationOf(finding: string): string {
  if (finding.length <= ASSISTANT_READ_FINDING_MAX) return finding;
  const cut = finding.slice(0, ASSISTANT_READ_FINDING_MAX - 1);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

const linesPhrase = (count: number): string => `${count} ${count === 1 ? 'line' : 'lines'}`;
const sentencesPhrase = (count: number): string => `${count} ${count === 1 ? 'sentence' : 'sentences'}`;
const withDegreeCounts = (run: AskRunResult, names?: ReadonlyMap<string, string>): string => {
  const counts = degreeCountsOf(run, names);
  return counts === undefined ? coverageOf(run) : `${coverageOf(run)} · ${counts}`;
};
const findingOf = (read: ReadDone, names?: ReadonlyMap<string, string>): string => (read.typology !== undefined ? linesPhrase(read.typology.length) : read.starter !== undefined ? starterFinding(read.starter) : read.written !== undefined ? `${sentencesPhrase(read.written.sentences.length)}${read.written.notRead > 0 ? `, ${read.written.notRead} ${read.written.notRead === 1 ? 'entry' : 'entries'} not read` : ''}` : read.result === undefined ? 'found nothing' : withDegreeCounts(read.result, names));
const readLine = (key: string, read: ReadDone, names?: ReadonlyMap<string, string>): string => (read.starter?.kind === 'analysis' ? `${key}: analysis of ${read.label ?? read.tool} over the input read: ${findingOf(read, names)}` : `${key}: read of ${read.label ?? read.tool}: ${findingOf(read, names)}`);

/**
 * The lines the model may cite. The elements the reads listed, once each (those of a view keep the view's keys, the reads' are r1, r2, ...): the type and the title as the result gave them (masked as it was asked). A read of the built-in elements tool adds the property values it returned, each with its own cut or masked marker. Then one line for each read, written by the server (s1, s2, ...): what the read found with its count and its quality, so that a sentence can state that a read found nothing and the numbers of the
 * sentence are checked against the line it cites. A read's key is no element: it is in the lines and the checked keys, and a sentence that cites it carries a citation of the kind `read` that holds what the server wrote of that read.
 */
export interface AssembledResults {
  readonly assembled: AssembledText;
  /** The keys of lines that state what a read found or are operator text, and are no element. */
  readonly readKeys: readonly string[];
  /** The lines of the AI notes, `a1`, `a2`, …: model-written text given to the model beside the elements and never a source of the checks, so they are not in `assembled`. */
  readonly noteLines: readonly string[];
  /** For each `a` key, the keys of the elements its sentence rests on: what the key stands for in the checks. */
  readonly noteElements: ReadonlyMap<string, readonly string[]>;
}

/** The key of the line that states what the view shows and what is not yet retrieved: no element, so a sentence about what the view does not show can cite it. */
const VIEW_COVERAGE_KEY = 'c1';

export function assembleResults(reads: readonly ReadDone[], view?: AssembledText, names?: ReadonlyMap<string, string>, viewCoverage?: ReturnType<typeof viewCoverageOf>): AssembledResults {
  const readParts = new Map<string, readonly ReadPart[]>();
  const counts: HostCount[] = [...(view?.counts ?? [])];
  const keys = new Map<string, ElementKey>(view?.keys);
  const lines = new Map<string, string>(view?.lines);
  // an element the view already holds keeps the view's key and its one line
  const seen = new Map<string, string>([...(view?.keys ?? [])].map(([key, held]) => [refId(held.ref as never), key]));
  let carriesPropertyValues = view?.carriesPropertyValues ?? false;
  const dataNames = new Set(view?.dataNames);
  let number = 0;
  // a value a starter read masked has no text, and its line says so; a value of any other read that has none is not shown
  let marksMasked = false;
  const propertyPart = (listed: { readonly node?: GraphNode | undefined }): string => {
    const properties = listed.node === undefined ? undefined : propertiesOf(listed.node.properties, marksMasked);
    for (const name of listed.node === undefined ? [] : namesOfElement(listed.node)) dataNames.add(name);
    if (properties === undefined || properties.text === '') return '';
    carriesPropertyValues ||= properties.carriesValue;
    return ` | ${properties.text}`;
  };
  // what follows a relationship's ends in the line: how the source holds it, its times, its member count and its properties, as the view writes them
  const edgePart = (listed: { readonly edge?: GraphEdge | undefined }, key: string): string => {
    if (listed.edge === undefined) return '';
    for (const name of namesOfElement(listed.edge)) dataNames.add(name);
    const detail = edgeDetailOf(listed.edge, marksMasked);
    carriesPropertyValues ||= detail.carriesValue;
    if (detail.count !== undefined) counts.push({ key, ...detail.count });
    return detail.parts.length === 0 ? '' : ` | ${detail.parts.join(' | ')}`;
  };
  // the reads whose result lists elements and no relationship: their line says so, and a direction is not known from them. A degree read counts relationships in its line, so it is never one of them
  const noRelationship = new Set<number>();
  const propertyKeys = new Map<string, readonly string[]>(view?.propertyKeys);
  const rankedValues = new Map<string, readonly RankedProperty[]>(view?.rankedValues);
  const sentValues = new Map<string, readonly SentValue[]>(view?.sentValues);
  const titledKeys = new Set<string>(view?.titledKeys);
  const readElements = new Map<string, string[]>();
  const relationshipEnds = new Map<string, readonly (readonly [string, string])[]>(view?.relationshipEnds);
  // what the gate cut in the title of each element, recorded from the structured read where the element is listed. The first reading of an element is the only one: a later read that lists it again adds no fact and changes none, so a key's line, checked evidence and citation are always one reading
  const cutFacts = new Map<string, CutFacts>(view?.cutFacts);
  const noteOnly = new Set<string>();
  const keyFor = (id: string, element: ElementKey['ref'], type: string, title: string, facts?: CutFacts): string => {
    const held = seen.get(id);
    if (held !== undefined) return held;
    number += 1;
    const key = `r${number}`;
    seen.set(id, key);
    keys.set(key, 'entityType' in element ? { kind: 'entity', ref: element, title } : { kind: 'relationship', ref: element, title });
    noteOnly.add(key);
    if (facts !== undefined) cutFacts.set(key, facts);
    lines.set(key, 'entityType' in element ? `${key}: ${type}: ${title}` : `${key}: ${title}`);
    if ('entityType' in element) {
      dataNames.add(type);
      sentValues.set(key, sentValuesOf([], title, facts?.titleCut));
      titledKeys.add(key);
    }
    return key;
  };
  // the sentences of the person's AI notes: each with a key of its own and the elements it rests on, which keep the keys of the elements of the reads. Reads are recorded in the order they were made, notes included, so the first reading of an element supplies its line, evidence and citation
  let noteNumber = 0;
  const noteLines: string[] = [];
  const noteElements = new Map<string, readonly string[]>();
  reads.forEach((read, readIndex) => {
    marksMasked = read.starter !== undefined;
    const listedOfRead = read.result === undefined ? read.starter?.listed : listedElements(read.result);
    if (read.result?.templateId !== 'degree-preview' && listedOfRead !== undefined && listedOfRead.size > 0 && ![...listedOfRead.values()].some((item) => !('entityType' in item.element))) noRelationship.add(readIndex);
    const listedKeys: string[] = [];
    readElements.set(`s${readIndex + 1}`, listedKeys);
    // the line of an element and what the checks hold of its values, written from what the read listed under the title the key already has
    const write = (key: string, listed: Listed, title: string): void => {
      if ('entityType' in listed.element) dataNames.add(listed.type);
      lines.set(key, 'entityType' in listed.element ? `${key}: ${listed.type}: ${title}${(listed.node?.display.truncated ?? listed.titleCut) === undefined ? '' : ` ${cutMark((listed.node?.display.truncated ?? listed.titleCut)?.limit ?? 0)}`}${propertyPart(listed)}` : `${key}: ${title}${edgePart(listed, key)}`);
      if (listed.edge !== undefined) relationshipEnds.set(key, [[listed.edge.from.entityType, listed.edge.from.stableId], [listed.edge.to.entityType, listed.edge.to.stableId]]);
      const held = listed.node ?? listed.edge;
      if (held !== undefined) {
        propertyKeys.set(key, valueKeysOf(held.properties));
        rankedValues.set(key, rankedOf(held.properties));
        sentValues.set(key, sentValuesOf(held.properties, listed.node === undefined ? undefined : title, listed.node?.display.truncated));
        if (listed.node !== undefined) titledKeys.add(key);
        else titledKeys.delete(key);
      } else if ('entityType' in listed.element) {
        sentValues.set(key, sentValuesOf([], title, listed.titleCut));
        titledKeys.add(key);
      }
    };
    // what a read by key adds to the line of an element that is already held, with the values the checks hold for it
    const extend = (key: string, listed: Listed): void => {
      const held = listed.node ?? listed.edge;
      if (held === undefined) return;
      for (const name of namesOfElement(held)) dataNames.add(name);
      const segment = listed.node !== undefined ? propertiesOf(listed.node.properties, true).text : edgeDetailOf(listed.edge as GraphEdge, true).parts.join(' | ');
      const line = lines.get(key) ?? '';
      if (segment !== '' && !line.includes(segment)) lines.set(key, `${line} | read by key: ${segment}`);
      const detail = listed.edge === undefined ? undefined : edgeDetailOf(listed.edge, true);
      carriesPropertyValues ||= detail?.carriesValue ?? propertiesOf(listed.node?.properties ?? [], true).carriesValue;
      // a count the line already holds stays; a different one (another figure or another quality) is added beside it, so that every figure the line writes has its own label in the evidence
      if (detail?.count !== undefined && !counts.some((count) => count.key === key && JSON.stringify(count.label) === JSON.stringify(detail.count?.label))) counts.push({ key, ...detail.count });
      propertyKeys.set(key, [...new Set([...(propertyKeys.get(key) ?? []), ...valueKeysOf(held.properties)])]);
      const fresh = rankedOf(held.properties);
      rankedValues.set(key, [...(rankedValues.get(key) ?? []).filter((old) => !fresh.some((value) => value.key === old.key)), ...fresh]);
      const known = sentValues.get(key) ?? [];
      const seenValue = new Set(known.map((value) => JSON.stringify(value)));
      sentValues.set(key, [...known, ...sentValuesOf(held.properties).filter((value) => !seenValue.has(JSON.stringify(value)))]);
    };
    for (const [id, listed] of listedOfRead ?? []) {
      if (seen.has(id)) {
        const held = seen.get(id);
        if (held !== undefined && held !== '') {
          listedKeys.push(held);
          // an element the person already holds keeps its key, its line and its title with the cut mark; a read that adds fields (a starter read, which reads the whole element) adds what it returned that the line did not hold
          const holder = listed.node ?? listed.edge;
          if (holder !== undefined) {
            if (noteOnly.has(held)) {
              // a key a note made holds a title and nothing else: a later read of the same element with the same title adds what it projected (properties, times, member count) to that key; another title adds nothing, whatever the read
              if (keys.get(held)?.title === listed.title) {
                noteOnly.delete(held);
                if (read.starter !== undefined) extend(held, listed);
                else {
                  lines.set(held, `${lines.get(held) ?? ''}${listed.node === undefined ? edgePart(listed, held) : propertyPart(listed)}`);
                  if (listed.edge !== undefined) relationshipEnds.set(held, [[listed.edge.from.entityType, listed.edge.from.stableId], [listed.edge.to.entityType, listed.edge.to.stableId]]);
                  propertyKeys.set(held, valueKeysOf(holder.properties));
                  rankedValues.set(held, rankedOf(holder.properties));
                  sentValues.set(held, [...(sentValues.get(held) ?? []), ...sentValuesOf(holder.properties)]);
                }
              }
            } else if (read.starter !== undefined) extend(held, listed);
          }
        }
        continue;
      }
      seen.set(id, '');
      number += 1;
      const key = `r${number}`;
      seen.set(id, key);
      // the title the result gave, masked as it was asked, goes with the key: an element the person has not drawn is still named
      if (listed.titleCut !== undefined) cutFacts.set(key, { title: listed.title, shownTitle: listed.shownTitle ?? listed.title, titleCut: listed.titleCut, ...(listed.shownEnds === undefined ? {} : { shownEnds: listed.shownEnds }) });
      keys.set(key, 'entityType' in listed.element ? { kind: 'entity', ref: listed.element, title: listed.title } : { kind: 'relationship', ref: listed.element, title: listed.title });
      write(key, listed, listed.title);
      listedKeys.push(key);
    }
    for (const sentence of read.written?.sentences ?? []) {
      noteNumber += 1;
      const key = `a${noteNumber}`;
      const rests = [...new Set(sentence.citations.map((citation) => {
        const named = (text: string): string => (citation.kind === 'relationship' ? `${citation.type}: ${text}` : text);
        const facts: CutFacts | undefined = citation.titleCut === undefined ? undefined : { title: named(citation.title), shownTitle: named(citation.shownTitle ?? citation.title), titleCut: citation.titleCut, ...(citation.ends === undefined || citation.kind !== 'relationship' ? {} : { shownEnds: { head: `${citation.type}: `, ...citation.ends } }) };
        return keyFor(refId(citation.ref as never), citation.ref as ElementKey['ref'], citation.type, named(citation.title), facts);
      }))];
      noteElements.set(key, rests);
      noteLines.push(`${key}: ${sentence.text}${rests.length === 0 ? '' : ` (rests on ${rests.join(', ')})`}`);
    }
  });
  // the lines of the typology: operator text, each with a key of its own that is no element
  let typologyNumber = 0;
  const typologyKeys: string[] = [];
  const typology: HostTypology[] = [];
  for (const read of reads) {
    for (const line of read.typology ?? []) {
      typologyNumber += 1;
      const key = `t${typologyNumber}`;
      typologyKeys.push(key);
      lines.set(key, `${key}: ${line}`);
      typology.push({ key, line: `${key}: ${line}` });
    }
  }
  const statedRemainders = new Map<string, TypedRemainder>();
  const coverageKeys = viewCoverage === undefined ? [] : [VIEW_COVERAGE_KEY];
  if (viewCoverage !== undefined) {
    lines.set(VIEW_COVERAGE_KEY, `${VIEW_COVERAGE_KEY}: view coverage: ${viewCoverage.text}`);
    statedRemainders.set(VIEW_COVERAGE_KEY, viewCoverage.remainder);
  }
  const readKeys = [...coverageKeys, ...reads.map((_, index) => `s${index + 1}`), ...typologyKeys];
  reads.forEach((read, index) => {
    lines.set(`s${index + 1}`, `${readLine(`s${index + 1}`, read, names)}${noRelationship.has(index) ? ' · no relationship listed' : ''}`);
    const inexact = read.result === undefined ? undefined : inexactCountOf(read.result);
    // a file query states a count of rows and no remainder: the count is the label of its line, as the run gives it
    if (read.result?.templateId === 'file-query' && read.result.result.count.quality !== 'exact') counts.push({ key: `s${index + 1}`, label: countLabelOf(read.result.result.count), ...(inexact === undefined || inexact === 'unknown' ? {} : { phrase: inexact.phrase }) });
    const remainder = read.result === undefined ? undefined : remainderOf(read.result);
    if (remainder !== undefined) statedRemainders.set(`s${index + 1}`, remainder);
    // the types a degree preview counts by are shown to the person, whether an element of them is listed or not
    if (read.result?.templateId === 'degree-preview') {
      for (const entry of read.result.result.byNeighborType) dataNames.add(names?.get(entry.entityType) ?? entry.entityType);
    }
    if (read.starter !== undefined) counts.push(...starterCounts(read.starter, `s${index + 1}`));
    if (read.starter?.kind === 'analysis') readParts.set(`s${index + 1}`, read.starter.examined);
  });
  // the findings of an analysis: one line each after the reads' own lines, citing by their keys the elements the finding names; an element no line holds yet is given a key, as a note's is
  const findingKeys: string[] = [];
  const scored = new Set<string>();
  for (const read of reads) {
    if (read.starter?.kind !== 'analysis') continue;
    for (const finding of read.starter.findings) {
      const key = `s${reads.length + findingKeys.length + 1}`;
      findingKeys.push(key);
      readParts.set(key, read.starter.examined);
      const keyOf = (ref: ElementRef | EdgeRef): string => {
        const id = refId(ref);
        const held = seen.get(id);
        if (held !== undefined && held !== '') return held;
        seen.delete(id);
        return 'entityType' in ref ? keyFor(id, ref, ref.entityType, ref.stableId) : keyFor(id, ref, 'stableId' in ref ? ref.type : 'aggregate' in ref ? ref.aggregate.type : ref.derived.ruleId, 'stableId' in ref ? `${ref.type}: ${ref.from} to ${ref.to}` : 'aggregate' in ref ? `${ref.aggregate.type}: ${ref.aggregate.from.stableId} to ${ref.aggregate.to.stableId}` : `${ref.derived.ruleId}: ${ref.derived.from.stableId} to ${ref.derived.to.stableId}`);
      };
      const nodeKeys = finding.nodes.map(keyOf);
      const edgeKeys = finding.edges.map(keyOf);
      readElements.set(key, [...nodeKeys, ...edgeKeys]);
      lines.set(key, `${key}: ${finding.words}: ${nodeKeys.join(', ')}${edgeKeys.length === 0 ? '' : ` by ${edgeKeys.join(', ')}`}${finding.through === 0 ? '' : ` and ${finding.through === 1 ? 'one link' : `${figure(finding.through)} links`} through an intermediary`}`);
      for (const value of finding.figures) counts.push({ key, label: { quality: 'exact', value, scope: 'input' } });
      counts.push(...analysisFindingCounts(finding, key));
      const { ranked } = finding;
      const [node] = nodeKeys;
      const scoredKey = node === undefined || ranked === undefined ? '' : `${node}\u0000${ranked.measure}`;
      // a property of the source with the measure's name keeps its value and its line: the score stays on the finding line only
      const fromSource = ranked !== undefined && node !== undefined && !scored.has(scoredKey) && (sentValues.get(node) ?? []).some((value) => value.key === ranked.measure);
      if (ranked !== undefined && node !== undefined && !fromSource) {
        // the score is sent on the node's own line as a value of the analysis, so that the checks compare it as they compare any value the line sends; a later ranking by the same measure replaces it
        const score: GraphProperty = { key: ranked.measure, dataClass: 'number', masked: false, value: Number(ranked.score) };
        const [head = '', ...segments] = (lines.get(node) ?? '').split(' | ');
        lines.set(node, [head, ...segments.filter((segment) => !segment.startsWith(`analysis: ${ranked.measure}: `)), `analysis: ${propertiesOf([score]).text}`].join(' | '));
        scored.add(scoredKey);
        rankedValues.set(node, [...(rankedValues.get(node) ?? []).filter((value) => value.key !== ranked.measure), ...rankedOf([score])]);
        sentValues.set(node, [...(sentValues.get(node) ?? []).filter((value) => value.key !== ranked.measure), ...sentValuesOf([score])]);
        propertyKeys.set(node, [...new Set([...(propertyKeys.get(node) ?? []), ranked.measure])]);
      }
    }
  }
  return { assembled: { text: [...lines.values()].join('\n'), keys, lines, counts, scored, dataNames, readLineKeys: [...reads.map((_, index) => `s${index + 1}`), ...findingKeys], statedRemainders, ...(readParts.size === 0 ? {} : { readParts }), typology, carriesPropertyValues, propertyKeys, readElements, relationshipEnds, rankedValues, sentValues, ...(cutFacts.size === 0 ? {} : { cutFacts }), titledKeys }, readKeys: [...readKeys, ...findingKeys], noteLines, noteElements };
}

const NOTES_HEADING = "Sentences written by a model: the AI notes the person copied into this investigation's draft, or an AI case summary drafted for this turn (each lists the elements it rests on; cite those elements, or its a key, and never copy a name, a figure or a claim from it that the elements do not state)";

const valuesOf = (message: string, assembled: AssembledText, coverage: string, context?: string, noteLines: readonly string[] = []): string => `Question:\n${message}\n\nWhat the reads returned (cite an s line to state what a read found, including that it found nothing; a t line is a line of the product's list of shapes of money movement, which may be cited to name a shape):\n${assembled.text}${noteLines.length === 0 ? '' : `\n\n${NOTES_HEADING}:\n${noteLines.join('\n')}`}\n\nCoverage:\n${coverage}${context === undefined ? '' : `\n\nEarlier turns of this conversation, given only so that the question can be placed (their keys, such as c1, are not elements in view and are never cited):\n${context}`}`;

export interface AnswerBasis {
  readonly assembled: AssembledText;
  readonly readKeys: readonly string[];
  readonly noteLines: readonly string[];
  readonly noteElements: ReadonlyMap<string, readonly string[]>;
  readonly coverage: string;
  /** The text of the line `c1`, when the turn has a view: what its citation shows. */
  readonly viewCoverage?: string;
  readonly typeLines: ReturnType<typeof typeLinesOf>;
  readonly checkedText: CutAwareText;
}

/** What an answer is checked against: the lines the reads returned, the coverage the server writes for them, the type descriptions in play and the text the checks read; undefined when the reads returned nothing to cite. */
/** The display name of each entity type of the source, for the lines that name the type of the elements a count is of. */
export const typeNamesOf = (request: { readonly typeDescriptions?: (sourceId: string) => { readonly entityTypes: readonly { readonly type: string; readonly displayName: string }[] } }, sourceId: string): ReadonlyMap<string, string> =>
  new Map((request.typeDescriptions?.(sourceId).entityTypes ?? []).map((entity) => [entity.type, entity.displayName]));

export function answerBasisOf(input: Pick<ToolAnswerInput, 'reads' | 'view' | 'scope' | 'message'>): AnswerBasis | undefined {
  const names = typeNamesOf(input.scope.request, input.scope.sourceId);
  const viewCoverage = input.view === undefined ? undefined : viewCoverageOf(input.view.reading, names);
  const { assembled, readKeys, noteLines, noteElements } = assembleResults(input.reads, input.view?.assembled, names, viewCoverage);
  if (assembled.keys.size === 0 && readKeys.length === 0) return undefined;
  const coverage = [...(input.view === undefined ? [] : [`view: ${retrievalLine(input.view.reading)}`]), ...input.reads.map((read, index) => `read ${index + 1}, ${read.tool}: ${findingOf(read, names)}`)].join('; ');
  const typeLines = typeLinesOf(input.scope.request.typeDescriptions?.(input.scope.sourceId), assembled, input.message, input.scope.askedTypes, input.scope.contextTypes);
  const hidden = input.scope.request.hiddenTypes?.(input.scope.sourceId);
  const checkedText = { ...checkedTextOf(assembled, undefined, descriptionsOf(typeLines), ASSISTANT_CHECKS), withheld: hidden === undefined ? undefined : withheldNamesOf(hidden.names, [input.message, ...(input.scope.askedBefore ?? []), ...dataOf(assembled, input.scope.request.typeDescriptions?.(input.scope.sourceId))]) };
  return { assembled, readKeys, noteLines, noteElements, coverage, ...(viewCoverage === undefined ? {} : { viewCoverage: viewCoverage.text }), typeLines, checkedText };
}

interface DraftContext {
  readonly drafted: DraftedOrAlternative;
  readonly basis: AnswerBasis;
  readonly input: Pick<ToolAnswerInput, 'reads' | 'scope'>;
  readonly modelRef: string;
  readonly keptRows: readonly number[];
  readonly lastNames: readonly string[] | undefined;
}

/** The outcome of an answer for what the model drafted and the checks kept. */
export function outcomeOfDraft(context: DraftContext): ToolAnswerOutcome {
  const { drafted, basis, input, modelRef, keptRows, lastNames } = context;
  const { assembled, coverage, typeLines } = basis;
  switch (drafted.status) {
    case 'alternative': {
      const asked = noDescriptionReplyOf(drafted.text, typeLines);
      if (asked === undefined) return { kind: 'unsupported', calls: drafted.calls };
      const alone = undescribedOf(asked, typeLines);
      return { kind: 'noDescription', sentence: noDescriptionSentence(alone), names: alone, calls: drafted.calls };
    }
    case 'tooLarge':
      return { kind: 'limit', limit: 'input', calls: drafted.calls };
    case 'timeLimit':
      return { kind: 'limit', limit: 'time', calls: drafted.calls };
    case 'failed':
      return drafted.kind === 'format' ? { kind: 'unsupported', calls: drafted.calls } : { kind: 'failed', why: failureOf(drafted.kind), calls: drafted.calls };
    case 'drafted': {
      const fixed = undescribedOf(drafted.noDescription === undefined ? undefined : lastNames, typeLines);
      if (drafted.sentences.length === 0 || drafted.verdictFound) return fixed.length > 0 ? { kind: 'noDescription', sentence: noDescriptionSentence(fixed), names: fixed, calls: drafted.calls } : { kind: 'unsupported', calls: drafted.calls };
      if (drafted.table !== undefined) {
        const draft = drafted.table;
        const rows = keptRows.flatMap((index) => (draft.rows[index] === undefined ? [] : [draft.rows[index]]));
        const shown = rows.slice(0, ASSISTANT_TABLE_ROWS_MAX).map((row) => ({ cells: [...row.cells], cites: [...row.cites] }));
        const cut = rows.length - shown.length;
        const tableCited = [...new Set(shown.flatMap((row) => row.cites))];
        const tableCitations = tableCited.flatMap((key) => {
          const element = assembled.keys.get(key);
          return element === undefined ? [] : [elementCitation(key, element, assembled.cutFacts?.get(key))];
        });
        const subject = subjectTypeOf(shown, assembled);
        const plural = subjectPluralOf(subject, input.scope.request.typeDescriptions?.(input.scope.sourceId));
        // one read that listed every row's first element, from an expand of one titled element: the title of that element
        const withResult = input.reads.filter((read) => read.result !== undefined);
        const only = withResult.length === 1 ? withResult[0] : undefined;
        const readIndex = only === undefined ? -1 : input.reads.indexOf(only);
        const listed = assembled.readElements?.get(`s${readIndex + 1}`);
        let anchorTitle: string | undefined;
        if (only?.result?.templateId === 'expand' && listed !== undefined && shown.every((row) => row.cites[0] !== undefined && listed.includes(row.cites[0]))) {
          const anchorId = refId(only.result.result.ref);
          const anchor = listedElements(only.result)?.get(anchorId);
          anchorTitle = citationTitleOf(anchor?.title);
        }
        const title = tableTitle(plural, shown.length, anchorTitle);
        let shownOf: string;
        const ofSubject = (key: string): boolean => subject === undefined || subjectTypeOf([{ cites: [key] }], assembled)?.text === subject.text;
        // the count of a set is said only of a set the rows (shown and cut) are known to come from: the elements the one read listed, else the elements the reads returned, of the type of the rows
        // an expand lists its anchor first, and its count is of the neighbours: the rows are counted against the neighbours only
        const counted = listed === undefined ? undefined : only?.result?.templateId === 'expand' ? listed.slice(1) : listed;
        const fromListed = counted === undefined ? undefined : exactSetCount(rows, counted.filter(ofSubject));
        const fromReads = fromListed !== undefined ? undefined : exactSetCount(rows, [...assembled.keys.keys()].filter(ofSubject));
        if (only?.result !== undefined && listed !== undefined && subject !== undefined && fromListed !== undefined && listed.every(ofSubject)) {
          // the read's own count is of the subject type only when the read listed nothing else, and it is no less than the rows it is said of
          const count = countOf(only.result);
          shownOf = count.value === undefined || count.value < rows.length ? `${shown.length} ${plural.toLowerCase()} read shown · the count is not known` : `${shown.length} of ${count.value} ${plural.toLowerCase()} read shown · ${count.quality === 'lowerBound' ? 'lower bound' : count.quality}`;
        } else if (fromListed !== undefined || fromReads !== undefined) {
          shownOf = `${shown.length} of ${fromListed ?? fromReads} ${plural.toLowerCase()} read shown · exact`;
        } else {
          shownOf = `${shown.length} ${plural.toLowerCase()} read shown · the count is not known`;
        }
        const droppedRows = draft.rows.length - rows.length + draft.uncited;
        const note = noteOfTable({ columns: draft.columns, rows: shown, lines: basis.checkedText.lines, elements: assembled.keys, descriptions: input.scope.request.typeDescriptions?.(input.scope.sourceId) });
        return { kind: 'table', provenance: provenanceOf(assembled), table: { title, columns: [...draft.columns], rows: shown, note, ...tableFactsOf(subject, unitsOfTable({ columns: draft.columns, rows: shown, lines: basis.checkedText.lines, elements: assembled.keys, descriptions: input.scope.request.typeDescriptions?.(input.scope.sourceId) }), anchorTitle), ...(droppedRows > 0 ? { droppedRows } : {}), ...(cut > 0 ? { moreNotShown: cut } : {}) }, citations: tableCitations, coverage: { retrieval: coverage, summary: shownOf }, model: modelRef, calls: drafted.calls, ...(fixed.length === 0 ? {} : { noDescription: noDescriptionSentence(fixed) }) };
      }
      const cited = new Set(drafted.sentences.flatMap((sentence) => sentence.cites));
      const citations = [...cited].flatMap((key) => {
        const element = assembled.keys.get(key);
        return element === undefined ? [] : [elementCitation(key, element, assembled.cutFacts?.get(key))];
      });
      // a cite to a read line (`s1`) is no element: the server writes what that read found, as a marker of its own beside the sentence
      const names = typeNamesOf(input.scope.request, input.scope.sourceId);
      const readCitations = [...cited].flatMap((key) => {
        if (key === VIEW_COVERAGE_KEY && basis.viewCoverage !== undefined) return [{ key, kind: 'read' as const, label: 'View coverage', finding: findingCitationOf(basis.viewCoverage) }];
        const index = /^s(\d+)$/.exec(key)?.[1];
        const read = index === undefined ? undefined : input.reads[Number(index) - 1];
        return read === undefined ? [] : [{ key, kind: 'read' as const, label: citationTitleOf(read.label ?? read.tool) ?? read.tool, finding: findingCitationOf(findingOf(read, names)) }];
      });
      const withDescriptions = [...citations, ...descriptionCitationsOf(drafted.sentences, typeLines), ...readCitations];
      return { kind: 'sentences', provenance: provenanceOf(assembled), sentences: drafted.sentences, citations: withDescriptions, coverage: { retrieval: coverage, summary: `The answer cites ${citations.length} of the ${assembled.keys.size} elements the reads returned.` }, model: modelRef, calls: drafted.calls, ...(fixed.length === 0 ? {} : { noDescription: noDescriptionSentence(fixed) }) };
    }
    default: {
      const unreachable: never = drafted;
      return unreachable;
    }
  }
}
