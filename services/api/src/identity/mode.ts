import type { IdentityMode } from '@neburyx/contracts';
import type { MappingModel } from '../mapping/model.js';

export const SIGN_IN_NOT_IN_BUILD_MESSAGE = 'invalid configuration: auth.mode is set but this build has no sign-in code';

export function identityModeOf(mapping: MappingModel): IdentityMode {
  return mapping.auth?.mode ?? 'none';
}
