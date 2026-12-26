import { createContext, useContext } from 'react';
import type { ApiFailure } from '../api/client.js';
import { createStore, type Store } from '../state/store.js';
import { isOutOfDate, type Standing } from '../access/held-access.js';
import type { Made } from '../access/held-made.js';
import { stillSayable } from '../access/check-refs.js';
import type { CitationEntry, DraftResponse, SummaryOutcome } from './summary-model.js';

/** A draft the panel holds: the answer, the citation numbers and labels fixed when it arrived, and the edits of the person, which live nowhere else. */
export interface SummaryDraft {
  readonly response: DraftResponse;
  readonly entries: readonly CitationEntry[];
  /** The edited text of a sentence, by its position in the response. */
  readonly edits: ReadonlyMap<number, string>;
  /** The scope line of the view as it was when the draft arrived. */
  readonly viewLine: string;
  /** When the draft arrived, in milliseconds: the token it carries is good for `SUMMARY_TOKEN_LIFETIME_MS` from then. */
  readonly arrivedAt: number;
}

/** What Copy to notes has come to for the draft on screen. */
export type CopyStage =
  | { readonly kind: 'idle' }
  | { readonly kind: 'copying' }
  | { readonly kind: 'copied'; readonly copied: number; readonly notCopied: number; readonly alreadyCopied: boolean }
  | { readonly kind: 'refused' }
  | { readonly kind: 'full' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'failed'; readonly failure: ApiFailure | undefined };

type SummaryAttempt = { readonly kind: 'idle' } | { readonly kind: 'generating' } | { readonly kind: 'outcome'; readonly outcome: SummaryOutcome };

/** What the panel keeps while it is closed, for one investigation and one masking: the draft on screen and the outcome of the latest attempt, which may sit beside an earlier draft. */
export interface SummarySessionState {
  readonly investigationId: string | null;
  readonly mask: boolean;
  readonly draft: SummaryDraft | undefined;
  readonly attempt: SummaryAttempt;
  readonly copy: CopyStage;
  /** How many copies stored something, so a part of the panel that shows the notes knows to read them again. */
  readonly copies: number;
  /** What the draft on screen was made from and under. */
  readonly made?: Made | undefined;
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
export function heldOutcomeOf({ attempt }: SummarySessionState): object | undefined {
  return attempt.kind === 'outcome' && (attempt.outcome.kind === 'unsupported' || attempt.outcome.kind === 'too-large') ? attempt.outcome.response : undefined;
}

const holdsSomething = (held: SummarySessionState): boolean => held.draft !== undefined || heldOutcomeOf(held) !== undefined;

/** The session once the record has been read: a draft, or an outcome that holds something, made under other access or against another source is gone, and the person is told why. */
export function summarySessionAfterAccess(held: SummarySessionState, standing: Standing): SummarySessionState {
  if (!holdsSomething(held) || !isOutOfDate(standing)) return held;
  return { ...EMPTY_SUMMARY_SESSION, investigationId: held.investigationId, mask: held.mask, copies: held.copies, attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: standing } } };
}

/** The session once something the draft names was found to be no longer there: the draft is gone with its edits. */
export function summarySessionAfterRecheck(held: SummarySessionState): SummarySessionState {
  if (!holdsSomething(held)) return held;
  return { ...EMPTY_SUMMARY_SESSION, investigationId: held.investigationId, mask: held.mask, copies: held.copies, attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: 'unresolved' } } };
}

/** The session once an outcome that holds something can no longer be checked: it is gone, and a draft beside it stays. */
export function summarySessionWithoutOutcome(held: SummarySessionState): SummarySessionState {
  return heldOutcomeOf(held) === undefined ? held : { ...held, attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: 'unresolved' } } };
}

/** The sentences, by position, that may not be said again where a type is restricted: each is judged as it reads now, an edit included. */
export function leftOutOf({ response, entries, edits }: SummaryDraft): ReadonlySet<number> {
  return new Set(
    response.sentences.flatMap((sentence, index) => {
      const refs = response.citations.filter((citation) => sentence.cites.includes(citation.key)).map((citation) => citation.ref);
      // the names of what it cites, the two ends of a cited relationship among them, state no number
      const titles = entries.filter((entry) => sentence.cites.includes(entry.key)).flatMap((entry) => [entry.label, entry.shape?.from.title, entry.shape?.to.title].filter((title) => title !== undefined));
      return stillSayable(edits.get(index) ?? sentence.text, refs, titles) ? [] : [index];
    }),
  );
}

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
