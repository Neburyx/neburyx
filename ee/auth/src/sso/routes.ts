import { ANONYMOUS_ACTOR_ID, ssoLoginRequestSchema, ssoLoginResponseSchema, type AuditSink, type ExtensionLogger, type SignInRoute, type SsoLoginResponse } from '@neburyx/contracts';
import { randomNonce, randomPKCECodeVerifier, randomState } from 'openid-client';
import { bindingCookie, bindingHashOf, newBindingValue } from './cookie.js';
import type { PendingSignIns } from './pending.js';
import { providerFailureCodeOf, providerOutcomeOf, type OidcProvider } from './provider.js';

const SIGN_IN_ACTION = 'auth.signin';
const CALLBACK_PATH = '/v1/auth/oidc/callback';

export interface SsoRouteOptions {
  /** The origin browsers use, as `server.public_url` gave it. */
  readonly publicOrigin: string;
  readonly provider: OidcProvider;
  readonly pending: PendingSignIns;
  readonly audit: () => AuditSink | undefined;
  readonly logger: () => ExtensionLogger | undefined;
}

export function createSsoRoutes({ publicOrigin, provider, pending, audit, logger }: SsoRouteOptions): readonly SignInRoute[] {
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
    handler: async ({ traceId }) => {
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
      if (!(await pending.add(state, { bindingHash: bindingHashOf(binding), nonce, verifier }))) return busy;
      return { ...answer({ outcome: 'redirect', authorizationUrl }), cookies: [bindingCookie(binding, https)] };
    },
  };

  return [login];
}
