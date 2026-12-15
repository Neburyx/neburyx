import type { ProfileExtension } from '@neburyx/contracts';
import { createIdentityExtension as createSignInExtension } from '@neburyx/ee-auth';
import { createPolicyExtension } from '@neburyx/ee-policy';
import { composeProfileExtensions } from '../profile/compose.js';

type SignInOptions = Parameters<typeof createSignInExtension>[0];

/** The sign-in code with the role policy beside it, as the application loads them for a mode. */
export function createIdentityExtension(options?: SignInOptions): ProfileExtension {
  return composeProfileExtensions([createSignInExtension(options), createPolicyExtension()]);
}
