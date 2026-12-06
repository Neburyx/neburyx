import type { ApiClient } from '../api/client.js';
import { useStoreSelector } from '../state/store.js';
import { LookupDialog } from './lookup-dialog.js';
import { destinationsFor, type LookupStore } from './lookup-store.js';

export function LookupHost({ client, store }: { readonly client: ApiClient; readonly store: LookupStore }) {
  const request = useStoreSelector(store.dialog, (held) => held);
  const known = useStoreSelector(store.destinations, (held) => held);
  if (request === undefined) return null;
  return (
    <LookupDialog
      client={client}
      request={request}
      destinations={destinationsFor(known, request.ref.entityType)}
      finish={(panel) => {
        // a dialog that was dropped (another investigation, another page) has no result to publish, even if its request settles before it is unmounted
        const owned = store.dialog.getState() === request;
        store.close();
        if (owned && panel !== undefined) store.showPanel(panel);
      }}
    />
  );
}
