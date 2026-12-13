import type { RequestGuard } from '@neburyx/contracts';
import type { SessionStore } from '../sessions/store.js';
import type { RequestChecks } from './check.js';
import { cookieName, readCookie, setCookie } from './cookies.js';
import type { PreSessionValues } from './pre-session.js';
import { proofOf } from './proof.js';

export interface RequestGuardOptions {
  readonly checks: RequestChecks;
  readonly preSession: PreSessionValues;
  readonly store: Pick<SessionStore, 'renew'>;
  readonly https: boolean;
  /** Told when a session could not be renewed; the request it belongs to is answered all the same. */
  readonly onRenewalFailure: () => void;
}

export function createRequestGuard({ checks, preSession, store, https, onRenewalFailure }: RequestGuardOptions): RequestGuard {
  return {
    allows(request, kind, changes) {
      if (!request.secure) return false;
      return kind === 'preSession' ? checks.allowsPreSession(request) : checks.allowsSession(request, changes);
    },

    allowsNavigation: (request) => request.secure && checks.allowsNavigation(request),

    async accepted(request) {
      const token = checks.sessionToken(request.cookie);
      // a navigation another site started reaches here on the one route that asks for no proof, and renews nothing
      if (token === undefined || !checks.allowsNavigation(request) || !checks.showsActivity(request)) return;
      await store.renew(token).catch(onRenewalFailure);
    },

    sessionProof(cookie) {
      const token = checks.sessionToken(cookie);
      return token === undefined ? undefined : proofOf('session', token);
    },

    preSession(cookie) {
      const held = readCookie(cookie, cookieName('preSession', https), (value) => preSession.isValid(value));
      if (held !== undefined) return { cookie: undefined, proof: proofOf('preSession', held) };
      const value = preSession.issue();
      return { cookie: setCookie('preSession', value, https), proof: proofOf('preSession', value) };
    },
  };
}
