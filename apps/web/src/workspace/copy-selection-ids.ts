import type { SourceProfile } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import { copyText, CLIPBOARD_UNAVAILABLE } from './clipboard.js';
import { idsOfSelection } from './copy-ids.js';
import { formatNumber } from './scope-text.js';

export type CopyStatus =
  | { readonly kind: 'copied'; readonly count: number; readonly withoutId: number }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'failed' };

export const copyStatusText = (status: CopyStatus): string => {
  switch (status.kind) {
    case 'copied':
      return `Copied ${formatNumber(status.count)} ${status.count === 1 ? 'ID' : 'IDs'}${status.withoutId === 0 ? '' : ` (${formatNumber(status.withoutId)} selected ${status.withoutId === 1 ? 'item has' : 'items have'} no ID)`}`;
    case 'nothing':
      return 'No IDs to copy';
    case 'failed':
      return CLIPBOARD_UNAVAILABLE;
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
};

const asked = new WeakMap<ClientState, number>();

const shownIn = (state: ClientState): string => {
  const { id, sourceId } = state.investigation.getState();
  return JSON.stringify([id, sourceId]);
};

/**
 * Puts the stable IDs of the drawn items on the clipboard, one to a line, and says what came of it. Answers nothing when a later copy was asked or another investigation shown meanwhile, so an old result is never told over a newer one.
 */
export async function copySelectionIds(state: ClientState, keys: readonly string[], profile: SourceProfile | undefined): Promise<CopyStatus | undefined> {
  const request = (asked.get(state) ?? 0) + 1;
  asked.set(state, request);
  const shown = shownIn(state);
  const status = await write(idsOfSelection(state.visibleGraph(), new Set(keys), profile, state.mask.getState()));
  return asked.get(state) === request && shownIn(state) === shown ? status : undefined;
}

async function write({ ids, withoutId }: ReturnType<typeof idsOfSelection>): Promise<CopyStatus> {
  if (ids.length === 0) return { kind: 'nothing' };
  try {
    await copyText(ids.join('\n'));
    return { kind: 'copied', count: ids.length, withoutId };
  } catch {
    return { kind: 'failed' };
  }
}
