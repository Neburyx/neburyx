import { ANONYMOUS_ACTOR_ID, ExtensionRefusal, ssoLoginRequestSchema, ssoLoginResponseSchema, type AuditSink, type ExtensionLogger, type SignInRoute, type SsoLoginResponse } from '@neburyx/contracts';
import { randomNonce, randomPKCECodeVerifier, randomState } from 'openid-client';
import { z } from 'zod';
import { setCookie } from '../request-proof/cookies.js';
import type { SessionStore } from '../sessions/store.js';
import type { SignInThrottle } from '../sign-in-limits/throttle.js';
import { bindingCookie, bindingHashOf, clearedBindingCookie, newBindingValue, readBindingValue } from './cookie.js';
import type { PendingSignIns } from './pending.js';
import { personOf, writePerson, type WrittenPerson } from './person.js';
import { returnPathOf } from './return-path.js';
import { providerFailureCodeOf, providerOutcomeOf, type OidcProvider } from './provider.js';

const SIGN_IN_ACTION = 'auth.signin';
const CALLBACK_PATH = '/v1/auth/oidc/callback';
const SIGN_IN_PAGE = '/signin';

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
  readonly pending: PendingSignIns;
  /** The limits on attempts, which at their defaults keep one client from taking every place a started sign-in may hold. */
  readonly throttle: SignInThrottle;
  readonly sessions: Pick<SessionStore, 'issueFor'>;
  /** Makes the id of a person the sign-in creates. */
  readonly newId: () => string;
  /** Resolves only once the event is committed. */
  readonly durableAudit: () => AuditSink | undefined;
  readonly audit: () => AuditSink | undefined;
  readonly logger: () => ExtensionLogger | undefined;
}

export function createSsoRoutes({ publicOrigin, provider, pending, throttle, sessions, newId, durableAudit, audit, logger }: SsoRouteOptions): readonly SignInRoute[] {
  const https = publicOrigin.startsWith('https:');
  const redirectUri = `${publicOrigin}${CALLBACK_PATH}`;

  /** The callbacks under way, by the binding they presented; one is marked, and then fails, when the same browser starts again. */
  const answering = new Map<string, { superseded: boolean }>();

  const recordFailure = async (traceId: string): Promise<void> => {
    const lost = () => logger()?.warn({ event: 'identity.audit_failed' }, 'a failed sign-in could not be recorded');
    const sink = audit();
    if (sink === undefined) lost();
    else await sink.record({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: SIGN_IN_ACTION, result: 'failed', traceId }).catch(lost);
  };

  const bindingOf = (headers: Parameters<SignInRoute['handler']>[0]['headers']): string | undefined => {
    const cookie = headers['cookie'];
    return readBindingValue(typeof cookie === 'string' ? cookie : undefined, https);
  };

  const login: SignInRoute = {
    method: 'POST',
    url: '/v1/auth/oidc/login',
    permission: 'public',
    requestSchema: ssoLoginRequestSchema,
    responseSchema: ssoLoginResponseSchema,
    handler: async ({ headers, body, clientAddress, traceId }) => {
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
      if (!(await pending.add(state, { bindingHash: bindingHashOf(binding), nonce, verifier, returnPath }))) return busy;
      const previous = bindingOf(headers);
      const earlier = previous === undefined ? undefined : answering.get(bindingHashOf(previous));
      if (earlier !== undefined) earlier.superseded = true;
      return { ...answer({ outcome: 'redirect', authorizationUrl }), cookies: [bindingCookie(binding, https)] };
    },
  };

  /** The person's row, the success event and the session commit together or not at all. */
  const signIn = async (claims: Parameters<typeof personOf>[0], traceId: string, superseded: () => boolean): Promise<string | undefined> => {
    const person = personOf(claims);
    if (person === undefined) return undefined;
    const writer = durableAudit();
    if (writer === undefined) throw new Error('there is no writer for the event of a sign-in');
    let written: WrittenPerson | undefined;
    return sessions.issueFor(
      async (client) => (written = await writePerson(client, newId(), person))?.id,
      async (_client, transaction) => {
        if (written === undefined) return false;
        await writer.record({ actorId: written.id, actorRole: written.role, action: SIGN_IN_ACTION, result: 'success', traceId }, { transaction });
        // asked last, and the commit follows: a start of this browser that came before wins, one that comes after does not undo it
        return !superseded();
      },
    );
  };

  const callback: SignInRoute = {
    method: 'GET',
    url: CALLBACK_PATH,
    permission: 'public',
    query: callbackQuerySchema,
    handler: async ({ headers, query, traceId }) => {
      const binding = bindingOf(headers);
      const { state } = callbackQuerySchema.parse(query);
      const held = binding === undefined || typeof state !== 'string' ? undefined : await pending.take(state, bindingHashOf(binding));
      const taken = held === undefined ? undefined : held.bindingHash;
      const flight = { superseded: false };
      if (taken !== undefined) answering.set(taken, flight);
      // only the callback that used a sign-in up drops the cookie, and not once this browser has started another: both have one name
      const cleared = () => (taken === undefined || flight.superseded ? [] : [clearedBindingCookie(https)]);
      const refused = async (stage: 'state' | 'response' | 'provider' | 'person' | 'store', error?: unknown) => {
        const outcome = stage === 'provider' ? providerOutcomeOf(error) : 'failed';
        logger()?.warn({ event: 'identity.sign_in_failed', stage, outcome, traceId, ...(error === undefined ? {} : { code: providerFailureCodeOf(error) }) }, 'a sign-in did not complete');
        await recordFailure(traceId);
        return { redirect: `${SIGN_IN_PAGE}?${new URLSearchParams({ outcome, traceId }).toString()}`, cookies: cleared() };
      };

      try {
        if (held === undefined || typeof state !== 'string') return await refused('state');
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
          token = await signIn(claims, traceId, () => flight.superseded);
        } catch (error) {
          return await refused('store', error);
        }
        if (token === undefined) return await refused('person');
        return { redirect: held.returnPath, cookies: [setCookie('session', token, https), ...cleared()] };
      } finally {
        if (taken !== undefined) answering.delete(taken);
      }
    },
  };

  return [login, callback];
}
