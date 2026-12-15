import { SYSTEM_ACTOR_ID, type AuditSink } from '@neburyx/contracts';
import type pg from 'pg';
import { lockSignInName } from '../accounts/sign-in-name.js';
import { sealSecret } from '../authenticator/secret-box.js';
import { inTransaction } from '../database.js';
import { revokeSessions } from '../sessions/store.js';

const DISPLAY_NAME = 'Emergency administrator';
const ONE_ACCOUNT_INDEX = 'users_single_break_glass';

export interface NewBreakGlass {
  /** As `signInNameOf` gives it. */
  readonly signInName: string;
  readonly passwordHash: string;
  readonly secret: Buffer;
  /** The time step of the code that proved the authenticator, which cannot be used again. */
  readonly step: number;
}

export interface BreakGlassStore {
  readonly pool: pg.Pool;
  readonly writer: AuditSink;
  readonly newId: () => string;
  readonly totpKey: Buffer;
}

export type Taken = 'account-exists' | 'name-in-use';

/** What already stands in the way of a new account under this name, if anything. */
export async function takenBy(database: pg.Pool | pg.PoolClient, signInName: string | undefined): Promise<Taken | undefined> {
  const found = await database.query<{ break_glass: boolean }>(
    "SELECT break_glass FROM users WHERE break_glass OR (issuer = 'local' AND login_name = $1 AND status = 'active') ORDER BY break_glass DESC LIMIT 1",
    [signInName ?? null],
  );
  const [row] = found.rows;
  if (row === undefined) return undefined;
  return row.break_glass ? 'account-exists' : 'name-in-use';
}

/** Stores the account, its credentials and its audit event in one transaction, or nothing. */
export async function createBreakGlass({ pool, writer, newId, totpKey }: BreakGlassStore, account: NewBreakGlass): Promise<Taken | undefined> {
  try {
    return await inTransaction(pool, async (client, transaction): Promise<Taken | undefined> => {
      await lockSignInName(client, account.signInName);
      const taken = await takenBy(client, account.signInName);
      if (taken !== undefined) return taken;
      const userId = newId();
      await client.query("INSERT INTO users (id, issuer, subject, login_name, display_name, role, break_glass) VALUES ($1, 'local', $2, $3, $4, 'administrator', true)", [userId, userId, account.signInName, DISPLAY_NAME]);
      await client.query(
        `INSERT INTO local_credentials (user_id, password_hash, totp_secret, totp_enrolled_at, totp_last_step, password_changed_at)
         VALUES ($1, $2, $3, statement_timestamp(), $4, statement_timestamp())`,
        [userId, account.passwordHash, sealSecret(totpKey, account.secret, { use: 'credential', bound: [userId] }), account.step],
      );
      await writer.record({ actorId: SYSTEM_ACTOR_ID, actorRole: 'system', action: 'user.break_glass.create', result: 'success', resourceType: 'user', resourceRef: userId, traceId: newId() }, { transaction });
      return undefined;
    });
  } catch (error) {
    // two creations under different names share no lock: the second meets the index of the one account
    if ((error as { readonly constraint?: unknown }).constraint === ONE_ACCOUNT_INDEX) return 'account-exists';
    throw error;
  }
}

/** The sign-in name of the account, or undefined where there is none. */
export async function breakGlassName(pool: pg.Pool): Promise<string | undefined> {
  return (await pool.query<{ login_name: string }>('SELECT login_name FROM users WHERE break_glass')).rows[0]?.login_name;
}

/** Holds the account's row, as every path that changes who may hold a session does, and gives its id. */
async function heldAccount(client: pg.PoolClient): Promise<string | undefined> {
  return (await client.query<{ id: string }>('SELECT id FROM users WHERE break_glass FOR NO KEY UPDATE')).rows[0]?.id;
}

/** New factors for the same account, which ends what the old ones opened; false where there is no account. */
export function replaceBreakGlass(store: BreakGlassStore, account: Omit<NewBreakGlass, 'signInName'>): Promise<boolean> {
  return inTransaction(store.pool, async (client, transaction) => {
    const userId = await heldAccount(client);
    if (userId === undefined) return false;
    await client.query(
      `INSERT INTO local_credentials (user_id, password_hash, totp_secret, totp_enrolled_at, totp_last_step, password_changed_at)
       VALUES ($1, $2, $3, statement_timestamp(), $4, statement_timestamp())
       ON CONFLICT (user_id) DO UPDATE SET password_hash = excluded.password_hash, totp_secret = excluded.totp_secret, totp_enrolled_at = excluded.totp_enrolled_at, totp_last_step = excluded.totp_last_step,
       password_changed_at = excluded.password_changed_at, credential_version = local_credentials.credential_version + 1, failed_attempts = 0, locked_until = NULL`,
      [userId, account.passwordHash, sealSecret(store.totpKey, account.secret, { use: 'credential', bound: [userId] }), account.step],
    );
    await revokeSessions(client, userId, new Date());
    await store.writer.record({ actorId: SYSTEM_ACTOR_ID, actorRole: 'system', action: 'user.break_glass.replace', result: 'success', resourceType: 'user', resourceRef: userId, traceId: store.newId() }, { transaction });
    return true;
  });
}

/** Records the time the running server is to forget its limits of this account from. */
export function unlockBreakGlass(store: Pick<BreakGlassStore, 'pool' | 'writer' | 'newId'>): Promise<'unlocked' | 'no-account' | 'no-factors'> {
  return inTransaction(store.pool, async (client, transaction) => {
    const userId = await heldAccount(client);
    if (userId === undefined) return 'no-account';
    // later than the last one whatever the database's clock does: the server takes only a later time
    const marked = await client.query("UPDATE local_credentials SET throttle_cleared_at = greatest(clock_timestamp(), throttle_cleared_at + interval '1 microsecond') WHERE user_id = $1", [userId]);
    if (marked.rowCount !== 1) return 'no-factors';
    await store.writer.record({ actorId: SYSTEM_ACTOR_ID, actorRole: 'system', action: 'user.break_glass.unlock', result: 'success', resourceType: 'user', resourceRef: userId, traceId: store.newId() }, { transaction });
    return 'unlocked';
  });
}
