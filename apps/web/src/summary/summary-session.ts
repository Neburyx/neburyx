import { createContext, useContext } from 'react';
import type { ApiFailure } from '../api/client.js';
import { createStore, type Store } from '../state/store.js';
import { madeOf, type Held } from '../access/gate.js';
import { isOutOfDate, type Standing } from '../access/held-access.js';
import type { Made, OutOfDate } from '../access/held-made.js';
import { stillSayable } from '../access/check-refs.js';
import type { CitationEntry, DraftResponse, SummaryOutcome } from './summary-model.js';

export type UnsupportedResponse = Extract<SummaryOutcome, { kind: 'unsupported' }>['response'];
export type TooLargeResponse = Extract<SummaryOutcome, { kind: 'too-large' }>['response'];

/** What of a draft was read from the source: the answer, the citation numbers and labels fixed when it arrived, and the scope line of the view as it was then. */
export interface DraftContent {
  readonly response: DraftResponse;
  readonly entries: readonly CitationEntry[];
  readonly viewLine: string;
}

/** A draft the panel holds: what was read, held by the gate, and the edits of the person, which live nowhere else. */
export interface SummaryDraft {
  readonly held: Held<DraftContent>;
  /** The token the draft carried; it is good for `SUMMARY_TOKEN_LIFETIME_MS` from `arrivedAt`, in milliseconds. */
  readonly token: string;
  readonly arrivedAt: number;
  /** The edited text of a sentence, by its position in the response. */
  readonly edits: ReadonlyMap<number, string>;
}

/** A draft as the panel may draw it now. */
export type DrawnDraft = DraftContent & Pick<SummaryDraft, 'edits' | 'arrivedAt'>;

/** An outcome as it is kept: what one holds of the source is held by the gate. */
export type StoredOutcome =
  | Exclude<SummaryOutcome, { kind: 'unsupported' | 'too-large' }>
  | { readonly kind: 'unsupported'; readonly held: Held<UnsupportedResponse> }
  | { readonly kind: 'too-large'; readonly held: Held<TooLargeResponse> };

/** What Copy to notes has come to for the draft on screen. */
export type CopyStage =
  | { readonly kind: 'idle' }
  | { readonly kind: 'copying' }
  | { readonly kind: 'copied'; readonly copied: number; readonly notCopied: number; readonly alreadyCopied: boolean }
  | { readonly kind: 'refused' }
  | { readonly kind: 'full' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'failed'; readonly failure: ApiFailure | undefined };

type SummaryAttempt = { readonly kind: 'idle' } | { readonly kind: 'generating' } | { readonly kind: 'outcome'; readonly outcome: StoredOutcome };

/** What the panel keeps while it is closed, for one investigation and one masking: the draft on screen and the outcome of the latest attempt, which may sit beside an earlier draft. */
export interface SummarySessionState {
  readonly investigationId: string | null;
  readonly mask: boolean;
  readonly draft: SummaryDraft | undefined;
  readonly attempt: SummaryAttempt;
  readonly copy: CopyStage;
  /** How many copies stored something, so a part of the panel that shows the notes knows to read them again. */
  readonly copies: number;
}

export const EMPTY_SUMMARY_SESSION: SummarySessionState = { investigationId: null, mask: false, draft: undefined, attempt: { kind: 'idle' }, copy: { kind: 'idle' }, copies: 0 };

export type SummarySession = Store<SummarySessionState>;

/** The session after a change of masking: the draft and the latest attempt are dropped, and the person is told when there was something. */
export function summarySessionAfterMaskChange(held: SummarySessionState, mask: boolean): SummarySessionState {
  if (held.mask === mask) return held;
  const hadSomething = held.draft !== undefined || held.attempt.kind !== 'idle';
  return { ...EMPTY_SUMMARY_SESSION, investigationId: held.investigationId, mask, attempt: hadSomething && held.investigationId !== null ? { kind: 'outcome', outcome: { kind: 'cleared', reason: 'masking' } } : { kind: 'idle' } };
}

/** What an outcome on screen holds of the source: the text that was sent for a draft with no support, or the figures of one that was too large. */
export function heldOutcomeOf({ attempt }: SummarySessionState): Held<UnsupportedResponse> | Held<TooLargeResponse> | undefined {
  return attempt.kind === 'outcome' && (attempt.outcome.kind === 'unsupported' || attempt.outcome.kind === 'too-large') ? attempt.outcome.held : undefined;
}

const heldIn = (held: SummarySessionState): readonly Held<unknown>[] => [held.draft?.held, heldOutcomeOf(held)].filter((one) => one !== undefined);

/** The session once what it holds may never be shown again: a draft goes with its edits, and the person is told why. */
export function summarySessionCleared(held: SummarySessionState, why: OutOfDate): SummarySessionState {
  if (heldIn(held).length === 0) return held;
  return { ...EMPTY_SUMMARY_SESSION, investigationId: held.investigationId, mask: held.mask, copies: held.copies, attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: why } } };
}

/** The session once the record has been read: what was made under other access or against another source is gone. */
export function summarySessionAfterAccess(held: SummarySessionState, judge: (made: Made) => Standing): SummarySessionState {
  for (const one of heldIn(held)) {
    const standing = judge(madeOf(one));
    if (isOutOfDate(standing)) return summarySessionCleared(held, standing);
  }
  return held;
}

/** The session once an outcome that holds something may never be shown again: it is gone, and a draft beside it stays. */
export function summarySessionWithoutOutcome(held: SummarySessionState, why: OutOfDate): SummarySessionState {
  return heldOutcomeOf(held) === undefined ? held : { ...held, attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: why } } };
}

/** The sentences, by position, that may not be said again where a type is restricted: each is judged as it reads now, an edit included. */
export function leftOutOf({ response, entries, edits }: DrawnDraft): ReadonlySet<number> {
  return new Set(
    response.sentences.flatMap((sentence, index) => {
      const refs = response.citations.filter((citation) => sentence.cites.includes(citation.key)).map((citation) => citation.ref);
      // the names of what it cites, the two ends of a cited relationship among them, state no number
      const titles = entries.filter((entry) => sentence.cites.includes(entry.key)).flatMap((entry) => [entry.label, entry.shape?.from.title, entry.shape?.to.title].filter((title) => title !== undefined));
      return stillSayable(edits.get(index) ?? sentence.text, refs, titles) ? [] : [index];
    }),
  );
}

/** Whether a part of the draft is not shown, as edited or as written, so that nothing may send all of it. */
export const partialOf = (drawn: DrawnDraft, leftOut: ReadonlySet<number> | undefined): boolean => leftOut !== undefined && (leftOut.size > 0 || leftOutOf({ ...drawn, edits: new Map() }).size > 0);

export const createSummarySession = (): SummarySession => createStore<SummarySessionState>(EMPTY_SUMMARY_SESSION);

const SummarySessionContext = createContext<SummarySession | undefined>(undefined);

export const SummarySessionProvider = SummarySessionContext.Provider;

export function useSummarySession(): SummarySession {
  const session = useContext(SummarySessionContext);
  if (session === undefined) throw new Error('the summary panel needs its session');
  return session;
}

const sessions = new WeakMap<object, SummarySession>();

/** The session of the summary panel bound to a client state, for the parts of the page outside the panel that offer the draft (the export dialog). */
export const registerSummarySession = (owner: object, session: SummarySession): (() => void) => {
  sessions.set(owner, session);
  return () => {
    if (sessions.get(owner) === session) sessions.delete(owner);
  };
};

export const summarySessionOf = (owner: object): SummarySession | undefined => sessions.get(owner);
