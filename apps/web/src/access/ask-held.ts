import type { AskAnswer, AskContinueRequest, AskQuestionRequest } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { Answered, Refused } from '../ask/ask-session.js';
import { namedRefs } from './check-refs.js';
import { dropContent, hold, judge, madeBy, madeOf, type Held, type Withheld } from './gate.js';
import { heldAccessOf, isOutOfDate, markUntagged } from './held-record.js';

/** What a heavy stop sends back to go on: the inputs of the question and the token, nothing that was read. */
export type ContinueAsk = Pick<AskContinueRequest, 'intent' | 'entities' | 'continueToken'>;

export type AskReply =
  | { readonly kind: 'answered'; readonly held: Held<Answered> }
  | { readonly kind: 'heavy'; readonly held: Held<Answered>; readonly next: ContinueAsk }
  /** A refusal that names nothing of the source. */
  | { readonly kind: 'refused'; readonly refused: Refused }
  | { readonly kind: 'refused-value'; readonly held: Held<Refused> }
  /** Nothing was sent: what the stop was asked under may not go back to the server now. */
  | { readonly kind: 'not-sent'; readonly why: Withheld };

interface Asking {
  readonly state: ClientState;
  readonly client: ApiClient;
  readonly sourceId: string;
  readonly mask: boolean;
}

/** A heavy stop's figures cannot be read by reference, so it is held with nothing to check by. */
function keep<C extends object>({ state, sourceId, mask }: Asking, reply: object, content: C, checkable: boolean): Held<C> {
  const made = markUntagged(madeBy(sourceId, reply));
  const held = hold(made, content, { ...(checkable ? { named: { refs: namedRefs(content), mask } } : {}), fresh: true });
  // an answer made under other access than the record says now stores nothing, and the record is read again
  const access = heldAccessOf(state);
  const standing = access.standing(made);
  if (isOutOfDate(standing)) {
    dropContent(held, standing);
    access.reread();
  }
  return held;
}

/** The failure of a continue stands where the stop it was asked from stood, and is held as it was. */
export const failureOf = (from: Held<unknown>, failure: ApiFailure): Held<ApiFailure> => hold(madeOf(from), failure, { fresh: true });

function replyOf(asking: Asking, result: ApiResult<AskAnswer>): ApiResult<AskReply> {
  if (!result.ok) return result;
  const reply = result.value;
  if ('refused' in reply) {
    const { refused } = reply;
    return { ok: true, value: refused.valueNotFit === undefined ? { kind: 'refused', refused } : { kind: 'refused-value', held: keep(asking, reply, refused, true) } };
  }
  const { answered } = reply;
  const token = answered.continueToken;
  if (token === undefined) return { ok: true, value: { kind: 'answered', held: keep(asking, reply, answered, true) } };
  return { ok: true, value: { kind: 'heavy', held: keep(asking, reply, answered, false), next: { intent: answered.intent, entities: answered.entities, continueToken: token } } };
}

export async function askHeld(asking: Asking, question: AskQuestionRequest['question'], signal: AbortSignal): Promise<ApiResult<AskReply>> {
  const { client, sourceId, mask } = asking;
  return replyOf(asking, await client.ask({ sourceId, question, ...(mask ? { mask: true as const } : {}) }, signal));
}

/** A continue sends the token of the stop back, so it is judged first where a record is read; the server judges what it is sent. */
export async function continueHeld(asking: Asking, from: Held<unknown>, next: ContinueAsk, signal: AbortSignal): Promise<ApiResult<AskReply>> {
  const { state, client, sourceId, mask } = asking;
  if (heldAccessOf(state).watched()) {
    const { withheld } = await judge(state, client, madeOf(from), undefined, { arrived: true });
    if (signal.aborted) return { ok: false, failure: { code: 'ABORTED' } };
    if (withheld !== undefined) return { ok: true, value: { kind: 'not-sent', why: withheld } };
  }
  return replyOf(asking, await client.askContinue({ sourceId, ...next, ...(mask ? { mask: true as const } : {}) }, signal));
}
