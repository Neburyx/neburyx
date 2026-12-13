export const SSO_SECRET_ENV = { OIDC_CLIENT_SECRET: 'synthetic-client-secret' };

export const SSO_PROVIDER = { issuer: 'https://id.example.test', client_id: 'neburyx', client_secret_env: 'OIDC_CLIENT_SECRET' };

/** An `auth` block a server accepts for the mode. */
export function authBlockOf(mode: string | undefined, more: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { ...(mode === undefined ? {} : { mode }), ...more, ...(mode === 'sso' ? { sso: SSO_PROVIDER } : {}) };
}
