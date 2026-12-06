import type { LookupDestination, LookupDestinationsResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import type { PanelState } from './lookup-flow.js';

export type Destinations = { readonly status: 'unknown' } | { readonly status: 'failed' } | { readonly status: 'ready'; readonly value: LookupDestinationsResponse };

/** What the dialog is asked to look up: the element, in the investigation that shows it, and where the focus goes back to. */
export interface DialogRequest {
  readonly investigationId: string;
  readonly ref: { readonly entityType: string; readonly stableId: string };
  readonly mask: boolean;
  /** What the menu knew of the element, for the dialog's first line before the host has built its own. */
  readonly subject: { readonly title: string; readonly kind: string };
  readonly returnTo: HTMLElement | null;
}

export interface LookupStore {
  readonly destinations: ReadableStore<Destinations>;
  readonly dialog: ReadableStore<DialogRequest | undefined>;
  /** The answer of a lookup, or why there is none; held here and nowhere else, so closing it leaves nothing. */
  readonly panel: ReadableStore<PanelState | undefined>;
  /** Reads the destinations the operator authorized; a failed read leaves the item hidden, since nothing is known. */
  loadDestinations(client: ApiClient): Promise<void>;
  open(request: DialogRequest): void;
  close(): void;
  showPanel(state: PanelState): void;
  closePanel(): void;
}

export function createLookupStore(): LookupStore {
  const destinations = createStore<Destinations>({ status: 'unknown' });
  const dialog = createStore<DialogRequest | undefined>(undefined);
  const panel = createStore<PanelState | undefined>(undefined);
  return {
    destinations: readable(destinations),
    dialog: readable(dialog),
    panel: readable(panel),
    async loadDestinations(client) {
      const read = await client.lookupDestinations();
      destinations.setState(read.ok ? { status: 'ready', value: read.value } : { status: 'failed' });
    },
    open: (request) => dialog.setState(request),
    close: () => dialog.setState(undefined),
    showPanel: (state) => panel.setState(state),
    closePanel: () => panel.setState(undefined),
  };
}

/** The destinations that take an entity type, in the order of the operator's file. */
export function destinationsFor(known: Destinations, entityType: string): readonly LookupDestination[] {
  return known.status === 'ready' && known.value.configured ? known.value.destinations.filter((destination) => destination.entityTypes.includes(entityType)) : [];
}
