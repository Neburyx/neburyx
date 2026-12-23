import type { ApiClient } from '../api/client.js';
import { applyMaskFloor } from '../mask/mask-floor.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import type { LookupAccess } from './lookup-access.js';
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

export function LookupHost({ client, store, access }: { readonly client: ApiClient; readonly store: LookupStore; readonly access: LookupAccess }) {
  const state = useClientState();
  const request = useStoreSelector(store.dialog, (held) => held);
  const known = useStoreSelector(store.destinations, (held) => held);
  const allowed = useStoreSelector(access.allowed, (held) => held);
  if (request === undefined) return null;
  return (
    <LookupDialog
      key={keyOf(request)}
      client={client}
      request={request}
      destinations={destinationsFor(known, request.sourceId, request.ref.entityType)}
      allowed={allowed}
      reread={access.reread}
      finish={(panel) => {
        // a dialog that was dropped (another investigation, another page) has no result to publish, even if its request settles before it is unmounted
        const dropped = store.dialog.getState() !== request;
        if (!dropped) store.close();
        // access was lost while it ran: masking is held on for the source, which drops the values read and has the person's record read again. Before the panel is shown, which turning masked would drop
        if (panel?.outcome.kind === 'withheld') applyMaskFloor(state, client, request.sourceId);
        if (dropped || panel === undefined) return;
        // an answer that arrives after the role stopped allowing lookups is not shown; the panel still says whether it was sent
        if (!access.allowed.getState() && panel.outcome.kind === 'answer') {
          const { subject: _title, outcome, ...shown } = panel;
          store.showPanel({ ...shown, outcome: { kind: 'withheld', dispatched: outcome.answer.dispatched } });
          return;
        }
        store.showPanel(panel);
      }}
    />
  );
}
