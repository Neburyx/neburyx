import { TransactionNotCommittedError, type AuditSink, type AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';
import { revokeSessions } from '../sessions/store.js';
import { lockAdministrators } from './administrators.js';
import { lockSignInName, normalizeSignInName } from './sign-in-name.js';

export interface AccountServiceDependencies {
  readonly pool: pg.Pool;
  /** The durable writer: each event is stored in the change's own transaction. */
  readonly writer: AuditSink;
  readonly newId: () => string;
  /** Says which accounts count as an active Administrator. */
  readonly mode: 'sso' | 'user_based';
}

export type AccountSelector = { readonly by: 'name' | 'id' | 'email'; readonly value: string };

export interface AccountCandidate {
  readonly id: string;
  readonly displayName: string;
  readonly status: 'active' | 'disabled';
  readonly lastChanged: Date;
}

export type AccountOutcome =
  /** `inviteId` where an open invite of the account's sign-in name was revoked with it. */
  | { readonly kind: 'done'; readonly id: string; readonly inviteId?: string }
  /** No account was there to disable, and the open invite of the name was revoked. */
  | { readonly kind: 'invite-revoked'; readonly inviteId: string }
  /** The COMMIT was sent and nothing said what became of it. */
  | { readonly kind: 'unconfirmed' }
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

/** What disabling an account ends beside its status, as the command and the console both do it: the ids of the invites it revoked. */
export async function endOnDisable(client: pg.PoolClient, account: { readonly id: string; readonly issuer: string; readonly login_name: string | null }): Promise<{ readonly issued: readonly string[]; readonly links: readonly string[]; readonly ofName: string | undefined }> {
  await endAccess(client, account.id);
  const ofName = account.issuer === 'local' && account.login_name !== null ? await revokeInvite(client, account.login_name) : undefined;
  return { ofName, issued: await revokeIssuedInvites(client, account.id), links: await revokeIssuedRecoveryLinks(client, account.id) };
}

/** Why a local account's sign-in name keeps it disabled, or nothing. */
export async function enableBlock(client: pg.PoolClient, account: { readonly id: string; readonly issuer: string; readonly login_name: string | null }): Promise<'name-taken' | 'name-invited' | undefined> {
  if (account.issuer !== 'local' || account.login_name === null) return undefined;
  const holder = await client.query(`SELECT 1 FROM users WHERE issuer = 'local' AND status = 'active' AND login_name = $1 AND id <> $2`, [account.login_name, account.id]);
  if (holder.rows.length > 0) return 'name-taken';
  const invited = await client.query(`SELECT 1 FROM user_invites WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()`, [account.login_name]);
  return invited.rows.length > 0 ? 'name-invited' : undefined;
}

const ACCOUNT = 'SELECT id, issuer, subject, login_name, break_glass, display_name, role, status, updated_at FROM users';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// in user-based mode the count is the Users page's own; with single sign-on the emergency account counts too
const OTHER_ADMINISTRATORS = `SELECT 1 FROM users WHERE status = 'active' AND role = 'administrator' AND NOT (issuer = 'local' AND subject = 'local') AND id <> $1 AND ($2::text = 'sso' OR (issuer = 'local' AND NOT break_glass)) LIMIT 1`;

type Target = 'active' | 'disabled';

/** Everything that would let a disabled person back in; a later enable gives none of it back. */
async function endAccess(client: pg.PoolClient, userId: string): Promise<void> {
  await revokeSessions(client, userId, new Date());
  await client.query('UPDATE local_credentials SET credential_version = credential_version + 1 WHERE user_id = $1', [userId]);
  // the links of an account are those that recover it; an invite has no account yet
  await client.query('UPDATE user_invites SET revoked_at = clock_timestamp() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [userId]);
}

/** The ids of the invites this person issued that could still be accepted, now revoked: nobody disabled comes back through one they kept. */
export async function revokeIssuedInvites(client: pg.PoolClient, issuerId: string): Promise<readonly string[]> {
  const revoked = await client.query<{ id: string }>(
    `UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'invite' AND created_by = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp() RETURNING id`,
    [issuerId],
  );
  return revoked.rows.map((row) => row.id);
}

/** The ids of the recovery links this person issued that could still be used, now revoked: none they kept lets them into another account. */
export async function revokeIssuedRecoveryLinks(client: pg.PoolClient, issuerId: string): Promise<readonly string[]> {
  const revoked = await client.query<{ id: string }>(
    `UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose <> 'invite' AND created_by = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp() RETURNING id`,
    [issuerId],
  );
  return revoked.rows.map((row) => row.id);
}

/** The id of the invite of this name that could still be accepted, now revoked; an account is never made under the name's lock. */
async function revokeInvite(client: pg.PoolClient, signInName: string): Promise<string | undefined> {
  const revoked = await client.query<{ id: string }>(
    `UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp() RETURNING id`,
    [signInName],
  );
  return revoked.rows[0]?.id;
}

export function createAccountService({ pool, writer, newId, mode }: AccountServiceDependencies): AccountService {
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

  const record = async (transaction: AuditTransaction, what: { readonly action: string; readonly resourceType: 'user' | 'user_invite'; readonly resourceRef: string }) => {
    await writer.record({ actorId: 'system', actorRole: 'system', result: 'success', traceId: newId(), ...what }, { transaction });
  };
  const inviteRevoked = (transaction: AuditTransaction, inviteId: string) => record(transaction, { action: 'user.invite.revoke', resourceType: 'user_invite', resourceRef: inviteId });

  /** Only an answer of ROLLBACK says that a change whose COMMIT was sent was not made. */
  async function change(selector: AccountSelector, to: Target): Promise<AccountOutcome> {
    let committing = false;
    try {
      return await inTransaction<AccountOutcome>(pool, async (client, transaction) => {
        const outcome = await changeWithin(client, transaction, selector, to);
        committing = outcome.kind === 'done' || outcome.kind === 'invite-revoked';
        return outcome;
      });
    } catch (error) {
      if (committing && !(error instanceof TransactionNotCommittedError && error.rolledBack)) return { kind: 'unconfirmed' };
      throw error;
    }
  }

  async function changeWithin(client: pg.PoolClient, transaction: AuditTransaction, selector: AccountSelector, to: Target): Promise<AccountOutcome> {
    // a name is locked before anything is read; an account named another way has its name read first, which never changes
    const name = selector.by === 'name' ? selector.value : ((await matching(client, selector))[0]?.login_name ?? undefined);
    if (name !== undefined) await lockSignInName(client, name);
    await lockAdministrators(client);

    let found = await matching(client, selector, true);
    // a name no active account has may still be held by an invite, which disabling the name takes back
    if (selector.by === 'name' && to === 'disabled' && !found.some((row) => row.status === 'active')) {
      const inviteId = await revokeInvite(client, normalizeSignInName(selector.value));
      if (inviteId !== undefined) {
        await inviteRevoked(transaction, inviteId);
        return { kind: 'invite-revoked', inviteId };
      }
    }
    // several disabled accounts of one name are as disabled as one of them
    if (selector.by === 'name' && to === 'disabled' && found.length > 0 && found.every((row) => row.status === 'disabled')) found = found.slice(0, 1);
    const account = selectAccount(selector, found);
    if ('kind' in account) return account;
    if (account.break_glass) return { kind: 'break-glass' };
    if (account.issuer === 'local' && account.subject === 'local') return { kind: 'seeded' };
    if (account.status === to) return { kind: 'unchanged' };
    // an account of the other mode is no Administrator of this one, so disabling it cannot leave none
    const counted = account.role === 'administrator' && (mode === 'sso' || account.issuer === 'local');
    if (to === 'disabled' && counted && (await client.query(OTHER_ADMINISTRATORS, [account.id, mode])).rows.length === 0) return { kind: 'last-administrator' };
    if (to === 'active') {
      const blocked = await enableBlock(client, account);
      if (blocked !== undefined) return { kind: blocked };
    }

    // the time of the update and not of the transaction's start, which may be long before the locks were had
    const updated = await client.query('UPDATE users SET status = $2, updated_at = clock_timestamp() WHERE id = $1', [account.id, to]);
    if (updated.rowCount !== 1) throw new Error('the account was not updated');
    if (to === 'active') {
      await record(transaction, { action: 'user.enable', resourceType: 'user', resourceRef: account.id });
      return { kind: 'done', id: account.id };
    }
    const { ofName: inviteId, issued, links } = await endOnDisable(client, account);
    await record(transaction, { action: 'user.disable', resourceType: 'user', resourceRef: account.id });
    for (const id of issued) await inviteRevoked(transaction, id);
    for (const id of links) await record(transaction, { action: 'user.recovery_link.revoke', resourceType: 'user_invite', resourceRef: id });
    if (inviteId === undefined) return { kind: 'done', id: account.id };
    await inviteRevoked(transaction, inviteId);
    return { kind: 'done', id: account.id, inviteId };
  }

  return { disable: (selector) => change(selector, 'disabled'), enable: (selector) => change(selector, 'active') };
}
