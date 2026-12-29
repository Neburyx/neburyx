import { isServerSentence } from './server-sentences.js';
import { holdsNumber, statesNumber } from '../case-summary/notes-rule.js';
import { SCREENING_LINE, sameAllowance, type AssistantThreadResponse, type EdgeRef, type ElementRef, type ReadAnswer, type StoredAnswer, type StoredCheckResult, type StoredElements, type StoredTurnText } from '@neburyx/contracts';
import { ACCESS_UNCHECKED_CAUSE, type AssistantThreadRead } from './thread-store.js';

type StoredItem = StoredAnswer['blocks'][number] extends infer Block ? (Block extends { readonly items: readonly (infer Item)[] } ? Item : never) : never;
type ReadItem = ReadAnswer['blocks'][number] extends infer Block ? (Block extends { readonly items: readonly { readonly item: infer Item }[] } ? Item : never) : never;

const WITHHELD = { state: 'withheld' } as const;

/**
 * What a read may send of one item of a stored answer. Under the mask an item that may hold a sensitive value is withheld, so that no text of it leaves: that is every item of a turn whose sensitivity version is not known to be the current one,
 * and every `unbound` item; an item that is bound is sent as segments (never with a value: the panel draws it from the element read again under the current mask), and a frozen one as stored. With the mask off
 * every item is sent as stored.
 */
function presentItem(item: { readonly form: string; readonly text?: string; readonly segments?: readonly unknown[] }, maskNow: boolean, verified: boolean): ReadItem {
  if (maskNow && !verified) return WITHHELD;
  if (item.form === 'bound') return { state: 'segments', segments: (item.segments ?? []) as never };
  // an unbound item is never sent under the mask, whatever mask it was written under
  if (maskNow && item.form === 'unbound') return WITHHELD;
  return { state: 'text', text: item.text ?? '' };
}

type StoredAskBlock = Extract<StoredAnswer['blocks'][number], { kind: 'ask-result' }>;
type ReadAskBlock = Extract<ReadAnswer['blocks'][number], { kind: 'ask-result' }>;

/**
 * A stored result as a read sends it: counts, references and the typed values as stored; a frozen text (the masked rows of a result written with the mask on) is withheld, as a frozen sentence is, when the mask is on and the sensitivity of the mapping is not known
 * to be the one it was written under, since a title that was public then may be sensitive now.
 */
function presentAskResult(block: StoredAskBlock, withhold: boolean, uncounted: boolean): ReadAskBlock {
  const { omitted, ...shown } = block;
  const hide = <T extends { readonly form: string }>(item: T): T | { readonly form: 'withheld' } => (withhold && item.form === 'frozen' ? { form: 'withheld' } : item);
  return {
    ...shown,
    ...(uncounted ? {} : { omitted }),
    rows: block.rows.map(hide),
    lines: block.lines.map((entry) => (entry.item === undefined ? entry : { ...entry, item: hide(entry.item) })),
    paths: block.paths.map((entry) => ({ ...entry, steps: entry.steps.map((step) => ({ ...step, from: hide(step.from), to: hide(step.to) })) })),
  } as ReadAskBlock;
}

function presentAnswer(answer: StoredAnswer | undefined, maskNow: boolean, verified: boolean, uncounted: boolean): ReadAnswer | undefined {
  if (answer === undefined) return undefined;
  const item = (value: Parameters<typeof presentItem>[0]) => presentItem(value, maskNow, verified);
  const labelOf = (value: Parameters<typeof presentItem>[0]) => {
    const shown = item(value);
    return shown.state === 'segments' ? WITHHELD : shown;
  };
  return {
    ...(answer.model === undefined ? {} : { model: answer.model }),
    ...(answer.coverage === undefined ? {} : { coverage: answer.coverage }),
    ...(answer.screeningOnly === true ? { screeningOnly: true as const } : {}),
    ...(answer.screenings === undefined ? {} : { screenings: answer.screenings.map(({ screeningId, variant }) => ({ screeningId, line: SCREENING_LINE, ...(variant === undefined ? {} : { variant }) })) }),
    blocks: answer.blocks.map((block): ReadAnswer['blocks'][number] => {
      if (block.kind === 'sentences') return { kind: 'sentences', items: block.items.map((sentence: StoredItem & { readonly cites: readonly unknown[] }) => ({ item: item(sentence), cites: sentence.cites as never })) };
      if (block.kind === 'ask-result') return presentAskResult(block, maskNow && !verified, uncounted);
      if (block.kind === 'list') return { kind: 'list', ...(block.label === undefined ? {} : { label: labelOf(block.label) }), items: block.items.map((entry: StoredItem & { readonly cites: readonly unknown[] }) => ({ item: item(entry), cites: entry.cites as never })) };
      if (block.kind === 'table') {
        const { caption, units, droppedRows, moreNotShown } = block;
        // the anchor is a title of the source like a label: sent as stored only when nothing sensitive can be in it, withheld under the mask otherwise
        const anchor = caption?.anchor === undefined ? undefined : labelOf(caption.anchor);
        return {
          kind: 'table',
          ...(caption === undefined ? {} : { caption: { ...(caption.subject === undefined ? {} : { subject: caption.subject }), ...(anchor === undefined ? {} : { anchor }) } }),
          ...(units === undefined ? {} : { units }),
          ...(droppedRows === undefined ? {} : { droppedRows }),
          ...(moreNotShown === undefined ? {} : { moreNotShown }),
          columns: block.columns.map(labelOf),
          rows: block.rows.map((row) => ({ cells: row.cells.map(item), cites: row.cites })),
        };
      }
      return { kind: 'refusal', sentence: labelOf(block.sentence), ...(block.overview === undefined ? {} : { overview: block.overview.map((sentence) => ({ item: item(sentence), cites: sentence.cites })) }) };
    }),
  };
}

