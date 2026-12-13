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
}

/** What the sign-in code is configured with: the provider with the `sso` mode, and with that mode alone. */
export type SignInSettings = { readonly mode: 'sso'; readonly sso: SsoSettings } | { readonly mode: 'user_based' };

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
