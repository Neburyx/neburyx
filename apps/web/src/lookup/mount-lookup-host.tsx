import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ApiClient } from '../api/client.js';
import { ClientStateProvider } from '../state/context.js';
import type { ClientState } from '../state/client-state.js';
import type { LookupAccess } from './lookup-access.js';
import { LookupHost } from './lookup-host.js';
import type { LookupStore } from './lookup-store.js';

/** Draws the dialog in a root of its own, over everything, so it needs no slot that a stand-in or another feature may hold. The function returned takes it out. */
export function mountLookupHost(state: ClientState, client: ApiClient, store: LookupStore, access: LookupAccess): () => void {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <ClientStateProvider state={state}>
        <LookupHost client={client} store={store} access={access} />
      </ClientStateProvider>
    </StrictMode>,
  );
  return () => {
    root.unmount();
    container.remove();
  };
}
