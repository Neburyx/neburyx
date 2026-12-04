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
