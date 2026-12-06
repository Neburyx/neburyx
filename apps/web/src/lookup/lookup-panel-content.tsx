import { useStoreSelector } from '../state/store.js';
import { LookupPanel } from './lookup-panel.js';
import type { LookupStore } from './lookup-store.js';

/** What the registered panel draws: the held result, and nothing once it is let go. Closing lets it go. */
export function LookupPanelContent({ store }: { readonly store: LookupStore }) {
  const state = useStoreSelector(store.panel, (held) => held);
  return state === undefined ? null : <LookupPanel state={state} onClose={store.closePanel} />;
}
