import { createContext, useContext } from 'react';
import type { AskAnswer } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import type { AddedOutcome } from '../patterns/add-to-graph.js';
import { createStore, type Store } from '../state/store.js';
import type { ContinueAsk } from '../access/ask-held.js';
import { madeOf, type Held } from '../access/gate.js';
import { isOutOfDate, type Standing } from '../access/held-access.js';
import type { OutOfDate } from '../access/held-made.js';

export type Answered = Extract<AskAnswer, { answered: unknown }>['answered'];
export type Refused = Extract<AskAnswer, { refused: unknown }>['refused'];

export type AskCall = 'ask' | 'continue';

export type AskStage =
  | { readonly kind: 'idle' }
  | { readonly kind: 'asking'; readonly call: AskCall }
  | { readonly kind: 'answered'; readonly held: Held<Answered>; readonly seconds: number; readonly added: AddedOutcome | undefined }
  | { readonly kind: 'heavy'; readonly held: Held<Answered>; readonly next: ContinueAsk; readonly seconds: number }
  | { readonly kind: 'refused'; readonly refused: Refused | undefined; /** Set where the refusal names something of the source. */ readonly held?: Held<Refused> | undefined }
  | { readonly kind: 'failed'; readonly call: AskCall; readonly failure: ApiFailure; /** Set for a continue: what it asks with again. */ readonly next: ContinueAsk | undefined; readonly held: Held<ApiFailure> | undefined }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'masking-cleared' }
  | { readonly kind: 'access-cleared'; readonly why: OutOfDate };

/** What the panel keeps while it is closed: the question, the one that produced the stage, and the stage, for one investigation and one masking. */
export interface AskSessionState {
  readonly investigationId: string | null;
  readonly mask: boolean;
  readonly question: string;
  readonly asked: string;
  readonly stage: AskStage;
}

export const EMPTY_SESSION: AskSessionState = { investigationId: null, mask: false, question: '', asked: '', stage: { kind: 'idle' } };

export type AskSession = Store<AskSessionState>;

/** The session after a change of masking: an answer, a heavy-operation hold, or a question still asked is replaced by the note that masking cleared it. */
export function askSessionAfterMaskChange(held: AskSessionState, mask: boolean): AskSessionState {
  if (held.mask === mask) return held;
  const { stage } = held;
  const cleared = stage.kind === 'answered' || stage.kind === 'heavy' || stage.kind === 'asking' || (stage.kind === 'failed' && stage.next !== undefined);
  return { ...held, mask, stage: cleared ? { kind: 'masking-cleared' } : stage };
}

/** What the stage holds of the source, if anything. */
export const heldOf = (stage: AskStage): Held<Answered> | Held<Refused> | Held<ApiFailure> | undefined =>
  stage.kind === 'answered' || stage.kind === 'heavy' || stage.kind === 'refused' || stage.kind === 'failed' ? stage.held : undefined;

/** The session once what it holds may never be shown again: nothing of it is kept, and its line stands in its place. */
export const askSessionCleared = (held: AskSessionState, why: OutOfDate): AskSessionState => (heldOf(held.stage) === undefined ? held : { ...held, stage: { kind: 'access-cleared', why } });

/** The session once the record has been read: an answer, or a hold, made under other access or against another source is gone. */
export function askSessionAfterAccess(held: AskSessionState, judge: (made: ReturnType<typeof madeOf>) => Standing): AskSessionState {
  const holds = heldOf(held.stage);
  if (holds === undefined) return held;
  const standing = judge(madeOf(holds));
  return isOutOfDate(standing) ? askSessionCleared(held, standing) : held;
}

export const createAskSession = (): AskSession => createStore<AskSessionState>(EMPTY_SESSION);

const AskSessionContext = createContext<AskSession | undefined>(undefined);

export const AskSessionProvider = AskSessionContext.Provider;

export function useAskSession(): AskSession {
  const session = useContext(AskSessionContext);
  if (session === undefined) throw new Error('the Ask panel needs its session');
  return session;
}
