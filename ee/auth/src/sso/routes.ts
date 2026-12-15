import { ANONYMOUS_ACTOR_ID, ExtensionRefusal, ssoLoginRequestSchema, ssoLoginResponseSchema, type AuditSink, type ExtensionLogger, type SignInRoute, type SsoLoginResponse, type SsoSettings } from '@neburyx/contracts';
import { randomNonce, randomPKCECodeVerifier, randomState } from 'openid-client';
import { z } from 'zod';
import { cookieName, readCookie, setCookie } from '../request-proof/cookies.js';
import type { SessionStore } from '../sessions/store.js';
import type { SignInThrottle } from '../sign-in-limits/throttle.js';
import { bindingCookie, bindingHashOf, newBindingValue, readBindingValue } from './cookie.js';
import { recordMemberships } from './membership-record.js';
import type { PendingSignIns } from './pending.js';
import { clearedSignOutCookie, readSignOutValue, type SignOutPasses } from './sign-out.js';
import { personOf, writePerson, writeRole, type WrittenPerson } from './person.js';
import { returnPathOf } from './return-path.js';
import { syncTeams, type MembershipChange } from './teams.js';
import { DEFAULT_GROUPS_CLAIM, groupsClaimOf, roleOf } from './role.js';
import { providerFailureCodeOf, providerOutcomeOf, type OidcProvider } from './provider.js';

const SIGN_IN_ACTION = 'auth.signin';
const ROLE_CHANGE_ACTION = 'user.role.changed';
const CALLBACK_PATH = '/v1/auth/oidc/callback';
const SIGN_IN_PAGE = '/signin';
const PROVIDER_SIGN_OUT_PATH = '/v1/auth/oidc/logout';

const UNREADABLE_GROUPS = {
  'left-out': 'the identity provider left the groups out of the ID token, so the sign-in gives no role',
  invalid: 'the groups claim of a sign-in is not a list of names within the limits, so the sign-in gives no role',
} as const;

const headerOf = (headers: Parameters<SignInRoute['handler']>[0]['headers']): string | undefined => (typeof headers['cookie'] === 'string' ? headers['cookie'] : undefined);

/** Any parameters, repeated ones included: a bad callback ends at the sign-in page and not as an error answer. */
const callbackQuerySchema = z.looseObject({});

/** Undefined when a parameter is repeated. */
function singleParameters(query: unknown): URLSearchParams | undefined {
  const entries = Object.entries(callbackQuerySchema.parse(query));
  return entries.every((entry): entry is [string, string] => typeof entry[1] === 'string') ? new URLSearchParams(entries) : undefined;
}

export interface SsoRouteOptions {
  /** The origin browsers use, as `server.public_url` gave it. */
  readonly publicOrigin: string;
  readonly provider: OidcProvider;
  readonly roles: SsoSettings['roles'];
  readonly groupsClaim: SsoSettings['groupsClaim'];
  readonly pending: PendingSignIns;
  /** What a sign-out here gives the browser, so that it may be sent on to the provider. */
  readonly signOutPasses: SignOutPasses;
  /** The limits on attempts, which at their defaults keep one client from taking every place a started sign-in may hold. */
  readonly throttle: Pick<SignInThrottle, 'admit'>;
  readonly sessions: Pick<SessionStore, 'issueFor'>;
  /** Makes the id of a person the sign-in creates. */
  readonly newId: () => string;
  /** Resolves only once the event is committed. */
  readonly durableAudit: () => AuditSink | undefined;
  readonly audit: () => AuditSink | undefined;
  readonly logger: () => ExtensionLogger | undefined;
}

