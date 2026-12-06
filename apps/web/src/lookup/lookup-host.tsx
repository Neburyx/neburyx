import type { ApiClient } from '../api/client.js';
import { useStoreSelector } from '../state/store.js';
import { LookupDialog } from './lookup-dialog.js';
import { destinationsFor, type LookupStore } from './lookup-store.js';

/** One identity per opening, so a dialog that replaces another starts with state of its own. */
const OPENINGS = new WeakMap<object, number>();
let opened = 0;
const keyOf = (request: object): number => {
  const known = OPENINGS.get(request);
  if (known !== undefined) return known;
  opened += 1;
  OPENINGS.set(request, opened);
  return opened;
};

export function LookupHost({ client, store }: { readonly client: ApiClient; readonly store: LookupStore }) {
  const request = useStoreSelector(store.dialog, (held) => held);
  const known = useStoreSelector(store.destinations, (held) => held);
  if (request === undefined) return null;
  return (
    <LookupDialog
      key={keyOf(request)}
      client={client}
      request={request}
      destinations={destinationsFor(known, request.ref.entityType)}
      finish={(panel) => {
        // a dialog that was dropped (another investigation, another page) has no result to publish, even if its request settles before it is unmounted
        if (store.dialog.getState() !== request) return;
        store.close();
        if (panel !== undefined) store.showPanel(panel);
      }}
    />
  );
}
