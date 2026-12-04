import type { WatchlistMatch, WatchlistScreenOutcome, WatchlistScreenRequest, WatchlistsCapability } from '@neburyx/contracts';
import { screen, type ScreenMatch, type ScreeningList } from '@neburyx-kit/screening';
import type { WatchlistRegistry } from './registry.js';

const kindsCache = new WeakMap<ScreeningList, readonly string[]>();

function identifierKindsOf(list: ScreeningList): readonly string[] {
  const known = kindsCache.get(list);
  if (known !== undefined) return known;
  const kinds = [...new Set(list.entries.flatMap((entry) => entry.identifiers.map((identifier) => identifier.kind)))].sort();
  kindsCache.set(list, kinds);
  return kinds;
}

/** The place of the term that matched in the request, so the result names a term without holding it. The first equal term, as equal terms give equal matches. */
function termOf(match: ScreenMatch, request: WatchlistScreenRequest): WatchlistMatch['term'] {
  if (match.term.kind === 'name') return { kind: 'name', index: Math.max(0, (request.names ?? []).indexOf(match.term.value)) };
  const identifierKind = match.term.identifierKind ?? '';
  return { kind: 'identifier', index: Math.max(0, (request.identifiers ?? []).findIndex((identifier) => identifier.kind === identifierKind && identifier.value === match.term.value)), identifierKind };
}

const matchOf = (match: ScreenMatch, request: WatchlistScreenRequest): WatchlistMatch => ({
  listId: match.listId,
  version: match.version,
  provenance: { source: match.provenance.source, ...(match.provenance.publishedAt === undefined ? {} : { publishedAt: match.provenance.publishedAt }) },
  entryId: match.entryId,
  term: termOf(match, request),
  matcher: match.matcher,
  score: match.score,
  reasons: match.reasons.map((reason) => ({ code: reason.code, ...(typeof reason.detail === 'number' ? { detail: reason.detail } : {}) })),
  explanation: match.explanation,
});

/**
 * The approved lists for one request: it lists them without their entries and screens typed terms against every one of them with the library, and returns nothing that holds a value of an entry or of the query. The
 * request's signal is checked before and after the run; the run itself is bounded by `maxComparisons`.
 */
export function createWatchlistsCapability(registry: WatchlistRegistry, signal: AbortSignal): WatchlistsCapability {
  return {
    lists: () =>
      registry.summaries().map(({ summary, loadedAt }) => ({ ...summary, loadedAt, identifierKinds: identifierKindsOf(registry.entriesOf(summary.listId) ?? { listId: summary.listId, version: summary.version, provenance: summary.provenance, entries: [] }) })),
    screen: (request): WatchlistScreenOutcome => {
      signal.throwIfAborted();
      const lists = registry.summaries().flatMap(({ summary }) => {
        const list = registry.entriesOf(summary.listId);
        return list === undefined ? [] : [list];
      });
      const outcome = screen(
        lists,
        { ...(request.names === undefined ? {} : { names: request.names }), ...(request.identifiers === undefined ? {} : { identifiers: request.identifiers }) },
        { ...(request.limit === undefined ? {} : { limit: request.limit }), ...(request.maxComparisons === undefined ? {} : { maxComparisons: request.maxComparisons }) },
      );
      signal.throwIfAborted();
      if (!outcome.ok) return { ok: false, code: outcome.code };
      const { value } = outcome;
      return {
        ok: true,
        value: {
          matches: value.matches.map((match) => matchOf(match, request)),
          matched: { quality: value.matched.quality === 'exact' ? 'exact' : 'lowerBound', value: 'value' in value.matched ? value.matched.value : value.matches.length, scope: value.matched.scope },
          scanned: value.scanned,
          complete: value.complete,
          ...(value.stoppedIn === undefined ? {} : { stoppedIn: value.stoppedIn }),
        },
      };
    },
  };
}
