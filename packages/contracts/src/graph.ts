import { z } from 'zod';

export const COUNT_QUALITIES = ['exact', 'estimated', 'lowerBound', 'unknown'] as const;

/** A count says how sure it is. A count with no value is `unknown`, and an `unknown` count has no value (TAS §6). */
export const countSchema = z
  .strictObject({
    value: z.number().int().nonnegative().optional(),
    quality: z.enum(COUNT_QUALITIES),
    scope: z.string().min(1),
    /** When the number was computed, as its source gave it: only an `estimated` count (a degree the customer precomputed) has one. */
    observedAt: z.string().min(1).optional(),
  })
  .refine((count) => (count.quality === 'unknown') === (count.value === undefined), { message: 'a count has a value exactly when its quality is not unknown', path: ['value'] })
  .refine((count) => count.observedAt === undefined || count.quality === 'estimated', { message: 'only an estimated count has an observedAt', path: ['observedAt'] });

export const elementRefSchema = z.strictObject({ sourceId: z.string().min(1), entityType: z.string().min(1), stableId: z.string().min(1) });

/** What a property value is: the kind of its type; for a `pii` field that is masked, the class the mapping gives it (`name`, `email`, `phone`, `date` or `text`). */
export const DATA_CLASSES = ['text', 'number', 'boolean', 'date', 'dateTime', 'localDateTime', 'time', 'localTime', 'duration', 'point', 'list', 'other', 'unknown', 'name', 'email', 'phone'] as const;

/** Says that a value or title was longer than the source's `max_value_bytes` (its `limit`): a text is cut to the longest start that fits, any other value is left out. */
export const truncationSchema = z.strictObject({ limit: z.number().int().positive() });

/** Says that the title a citation carries is the start of a title the source's `max_value_bytes` cut: the limit that applied, in bytes. */
export const titleCutSchema = z.strictObject({ limitBytes: z.number().int().positive() });

export const propertySchema = z.strictObject({
  key: z.string().min(1),
  value: z.unknown().optional(),
  dataClass: z.enum(DATA_CLASSES),
  masked: z.boolean(),
  maskedBy: z.enum(['policy', 'request']).optional(),
  truncated: truncationSchema.optional(),
});

/** The quality flag of a node the mapping's stop list holds: set by the gate when one of the type's stop-list properties is `true` on the record it read; it carries neither the property's name nor its value. */
export const STOP_LISTED_FLAG = 'stop-listed';

export const nodeSchema = z.strictObject({
  ref: elementRefSchema,
  /** `styleRules` lists the ids of the style rules the node matches, in mapping order; absent when none matches or the type has no rule. */
  display: z.strictObject({ title: z.string(), type: z.string().min(1), styleRules: z.array(z.string().min(1)).optional(), truncated: truncationSchema.optional(), /** True when the gate built the title from the mask of a personal-data field (it never carries a cut label); absent otherwise. */ masked: z.literal(true).optional() }),
  properties: z.array(propertySchema),
  qualityFlags: z.array(z.string()),
  provenanceRefs: z.array(z.string()),
  authorization: z.strictObject({ canInspect: z.boolean(), canExport: z.boolean() }),
});

/** An opaque text of fixed length that changes with what a signed-in person may see of a source. */
export const accessTagSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** An opaque text of fixed length that says what a signed-in person's draft was read as: a save sends it back, and is refused when the same draft would now be read as something else. */
export const draftBasisSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The answer of a read of one entity: the node, with, for a signed-in person, the access it was read under. */
export const entityReadResponseSchema = nodeSchema.extend({ access: accessTagSchema.optional() });

export type EntityReadResponse = z.infer<typeof entityReadResponseSchema>;
export type Count = z.infer<typeof countSchema>;
export type ElementRef = z.infer<typeof elementRefSchema>;
export type DataClass = (typeof DATA_CLASSES)[number];
export type GraphProperty = z.infer<typeof propertySchema>;
export type GraphNode = z.infer<typeof nodeSchema>;

const text = z.string().min(1);

/**
 * The three forms of an edge's reference: a stored relationship with a stable ID, all of one type between two entities without one, and a derived edge. A stored one names its type
 * and the entity types of its ends because a stable ID is unique per relationship type and mapping row, not across types.
 */
export const storedEdgeRefSchema = z.strictObject({ sourceId: text, type: text, from: text, to: text, stableId: text });

/** What names an aggregate: its relationship type and its two ends. */
export const aggregateSchema = z.strictObject({ type: text, from: elementRefSchema, to: elementRefSchema });

export const edgeRefSchema = z.union([
  storedEdgeRefSchema,
  z.strictObject({ sourceId: text, aggregate: aggregateSchema }),
  z.strictObject({ sourceId: text, derived: z.strictObject({ ruleId: text, from: elementRefSchema, to: elementRefSchema }) }),
]);

export const edgeSchema = z
  .strictObject({
    ref: edgeRefSchema,
    memberCount: countSchema.optional(),
    from: elementRefSchema,
    to: elementRefSchema,
    type: text,
    /** `from-to` for an edge of a read that has no anchor; `out` and `in` for an edge of an expansion, relative to the node that was expanded. */
    direction: z.enum(['from-to', 'out', 'in']),
    semantics: z.enum(['stored', 'derived', 'unknown']),
    observedFirst: text.optional(),
    observedLast: text.optional(),
    derivation: z.strictObject({ ruleId: text, ruleVersion: z.number().int().nonnegative(), supportingEdgeRefs: z.array(edgeRefSchema) }).optional(),
    properties: z.array(propertySchema),
    evidenceRefs: z.array(z.string()),
    observedAt: text.optional(),
    validFrom: text.optional(),
    validTo: text.optional(),
    qualityFlags: z.array(z.string()),
  })
  .refine((edge) => (edge.semantics === 'derived') === (edge.derivation !== undefined), { message: 'a derived relationship has a derivation and no other relationship has one', path: ['derivation'] })
  .refine((edge) => 'aggregate' in edge.ref === (edge.memberCount !== undefined), { message: 'an aggregate relationship has a member count and no other relationship has one', path: ['memberCount'] });

export type EdgeRef = z.infer<typeof edgeRefSchema>;
export type StoredEdgeRef = z.infer<typeof storedEdgeRefSchema>;
export type GraphEdge = z.infer<typeof edgeSchema>;
