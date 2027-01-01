import { openedLinkSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { inTurn } from '../testing/held-row.js';
import { useInstallations, type Installation, type Session } from '../testing/installation.js';
import { codeOf, PASSWORD } from '../testing/sign-in-rig.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const ADMINISTRATORS_LOCK = { text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [JSON.stringify(['active-administrators'])] };
const rowOf = (id: string) => ({ text: 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', values: [id] });
const LAST_KEPT = 'this is the last active Administrator, so the account stays active\n';

interface Said {
  readonly status: number;
  readonly reason: string | undefined;
}
interface Ran {
  readonly code: number | undefined;
  readonly stderr: string;
}
type Act = () => Promise<Said | Ran>;

const said = async (answering: Promise<{ statusCode: number; body: string; json: () => unknown }>): Promise<Said> => {
  const answer = await answering;
  const body = answer.body === '' ? {} : (answer.json() as { error?: { details?: { reason?: string } } });
  return { status: answer.statusCode, reason: body.error?.details?.reason };
};

/** Two active local Administrators, signed in. */
async function twoAdministrators() {
  const site = await install('user_based');
  const first = await site.signIn(site.people.first);
  const second = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = ANY($1)", [[first.userId, second.userId]]);
  return { site, first, second };
}

const versionOf = async (site: Installation, id: string, column: 'account_version' | 'grants_version' = 'account_version'): Promise<number> => Number((await site.sql(`SELECT ${column} AS version FROM users WHERE id = $1`, [id]))[0]?.['version']);

/** The Users page's role change to viewer, at the version the account has as the act is made. */
async function demoting(site: Installation, by: Session, id: string): Promise<Act> {
  const expectedVersion = await versionOf(site, id);
  return () => said(site.call(by, { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role: 'viewer', expectedVersion } }));
}
/** The Users page's disable or enable, at the version the account has as the act is made. */
async function statusChange(site: Installation, by: Session, id: string, verb: 'disable' | 'enable'): Promise<Act> {
  const expectedVersion = await versionOf(site, id);
  return () => said(site.call(by, { method: 'POST', url: `/v1/admin/users/${id}/${verb}`, payload: { expectedVersion } }));
}
const atTheHost = (site: Installation, ...words: readonly string[]): Act => () => site.command(...words);

const administratorsLeft = async (site: Installation): Promise<readonly string[]> =>
  (await site.sql("SELECT id FROM users WHERE status = 'active' AND role = 'administrator' AND issuer = 'local' AND subject <> 'local' AND NOT break_glass")).map((row) => String(row['id']));
const changes = async (site: Installation): Promise<readonly string[]> => (await site.sql("SELECT action FROM audit_events WHERE action IN ('user.role.changed', 'user.disable', 'user.enable') ORDER BY action")).map((row) => String(row['action']));

const ORDERS = ['as written', 'the other way round'] as const;
const ordered = <Item>(order: (typeof ORDERS)[number], items: readonly Item[]): Item[] => (order === 'as written' ? [...items] : [...items].reverse());

describe.each(ORDERS)('two changes that would leave no Administrator, served %s', (order) => {
  it('stores one of two Administrators demoting each other, and refuses the other, whose sessions that ended', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [await demoting(site, first, second.userId), await demoting(site, second, first.userId)]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toEqual([{ status: 200, reason: undefined }, { status: 401, reason: undefined }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? first.userId : second.userId]);
    expect(await changes(site)).toEqual(['user.role.changed']);
  });

  it('stores one of two Administrators demoting themselves, and keeps the other as the last', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [await demoting(site, first, first.userId), await demoting(site, second, second.userId)]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toEqual([{ status: 200, reason: undefined }, { status: 409, reason: 'last-administrator' }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? second.userId : first.userId]);
    expect(await changes(site)).toEqual(['user.role.changed']);
  });

  it('keeps one while the host disables an Administrator who is demoting the other', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [atTheHost(site, 'disable', site.people.first), await demoting(site, first, second.userId)]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    if (order === 'as written') {
      expect(answers).toMatchObject([{ code: 0 }, { status: 401 }]);
      expect(await administratorsLeft(site)).toEqual([second.userId]);
      expect(await changes(site)).toEqual(['user.disable']);
    } else {
      expect(answers).toMatchObject([{ status: 200 }, { code: 1, stderr: LAST_KEPT }]);
      expect(await administratorsLeft(site)).toEqual([first.userId]);
      expect(await changes(site)).toEqual(['user.role.changed']);
    }
  });

  it('keeps one while the host disables one Administrator and the other demotes themself', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [atTheHost(site, 'disable', site.people.first), await demoting(site, second, second.userId)]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toMatchObject(order === 'as written' ? [{ code: 0 }, { status: 409, reason: 'last-administrator' }] : [{ status: 200 }, { code: 1, stderr: LAST_KEPT }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? second.userId : first.userId]);
    expect(await changes(site)).toEqual([order === 'as written' ? 'user.disable' : 'user.role.changed']);
  });

  it('keeps one of two the host disables', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [atTheHost(site, 'disable', site.people.first), atTheHost(site, 'disable', site.people.second)]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toMatchObject([{ code: 0 }, { code: 1, stderr: LAST_KEPT }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? second.userId : first.userId]);
    expect(await changes(site)).toEqual(['user.disable']);
  });
});

