import { meResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { MODES, useInstallations, type Installation, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const me = async (installation: Installation, session: Session) => {
  const answer = await installation.call(session, { method: 'GET', url: '/v1/me' });
  expect(answer.statusCode, answer.body).toBe(200);
  return meResponseSchema.parse(answer.json()).principal;
};

const discovery = (issuer: string) => fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });

describe('a new installation', () => {
  it.each(MODES)('in %s mode signs in its first person, and /v1/me answers them', async (mode) => {
    const installation = await install(mode);
    expect(await installation.sql('SELECT identity_mode FROM deployment')).toEqual([{ identity_mode: mode }]);
    expect(await installation.sessions()).toEqual([]);

    const session = await installation.signIn(installation.people.first);

    const principal = await me(installation, session);
    expect(principal).toMatchObject({ id: session.userId, role: 'investigator' });
    expect(await installation.sessions()).toEqual([{ user_id: session.userId }]);
  });

  it('in single sign-on mode signs in the break-glass account its command made, with the provider stopped', async () => {
    const installation = await install('sso', { breakGlass: true });
    expect((await discovery(installation.issuer)).status).toBe(200);
    const account = await installation.makeBreakGlass('emergency.admin');

    await installation.stopProvider();
    await expect(discovery(installation.issuer)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
    await installation.restart();
    const session = await account.signIn();

    expect(session.userId).toBe(account.id);
    expect(await me(installation, session)).toMatchObject({ id: account.id, role: 'administrator', localAccount: true });
    expect(await installation.sql('SELECT identity_mode FROM deployment')).toEqual([{ identity_mode: 'sso' }]);
  });
});
