import { useStoreSelector } from '../state/store.js';
import { LookupPanel } from './lookup-panel.js';
import type { LookupStore } from './lookup-store.js';

export function LookupPanelContent({ store }: { readonly store: LookupStore }) {
  const state = useStoreSelector(store.panel, (held) => held);
  return state === undefined ? null : <LookupPanel state={state} onClose={store.closePanel} />;
}
