import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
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
  /** The parameter names of each entity type the destination takes, in the destination's order; a type with no entry has no fields. */
  fieldsByType: z.array(z.strictObject({ entityType: z.string().min(1), parameterNames: z.array(z.string().min(1)).min(1) })),
});

/** The source whose destinations are asked for: they are listed as the caller's view of that source allows. */
export const lookupDestinationsQuerySchema = z.strictObject({ sourceId: z.string().min(1) });

export const lookupDestinationsResponseSchema = z.strictObject({
  ...answerTagFields,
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
  ...answerTagFields,
});

export type LookupPrepareRequest = z.infer<typeof lookupPrepareRequestSchema>;
export type LookupPrepareResponse = z.infer<typeof lookupPrepareResponseSchema>;

/** What the host knows of whether the request left: `no` (the connection to the destination was never made), `unknown` (it was made, but the write is not confirmed flushed) and `yes` (the write was flushed). */
export const LOOKUP_DISPATCH_STATES = ['no', 'unknown', 'yes'] as const;
export type LookupDispatchState = (typeof LOOKUP_DISPATCH_STATES)[number];

/** How a lookup ended, as the response and the second audit event say it. */
export const LOOKUP_OUTCOMES = ['found', 'not-found', 'unavailable', 'timed-out', 'cancelled', 'too-large'] as const;
export type LookupOutcome = (typeof LOOKUP_OUTCOMES)[number];

/** Why a lookup was `unavailable`: a stable code of this closed list, never the destination's own text. */
export const LOOKUP_UNAVAILABLE_CODES = ['credential-missing', 'address-refused', 'resolve-failed', 'connect-failed', 'not-json', 'invalid-answer', 'bad-status', 'destination-unavailable'] as const;
export type LookupUnavailableCode = (typeof LOOKUP_UNAVAILABLE_CODES)[number];

/** The confirmation of one prepared lookup: the approval token the prepare answered, and the mask the lookup was prepared with. */
export const lookupSendRequestSchema = z.strictObject({ approvalToken: z.string().min(1).max(2048), mask: z.boolean().optional() });
export const lookupDenyRequestSchema = z.strictObject({ approvalToken: z.string().min(1).max(2048) });
export const lookupDenyResponseSchema = z.strictObject({ denied: z.literal(true) });

/** The most characters of one returned string that is shown; a longer one is cut and its name is listed in `truncated`. */
export const LOOKUP_MAX_STRING_CHARACTERS = 2000;

const lookupLineSchema = z.strictObject({ indent: z.number().int().min(0).max(8), text: z.string() });
/** One line of a returned item as the host built it: the key and the value apart, so no screen has to split a text on a separator. A key with nothing under it on its own line has an empty value, and a list entry's key is its number. */
const lookupRowSchema = z.strictObject({ indent: z.number().int().min(0).max(8), label: z.string(), value: z.string() });
const joinedRow = (row: { readonly label: string; readonly value: string } | undefined): string | undefined => (row === undefined ? undefined : row.label === '' ? row.value : row.value === '' ? `${row.label}:` : `${row.label}: ${row.value}`);
const lookupItemShownSchema = z.strictObject({
  number: z.number().int().positive(),
  of: z.number().int().positive(),
  origin: z.literal('external'),
  provenance: z.strictObject({ provider: z.string().min(1), retrievedAt: z.string().min(1) }),
  /** Deprecated: the rows joined as text. Use `rows`, which keeps the key and the value apart. */
  lines: z.array(lookupLineSchema).meta({ deprecated: true, description: 'Deprecated; use rows. Each row as one text, key and value joined by a colon and a space.' }),
  rows: z.array(lookupRowSchema),
  /** The names of the values that were cut at the bound, as plain text. */
  truncated: z.array(z.string()),
})
  .refine((item) => item.lines.length === item.rows.length && item.lines.every((line, at) => line.indent === item.rows[at]?.indent && line.text === joinedRow(item.rows[at])), { message: 'each deprecated line is its row with the key and the value joined' });

