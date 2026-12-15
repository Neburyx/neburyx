import type { MeResponse } from '@neburyx/contracts';

/** Where people sign in, whichever way the server says they do. */
export const SIGN_IN_PATH = '/signin';

/** The page of the emergency account. Nothing the application shows leads there: only a person of that account is sent, by this module's answer. */
export const LOCAL_SIGN_IN_PATH = '/signin/local';

type Whose = Pick<MeResponse, 'identityMode'> & { readonly principal: Pick<MeResponse['principal'], 'localAccount'> };

/** Whether the person is the local account of a deployment where everyone else signs in at a provider, which may be down. */
export const isEmergencyAccount = (me: Whose | undefined): boolean => me?.identityMode === 'sso' && me.principal.localAccount === true;

/** Where a person who signed out, or whose session ended, signs in again. */
export const signInPathOf = (me: Whose | undefined): string => (isEmergencyAccount(me) ? LOCAL_SIGN_IN_PATH : SIGN_IN_PATH);
