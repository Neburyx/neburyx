import { withoutSubject } from '../access/lookup-held.js';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { LookupAccess } from './lookup-access.js';
import type { LookupStore } from './lookup-store.js';

interface Navigation {
  subscribe(listener: (state: { readonly location: { readonly pathname: string } }) => void): () => void;
  readonly state: { readonly location: { readonly pathname: string } };
}

/**
 * Ties what a lookup holds to where it was made: the dialog and the result are dropped when another investigation is shown, when none is shown, when the page changes and when the source shown turns masked,
 * so nothing of an outside result outlives the screen it was shown on, or the access it was read with. The destinations of an investigation's source are read when it is shown, and are dropped with the session. The function returned stops watching and drops what is held.
 */
export function bindLookupLifetime(state: ClientState, navigation: Navigation, client: ApiClient, store: LookupStore, access: LookupAccess): () => void {
  /** For a role that stopped allowing lookups: a result is dropped; a panel that only says whether a lookup left stays, without the subject. */
  const keepOnlyWhatBecameOfIt = (): void => {
    const panel = store.panel.getState();
    if (panel?.kind === 'answer') store.closePanel();
    else if (panel !== undefined) {
      const without = withoutSubject(panel);
      if (without !== panel) store.showPanel(without);
    }
  };
  let shown = state.investigation.getState().id;
  let path = navigation.state.location.pathname;
  const drop = (): void => {
    store.close();
    store.closePanel();
  };
  const load = (): void => {
    const { id, sourceId, record } = state.investigation.getState();
    // nothing is looked up from another person's investigation
    if (id !== null && sourceId !== null && record?.oversight !== true) void store.loadDestinations(client, sourceId);
  };
  const onInvestigation = (): void => {
    const id = state.investigation.getState().id;
    if (id === shown) return;
    shown = id;
    drop();
    load();
  };
  const onNavigation = (next: { readonly location: { readonly pathname: string } }): void => {
    if (next.location.pathname === path) return;
    path = next.location.pathname;
    drop();
  };
  let masked = state.mask.getState();
  const onMask = (): void => {
    const next = state.mask.getState();
    // a dialog that ends for the role holds nothing of the lookup and says why, so the masking that comes with the same change does not take it away
    if (next && !masked && access.allowed.getState()) drop();
    else if (next && !masked) keepOnlyWhatBecameOfIt();
    masked = next;
  };
  // the dialog ends itself and says why
  const onAccess = (): void => {
    if (!access.allowed.getState()) keepOnlyWhatBecameOfIt();
  };
  // leaving the document drops it too, so the page cannot come back from the back-forward cache with an outside result in it
  window.addEventListener('pagehide', drop);
  const sessionOver = client.sessionLost(() => {
    drop();
    store.forgetDestinations();
  });
  const stops = [state.investigation.subscribe(onInvestigation), state.mask.subscribe(onMask), access.allowed.subscribe(onAccess), navigation.subscribe(onNavigation), sessionOver, () => window.removeEventListener('pagehide', drop)];
  load();
  return () => {
    for (const stop of stops) stop();
    drop();
  };
}
