import { useCallback } from 'react';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import type { TypeNameOf } from './lead-model.js';

/** The display name of an entity type as the source profile names it, where the profile is read. */
export function useTypeNameOf(): TypeNameOf {
  const profile = useProfileWhenProvided();
  return useCallback((type: string) => profile?.entityTypes.find((candidate) => candidate.type === type)?.displayName, [profile]);
}