describe.each(ORDERS)('two changes on the page that would leave no Administrator, served %s', (order) => {
  it('stores one of two Administrators disabling each other, and refuses the other, whose sessions that ended', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [await statusChange(site, first, second.userId, 'disable'), await statusChange(site, second, first.userId, 'disable')]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toEqual([{ status: 200, reason: undefined }, { status: 401, reason: undefined }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? first.userId : second.userId]);
    expect(await changes(site)).toEqual(['user.disable']);
  });

  it('stores one of two Administrators disabling themselves, and keeps the other as the last', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [await statusChange(site, first, first.userId, 'disable'), await statusChange(site, second, second.userId, 'disable')]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toEqual([{ status: 200, reason: undefined }, { status: 409, reason: 'last-administrator' }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? second.userId : first.userId]);
    expect(await changes(site)).toEqual(['user.disable']);
  });

  it('stores one of an Administrator demoting the other and that one disabling them', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [await demoting(site, first, second.userId), await statusChange(site, second, first.userId, 'disable')]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toEqual([{ status: 200, reason: undefined }, { status: 401, reason: undefined }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? first.userId : second.userId]);
    expect(await changes(site)).toEqual([order === 'as written' ? 'user.role.changed' : 'user.disable']);
  });

  it('keeps one while the host disables an Administrator who is disabling the other', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [atTheHost(site, 'disable', site.people.first), await statusChange(site, first, second.userId, 'disable')]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toMatchObject(order === 'as written' ? [{ code: 0 }, { status: 401 }] : [{ status: 200 }, { code: 1, stderr: LAST_KEPT }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? second.userId : first.userId]);
    expect(await changes(site)).toEqual(['user.disable']);
  });

  it('keeps one while the host disables one Administrator and the page disables the other', async () => {
    const { site, first, second } = await twoAdministrators();
    const acts = ordered(order, [atTheHost(site, 'disable', site.people.first), await statusChange(site, second, second.userId, 'disable')]);

    const answers = await inTurn(site, ADMINISTRATORS_LOCK, acts);

    expect(answers).toMatchObject(order === 'as written' ? [{ code: 0 }, { status: 409, reason: 'last-administrator' }] : [{ status: 200 }, { code: 1, stderr: LAST_KEPT }]);
    expect(await administratorsLeft(site)).toEqual([order === 'as written' ? second.userId : first.userId]);
    expect(await changes(site)).toEqual(['user.disable']);
  });
});

describe.each(ORDERS)('an invite an Administrator issues as they are demoted, served %s', (order) => {
  it('is refused or revoked, and never left open', async () => {
    const { site, first, second } = await twoAdministrators();
    const issuing: Act = () => said(site.call(second, { method: 'POST', url: '/v1/admin/users', payload: { name: 'Morgan Example', email: 'morgan@example.com', signInName: 'morgan.example', role: 'viewer' } }));
    const acts = ordered(order, [await demoting(site, first, second.userId), issuing]);

    // the invites are held, not the issuer's row, which every request of theirs writes to before its work: so whichever is first gets the row first
    const answers = await inTurn(site, { text: 'LOCK TABLE user_invites IN EXCLUSIVE MODE', values: [] }, acts);

    const made = await site.sql("SELECT revoked_at IS NOT NULL AS revoked FROM user_invites WHERE login_name = 'morgan.example'");
    if (order === 'as written') {
      // the issuer is an Administrator no longer by the time they are looked at
      expect([401, 403]).toContain((answers[1] as Said).status);
      expect(made).toEqual([]);
    } else {
      expect(answers).toEqual([{ status: 200, reason: undefined }, { status: 200, reason: undefined }]);
      expect(made).toEqual([{ revoked: true }]);
    }
  });
});

