import type { MenuItemState, MenuRegistry } from '../workspace/menu-registry.js';
import { elementKey, nodeRefOfKey } from '../state/keys.js';
import { LOOKUP_COPY } from './copy.js';
import type { ApiClient } from '../api/client.js';
import { derived } from '../state/store.js';
import { isListed } from '../access/lookup-held.js';
import { heldAccessOf } from '../access/held-access.js';
import type { ClientState } from '../state/client-state.js';
import type { LookupAccess } from './lookup-access.js';
import { destinationsFor, type LookupStore } from './lookup-store.js';

/** After the copy group of the node menu, which the frames separate from it. */
const LOOKUP_GROUP = 50;

export function registerLookupMenu(registry: MenuRegistry, store: LookupStore, client: ApiClient, access: LookupAccess, held?: ClientState): () => void {
  /** The newest start: a slower earlier one that finishes after it opens nothing. */
  let newest = 0;
  const refOf = (key: string | undefined) => (key === undefined ? undefined : nodeRefOfKey(key));
  // the record is read again while a menu is open: the item follows it
  const record = held === undefined ? undefined : heldAccessOf(held).record;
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
      // another person's investigation: offered greyed, whatever is configured, and nothing is asked about it
      if (context.state.investigation.getState().record?.oversight === true) return ref === undefined ? 'hidden' : 'disabled';
      if (known.status !== 'ready' || ref === undefined || known.sourceId !== context.state.investigation.getState().sourceId || !isListed(context.state, known)) return 'hidden';
      if (known.value.configured && destinationsFor(known, ref.sourceId, ref.entityType).length === 0) return 'hidden';
      return access.allowed.getState() && known.value.configured ? 'enabled' : 'disabled';
    },
    watches: derived(() => [store.destinations.getState(), access.allowed.getState(), record?.getState()], [store.destinations, access.allowed, ...(record === undefined ? [] : [record])]),
    onMenuOpen: (context) => {
      const { sourceId, record } = context.state.investigation.getState();
      if (sourceId !== null && record?.oversight !== true) void store.revalidateDestinations(client, sourceId);
    },
    disabledNote: (context) => (context.state.investigation.getState().record?.oversight === true ? { tag: LOOKUP_COPY.oversightTag, reason: LOOKUP_COPY.oversightReason } : access.allowed.getState() ? { tag: LOOKUP_COPY.notSetUpTag, reason: LOOKUP_COPY.notSetUpReason } : { tag: LOOKUP_COPY.viewerTag, reason: LOOKUP_COPY.viewerReason }),
    run: (context) => {
      const ref = refOf(context.key);
      const { id: investigationId, sourceId } = context.state.investigation.getState();
      if (ref === undefined || investigationId === null || sourceId === null) return;
      const mask = context.state.mask.getState();
      const title = context.state.visibleGraph().nodes.find((node) => elementKey(node.ref) === context.key)?.display.title ?? '';
      const kind = context.profile?.entityTypes.find((type) => type.type === ref.entityType)?.displayName ?? ref.entityType;
      newest += 1;
      const mine = newest;
      void store.refreshDestinations(client, sourceId).then(() => {
        // the investigation the lookup was started on must still be the one shown, and this must still be the newest start
        if (mine !== newest || context.state.investigation.getState().id !== investigationId) return;
        // the menu has given the focus back to its trigger by now, so the trigger is read here
        const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (!access.allowed.getState() || destinationsFor(store.destinations.getState(), sourceId, ref.entityType).length === 0) return;
        store.open({ investigationId, sourceId, ref: { entityType: ref.entityType, stableId: ref.stableId }, mask, subject: { title, kind }, returnTo });
      });
    },
  });
}
