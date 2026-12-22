import type { SourceProfile } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import { createStore, type Store } from '../state/store.js';
import { copyText, COPY_REFUSED_SENTENCE } from './clipboard.js';
import { idsOfSelection } from './copy-ids.js';
import { formatNumber } from './scope-text.js';
import { workspaceOf } from '../state/investigation-state.js';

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
      return COPY_REFUSED_SENTENCE;
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
};

/** The result of a copy, shown until the selection it was asked for changes. */
export interface CopyResult {
  readonly status: CopyStatus;
  readonly selection: ReadonlySet<string>;
  /** Tells one result from the next with the same words. */
  readonly serial: number;
}

/** How long a result that is not a refusal stays. A refusal stays until the selection changes or a later copy answers. */
const COPY_RESULT_MS = 4000;

type CopyResults = Store<{ readonly result: CopyResult | undefined }>;

interface Copies {
  readonly results: CopyResults;
  /** What makes an answer late: a later copy, or the investigation or source changing meanwhile, even if it changes back. */
  generation: number;
}

const copies = new WeakMap<ClientState, Copies>();

function copiesOf(state: ClientState): Copies {
  const known = copies.get(state);
  if (known !== undefined) return known;
  const made: Copies = { results: createStore<{ readonly result: CopyResult | undefined }>({ result: undefined }), generation: 0 };
  copies.set(state, made);
  let held = state.investigation.getState();
  state.investigation.subscribe(() => {
    const now = state.investigation.getState();
    if (workspaceOf(now) === workspaceOf(held) && now.sourceId === held.sourceId) return;
    held = now;
    made.generation += 1;
    made.results.setState({ result: undefined });
  });
  return made;
}

export const copyResultStore = (state: ClientState): CopyResults => copiesOf(state).results;

/** Takes the shown result away, as another message takes its place. */
export function dismissCopyResult(state: ClientState): void {
  const { results } = copiesOf(state);
  if (results.getState().result !== undefined) results.setState({ result: undefined });
}

/**
 * Puts the stable IDs of the drawn items on the clipboard, one to a line, and shows what came of it. Shows nothing when a later copy was asked or another investigation or source was shown meanwhile, so an old result is never told over a newer one.
 */
export async function copySelectionIds(state: ClientState, keys: readonly string[], profile: SourceProfile | undefined): Promise<void> {
  const held = copiesOf(state);
  const asked = (held.generation += 1);
  const { selection } = state.presentation.view.getState();
  const status = await write(idsOfSelection(state.visibleGraph(), new Set(keys), profile, state.mask.getState()));
  if (held.generation !== asked) return;
  const result: CopyResult = { status, selection, serial: asked };
  held.results.setState({ result });
  if (status.kind === 'failed') return;
  if (state.presentation.view.getState().selection === selection) state.presentation.announceMove(copyStatusText(status));
  setTimeout(() => {
    if (held.results.getState().result === result) held.results.setState({ result: undefined });
  }, COPY_RESULT_MS);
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