describe('the host disable in user-based mode', () => {
  it('keeps the last local Administrator, beside whom a leftover emergency or provider account does not count', async () => {
    const { site, second } = await twoAdministrators();
    await site.sql("UPDATE users SET role = 'viewer' WHERE id = $1", [second.userId]);
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES (gen_random_uuid(), 'https://provider.invalid', 'kept', 'Kept', 'administrator', 'active')");
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status, break_glass) VALUES (gen_random_uuid(), 'local', 'emergency', 'Emergency', 'administrator', 'active', true)");

    expect(await site.command('disable', site.people.first)).toMatchObject({ code: 1, stderr: LAST_KEPT });
    expect(await changes(site)).toEqual([]);
  });
});

/** What another part of the product does with one Administrator, made ready before the two are started. */
type Work = (site: Installation, admin: Session, person: Session) => Promise<Act>;
const OTHERS = {
  'a save of their grants': async (site, admin, person) => {
    const expectedVersion = await versionOf(site, person.userId, 'grants_version');
    return () => said(site.call(admin, { method: 'PUT', url: `/v1/admin/users/${person.userId}/grants`, payload: { expectedVersion, changes: [{ sourceId: 'demo', held: true, sensitive: true }] } }));
  },
  'an invite they issue': async (site, _admin, person) => () =>
    said(site.call(person, { method: 'POST', url: '/v1/admin/users', payload: { name: 'Morgan Example', email: 'morgan@example.com', signInName: 'morgan.example', role: 'viewer' } })),
  'an invite they revoke': async (site, _admin, person) => {
    const made = await site.call(person, { method: 'POST', url: '/v1/admin/users', payload: { name: 'Morgan Example', email: 'morgan@example.com', signInName: 'morgan.example', role: 'viewer' } });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const [invite] = await site.sql("SELECT id FROM user_invites WHERE login_name = 'morgan.example'");
    return () => said(site.call(person, { method: 'DELETE', url: `/v1/admin/invites/${String(invite?.['id'])}` }));
  },
  'a recovery link made at the host': async (site) => atTheHost(site, 'recovery-link', '--reset', 'password', site.people.second),
  'their recovery link being used': async (site) => {
    const issued = await site.command('recovery-link', '--reset', 'authenticator', site.people.second);
    const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(issued.stdout)?.[1];
    const browser = await site.browser();
    const redeem = '/v1/auth/local/links/redeem';
    const opened = openedLinkSchema.parse((await browser.post(redeem, { token })).json());
    if (opened.purpose !== 'mfa_reset') throw new Error(`the link is for ${opened.purpose}`);
    return () => said(browser.post(redeem, { token, currentPassword: PASSWORD, code: codeOf(opened.authenticator.key), ticket: opened.ticket }));
  },
} satisfies Record<string, Work>;

type Other = keyof typeof OTHERS;
const TOGETHER: readonly (readonly [string, Other])[] = [
  ...['a role change', 'a disable', 'a disable on the page'].flatMap((change) => (Object.keys(OTHERS) as Other[]).map((other) => [change, other] as const)),
  // a disabled person has no session, invite or link to work with, and a recovery link for them is refused before anything is held
  ['an enable', 'a save of their grants'],
];

describe.each(ORDERS)('an account change and other work on the same person, served %s', (order) => {
  it.each(TOGETHER)('finishes both for %s and %s', async (change, other) => {
    const { site, first: admin, second: person } = await twoAdministrators();
    const work = await OTHERS[other](site, admin, person);
    if (change === 'an enable') expect(await site.command('disable', site.people.second)).toMatchObject({ code: 0 });
    const account =
      change === 'a role change' ? await demoting(site, admin, person.userId) : change === 'a disable on the page' ? await statusChange(site, admin, person.userId, 'disable') : atTheHost(site, change === 'a disable' ? 'disable' : 'enable', site.people.second);

    const results = await inTurn(site, rowOf(person.userId), ordered(order, [account, work]));

    // a deadlock is a failed request or a command that throws; a refusal for what the other one stored is an answer
    for (const result of results) {
      if ('status' in result) expect(result.status, JSON.stringify(result)).toBeLessThan(500);
      else expect(result.stderr).not.toMatch(/deadlock|could not/i);
    }
    const [done] = order === 'as written' ? results : [...results].reverse();
    expect(done).toMatchObject(change === 'a role change' || change === 'a disable on the page' ? { status: 200 } : { code: 0 });
  });
});
