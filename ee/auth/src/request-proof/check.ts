import { isSessionToken } from '../sessions/token.js';
import { cookieName, readCookie } from './cookies.js';
import type { PreSessionValues } from './pre-session.js';
import { isProofOf } from './proof.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Anything else, an unknown or joined value included, is taken for another site. */
const OWN_SITES = new Set(['same-origin', 'none']);

export interface RequestFacts {
  readonly method: string;
  readonly cookie: string | undefined;
  /** A header sent twice may arrive as a list or as one joined text; neither matches anything. */
  readonly origin: string | readonly string[] | undefined;
  readonly fetchSite: string | readonly string[] | undefined;
  readonly proof: string | readonly string[] | undefined;
}

export interface RequestChecks {
  /** The token of the one well-formed session cookie, the only reading of it that the resolver and the checks share. */
  sessionToken(cookie: string | undefined): string | undefined;
  /** Whether a request may act under the session cookie it carries; one that carries none has nothing to misuse. `changes` marks a route that changes something under a safe method. */
  allowsSession(facts: RequestFacts, changes: boolean): boolean;
  /** Whether a request with no proof to show, a navigation, came from this origin or from no page at all. */
  allowsNavigation(facts: RequestFacts): boolean;
  /** Whether a request made before there is a session comes from this origin's own page in this browser. */
  allowsPreSession(facts: RequestFacts): boolean;
  /** Whether the request shows the app itself is at work, which is what renews a session. */
  showsActivity(facts: RequestFacts): boolean;
}

export function createRequestChecks({ origin, preSession }: { readonly origin: string; readonly preSession: PreSessionValues }): RequestChecks {
  const https = origin.startsWith('https:');
  const sessionToken = (cookie: string | undefined) => readCookie(cookie, cookieName('session', https), isSessionToken);
  const provesSession = (facts: RequestFacts, token: string) => isProofOf('session', token, facts.proof);

  const fromThisOrigin = (facts: RequestFacts) =>
    (facts.origin === undefined || facts.origin === origin) && (facts.fetchSite === undefined || (typeof facts.fetchSite === 'string' && OWN_SITES.has(facts.fetchSite)));

  return {
    sessionToken,
    allowsNavigation: fromThisOrigin,

    allowsSession(facts, changes) {
      const token = sessionToken(facts.cookie);
      if (token === undefined) return true;
      if (!fromThisOrigin(facts)) return false;
      if (!SAFE_METHODS.has(facts.method)) return facts.origin === origin && provesSession(facts, token);
      return !changes || provesSession(facts, token);
    },

    allowsPreSession(facts) {
      const value = readCookie(facts.cookie, cookieName('preSession', https), (text) => preSession.isValid(text));
      return value !== undefined && facts.origin === origin && isProofOf('preSession', value, facts.proof);
    },

    showsActivity(facts) {
      const token = sessionToken(facts.cookie);
      return token !== undefined && (facts.origin === origin || facts.fetchSite === 'same-origin' || provesSession(facts, token));
    },
  };
}
