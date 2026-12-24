import type { ClientState } from '../state/client-state.js';

const purges = new WeakMap<ClientState, () => void>();

/** Names what drops the reads a page holds outside the client state, such as entity details and counts. */
export const holdOutsideReads = (state: ClientState, purge: () => void): void => void purges.set(state, purge);

/** Drops them, where a page holds such reads. */
export const dropOutsideReads = (state: ClientState): void => purges.get(state)?.();
