import type { ConfigureOutcome, SignInSettings } from '@neburyx/contracts';

export const NO_CLIENT_SECRET_PROBLEM = 'auth.sso.client_secret_env names an environment variable that is unset or empty';

const NO_GROUP_MAPPED_WARNING = { event: 'identity.no_group_mapped', message: 'auth.sso.roles maps no group to a role: a person who signs in can use nothing' } as const;

/** No call to the provider is made here, so a provider that is down does not stop a start. */
export function configureSignIn(env: Readonly<Record<string, string | undefined>>, signIn: SignInSettings | undefined): ConfigureOutcome {
  if (signIn?.mode !== 'sso') return { ok: true };
  const name = signIn.sso.clientSecretEnv;
  if (!Object.hasOwn(env, name) || !env[name]) return { ok: false, problems: [NO_CLIENT_SECRET_PROBLEM] };
  const mapped = Object.values(signIn.sso.roles ?? {}).some((names) => names.length > 0);
  return mapped ? { ok: true } : { ok: true, warnings: [NO_GROUP_MAPPED_WARNING] };
}
