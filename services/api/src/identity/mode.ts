import type { IdentityMode, SignInFacts, SignInSettings } from '@neburyx/contracts';
import type { MappingModel } from '../mapping/model.js';

export const SIGN_IN_NOT_IN_BUILD_MESSAGE = 'invalid configuration: auth.mode is set but this build has no sign-in code';

export const LINKS_WITHOUT_MODE_MESSAGE = 'invalid configuration: links is set but auth.mode is not';

export function identityModeOf(mapping: MappingModel): IdentityMode {
  return mapping.auth?.mode ?? 'none';
}

/** What a signed-out browser may be told: the mode, and, only where there is a sign-in to show them on, the organization's name and whether all the data is synthetic. */
export function signInFactsOf(mapping: MappingModel): SignInFacts {
  const mode = identityModeOf(mapping);
  const synthetic = mapping.sources.length > 0 && mapping.sources.every((source) => source.synthetic);
  return { identityMode: mode, organization: mode === 'none' ? null : (mapping.auth?.organization ?? null), syntheticData: mode !== 'none' && synthetic };
}

/** What the sign-in code is configured with; absent with no mode. */
export function signInSettingsOf(mapping: MappingModel): SignInSettings | undefined {
  const { mode, sso } = mapping.auth ?? {};
  if (mode !== 'sso') return mode === undefined ? undefined : { mode };
  if (sso === undefined) throw new Error('the sso mode has no provider');
  return { mode, sso };
}
