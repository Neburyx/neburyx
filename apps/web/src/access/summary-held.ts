import type { SummaryRequest } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { editedOf, settledOf, type DraftResponse, type SummaryOutcome } from '../summary/summary-model.js';
import type { DraftContent, StoredOutcome, TooLargeResponse, UnsupportedResponse } from '../summary/summary-session.js';
import { namedRefs } from './check-refs.js';
import { contentOf, hold, madeBy, type Held } from './gate.js';
import { heldAccessOf, isOutOfDate, markUntagged } from './held-record.js';
import type { OutOfDate } from './held-made.js';

export type SummaryReply =
  | { readonly kind: 'draft'; readonly held: Held<DraftContent>; readonly token: string }
  | { readonly kind: 'outcome'; readonly outcome: StoredOutcome }
  /** It was made under other access than the record says now: nothing of it is stored. */
  | { readonly kind: 'behind'; readonly why: OutOfDate };

interface Asking {
  readonly state: ClientState;
  readonly client: ApiClient;
}

export async function summarizeHeld({ state, client }: Asking, request: SummaryRequest, key: string, signal: AbortSignal, contentOfDraft: (draft: DraftResponse) => DraftContent): Promise<SummaryReply> {
  const settled: ReturnType<typeof settledOf> = settledOf(await client.summarize(request, key, signal));
  const reply: DraftResponse | Extract<SummaryOutcome, { kind: 'unsupported' | 'too-large' }>['response'] | undefined =
    'draft' in settled ? settled.draft : settled.outcome.kind === 'unsupported' || settled.outcome.kind === 'too-large' ? settled.outcome.response : undefined;
  if (reply === undefined) return { kind: 'outcome', outcome: (settled as { readonly outcome: StoredOutcome }).outcome };
  const made = markUntagged(madeBy(request.sourceId, reply));
  const access = heldAccessOf(state);
  const standing = access.standing(made);
  if (isOutOfDate(standing)) {
    access.reread();
    return { kind: 'behind', why: standing };
  }
  if ('draft' in settled) {
    const { citations } = settled.draft;
    return { kind: 'draft', held: hold(made, contentOfDraft(settled.draft), { named: { refs: namedRefs(citations), mask: request.mask === true }, fresh: true }), token: settled.draft.summaryToken };
  }
  // the text sent and the figures of an outcome hold no reference
  return settled.outcome.kind === 'unsupported'
    ? { kind: 'outcome', outcome: { kind: 'unsupported', held: hold<UnsupportedResponse>(made, settled.outcome.response, { fresh: true }) } }
    : { kind: 'outcome', outcome: { kind: 'too-large', held: hold<TooLargeResponse>(made, (settled.outcome as { readonly response: TooLargeResponse }).response, { fresh: true }) } };
}

/** Whether the person has changed a sentence of the draft: a yes or a no, which says nothing of what was read. */
export function draftEdited(held: Held<DraftContent>, edits: ReadonlyMap<number, string>): boolean {
  const content = contentOf(held);
  return content !== undefined && editedOf({ response: content.response, edits });
}
