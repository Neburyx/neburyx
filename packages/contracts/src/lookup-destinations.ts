import { z } from 'zod';
import { referenceTextSchema } from './entities.js';

/** What the operator's lookup file lets a user see of one destination: never its URL path, query, credential or the property names behind its fields. */
export const lookupDestinationSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  kind: z.string().min(1),
  /** True when the destination's own entry allows a private address; the screen shows an "Internal network" badge for it. */
  internalNetwork: z.boolean(),
  entityTypes: z.array(z.string().min(1)),
  parameterNames: z.array(z.string().min(1)),
});

export const lookupDestinationsResponseSchema = z.strictObject({
  configured: z.boolean(),
  destinations: z.array(lookupDestinationSchema),
});

export type LookupDestination = z.infer<typeof lookupDestinationSchema>;
export type LookupDestinationsResponse = z.infer<typeof lookupDestinationsResponseSchema>;

/** The minutes a prepared lookup waits for its confirmation. */
export const LOOKUP_APPROVAL_MINUTES = 15;
/** The one reason given for a field that is not sent, whether it is masked, unreadable or empty for the viewer. */
export const LOOKUP_NOT_SENT_REASON = 'not-available' as const;

const subjectReferenceSchema = z.strictObject({ entityType: z.string().min(1), stableId: referenceTextSchema });

/** The request to prepare one outside lookup: the investigation, the element in it, the destination and the viewer's mask. */
export const lookupPrepareRequestSchema = z.strictObject({
  investigationId: z.string().min(1),
  destinationId: z.string().min(1),
  ref: subjectReferenceSchema,
  mask: z.boolean().optional(),
});

/** What would be sent and where, exactly as it would be sent, and the signed approval that lets one confirmation send exactly that. */
export const lookupPrepareResponseSchema = z.strictObject({
  approvalId: z.string().min(1),
  approvalToken: z.string().min(1),
  approvalMinutes: z.number().int().positive(),
  destination: z.strictObject({ id: z.string().min(1), label: z.string().min(1), host: z.string().min(1) }),
  subject: z.strictObject({ label: z.string() }),
  payload: z.array(z.strictObject({ parameter: z.string().min(1), value: z.string() })).min(1),
  notSent: z.array(z.strictObject({ parameter: z.string().min(1), reason: z.literal(LOOKUP_NOT_SENT_REASON) })),
});

export type LookupPrepareRequest = z.infer<typeof lookupPrepareRequestSchema>;
export type LookupPrepareResponse = z.infer<typeof lookupPrepareResponseSchema>;