/** What came back from outside, as plain text, marked as outside material; or why nothing did. It holds no evidence reference and no graph identifier. */
export const lookupSendResponseSchema = z
  .strictObject({
    outcome: z.enum(LOOKUP_OUTCOMES),
    code: z.enum(LOOKUP_UNAVAILABLE_CODES).optional(),
    destination: z.strictObject({ id: z.string().min(1), label: z.string().min(1), host: z.string().min(1) }),
    retrievedAt: z.string().min(1),
    /** Whether the request left, as the host knows it: `yes` only once the write was flushed, `no` only when no connection was made. An answer (`found`, `not-found`) is always `yes`; a timeout or a too-large answer is never `no`. */
    dispatched: z.enum(LOOKUP_DISPATCH_STATES),
    /** The bytes read from the destination, measured. */
    sizeBytes: z.number().int().nonnegative(),
    /** The parameter names that were sent, never their values. */
    parameterNames: z.array(z.string().min(1)),
    /** The destination's configured timeout in whole seconds, rounded to the nearest second and at least one; only with `timed-out`. Rounded; use timeoutMs. */
    timeoutSeconds: z.number().int().positive().optional().meta({ deprecated: true, description: 'Rounded; use timeoutMs. The timeout in whole seconds, rounded to the nearest second and at least 1.' }),
    /** The destination's configured size cap in KiB, rounded up and at least one; only with `too-large`. Rounded; use maxResultBytes. */
    maxResultKiB: z.number().int().positive().optional().meta({ deprecated: true, description: 'Rounded; use maxResultBytes. The size cap in KiB, rounded up and at least 1.' }),
    /** The destination's configured timeout in milliseconds, exactly; only with `timed-out`. */
    timeoutMs: z.number().int().positive().optional(),
    /** The destination's configured size cap in bytes, exactly; only with `too-large`. */
    maxResultBytes: z.number().int().positive().optional(),
    items: z.array(lookupItemShownSchema).optional(),
    ...answerTagFields,
  })
  .refine((answer) => (answer.outcome === 'unavailable') === (answer.code !== undefined), { message: 'only an unavailable lookup carries a code' })
  .refine((answer) => (answer.outcome === 'timed-out') === (answer.timeoutSeconds !== undefined), { message: 'only a timed-out lookup carries the timeout' })
  .refine((answer) => (answer.outcome === 'too-large') === (answer.maxResultKiB !== undefined), { message: 'only a too-large lookup carries the cap' })
  .refine((answer) => (answer.outcome === 'timed-out') === (answer.timeoutMs !== undefined), { message: 'only a timed-out lookup carries the exact timeout' })
  .refine((answer) => (answer.outcome === 'too-large') === (answer.maxResultBytes !== undefined), { message: 'only a too-large lookup carries the exact cap' })
  .refine((answer) => answer.timeoutMs === undefined || answer.timeoutSeconds === Math.max(1, Math.round(answer.timeoutMs / 1000)), { message: 'timeoutSeconds is timeoutMs rounded to whole seconds' })
  .refine((answer) => answer.maxResultBytes === undefined || answer.maxResultKiB === Math.max(1, Math.ceil(answer.maxResultBytes / 1024)), { message: 'maxResultKiB is maxResultBytes rounded up to whole KiB' })
  .refine((answer) => (answer.outcome !== 'found' && answer.outcome !== 'not-found') || answer.dispatched === 'yes', { message: 'an answer comes only after the request was flushed' })
  .refine((answer) => (answer.outcome !== 'timed-out' && answer.outcome !== 'too-large') || answer.dispatched !== 'no', { message: 'a timeout or a too-large answer comes only after a connection was made' })
  .refine((answer) => (answer.outcome === 'found') === (answer.items !== undefined), { message: 'only a found lookup carries items' });

export type LookupDenyResponse = z.infer<typeof lookupDenyResponseSchema>;
export type LookupSendRequest = z.infer<typeof lookupSendRequestSchema>;
export type LookupSendResponse = z.infer<typeof lookupSendResponseSchema>;
