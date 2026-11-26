import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';

export type TablePhase = { readonly kind: 'ready' } | { readonly kind: 'reading' } | { readonly kind: 'failed'; readonly failure: ApiFailure; readonly retry: () => void };

/** Whether the view holds the rows, is being read again after the mask switch, or that read failed. While it is read again the view holds nothing, which is not the same as nothing loaded. */
export function useTablePhase(): TablePhase {
  const state = useClientState();
  const maskSwitch = maskSwitchOf(state, useApiClient());
  const read = useStoreSelector(maskSwitch.status, (current) => current);
  const rereading = useStoreSelector(state.rereading, (current) => current);
  if (!rereading) return { kind: 'ready' };
  return read.kind === 'failed' ? { kind: 'failed', failure: read.failure, retry: () => maskSwitch.retry() } : { kind: 'reading' };
}
