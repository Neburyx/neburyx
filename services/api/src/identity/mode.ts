import type { IdentityMode, SignInFacts } from '@neburyx/contracts';
import type { MappingModel } from '../mapping/model.js';

export const SIGN_IN_NOT_IN_BUILD_MESSAGE = 'invalid configuration: auth.mode is set but this build has no sign-in code';

export function identityModeOf(mapping: MappingModel): IdentityMode {
  return mapping.auth?.mode ?? 'none';
}

/** What a signed-out browser may be told: the mode, and the organization's name only where there is a sign-in to show it on. */
export function signInFactsOf(mapping: MappingModel): SignInFacts {
  const mode = identityModeOf(mapping);
  return { identityMode: mode, organization: mode === 'none' ? null : (mapping.auth?.organization ?? null) };
}
