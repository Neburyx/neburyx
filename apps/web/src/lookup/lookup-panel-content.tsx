import { heldAccessOf, type HeldAccess } from '../access/held-access.js';
import { ClearedLine, HeldNotice, HeldUnavailable, clearedLine, HeldChecking } from '../access/held-notice.js';
import { clearedOf, useResult } from '../access/lookup-held.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import type { PanelState } from './lookup-flow.js';
import { LookupPanel } from './lookup-panel.js';
import type { LookupStore } from './lookup-store.js';

export function LookupPanelContent({ store }: { readonly store: LookupStore }) {
  const held = useStoreSelector(store.panel, (value) => value);
  return held === undefined ? null : <Result held={held} onClose={store.closePanel} />;
}

/** A check that lasts says so; a source that gives no tag is unavailable, and anything else that cannot be compared says so. */
function insteadOf(why: ReturnType<typeof useResult>['why'], access: HeldAccess | undefined, sourceId: string | null, retry: () => void) {
  if (why === undefined) return null;
  if (why === 'checking') return <HeldChecking />;
  if (why !== 'unchecked') return <ClearedLine text={clearedLine(why)} />;
  return access?.untagged(sourceId) === true ? <HeldUnavailable onRetry={retry} /> : <HeldNotice why="unchecked" onRetry={retry} />;
}

function Result({ held, onClose }: { readonly held: PanelState; readonly onClose: () => void }) {
  const state = useClientStateWhenProvided();
  const display = useResult(state, held.held);
  const dropped = clearedOf(held.held) !== undefined || (display.why !== undefined && display.why !== 'checking' && display.why !== 'unchecked');
  const access = state === undefined ? undefined : heldAccessOf(state);
  return <LookupPanel result={display.content} returnTo={held.returnTo} onClose={onClose} instead={insteadOf(display.why, access, held.held.sourceId, display.retry)} dropped={dropped} checked={display.checked} />;
}
