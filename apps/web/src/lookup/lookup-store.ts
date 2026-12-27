import type { LookupDestination, LookupDestinationsResponse } from '@neburyx/contracts';
import type { Made } from '../access/held-made.js';
import { readDestinations } from '../access/lookup-held.js';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import type { PanelState } from './lookup-flow.js';

export type Destinations =
  | { readonly status: 'unknown' }
  | { readonly status: 'failed'; readonly sourceId: string }
  /** `made` is the access the list was cut to; it is offered while the record still gives it. */
  | { readonly status: 'ready'; readonly sourceId: string; readonly value: LookupDestinationsResponse; readonly made: Made };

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
  /** Reads the destinations of a source once; a read in flight is shared, and a failed one leaves the item hidden and is read again by the next call. The list held is that of one source: asking for another drops it. */
  loadDestinations(client: ApiClient, sourceId: string): Promise<void>;
  /** Reads the list again where a lookup is started, so a changed configuration or access is seen without a reload; a failed read drops the list and the dialog made from it, and a list that offers the dialog's element something else closes the dialog. */
  refreshDestinations(client: ApiClient, sourceId: string): Promise<void>;
  /** For a menu that opens: reads the list again unless a read is in flight or the last one is under 30 seconds old, so a destination added since is listed at the next opening without a read at every opening. */
  revalidateDestinations(client: ApiClient, sourceId: string): Promise<void>;
  /** Drops the list, and the answer of any read on its way: the session it was read for is over. */
  forgetDestinations(): void;
  open(request: DialogOpening): void;
  close(): void;
  showPanel(state: PanelState): void;
  closePanel(): void;
}

/** How long a list read stays current for a menu that opens. */
const DESTINATIONS_STALE_MS = 30_000;

export function createLookupStore(now: () => number = Date.now, state?: ClientState): LookupStore {
  const destinations = createStore<Destinations>({ status: 'unknown' });
  const dialog = createStore<DialogOpening | undefined>(undefined);
  const panel = createStore<PanelState | undefined>(undefined);
  let loading: Promise<void> | undefined;
  let refreshing: Promise<void> | undefined;
  let readAt: number | undefined;
  /** The source the list is for, and a count that moves whenever what is held is dropped: an answer of an earlier count is never shown. */
  let wanted: string | undefined;
  let held = 0;
  /** The number of the newest read: an older one that answers after it was sent changes nothing. */
  let sent = 0;
  const forget = (): void => {
    held += 1;
    loading = undefined;
    refreshing = undefined;
    readAt = undefined;
    destinations.setState({ status: 'unknown' });
  };
  const turnTo = (sourceId: string): void => {
    if (wanted === sourceId) return;
    wanted = sourceId;
    forget();
  };
  const read = (client: ApiClient, sourceId: string, settle: (answer: Awaited<ReturnType<typeof readDestinations>>, newest: boolean) => void): Promise<void> => {
    const asked = held;
    const mine = (sent += 1);
    return readDestinations(state, client, sourceId).then((answer) => {
      if (asked === held) settle(answer, mine === sent);
    });
  };
  const refresh = (client: ApiClient, sourceId: string): Promise<void> => {
    turnTo(sourceId);
    refreshing ??= read(client, sourceId, (answer, newest) => {
      refreshing = undefined;
      if (!newest) return;
      readAt = answer.ok ? now() : undefined;
      if (!answer.ok) {
        destinations.setState({ status: 'failed', sourceId });
        dialog.setState(undefined);
        return;
      }
      const open = dialog.getState();
      const offered = (): string => (open === undefined ? '' : JSON.stringify(destinationsFor(destinations.getState(), open.sourceId, open.ref.entityType)));
      const before = offered();
      destinations.setState({ status: 'ready', sourceId, ...answer.value });
      // a dialog that offers other destinations or fields than the list now does could send what is no longer allowed
      if (offered() !== before) dialog.setState(undefined);
    });
    return refreshing;
  };
  return {
    destinations: readable(destinations),
    dialog: readable(dialog),
    panel: readable(panel),
    loadDestinations(client, sourceId) {
      turnTo(sourceId);
      if (destinations.getState().status === 'ready') return Promise.resolve();
      if (refreshing !== undefined) return refreshing;
      loading ??= read(client, sourceId, (answer, newest) => {
        loading = undefined;
        if (!newest) return;
        if (answer.ok) readAt = now();
        destinations.setState(answer.ok ? { status: 'ready', sourceId, ...answer.value } : { status: 'failed', sourceId });
      });
      return loading;
    },
    refreshDestinations: refresh,
    revalidateDestinations(client, sourceId) {
      turnTo(sourceId);
      if (refreshing !== undefined) return refreshing;
      if (loading !== undefined) return loading;
      if (readAt !== undefined && now() - readAt < DESTINATIONS_STALE_MS) return Promise.resolve();
      return refresh(client, sourceId);
    },
    forgetDestinations() {
      wanted = undefined;
      forget();
    },
    open: (request) => dialog.setState(request),
    close: () => dialog.setState(undefined),
    showPanel: (state) => panel.setState(state),
    closePanel: () => panel.setState(undefined),
  };
}

export function destinationsFor(known: Destinations, sourceId: string | null, entityType: string): readonly LookupDestination[] {
  return known.status === 'ready' && known.sourceId === sourceId && known.value.configured ? known.value.destinations.filter((destination) => destination.entityTypes.includes(entityType)) : [];
}