/** Whether the thread holds a turn known to have been written with the mask off, which a person the policy masks is shown less of. A turn that kept no mask is not known to be one. */
export const holdsUnmaskedTurns = (read: AssistantThreadRead): boolean => read.turns.some(({ stored }) => stored?.maskOn === false);

type Ref = ElementRef | EdgeRef;
type HeldTurn = AssistantThreadRead['turns'][number];
type Block = StoredAnswer['blocks'][number];
type Sentence = Extract<Block, { kind: 'sentences' }>['items'][number];

const sentenceRefs = ({ cites, ...item }: Sentence): Ref[] => [...cites, ...(item.form === 'bound' ? item.segments.flatMap((segment) => ('element' in segment ? [segment.element] : [])) : [])];

function cardRefs(block: StoredAskBlock): Ref[] {
  const refOf = (item: { readonly form: string; readonly ref?: Ref } | undefined): Ref[] => (item?.ref === undefined ? [] : [item.ref]);
  return [
    ...block.rows.flatMap(refOf),
    ...block.lines.flatMap((line) => refOf(line.item)),
    ...block.paths.flatMap((path) => path.steps.flatMap((step) => [...refOf(step.from), ...refOf(step.to)])),
    ...block.notices.flatMap((notice) => (notice.code === 'supernodesSkipped' ? notice.entities : [])),
  ];
}

function blockRefs(block: Block): Ref[] {
  if (block.kind === 'sentences' || block.kind === 'list') return block.items.flatMap(sentenceRefs);
  if (block.kind === 'ask-result') return cardRefs(block);
  if (block.kind === 'table') return block.rows.flatMap((row) => [...row.cites, ...row.cells.flatMap((cell) => (cell.form === 'bound' ? cell.segments.flatMap((segment) => ('element' in segment ? [segment.element] : [])) : []))]);
  return (block.overview ?? []).flatMap(sentenceRefs);
}

/** Everything a stored turn holds of its source: what it ran over, what it cited and every element its stored answer names. */
export function elementsOfTurn({ held, stored }: Pick<HeldTurn, 'held' | 'stored'>): StoredElements {
  return storedElementsOf([...(held?.entities.map((entity) => entity.ref) ?? []), ...(held?.citationRefs ?? []), ...(stored?.answer?.blocks.flatMap(blockRefs) ?? [])]);
}

/** References as the stored check takes them. */
export function storedElementsOf(refs: readonly Ref[]): StoredElements {
  return {
    entities: refs.filter((ref): ref is ElementRef => 'entityType' in ref),
    relationships: refs.filter((ref): ref is EdgeRef => !('entityType' in ref)),
  };
}

interface Words {
  readonly form: string;
  readonly text?: string;
  readonly segments?: readonly unknown[];
}

/** The words written of an item: its text, or what stands between the values bound into it. */
const wordsOf = (item: Words): string => (item.form === 'bound' ? (item.segments ?? []).map((segment) => (typeof segment === 'object' && segment !== null && 'literal' in segment ? String(segment.literal) : ' ')).join('') : (item.text ?? ''));

const itemStatesNumber = (item: Words, cites: readonly unknown[]): boolean => statesNumber(wordsOf(item), cites as readonly Ref[]);

