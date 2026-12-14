import { isProviderAddress, type SsoSettings } from '@neburyx/contracts';
import * as client from 'openid-client';

const CALL_TIMEOUT_SECONDS = 5;
const CLOCK_TOLERANCE_SECONDS = 60;
/** Far more than a discovery document, a token answer or a set of keys takes. */
const MAX_RESPONSE_BYTES = 1024 * 1024;
const STANDARD_SCOPES = ['openid', 'profile', 'email'];
const USED_ENDPOINTS = ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const;

export type ProviderOutcome = 'failed' | 'timeout';

interface CodeReturn {
  readonly redirectUri: string;
  /** Every parameter the callback was given. */
  readonly returned: URLSearchParams;
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
}

/** What the ID token says of the person, its signature and claims checked. */
export type IdTokenClaims = client.IDToken;

interface AuthorizationStart {
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
}

export interface OidcProvider {
  /** The address that starts the code flow with PKCE at the provider. */
  authorizationUrl(start: AuthorizationStart): Promise<string>;
  /** Exchanges the code the callback brought and gives the claims of the ID token. */
  redeem(callback: CodeReturn): Promise<IdTokenClaims>;
  /** The address that ends the session at the provider and comes back; undefined where it offers none that may be used. */
  endSessionUrl(end: { readonly postLogoutRedirectUri: string }): Promise<string | undefined>;
}

const MAX_CAUSES = 5;
const CODE = /^[A-Za-z0-9_]{1,64}$/;
const ENDPOINT_REFUSED = 'OIDC_ENDPOINT_REFUSED';

/** The error and what caused it: the client library re-wraps a timeout that cuts a body short, and a network failure says why only there. */
function chainOf(error: unknown): Error[] {
  const chain: Error[] = [];
  for (let at = error; at instanceof Error && chain.length < MAX_CAUSES; at = at.cause) chain.push(at);
  return chain;
}

const codeIn = (error: Error): string | undefined => ('code' in error && typeof error.code === 'string' && CODE.test(error.code) ? error.code : undefined);

/** Whether a failed call to the provider ran out of time. */
export function providerOutcomeOf(error: unknown): ProviderOutcome {
  return chainOf(error).some((cause) => cause.name === 'TimeoutError' || codeIn(cause) === 'OAUTH_TIMEOUT') ? 'timeout' : 'failed';
}

/** A fixed code for the log: a message or a value of an error may quote what the provider sent. */
export function providerFailureCodeOf(error: unknown): string {
  return chainOf(error).map(codeIn).find((code) => code !== undefined) ?? 'UNKNOWN';
}

/** Reads an answer of the provider no further than the limit: the time limit alone leaves the memory it takes without one. */
function bounded(send: client.CustomFetch): client.CustomFetch {
  return async (url, options) => {
    const response = await send(url, options);
    if (response.body === null) return response;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw Object.assign(new Error('the provider answered with more than is read'), { code: 'OIDC_RESPONSE_REFUSED' });
      chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks), { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

const usableAuthMethods = (methods: unknown): boolean =>
  Array.isArray(methods) && methods.every((method) => typeof method === 'string') && (methods.includes('client_secret_basic') || methods.includes('client_secret_post'));

/** The method the provider says it takes; one that says nothing takes `client_secret_basic`. */
function clientAuthentication(secret: string): client.ClientAuth {
  const basic = client.ClientSecretBasic(secret);
  const post = client.ClientSecretPost(secret);
  return (as, metadata, body, headers) => {
    const methods = as.token_endpoint_auth_methods_supported;
    (methods === undefined || methods.includes('client_secret_basic') ? basic : post)(as, metadata, body, headers);
  };
}

/** The provider is looked up at the first call that needs it and kept from then on; a failed look-up is tried again at the next. */
export function createOidcProvider({ settings, clientSecret, fetch }: { readonly settings: SsoSettings; readonly clientSecret: string; readonly fetch?: client.CustomFetch }): OidcProvider {
  const issuer = new URL(settings.issuer);
  const scope = [...new Set([...STANDARD_SCOPES, ...(settings.scopes ?? [])])].join(' ');
  let discovered: Promise<client.Configuration> | undefined;

  const discover = async (): Promise<client.Configuration> => {
    const configuration = await client.discovery(issuer, settings.clientId, { [client.clockTolerance]: CLOCK_TOLERANCE_SECONDS }, clientAuthentication(clientSecret), {
      timeout: CALL_TIMEOUT_SECONDS,
      // the ID token's signature is checked even though it arrives over TLS; `http` is a provider on this machine only
      execute: [client.enableNonRepudiationChecks, ...(issuer.protocol === 'http:' ? [client.allowInsecureRequests] : [])],
      [client.customFetch]: bounded(fetch ?? ((url, options) => globalThis.fetch(url, options as RequestInit))),
    });
    const metadata = configuration.serverMetadata();
    // exactly as written, as discovery asks: the library compares them as addresses, and not at all for a setting that is the metadata's own address
    if (metadata.issuer !== settings.issuer) throw Object.assign(new Error('the provider names another issuer than the configured one'), { code: 'OIDC_ISSUER_REFUSED' });
    const methods: unknown = metadata.token_endpoint_auth_methods_supported;
    if (methods !== undefined && !usableAuthMethods(methods)) {
      throw Object.assign(new Error('the provider takes no client secret the way it is sent here'), { code: 'OIDC_CLIENT_AUTH_REFUSED' });
    }
    for (const name of USED_ENDPOINTS) {
      const endpoint = metadata[name];
      if (endpoint === undefined || !isProviderAddress(endpoint)) throw Object.assign(new Error(`the provider's ${name} is not an address that may be used`), { code: ENDPOINT_REFUSED });
    }
    return configuration;
  };

  const configured = (): Promise<client.Configuration> =>
    (discovered ??= discover().catch((error: unknown) => {
      discovered = undefined;
      throw error;
    }));

  return {
    async authorizationUrl({ redirectUri, state, nonce, verifier }) {
      const configuration = await configured();
      const address = client.buildAuthorizationUrl(configuration, {
        redirect_uri: redirectUri,
        scope,
        state,
        nonce,
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      });
      return address.href;
    },

    async redeem({ redirectUri, returned, state, nonce, verifier }) {
      const configuration = await configured();
      const address = new URL(redirectUri);
      address.search = returned.toString();
      const tokens = await client.authorizationCodeGrant(configuration, address, { expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true });
      const claims = tokens.claims();
      // the library judges `exp` and `nbf` with the tolerance, and not a token issued in the future
      if (claims === undefined || claims.iat > Date.now() / 1000 + CLOCK_TOLERANCE_SECONDS) throw Object.assign(new Error('the ID token is not one of now'), { code: 'OIDC_TOKEN_REFUSED' });
      return claims;
    },

    async endSessionUrl({ postLogoutRedirectUri }) {
      const configuration = await configured();
      const endpoint = configuration.serverMetadata().end_session_endpoint;
      if (endpoint === undefined || !isProviderAddress(endpoint)) return undefined;
      return client.buildEndSessionUrl(configuration, { post_logout_redirect_uri: postLogoutRedirectUri }).href;
    },
  };
}
