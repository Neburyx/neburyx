import type { ClientState } from '../state/client-state.js';
import { workspaceOf } from '../state/investigation-state.js';

export interface Purgeable {
  clear(): void;
}

/** Drops what the session's stores hold when the masking setting changes: what was read with the other setting must not stay in memory, and what a consumer asks for next is read with the new one. */
export function purgeOnMaskChange(state: ClientState, stores: readonly Purgeable[]): () => void {
  let held = state.mask.getState();
  return state.mask.subscribe(() => {
    const now = state.mask.getState();
    if (now === held) return;
    held = now;
    for (const store of stores) store.clear();
  });
}

/** Drops what the session read for a workspace of no investigation once it is left: it is never shown again. */
export function purgeWhenUnsavedLeft(state: ClientState, stores: readonly Purgeable[]): () => void {
  let shown = state.investigation.getState();
  return state.investigation.subscribe(() => {
    const next = state.investigation.getState();
    const left = shown;
    shown = next;
    if (left.id === null && workspaceOf(next) !== workspaceOf(left)) for (const store of stores) store.clear();
  });
}