/** A result card without what no read can check: what the masking froze as text, and every path, since its relationships keep no reference. */
function referencedOnly(card: StoredAskBlock): { readonly card: StoredAskBlock; readonly dropped: boolean } {
  const rows = card.rows.filter((row) => row.form !== 'frozen');
  const lines = card.lines.filter((line) => line.item?.form !== 'frozen');
  return { card: { ...card, rows, lines, paths: [] }, dropped: rows.length < card.rows.length || lines.length < card.lines.length || card.paths.length > 0 };
}

/** The refusal of a value of another type (`valueNotFitSentence`) names the element by its title, which no reference names. */
const TITLED_REFUSAL = /; this question needs an? [^;]+\. (?:Nothing was run|That step was not run; the results above stand)\.$/;

/** Whether a sentence of the server's own in this answer names an element by its title. */
export const holdsTitledRefusal = (answer: StoredAnswer): boolean => answer.blocks.some((block) => block.kind === 'refusal' && TITLED_REFUSAL.test(wordsOf(block.sentence)));

/**
 * A stored answer as it may be drawn for a person whose access hides a type: without the figures that count elements it does not hold, without what the model wrote that states a number or cites no element, and without text of an element or a
 * relationship that no reference names, since none of these can be checked against the source. Without `prose`, nothing the model wrote stays. The server's own sentences stay. `undefined` where nothing is left; `leftOut` where something of the answer was taken out.
 */
function withoutUnchecked(answer: StoredAnswer, prose: boolean): { readonly answer?: StoredAnswer; readonly leftOut: boolean } {
  let leftOut = false;
  const checkable = <T extends Words & { readonly cites: readonly unknown[]; readonly by?: string }>(item: T): boolean => {
    const kept = isServerSentence(item) || (prose && item.cites.length > 0 && !itemStatesNumber(item, item.cites));
    leftOut ||= !kept;
    return kept;
  };
  const blocks = answer.blocks.flatMap((block): Block[] => {
    if (block.kind === 'sentences') {
      const items = block.items.filter(checkable);
      return items.length === 0 ? [] : [{ ...block, items }];
    }
    if (block.kind === 'list') {
      const { label, ...rest } = block;
      const items = block.items.filter(checkable);
      const labelled = label !== undefined && prose && !holdsNumber(wordsOf(label));
      leftOut ||= label !== undefined && !labelled;
      return items.length === 0 ? [] : [{ ...rest, ...(labelled ? { label } : {}), items }];
    }
    if (block.kind === 'table') {
      // the anchor is the title of an element the table was listed from, which no reference names
      const { droppedRows: _dropped, moreNotShown: _more, caption, ...table } = block;
      const headed = prose && !table.columns.some((column) => holdsNumber(wordsOf(column)));
      const rows = headed ? table.rows.filter((row) => row.cites.length > 0 && !row.cells.some((cell) => itemStatesNumber(cell, row.cites))) : [];
      leftOut ||= rows.length < table.rows.length;
      return rows.length === 0 ? [] : [{ ...table, ...(caption === undefined ? {} : { caption: caption.subject === undefined ? {} : { subject: caption.subject } }), rows }];
    }
    if (block.kind === 'ask-result') {
      const { card: referenced, dropped } = referencedOnly(block);
      leftOut ||= dropped;
      const { count: _count, listed: _listed, pathCut: _pathCut, noticeTotals: _totals, stop: _stop, ...card } = referenced;
      return [{ ...card, omitted: { rows: 0, paths: 0, lines: 0, noticeEntries: 0 }, noticeTotals: [], lines: card.lines.flatMap(({ count: _lineCount, shown: _shown, more: _moreRows, ...line }) => (line.item === undefined ? [] : [line])) }];
    }
    const { overview, ...refusal } = block;
    const kept = overview?.filter(checkable) ?? [];
    if (TITLED_REFUSAL.test(wordsOf(refusal.sentence))) {
      leftOut = true;
      return kept.length === 0 ? [] : [{ kind: 'sentences', items: kept }];
    }
    return [{ ...refusal, ...(kept.length === 0 ? {} : { overview: kept }) }];
  });
  const { coverage: _coverage, ...rest } = answer;
  // the line of a screening is the server's own, so it stays though every block went
  return { ...(blocks.length === 0 && (rest.screenings?.length ?? 0) === 0 ? {} : { answer: { ...rest, blocks } }), leftOut };
}

