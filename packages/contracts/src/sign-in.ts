import { z } from 'zod';

/** The ways a person signs in. An installation with none of them has one local user and no sign-in. */
export const SIGN_IN_MODES = ['sso', 'user_based'] as const;

export const identityModeSchema = z.enum(['none', ...SIGN_IN_MODES]);

export type IdentityMode = z.infer<typeof identityModeSchema>;

/**
 * What a browser with no session may learn before it signs in. `syntheticData` is true only where there is a sign-in and every configured source is marked
 * synthetic; nothing else about the sources is said.
 */
export const signInFactsSchema = z.strictObject({ identityMode: identityModeSchema, organization: z.string().min(1).nullable(), syntheticData: z.boolean() });

export type SignInFacts = z.infer<typeof signInFactsSchema>;
