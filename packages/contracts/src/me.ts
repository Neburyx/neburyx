import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { capabilitySchema } from './policy.js';
import { identityModeSchema } from './sign-in.js';
import { accessTagSchema } from './graph.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const roleSchema = z.enum(['administrator', 'investigator', 'viewer']);
export const editionSchema = z.enum(['community', 'enterprise']);

export const permittedSourceSchema = z.strictObject({
  sourceId: z.string().min(1),
  /** Whether the person holds the sensitive-properties grant on this source. */
  viewSensitive: z.boolean(),
  /** Whether the policy masks the `pii` properties of what the person reads of this source when a request does not ask for the values. */
  maskedByPolicy: z.boolean(),
  /** Whether the person may turn masking off on this source, which they ask for on each request. Saying so permits nothing. */
  canReveal: z.boolean(),
  synthetic: z.boolean(),
  /** For a signed-in person: what was read of this source under another text is not to be reused. */
  access: accessTagSchema.optional(),
  /** A source whose decision cannot be made is listed all the same, with no text, not to be kept, and nothing offered on it. One whose type rules the server cannot confirm has no text either and is not to be kept. */
  ...answerTagFields,
});

export const meResponseSchema = z.strictObject({
  principal: z.strictObject({
    id: z.string().regex(UUID_PATTERN),
    displayName: z.string().min(1),
    role: roleSchema.nullable(),
    /** Present where the person signs in with a password of this installation, so has one to change. */
    localAccount: z.literal(true).optional(),
  }),
  /** What the person may do, as the policy answers for them; every capability when no identity mode is set, none for a person with no role. */
  capabilities: z.array(capabilitySchema),
  edition: editionSchema,
  identityMode: identityModeSchema,
  sources: z.array(permittedSourceSchema),
});

export type MeResponse = z.infer<typeof meResponseSchema>;
