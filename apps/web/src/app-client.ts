import { recheckSource } from './access/held-access.js';
import { createApiClient, type ApiClient, type Fetcher } from './api/client.js';
import { revealsOf } from './api/reveal-requests.js';
import { applyMaskFloor } from './mask/mask-floor.js';
import type { ClientState } from './state/client-state.js';

/**
 * The client of the application, bound to its state. An answer made under the policy's masking floor puts the screens under it too, whatever /v1/me said before, and an answer
 * that a source is unavailable has the person read again.
 */
export function createAppClient(state: ClientState, signInRequired: boolean, transport?: Fetcher): ApiClient {
  const client: ApiClient = createApiClient(transport, {
    signInRequired,
    onMaskFloor: (sourceId) => applyMaskFloor(state, client, sourceId),
    onSourceUnavailable: (source) => recheckSource(state, source),
    reveal: revealsOf(state),
  });
  return client;
}
