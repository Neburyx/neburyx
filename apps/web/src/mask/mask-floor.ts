import type { ApiClient } from '../api/client.js';
import { answeredData, type ShellData } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import type { ReadableStore } from '../state/store.js';
import { maskSwitchOf } from './mask-switch.js';
import { isLockedByPolicy } from './mask-view.js';

/** Turns masking on, reads the view again with it and holds it on for the rest of the page's life. */
export function applyMaskFloor(state: ClientState, client: ApiClient): void {
  if (state.maskLocked.getState()) return;
  maskSwitchOf(state, client).turn(true);
  state.lockMask();
}

/** Holds masking on once the person's record says a policy masks a source, or a property that is shown says so. */
export function bindMaskFloor(state: ClientState, client: ApiClient, shell: ReadableStore<ShellData>): void {
  const due = (): boolean => (answeredData(shell.getState().me)?.sources.some((source) => source.maskedByPolicy) ?? false) || isLockedByPolicy(state.loadedGraph());
  let queued = false;
  // applied after the change that showed it has been delivered whole, since it drops results itself
  const check = (): void => {
    if (queued || state.maskLocked.getState() || !due()) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      applyMaskFloor(state, client);
    });
  };
  shell.subscribe(check);
  state.server.subscribe(check);
  state.investigation.subscribe(check);
  check();
}
