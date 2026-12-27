import type { PrincipalResolver } from '@neburyx/contracts';
import type { RequestChecks } from '../request-proof/check.js';
import type { SessionStore } from './store.js';

/** The person of a request is the one of its live session. It writes nothing: a session is renewed only once the request has passed every check. */
export function createSessionResolver({ checks, store }: { readonly checks: Pick<RequestChecks, 'sessionToken'>; readonly store: Pick<SessionStore, 'lookup' | 'personNow'> }): PrincipalResolver {
  const personOf: PrincipalResolver['resolve'] = async (request) => {
    const token = checks.sessionToken(request.cookie);
    return token === undefined ? undefined : store.lookup(token);
  };
  return {
    resolve: personOf,
    again: personOf,
    current: (principalId) => store.personNow(principalId),
  };
}
