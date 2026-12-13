import { describe, expect, it } from 'vitest';
import { configureSignIn, NO_CLIENT_SECRET_PROBLEM } from './settings.js';

const sso = { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };

describe('the sign-in settings', () => {
  it.each([
    ['unset', {}],
    ['empty', { OIDC_CLIENT_SECRET: '' }],
  ])('are refused with the secret %s, by a fixed message', (_what, env) => {
    expect(configureSignIn(env, { mode: 'sso', sso })).toEqual({ ok: false, problems: [NO_CLIENT_SECRET_PROBLEM] });
  });

  it('are refused when the variable is named like a member every object has', () => {
    expect(configureSignIn({}, { mode: 'sso', sso: { ...sso, clientSecretEnv: 'constructor' } })).toEqual({ ok: false, problems: [NO_CLIENT_SECRET_PROBLEM] });
  });

  it('are accepted with the secret set, and nothing of it is answered', () => {
    expect(configureSignIn({ OIDC_CLIENT_SECRET: 'synthetic-marker-secret' }, { mode: 'sso', sso: { ...sso, roles: { viewer: ['viewers'] } } })).toEqual({ ok: true });
  });

  it.each([
    ['no roles', {}],
    ['roles with no group', { roles: { administrator: [], viewer: [] } }],
  ])('warn, by a fixed message, of %s', (_what, more) => {
    expect(configureSignIn({ OIDC_CLIENT_SECRET: 'synthetic-marker-secret' }, { mode: 'sso', sso: { ...sso, ...more } })).toEqual({ ok: true, warnings: [{ event: 'identity.no_group_mapped', message: 'auth.sso.roles maps no group to a role: a person who signs in can use nothing' }] });
  });

  it('need no secret for accounts kept in the application', () => {
    expect(configureSignIn({}, { mode: 'user_based' })).toEqual({ ok: true });
    expect(configureSignIn({}, undefined)).toEqual({ ok: true });
  });
});