export function createSsoRoutes({ publicOrigin, provider, roles, groupsClaim = DEFAULT_GROUPS_CLAIM, pending, signOutPasses, throttle, sessions, newId, durableAudit, audit, logger }: SsoRouteOptions): readonly SignInRoute[] {
  const https = publicOrigin.startsWith('https:');
  const redirectUri = `${publicOrigin}${CALLBACK_PATH}`;

  const recordFailure = async (traceId: string): Promise<void> => {
    const lost = () => logger()?.warn({ event: 'identity.audit_failed' }, 'a failed sign-in could not be recorded');
    const sink = audit();
    if (sink === undefined) lost();
    else await sink.record({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: SIGN_IN_ACTION, result: 'failed', traceId }).catch(lost);
  };

  const login: SignInRoute = {
    method: 'POST',
    url: '/v1/auth/oidc/login',
    permission: 'public',
    requestSchema: ssoLoginRequestSchema,
    responseSchema: ssoLoginResponseSchema,
    handler: async ({ headers, body, clientAddress, traceId }) => {
      // the application has refused a request whose value is not proved: it is what tells that two starts are of one browser
      const browser = readCookie(headerOf(headers), cookieName('preSession', https), (text) => text !== '');
      if (browser === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const admission = await throttle.admit({ clientAddress });
      if (!admission.admitted) {
        // the limit on everybody is the server being busy, not this person asking too often
        throw new ExtensionRefusal({ code: 'RATE_LIMITED', retryAfterMs: admission.retryAfterMs, ...(admission.limit === 'total' ? { reason: 'busy' as const } : {}) });
      }
      const returnPath = returnPathOf(ssoLoginRequestSchema.parse(body ?? {}).returnPath, publicOrigin);
      const answer = (body: SsoLoginResponse) => ({ body });
      const busy = answer({ outcome: 'busy', traceId });
      if (await pending.isFull()) return busy;
      const [state, nonce, verifier, binding] = [randomState(), randomNonce(), randomPKCECodeVerifier(), newBindingValue()];
      let authorizationUrl: string;
      try {
        authorizationUrl = await provider.authorizationUrl({ redirectUri, state, nonce, verifier });
      } catch (error) {
        const outcome = providerOutcomeOf(error);
        logger()?.warn({ event: 'identity.provider_failed', outcome, code: providerFailureCodeOf(error), traceId }, 'the identity provider could not be reached to start a sign-in');
        await recordFailure(traceId);
        return answer({ outcome, traceId });
      }
      // the browser's earlier sign-ins give way to this one, so that who is chosen last is who is signed in
      if (!(await pending.add(state, { bindingHash: bindingHashOf(binding), browserHash: bindingHashOf(browser), nonce, verifier, returnPath }))) return busy;
      return { ...answer({ outcome: 'redirect', authorizationUrl }), cookies: [bindingCookie(binding, https)] };
    },
  };

  /** The person's row, role and teams, the durable events and the session commit together or not at all; the event of a membership change is queued after the commit. */
  const signIn = async (claims: Parameters<typeof personOf>[0], traceId: string, claim: () => boolean): Promise<string | undefined> => {
    const person = personOf(claims);
    if (person === undefined) return undefined;
    const writer = durableAudit();
    if (writer === undefined) throw new Error('there is no writer for the event of a sign-in');
    const read = groupsClaimOf(claims, groupsClaim);
    // the claim's name and never anything it holds
    if (read.kind === 'unreadable') logger()?.warn({ event: 'identity.groups_unreadable', claim: groupsClaim, cause: read.cause, traceId }, UNREADABLE_GROUPS[read.cause]);
    const role = roleOf(read, roles);
    let written: WrittenPerson | undefined;
    let memberships: MembershipChange | undefined;
    const token = await sessions.issueFor(
      async (client) => {
        written = await writePerson(client, newId(), person);
        if (written !== undefined && written.role !== role) await writeRole(client, written.id, role);
        // a list that could not be read changes no membership: removing every team for it would be wrong
        if (written !== undefined && read.kind !== 'unreadable') memberships = await syncTeams(client, written.id, read.kind === 'read' ? read.groups : [], newId);
        return written?.id;
      },
      async (_client, transaction) => {
        if (written === undefined) return false;
        const actor = { actorId: written.id, actorRole: role, result: 'success', traceId } as const;
        if (written.role !== role) await writer.record({ ...actor, action: ROLE_CHANGE_ACTION, detail: { roleChange: { from: written.role, to: role } } }, { transaction });
        await writer.record({ ...actor, action: SIGN_IN_ACTION }, { transaction });
        // asked last, and the commit follows
        return claim();
      },
    );
    // a token means the transaction committed
    if (token !== undefined && written !== undefined && memberships !== undefined) await recordMemberships({ audit: audit(), logger: logger() }, { actorId: written.id, actorRole: role, traceId }, memberships);
    return token;
  };

  const callback: SignInRoute = {
    method: 'GET',
    url: CALLBACK_PATH,
    permission: 'public',
    query: callbackQuerySchema,
    handler: async ({ headers, query, traceId }) => {
      // the binding cookie is left to expire: its state is used once, and dropping it could drop the cookie of a later start
      const binding = readBindingValue(headerOf(headers), https);
      const { state } = callbackQuerySchema.parse(query);
      const held = binding === undefined || typeof state !== 'string' ? undefined : await pending.take(state, bindingHashOf(binding));
      const refused = async (stage: 'state' | 'response' | 'provider' | 'person' | 'store', error?: unknown) => {
        const outcome = stage === 'provider' ? providerOutcomeOf(error) : 'failed';
        logger()?.warn({ event: 'identity.sign_in_failed', stage, outcome, traceId, ...(error === undefined ? {} : { code: providerFailureCodeOf(error) }) }, 'a sign-in did not complete');
        await recordFailure(traceId);
        return { redirect: `${SIGN_IN_PAGE}?${new URLSearchParams({ outcome, traceId }).toString()}` };
      };

      if (held === undefined || typeof state !== 'string') return refused('state');
      try {
        const returned = singleParameters(query);
        if (returned === undefined) return await refused('response');
        let claims;
        try {
          claims = await provider.redeem({ redirectUri, returned, state, nonce: held.nonce, verifier: held.verifier });
        } catch (error) {
          return await refused('provider', error);
        }
        let token;
        try {
          token = await signIn(claims, traceId, held.claim);
        } catch (error) {
          return await refused('store', error);
        }
        if (token === undefined) return await refused('person');
        // a later start stopped waiting for this commit: the session is given to nobody
        if (held.settle()) return await refused('person');
        return { redirect: held.returnPath, cookies: [setCookie('session', token, https)] };
      } finally {
        held.settle();
      }
    },
  };

  const providerSignOut: SignInRoute = {
    method: 'GET',
    url: PROVIDER_SIGN_OUT_PATH,
    permission: 'public',
    handler: async ({ headers, traceId }) => {
      const value = readSignOutValue(headerOf(headers), https);
      const site = headers['sec-fetch-site'];
      // another site's navigation spends nothing
      if (value === undefined || (site !== undefined && site !== 'same-origin')) return { redirect: SIGN_IN_PAGE };
      const cookies = [clearedSignOutCookie(https)];
      if (!signOutPasses.take(value)) return { redirect: SIGN_IN_PAGE, cookies };
      try {
        const address = await provider.endSessionUrl({ postLogoutRedirectUri: `${publicOrigin}${SIGN_IN_PAGE}` });
        return { redirect: address ?? SIGN_IN_PAGE, cookies };
      } catch (error) {
        logger()?.warn({ event: 'identity.provider_failed', outcome: providerOutcomeOf(error), code: providerFailureCodeOf(error), traceId }, 'the identity provider could not be reached to sign out there');
        return { redirect: SIGN_IN_PAGE, cookies };
      }
    },
  };

  return [login, callback, providerSignOut];
}
