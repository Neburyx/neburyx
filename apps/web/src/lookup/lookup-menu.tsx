import type { MenuItemState, MenuRegistry } from '../workspace/menu-registry.js';
import { elementKey, nodeRefOfKey } from '../state/keys.js';
import { LOOKUP_COPY } from './copy.js';
import type { ApiClient } from '../api/client.js';
import { destinationsFor, type LookupStore } from './lookup-store.js';

/** After the copy group of the node menu, which the frames separate from it. */
const LOOKUP_GROUP = 50;

export function registerLookupMenu(registry: MenuRegistry, store: LookupStore, client: ApiClient): () => void {
  const refOf = (key: string | undefined) => (key === undefined ? undefined : nodeRefOfKey(key));
  return registry.register('node', {
    id: 'look-up-outside',
    label: LOOKUP_COPY.menuItem,
    icon: <span className="icon icon-globe" aria-hidden="true" />,
    group: LOOKUP_GROUP,
    order: 10,
    surface: 'inspector',
    state: (context): MenuItemState => {
      const known = store.destinations.getState();
      const ref = refOf(context.key);
      if (known.status !== 'ready' || ref === undefined) return 'hidden';
      if (!known.value.configured) return 'disabled';
      return destinationsFor(known, ref.entityType).length > 0 ? 'enabled' : 'hidden';
    },
    disabledNote: () => ({ tag: LOOKUP_COPY.notSetUpTag, reason: LOOKUP_COPY.notSetUpReason }),
    run: (context) => {
      const ref = refOf(context.key);
      const investigationId = context.state.investigation.getState().id;
      if (ref === undefined || investigationId === null) return;
      const mask = context.state.mask.getState();
      const title = context.state.visibleGraph().nodes.find((node) => elementKey(node.ref) === context.key)?.display.title ?? '';
      const kind = context.profile?.entityTypes.find((type) => type.type === ref.entityType)?.displayName ?? ref.entityType;
      void store.refreshDestinations(client).then(() => {
        // the menu has given the focus back to its trigger by now, so the trigger is read here
        const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (destinationsFor(store.destinations.getState(), ref.entityType).length === 0) return;
        store.open({ investigationId, ref: { entityType: ref.entityType, stableId: ref.stableId }, mask, subject: { title, kind }, returnTo });
      });
    },
  });
}
