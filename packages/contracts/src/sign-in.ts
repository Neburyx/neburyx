import { z } from 'zod';

/** The ways a person signs in. An installation with none of them has one local user and no sign-in. */
export const SIGN_IN_MODES = ['sso', 'user_based'] as const;

export const identityModeSchema = z.enum(['none', ...SIGN_IN_MODES]);

export type IdentityMode = z.infer<typeof identityModeSchema>;

/**
 * What a browser with no session may learn before it signs in. `syntheticData` is true only where there is a sign-in and every configured source is marked
 * synthetic; nothing else about the sources is said.
 */
export const signInFactsSchema = z.strictObject({ identityMode: identityModeSchema, organization: z.string().min(1).nullable(), syntheticData: z.boolean() });

export type SignInFacts = z.infer<typeof signInFactsSchema>;

/** The identity provider of the `sso` mode as the mapping names it; the secret stays in the environment variable. */
export interface SsoSettings {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecretEnv: string;
  /** Asked for beside `openid profile email`, which are always asked. */
  readonly scopes?: readonly string[];
  /** The claim of the ID token that names the person's groups; `groups` when not given. */
  readonly groupsClaim?: string;
  /** The provider's groups that give each role. */
  readonly roles?: { readonly administrator?: readonly string[]; readonly investigator?: readonly string[]; readonly viewer?: readonly string[] };
}

/** What the sign-in code is configured with: the provider with the `sso` mode, and with that mode alone. */
export type SignInSettings = { readonly mode: 'sso'; readonly sso: SsoSettings } | { readonly mode: 'user_based' };

/** The page of the app a person came from; judged before it is kept. */
export const ssoLoginRequestSchema = z.strictObject({ returnPath: z.string().max(2048).optional() });

export type SsoLoginRequest = z.infer<typeof ssoLoginRequestSchema>;

/** The provider's address to go to, or why there is none, with the reference support finds it by. */
export const ssoLoginResponseSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('redirect'), authorizationUrl: z.string().min(1) }),
  z.strictObject({ outcome: z.enum(['failed', 'timeout', 'busy']), traceId: z.string().min(1) }),
]);

export type SsoLoginResponse = z.infer<typeof ssoLoginResponseSchema>;

/** An authority after `//` with no `@`, and only the characters RFC 3986 allows elsewhere, a fragment left out. */
const WRITTEN_ADDRESS = /^https?:\/\/[A-Za-z0-9\-._~!$&'()*+,;=%:[\]]+([/?][A-Za-z0-9\-._~!$&'()*+,;=%:@/?[\]]*)?$/i;
const LOOPBACK_HOST = /^(localhost|\[::1\]|127(\.\d{1,3}){3})$/;

/** Whether an identity provider may be reached at this address: `https`, or `http` on this machine only, with no user name, password or fragment. */
export function isProviderAddress(address: string): boolean {
  // the parser repairs a missing `//`, spaces and backslashes, and the address is kept as written
  if (!WRITTEN_ADDRESS.test(address) || !URL.canParse(address)) return false;
  const url = new URL(address);
  if (url.username !== '' || url.password !== '') return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOST.test(url.hostname));
}
