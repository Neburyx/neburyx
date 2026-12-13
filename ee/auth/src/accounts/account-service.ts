import type { AuditSink } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';
import { revokeSessions } from '../sessions/store.js';
import { lockSignInName, normalizeSignInName } from './sign-in-name.js';

export interface AccountServiceDependencies {
  readonly pool: pg.Pool;
  readonly audit: AuditSink;
  readonly newId: () => string;
}

export type AccountSelector = { readonly by: 'name' | 'id' | 'email'; readonly value: string };

export interface AccountCandidate {
  readonly id: string;
  readonly displayName: string;
  readonly status: 'active' | 'disabled';
  readonly lastChanged: Date;
}

export type AccountOutcome =
  | { readonly kind: 'done'; readonly id: string }
  | { readonly kind: 'not-found' | 'unchanged' | 'break-glass' | 'seeded' | 'last-administrator' | 'name-taken' | 'name-invited' }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly AccountCandidate[] };

export interface AccountService {
  disable(selector: AccountSelector): Promise<AccountOutcome>;
  enable(selector: AccountSelector): Promise<AccountOutcome>;
}

interface AccountRow {
  readonly id: string;
  readonly issuer: string;
  readonly subject: string;
  readonly login_name: string | null;
  readonly break_glass: boolean;
  readonly display_name: string;
  readonly role: string | null;
  readonly status: 'active' | 'disabled';
  readonly updated_at: Date;
}

const ACCOUNT = 'SELECT id, issuer, subject, login_name, break_glass, display_name, role, status, updated_at FROM users';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// changes that could leave no Administrator run one after another; taken after the name's lock, never before it
const ADMINISTRATORS_LOCK = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';
const ADMINISTRATORS_KEY = JSON.stringify(['active-administrators']);
const OTHER_ADMINISTRATORS = `SELECT 1 FROM users WHERE status = 'active' AND role = 'administrator' AND NOT (issuer = 'local' AND subject = 'local') AND id <> $1 LIMIT 1`;

type Target = 'active' | 'disabled';

/** Everything that would let a disabled person back in; a later enable gives none of it back. */
async function endAccess(client: pg.PoolClient, userId: string): Promise<void> {
  await revokeSessions(client, userId, new Date());
  await client.query('UPDATE local_credentials SET credential_version = credential_version + 1 WHERE user_id = $1', [userId]);
  // the links of an account are those that recover it; an invite has no account yet
  await client.query('UPDATE user_invites SET revoked_at = clock_timestamp() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [userId]);
}

export function createAccountService({ pool, audit, newId }: AccountServiceDependencies): AccountService {
  async function matching(client: pg.PoolClient, selector: AccountSelector, forUpdate = false): Promise<readonly AccountRow[]> {
    const tail = forUpdate ? ' FOR UPDATE' : '';
    if (selector.by === 'id') return !UUID.test(selector.value) ? [] : (await client.query<AccountRow>(`${ACCOUNT} WHERE id = $1${tail}`, [selector.value])).rows;
    if (selector.by === 'email') return (await client.query<AccountRow>(`${ACCOUNT} WHERE issuer <> 'local' AND lower(email) = lower($1) ORDER BY created_at, id${tail}`, [selector.value])).rows;
    return (await client.query<AccountRow>(`${ACCOUNT} WHERE issuer = 'local' AND login_name = $1 ORDER BY created_at, id${tail}`, [normalizeSignInName(selector.value)])).rows;
  }

  function selectAccount(selector: AccountSelector, found: readonly AccountRow[]): AccountRow | AccountOutcome {
    const [only] = found;
    if (only === undefined) return { kind: 'not-found' };
    if (found.length === 1) return only;
    const active = found.find((row) => row.status === 'active');
    if (selector.by === 'name' && active !== undefined) return active;
    return { kind: 'ambiguous', candidates: found.map((row) => ({ id: row.id, displayName: row.display_name, status: row.status, lastChanged: row.updated_at })) };
  }

  async function change(selector: AccountSelector, to: Target): Promise<AccountOutcome> {
    return inTransaction<AccountOutcome>(pool, async (client, transaction) => {
      // the guard counts after it has the lock, which needs each statement to see what was committed before it, whatever the database's default is
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      // a name is locked before anything is read; an account named another way has its name read first, which never changes
      const name = selector.by === 'name' ? selector.value : ((await matching(client, selector))[0]?.login_name ?? undefined);
      if (name !== undefined) await lockSignInName(client, name);
      await client.query(ADMINISTRATORS_LOCK, [ADMINISTRATORS_KEY]);

      let found = await matching(client, selector, true);
      // several disabled accounts of one name are as disabled as one of them
      if (selector.by === 'name' && to === 'disabled' && found.length > 0 && found.every((row) => row.status === 'disabled')) found = found.slice(0, 1);
      const account = selectAccount(selector, found);
      if ('kind' in account) return account;
      if (account.break_glass) return { kind: 'break-glass' };
      if (account.issuer === 'local' && account.subject === 'local') return { kind: 'seeded' };
      if (account.status === to) return { kind: 'unchanged' };
      if (to === 'disabled' && account.role === 'administrator' && (await client.query(OTHER_ADMINISTRATORS, [account.id])).rows.length === 0) return { kind: 'last-administrator' };
      if (to === 'active' && account.issuer === 'local' && account.login_name !== null) {
        const holder = await client.query(`SELECT 1 FROM users WHERE issuer = 'local' AND status = 'active' AND login_name = $1 AND id <> $2`, [account.login_name, account.id]);
        if (holder.rows.length > 0) return { kind: 'name-taken' };
        const invited = await client.query(`SELECT 1 FROM user_invites WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()`, [account.login_name]);
        if (invited.rows.length > 0) return { kind: 'name-invited' };
      }

      // the time of the update and not of the transaction's start, which may be long before the locks were had
      const updated = await client.query('UPDATE users SET status = $2, updated_at = clock_timestamp() WHERE id = $1', [account.id, to]);
      if (updated.rowCount !== 1) throw new Error('the account was not updated');
      if (to === 'disabled') await endAccess(client, account.id);
      await audit.record({ actorId: 'system', actorRole: 'system', action: to === 'disabled' ? 'user.disable' : 'user.enable', result: 'success', resourceType: 'user', resourceRef: account.id, traceId: newId() }, { transaction });
      return { kind: 'done', id: account.id };
    });
  }

  return { disable: (selector) => change(selector, 'disabled'), enable: (selector) => change(selector, 'active') };
}