/** What the application said of the turns it was asked about: the source they were made on, whether the person's access hides a type, and each turn's own check. */
export interface TurnChecks {
  readonly sourceChanged: boolean;
  readonly restricted: boolean;
  readonly of: ReadonlyMap<string, StoredCheckResult>;
  /** The same of what the model of each turn's answer was given, for a turn that keeps a list. */
  readonly givenOf?: ReadonlyMap<string, StoredCheckResult>;
}

/** Whether the model's words of a turn may be drawn where a type is hidden: every element its model was given is known and still reads. */
export const givenReads = (id: string, answer: StoredAnswer, checks: TurnChecks): boolean => answer.given !== undefined && (answer.given.length === 0 || checks.givenOf?.get(id) === 'checked');

/**
 * The thread as it is sent: each turn with its question as typed (the person's own text; the mask does not change it) and its answer, item by item, as the mask asked for in this read and the sensitivity version of the mapping allow. No answer is sent of
 * a source since removed or re-pointed, nor of a turn whose elements no longer all read; where the person's access hides a type, a drawn answer holds no figure it cannot be checked by. A turn made under other access to the source than the person has
 * now keeps its question, time, route and outcome and says that access changed. Nothing else of such a turn is sent, the counts included. A turn kept before text was kept, or one with no answer, has no answer; a turn is verified only when its
 * sensitivity version is known and equals the current one. For a person the policy masks (`floored`), a turn not stored as written with the mask on keeps its question and gives no answer and no count: either could confirm a value.
 */
export function presentThread(read: AssistantThreadRead, maskNow: boolean, currentVersion: string | undefined, floored: boolean, sourceVersion: string | undefined, checks: TurnChecks = { sourceChanged: false, restricted: false, of: new Map() }): AssistantThreadResponse {
  // one press reads the whole thread again, so only the newest turn the source kept unchecked offers it
  const retried = [...read.turns].reverse().find((turn) => checks.of.get(turn.id) === 'unreachable')?.id;
  return {
    turns: read.turns.map(({ stored, held, heldUnreadable, ...turn }) => {
      const { id, seq, at, route, outcome } = turn;
      const bare = { id, seq, at, route, outcome, ...(stored?.question === undefined ? {} : { question: stored.question }) };
      if (checks.sourceChanged) return { ...bare, unchecked: true };
      if (!sameAllowance(stored?.policyVersion, sourceVersion)) return { ...bare, accessChanged: true };
      if (turn.cause === ACCESS_UNCHECKED_CAUSE) return { ...bare, unchecked: true };
      if (floored && stored?.maskOn !== true) {
        const { citedElements: _cited, steps: _steps, ...kept } = turn;
        return { ...kept, ...(stored?.question === undefined ? {} : { question: stored.question }) };
      }
      // what a turn holds cannot be told where its record is not of the stored shape
      if (checks.restricted && heldUnreadable === true) return { ...bare, unchecked: true };
      const result = checks.of.get(id);
      // a turn that holds no reference passes no check, and only what needs none is drawn of it
      const { entities, relationships } = elementsOfTurn({ held, stored });
      if (result !== undefined && result !== 'checked' && entities.length + relationships.length > 0) return { ...bare, unchecked: true, ...(retried === id ? { retry: true } : {}) };
      const { citedElements, ...uncited } = turn;
      // where a type is hidden a count may stand only beside the elements it counts, which were read
      const told = checks.restricted && result !== 'checked' ? uncited : { ...uncited, ...(citedElements === undefined ? {} : { citedElements }) };
      if (stored === undefined) return told;
      const verified = stored.sensitivityVersion !== undefined && currentVersion !== undefined && stored.sensitivityVersion === currentVersion;
      const drawn = checks.restricted && stored.answer !== undefined ? withoutUnchecked(stored.answer, givenReads(id, stored.answer, checks)) : { answer: stored.answer, leftOut: false };
      const answer = presentAnswer(drawn.answer, maskNow, verified, checks.restricted);
      return { ...told, ...(stored.question === undefined ? {} : { question: stored.question }), ...(answer === undefined ? {} : { answer }), ...(drawn.leftOut ? { leftOut: true } : {}) };
    }),
    earlierTurns: read.earlierTurns,
    previousThreadClearedAt: read.previousThreadClearedAt,
    epoch: read.epoch,
  };
}

/** The thread with no answer of any turn, no count of one and no name of the question asked: each turn keeps its kind and outcome, when it was, and the question as the person typed it. */
export const questionsOnly = (thread: AssistantThreadResponse): AssistantThreadResponse => ({ ...thread, turns: thread.turns.map(({ answer: _answer, citedElements: _cited, steps: _steps, intent: _intent, ...kept }) => kept) });
