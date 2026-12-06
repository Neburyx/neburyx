import type { LookupDestination, LookupDestinationsResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import type { PanelState } from './lookup-flow.js';

export type Destinations = { readonly status: 'unknown' } | { readonly status: 'failed' } | { readonly status: 'ready'; readonly value: LookupDestinationsResponse };

export interface DialogOpening {
  readonly investigationId: string;
  readonly ref: { readonly entityType: string; readonly stableId: string };
  readonly mask: boolean;
  /** What the menu knew of the element, for the dialog's first line before the host has built its own. */
  readonly subject: { readonly title: string; readonly kind: string };
  readonly returnTo: HTMLElement | null;
}

export interface LookupStore {
  readonly destinations: ReadableStore<Destinations>;
  readonly dialog: ReadableStore<DialogOpening | undefined>;
  readonly panel: ReadableStore<PanelState | undefined>;
  /** Reads the destinations the operator authorized once; a read in flight is shared, a failed one leaves the item hidden and is read again by the next call, and a list read is never replaced under an open dialog. */
  loadDestinations(client: ApiClient): Promise<void>;
  /** Reads the list again where a lookup is started, so a changed configuration is seen without a reload; a failed read keeps the list as it was, and nothing is replaced while a dialog is open. */
  refreshDestinations(client: ApiClient): Promise<void>;
  open(request: DialogOpening): void;
  close(): void;
  showPanel(state: PanelState): void;
  closePanel(): void;
}

export function createLookupStore(): LookupStore {
  const destinations = createStore<Destinations>({ status: 'unknown' });
  const dialog = createStore<DialogOpening | undefined>(undefined);
  const panel = createStore<PanelState | undefined>(undefined);
  let loading: Promise<void> | undefined;
  return {
    destinations: readable(destinations),
    dialog: readable(dialog),
    panel: readable(panel),
    loadDestinations(client) {
      if (destinations.getState().status === 'ready') return Promise.resolve();
      loading ??= client.lookupDestinations().then((read) => {
        loading = undefined;
        destinations.setState(read.ok ? { status: 'ready', value: read.value } : { status: 'failed' });
      });
      return loading;
    },
    refreshDestinations: async (client) => {
      const read = await client.lookupDestinations();
      if (read.ok && dialog.getState() === undefined) destinations.setState({ status: 'ready', value: read.value });
    },
    open: (request) => dialog.setState(request),
    close: () => dialog.setState(undefined),
    showPanel: (state) => panel.setState(state),
    closePanel: () => panel.setState(undefined),
  };
}

export function destinationsFor(known: Destinations, entityType: string): readonly LookupDestination[] {
  return known.status === 'ready' && known.value.configured ? known.value.destinations.filter((destination) => destination.entityTypes.includes(entityType)) : [];
}
