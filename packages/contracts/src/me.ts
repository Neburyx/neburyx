import { z } from 'zod';
import { capabilitySchema } from './policy.js';
import { identityModeSchema } from './sign-in.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const roleSchema = z.enum(['administrator', 'investigator', 'viewer']);
export const editionSchema = z.enum(['community', 'enterprise']);

export const permittedSourceSchema = z.strictObject({
  sourceId: z.string().min(1),
  viewSensitive: z.boolean(),
  /** Whether the policy masks the `pii` properties of what the person reads of this source, so that masking cannot be turned off. */
  maskedByPolicy: z.boolean(),
  synthetic: z.boolean(),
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
