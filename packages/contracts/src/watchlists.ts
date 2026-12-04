import { z } from 'zod';

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export const watchlistSummarySchema = z.strictObject({
  listId: z.string().min(1),
  version: z.string().min(1),
  provenance: z.strictObject({ source: z.string().min(1), publishedAt: z.string().min(1).optional() }),
  sha256: z.string().regex(SHA256_HEX_PATTERN),
  entryCount: z.strictObject({ quality: z.literal('exact'), value: z.number().int().nonnegative(), scope: z.string().min(1) }),
});

export const watchlistsResponseSchema = z.strictObject({ items: z.array(watchlistSummarySchema) });

export type WatchlistSummary = z.infer<typeof watchlistSummarySchema>;
export type WatchlistsResponse = z.infer<typeof watchlistsResponseSchema>;

/** An approved list as `ee/` may see it: what the list route shows, the load time and the identifier kinds its entries carry; never an entry, a name or an identifier value. */
export interface WatchlistInfo extends WatchlistSummary {
  readonly loadedAt: string;
  readonly identifierKinds: readonly string[];
}

/** The terms of one screening run, typed: names and identifiers (with their kind). The ranges are the screening library's: at most 10 names and 10 identifiers, a term at most 256 characters, `limit` 1 to 100, `maxComparisons` 1 to 50,000,000. */
export interface WatchlistScreenRequest {
  readonly names?: readonly string[];
  readonly identifiers?: readonly { readonly kind: string; readonly value: string }[];
  readonly limit?: number;
  readonly maxComparisons?: number;
}

export type WatchlistScreenRefusal = 'no-terms' | 'too-many-terms' | 'term-too-long' | 'empty-term' | 'threshold-out-of-range' | 'limit-out-of-range' | 'budget-out-of-range';

/** A possible match with no value of the list entry or of the query: the term is named by its kind and its place in the request. */
export interface WatchlistMatch {
  readonly listId: string;
  readonly version: string;
  readonly provenance: { readonly source: string; readonly publishedAt?: string };
  readonly entryId: string;
  readonly term: { readonly kind: 'name'; readonly index: number } | { readonly kind: 'identifier'; readonly index: number; readonly identifierKind: string };
  readonly matcher: { readonly id: string; readonly version: string };
  readonly score: number;
  readonly reasons: readonly { readonly code: string; readonly detail?: number }[];
  readonly explanation: string;
}

export interface WatchlistScreenResult {
  readonly matches: readonly WatchlistMatch[];
  /** `exact` when every comparison was made, `lowerBound` when the budget stopped the run. */
  readonly matched: { readonly quality: 'exact' | 'lowerBound'; readonly value: number; readonly scope: string };
  readonly scanned: number;
  readonly complete: boolean;
  /** The list being scanned when the budget stopped the run. */
  readonly stoppedIn?: string;
}

export type WatchlistScreenOutcome = { readonly ok: true; readonly value: WatchlistScreenResult } | { readonly ok: false; readonly code: WatchlistScreenRefusal };

/** What `ee/` may do with the operator's approved lists: list them (without entries) and screen typed terms against all of them. The matching runs in the application, so the entries never leave it. */
export interface WatchlistsCapability {
  readonly lists: () => readonly WatchlistInfo[];
  /** Compares nothing and returns a refusal for a request outside the library's ranges; rejects with the abort reason when the request's signal is aborted. */
  readonly screen: (request: WatchlistScreenRequest) => WatchlistScreenOutcome;
}
