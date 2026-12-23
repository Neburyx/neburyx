import type { MeResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { answeredData, type ShellData } from '../shell/shell-data.js';
import type { ClientState, MaskRule } from '../state/client-state.js';
import type { ReadableStore } from '../state/store.js';
import { maskSwitchOf } from './mask-switch.js';
import { isLockedByPolicy } from './mask-view.js';

/** Holds masking on for a source, reading the view again when it is the one shown and was read without the mask. */
export function applyMaskFloor(state: ClientState, client: ApiClient, sourceId: string): void {
  maskSwitchOf(state, client).lock(sourceId);
}

const rulesOf = (me: MeResponse): ReadonlyMap<string, MaskRule> => new Map(me.sources.flatMap((source) => (source.maskedByPolicy ? [[source.sourceId, source.canReveal ? 'revealable' : 'locked'] as const] : [])));

/**
 * Keeps the settings of the sources to what the person's record says each time it is read, and holds masking on for the source shown once a property of it says a policy masked it.
 * A lock an answer put on a source has the record read again.
 */
export function bindMaskFloor(state: ClientState, client: ApiClient, shell: ReadableStore<ShellData>): void {
  let followed: MeResponse | undefined;
  let queued = false;
  // applied after the change that showed it has been delivered whole, since it drops results itself
  const check = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      const me = answeredData(shell.getState().me);
      // the record is taken once for each time it is read: one already taken says nothing of a lock put on since
      if (me !== undefined && me !== followed) {
        followed = me;
        maskSwitchOf(state, client).follow(rulesOf(me), new Set(me.sources.map((source) => source.sourceId)));
      }
      const { sourceId } = state.investigation.getState();
      if (sourceId !== null && !state.maskLocked.getState() && isLockedByPolicy(state.loadedGraph())) applyMaskFloor(state, client, sourceId);
    });
  };
  shell.subscribe(check);
  state.server.subscribe(check);
  state.investigation.subscribe(check);
  state.answerLocks.subscribe(() => shell.getState().reloadMe());
  check();
}
