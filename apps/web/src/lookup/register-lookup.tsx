import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { MenuRegistry } from '../workspace/menu-registry.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import type { LookupAccess } from './lookup-access.js';
import { bindLookupPanel } from './lookup-binder.js';
import { bindLookupLifetime } from './lookup-lifetime.js';
import { registerLookupMenu } from './lookup-menu.js';
import { createLookupStore, type LookupStore } from './lookup-store.js';
import { mountLookupHost } from './mount-lookup-host.js';

type Navigation = Parameters<typeof bindLookupLifetime>[1];

interface Parts {
  readonly menus: MenuRegistry;
  readonly panels: PanelRegistry;
  readonly state: ClientState;
  readonly navigation: Navigation;
  /** Reads the destinations and prepares a lookup: the client as the pages use it, with the reads of a changed source held back. */
  readonly client: ApiClient;
  readonly access: LookupAccess;
  readonly store?: LookupStore;
}

export function registerLookup({ menus, panels, state, navigation, client, access, store = createLookupStore(Date.now, state) }: Parts): () => void {
  const removals = [registerLookupMenu(menus, store, client, access, state), bindLookupPanel(panels, store), mountLookupHost(state, client, store, access), bindLookupLifetime(state, navigation, client, store, access)];
  return () => {
    for (const remove of removals.reverse()) remove();
  };
}
