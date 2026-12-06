import type { ApiClient } from '../api/client.js';
import type { MenuRegistry } from '../workspace/menu-registry.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import type { SlotRegistry } from '../workspace/slots.js';
import { bindLookupPanel } from './lookup-binder.js';
import { LookupHost } from './lookup-host.js';
import { registerLookupMenu } from './lookup-menu.js';
import { createLookupStore, type LookupStore } from './lookup-store.js';

/** The outside lookup: its menu item in the inspector's menu and the host of its dialog and the panel of its answer. The function returned takes both out. */
export function registerLookup(slots: SlotRegistry, menus: MenuRegistry, panels: PanelRegistry, client: ApiClient, store: LookupStore = createLookupStore()): () => void {
  const removals = [registerLookupMenu(menus, store), bindLookupPanel(panels, store), slots.register('floating', () => <LookupHost client={client} store={store} />)];
  return () => {
    for (const remove of removals) remove();
  };
}
