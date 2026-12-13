import type { ConfigureOutcome, SignInSettings } from '@neburyx/contracts';

export const NO_CLIENT_SECRET_PROBLEM = 'auth.sso.client_secret_env names an environment variable that is unset or empty';

/** No call to the provider is made here, so a provider that is down does not stop a start. */
export function configureSignIn(env: Readonly<Record<string, string | undefined>>, signIn: SignInSettings | undefined): ConfigureOutcome {
  if (signIn?.mode !== 'sso') return { ok: true };
  const name = signIn.sso.clientSecretEnv;
  return Object.hasOwn(env, name) && env[name] ? { ok: true } : { ok: false, problems: [NO_CLIENT_SECRET_PROBLEM] };
}
