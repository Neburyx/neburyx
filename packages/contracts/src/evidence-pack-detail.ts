import { z } from 'zod';
import { countSchema } from './graph.js';

const wholeCount = z.number().int().nonnegative();
const text = z.string().min(1);

/** What a pack records as absent, by kind; each item carries its count with its quality label and only a reason the pack records. */
export const EVIDENCE_PACK_ABSENT_KINDS = ['not-retrieved', 'evidence-unavailable', 'partial-read', 'view-image'] as const;

/**
 * What the detail of a stored pack says of what it captured and what it does not hold. Built from the pack's own files, after the whole file is proved; it never holds the database name, the bookmarks, a value of an element or a name of a person.
 * An aggregate relationship is counted apart and is never an absent item.
 */
export const evidencePackDetailSchema = z.strictObject({
  captured: z.strictObject({
    entities: wholeCount,
    relationships: wholeCount,
    aggregateRelationships: wholeCount,
    evidenceRecords: wholeCount,
    /** The reads the capture recorded: counted from the file, so exact. */
    queries: countSchema,
    maskedFields: wholeCount,
    viewImage: z.enum(['included', 'absent']),
  }),
  /** The properties of the mapping whose evidence values the evidence read could not show; sorted, each once. */
  evidenceValuesNotShown: z.array(text),
  /** `serverVersion` of the source read context, and nothing else of it. */
  serverVersion: text,
  absent: z.array(
    z.strictObject({
      kind: z.enum(EVIDENCE_PACK_ABSENT_KINDS),
      count: countSchema,
    }),
  ),
});

export type EvidencePackDetail = z.infer<typeof evidencePackDetailSchema>;
