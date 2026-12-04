import type { WatchlistSummary } from '@neburyx/contracts';
import type { WatchlistRegistry } from './registry.js';

/** What the start-up line says of the lists: each list's shown summary and how many files were ignored, never an entry. */
export function watchlistLogFields(registry: WatchlistRegistry, ignoredFiles: number): { readonly lists: readonly WatchlistSummary[]; readonly ignoredFiles: number } {
  return { lists: registry.summaries().map((registered) => registered.summary), ignoredFiles };
}
