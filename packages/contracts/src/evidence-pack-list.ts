import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { countSchema } from './graph.js';

/** How many packs one page of the list holds when no limit is asked for, and the most it may hold (TAS §12.1). */
export const EVIDENCE_PACK_LIST_DEFAULT_LIMIT = 25;
export const EVIDENCE_PACK_LIST_MAX_LIMIT = 100;

/** The URLs of the two lists: the caller's packs, and the caller's packs of one investigation. */
export const EVIDENCE_PACK_LIST_URL = '/v1/evidence-packs';
export const EVIDENCE_PACK_INVESTIGATION_LIST_URL = '/v1/investigations/:id/evidence-packs';

/** `limit` and `cursor`, as every list of the product takes them; the route checks the limit, answering `QUERY_BUDGET_EXCEEDED` above the maximum. */
export const evidencePackListQuerySchema = z.strictObject({ limit: z.string().optional(), cursor: z.string().min(1).optional() });

export const EVIDENCE_PACK_SIGNATURE_STATES = ['signed', 'stored-copy-changed'] as const;

/** One row of the list: what the record and the person's own investigation say, never a value of the pack. */
export const evidencePackListItemSchema = z.strictObject({
  ...answerTagFields,
  packId: z.string().min(1),
  investigationId: z.string().min(1),
  title: z.string(),
  ref: z.string().nullable(),
  sourceId: z.string().min(1),
  createdAtUtc: z.string().min(1),
  createdBy: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  /** The creation time plus the configured retention period; absent when no period is set. */
  retentionUntilUtc: z.string().min(1).optional(),
  signature: z.enum(EVIDENCE_PACK_SIGNATURE_STATES),
});

export const evidencePackListSchema = z.strictObject({
  items: z.array(evidencePackListItemSchema),
  /** More packs remain only when this is not null; a page may then hold fewer items than asked for, even none. */
  nextCursor: z.string().nullable(),
  /** On the first page only (no cursor asked): `exact` when the request reached the end of the person's packs, otherwise `lowerBound`. */
  count: countSchema.optional(),
});

export type EvidencePackListItem = z.infer<typeof evidencePackListItemSchema>;
export type EvidencePackList = z.infer<typeof evidencePackListSchema>;
