import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { heldAccessOf } from './held-record.js';

/** Reads by references whose answer is taken only where it was read under the access the record gives its source, the record read once more where it was not. */
export function recordedRefs(state: ClientState, client: ApiClient): Pick<ApiClient, 'readRefs'> {
  return {
    async readRefs(request, signal) {
      const answer = await client.readRefs(request, signal);
      const access = heldAccessOf(state);
      if (!answer.ok || !access.watched()) return answer;
      if (access.accessOf(request.sourceId) !== answer.value.access) await access.read();
      return access.accessOf(request.sourceId) === answer.value.access ? answer : { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } };
    },
  };
}
