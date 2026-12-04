import type { WatchlistSummary } from '@neburyx/contracts';
import type { ScreeningList } from '@neburyx-kit/screening';

interface RegisteredWatchlist {
  readonly summary: WatchlistSummary;
  readonly loadedAt: string;
}

export interface WatchlistRegistry {
  /** What may be shown of each approved list: never an entry. */
  readonly summaries: () => readonly RegisteredWatchlist[];
  /** The entries of one approved list, for the screening that uses them; nothing else reads them. */
  readonly entriesOf: (listId: string) => ScreeningList | undefined;
}

export interface LoadedWatchlist {
  readonly list: ScreeningList;
  readonly sha256: string;
}

function freezeDeep<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

export function createWatchlistRegistry(loaded: readonly LoadedWatchlist[], loadedAt: Date): WatchlistRegistry {
  const lists = new Map<string, ScreeningList>();
  const summaries: RegisteredWatchlist[] = [];
  for (const { list, sha256 } of loaded) {
    lists.set(list.listId, freezeDeep(list));
    summaries.push({
      summary: {
        listId: list.listId,
        version: list.version,
        provenance: { source: list.provenance.source, ...(list.provenance.publishedAt === undefined ? {} : { publishedAt: list.provenance.publishedAt }) },
        sha256,
        entryCount: { quality: 'exact', value: list.entries.length, scope: 'entries in the list' },
      },
      loadedAt: loadedAt.toISOString(),
    });
  }
  summaries.sort((a, b) => a.summary.listId.localeCompare(b.summary.listId));
  freezeDeep(summaries);
  return Object.freeze({ summaries: () => summaries, entriesOf: (listId: string) => lists.get(listId) });
}

export const EMPTY_WATCHLISTS: WatchlistRegistry = createWatchlistRegistry([], new Date(0));
