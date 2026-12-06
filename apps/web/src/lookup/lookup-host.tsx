import { useEffect } from 'react';
import type { ApiClient } from '../api/client.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { LookupDialog } from './lookup-dialog.js';
import { destinationsFor, type LookupStore } from './lookup-store.js';

/** Holds the dialog of an outside lookup while one is open, and drops it, and any result, when another investigation is shown. */
export function LookupHost({ client, store }: { readonly client: ApiClient; readonly store: LookupStore }) {
  const state = useClientState();
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const request = useStoreSelector(store.dialog, (held) => held);
  const known = useStoreSelector(store.destinations, (held) => held);
  useEffect(() => {
    void store.loadDestinations(client);
  }, [client, store]);
  useEffect(() => {
    if (store.dialog.getState()?.investigationId !== investigationId) store.close();
    store.closePanel();
  }, [investigationId, store]);
  if (request === undefined) return null;
  return (
    <LookupDialog
      client={client}
      request={request}
      destinations={destinationsFor(known, request.ref.entityType)}
      finish={(panel) => {
        store.close();
        if (panel !== undefined) store.showPanel(panel);
      }}
    />
  );
}
