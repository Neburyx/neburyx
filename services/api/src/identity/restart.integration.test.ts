import { describe, expect, it } from 'vitest';
import { useInstallations } from '../testing/installation.js';
import { codeOf, LOGIN, PASSWORD, WRONG_PASSWORD } from '../testing/sign-in-rig.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const cookiesOf = (answer: { readonly headers: Record<string, unknown> }): string[] => [answer.headers['set-cookie']].flat().filter((line): line is string => typeof line === 'string');

describe('a restart of the application', () => {
  it('refuses a sign-in challenge, starts the request counts at zero and keeps a lockout', async () => {
    const api = await install('user_based', { auth: { lockout: { attempts: 3 }, sign_in_limits: { per_name: 100, per_address: 8 } } });
    const sam = await api.account('sam');
    const bea = await api.account('bea');
    const person = await api.browser();
    const locked = () => api.sql(`SELECT c.locked_until > clock_timestamp() AS locked FROM local_credentials c JOIN users u ON u.id = c.user_id WHERE u.login_name = 'sam'`);

    const other = await api.browser();
    expect((await other.mfa(await other.login('bea'), codeOf(bea.key))).statusCode).toBe(204);
    await bea.forgetCode();
    const challenge = await person.login('bea');
    for (let wrong = 0; wrong < 3; wrong += 1) await person.login('sam', WRONG_PASSWORD);
    expect(await locked()).toEqual([{ locked: true }]);
    const statuses: number[] = [];
    for (let asked = 0; asked < 12 && !statuses.includes(429); asked += 1) statuses.push((await person.post(LOGIN, { name: 'bea', password: PASSWORD })).statusCode);
    expect(statuses.at(-1)).toBe(429);
    expect(api.counted().some((size) => size > 0)).toBe(true);

    await api.restart();

    expect(api.counted().every((size) => size === 0)).toBe(true);
    const original = await person.mfa(challenge, codeOf(bea.key));
    expect(original.statusCode).toBeGreaterThanOrEqual(400);
    expect(cookiesOf(original).some((line) => line.includes('nbx_session='))).toBe(false);
    const again = await api.browser();
    const stale = await again.mfa(challenge, codeOf(bea.key));
    expect([stale.statusCode, stale.json().error.details]).toEqual([400, { reason: 'sign-in-failed' }]);
    expect((await again.mfa(await again.login('bea'), codeOf(bea.key))).statusCode).toBe(204);
    await sam.forgetCode();
    const last = await api.browser();
    const kept = await last.mfa(await last.login('sam'), codeOf(sam.key));
    expect([kept.statusCode, kept.json().error.details]).toEqual([400, { reason: 'sign-in-failed' }]);
    expect(await locked()).toEqual([{ locked: true }]);
  });
});
