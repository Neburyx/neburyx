import type { ApiClient } from '../api/client.js';
import { reasonOf } from '../failure-words.js';
import type { ClientState } from '../state/client-state.js';
import { madeBy } from './gate.js';
import type { Made } from './held-made.js';
import { heldAccessOf, markUntagged } from './held-record.js';

const REFUSED = { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } } as const;

/** What a reply's citations are read under: what the reply itself was made under. */
export const citedUnder = (sourceId: string, reply: object): Made => markUntagged(madeBy(sourceId, reply));

export interface RecordedRefs extends Pick<ApiClient, 'readRefs'> {
  /** The record read once more, and every answer taken still read under what it says: asked before what was read is drawn or added. */
  stands(): Promise<boolean>;
}

/**
 * Reads by references for one batch of one result. An answer is taken only where it was read under the access the record gives its source, the same for every answer of the batch, while what the result was made
 * under stands; nothing more is asked once one is not.
 */
export function recordedRefs(state: ClientState, client: ApiClient, made: () => Made | undefined): RecordedRefs {
  const access = heldAccessOf(state);
  let batch: { readonly sourceId: string; readonly tag: string | undefined } | undefined;
  let moved = false;
  const stopped = (): boolean => moved || access.standing(made()) !== 'current';
  const refuse = (): typeof REFUSED => {
    moved = true;
    return REFUSED;
  };
  return {
    async readRefs(request, signal) {
      if (!access.watched()) return client.readRefs(request, signal);
      if (stopped()) return refuse();
      const answer = await client.readRefs(request, signal);
      if (!answer.ok) {
        if (reasonOf(answer.failure) === 'read-access-changed') moved = true;
        return answer;
      }
      const tag = answer.value.access;
      if (access.accessOf(request.sourceId) !== tag && !(await access.read()).ok) return refuse();
      batch ??= { sourceId: request.sourceId, tag };
      return tag === batch.tag && access.accessOf(request.sourceId) === tag && !stopped() ? answer : refuse();
    },
    async stands() {
      if (!access.watched()) return true;
      if (stopped() || !(await access.read()).ok || stopped()) return false;
      return batch === undefined || access.accessOf(batch.sourceId) === batch.tag;
    },
  };
}
