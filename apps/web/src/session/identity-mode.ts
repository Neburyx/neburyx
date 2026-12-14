import type { MeResponse } from '@neburyx/contracts';

/** Whether a person has a session of their own here, however they proved who they are. */
export const peopleSignIn = (mode: MeResponse['identityMode'] | undefined): boolean => mode === 'user_based' || mode === 'sso';
