import type { LookupDestination, LookupDestinationsResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import type { PanelState } from './lookup-flow.js';

export type Destinations = { readonly status: 'unknown' } | { readonly status: 'failed' } | { readonly status: 'ready'; readonly value: LookupDestinationsResponse };

export interface DialogOpening {
  readonly investigationId: string;
  readonly sourceId: string;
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
  /** For a menu that opens: reads the list again unless a read is in flight or the last one is under 30 seconds old, so a destination added since is listed at the next opening without a read at every opening. */
  revalidateDestinations(client: ApiClient): Promise<void>;
  open(request: DialogOpening): void;
  close(): void;
  showPanel(state: PanelState): void;
  closePanel(): void;
}

/** How long a list read stays current for a menu that opens. */
const DESTINATIONS_STALE_MS = 30_000;

export function createLookupStore(now: () => number = Date.now): LookupStore {
  const destinations = createStore<Destinations>({ status: 'unknown' });
  const dialog = createStore<DialogOpening | undefined>(undefined);
  const panel = createStore<PanelState | undefined>(undefined);
  let loading: Promise<void> | undefined;
  let refreshing: Promise<void> | undefined;
  let readAt: number | undefined;
  return {
    destinations: readable(destinations),
    dialog: readable(dialog),
    panel: readable(panel),
    loadDestinations(client) {
      if (destinations.getState().status === 'ready') return Promise.resolve();
      loading ??= client.lookupDestinations().then((read) => {
        loading = undefined;
        if (read.ok) readAt = now();
        destinations.setState(read.ok ? { status: 'ready', value: read.value } : { status: 'failed' });
      });
      return loading;
    },
    refreshDestinations(client) {
      refreshing ??= client.lookupDestinations().then((read) => {
        refreshing = undefined;
        if (!read.ok) return;
        readAt = now();
        if (dialog.getState() === undefined) destinations.setState({ status: 'ready', value: read.value });
      });
      return refreshing;
    },
    revalidateDestinations(client) {
      if (refreshing !== undefined) return refreshing;
      if (loading !== undefined) return loading;
      if (readAt !== undefined && now() - readAt < DESTINATIONS_STALE_MS) return Promise.resolve();
      return this.refreshDestinations(client);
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
