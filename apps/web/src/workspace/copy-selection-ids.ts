import type { SourceProfile } from '@neburyx/contracts';
import type { LoadedGraph } from '../state/loaded-graph.js';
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

/** Puts the stable IDs of the items on the clipboard, one to a line, and says what came of it. Copy IDs on the selection bar and in the table's row menus is this. */
export async function copySelectionIds(graph: LoadedGraph, keys: readonly string[], profile: SourceProfile | undefined, mask: boolean): Promise<CopyStatus> {
  const { ids, withoutId } = idsOfSelection(graph, new Set(keys), profile, mask);
  if (ids.length === 0) return { kind: 'nothing' };
  try {
    await copyText(ids.join('\n'));
    return { kind: 'copied', count: ids.length, withoutId };
  } catch {
    return { kind: 'failed' };
  }
}
