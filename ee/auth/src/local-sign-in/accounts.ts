import type { MeResponse } from '@neburyx/contracts';
import type pg from 'pg';

export interface LocalAccount {
  readonly userId: string;
  readonly role: MeResponse['principal']['role'];
  readonly passwordHash: string;
  readonly totpSecret: Buffer;
  readonly enrolled: boolean;
  readonly locked: boolean;
  /** How long the lock still holds; 0 where there is none. */
  readonly lockedForMs: number;
  readonly credentialVersion: number;
}

/** Which accounts may sign in with a password here: with single sign-on only the break-glass one, so any other is as unknown as no account at all. */
export type LocalAccounts = 'every' | 'break-glass';

interface Row {
  readonly id: string;
  readonly role: LocalAccount['role'];
  readonly password_hash: string;
  readonly totp_secret: Buffer;
  readonly enrolled: boolean;
  readonly locked: boolean;
  readonly locked_for_ms: number;
  readonly credential_version: number;
}

const SELECT_ACTIVE = `SELECT u.id, u.role, c.password_hash, c.totp_secret, c.totp_enrolled_at IS NOT NULL AS enrolled,
  COALESCE(c.locked_until > clock_timestamp(), false) AS locked, c.credential_version,
  COALESCE(GREATEST(ceil(extract(epoch FROM c.locked_until - clock_timestamp()) * 1000), 0), 0)::int AS locked_for_ms
  FROM users u JOIN local_credentials c ON c.user_id = u.id WHERE u.issuer = 'local' AND u.status = 'active' AND (u.break_glass OR NOT $2)`;
const BY_NAME = `${SELECT_ACTIVE} AND u.login_name = $1`;
const BY_ID = `${SELECT_ACTIVE} AND u.id = $1`;

async function accountOf(database: pg.Pool | pg.PoolClient, statement: typeof BY_NAME | typeof BY_ID, value: string, accounts: LocalAccounts): Promise<LocalAccount | undefined> {
  const found = await database.query<Row>(statement, [value, accounts === 'break-glass']);
  const row = found.rows[0];
  if (row === undefined) return undefined;
  return { userId: row.id, role: row.role, passwordHash: row.password_hash, totpSecret: row.totp_secret, enrolled: row.enrolled, locked: row.locked, lockedForMs: row.locked_for_ms, credentialVersion: row.credential_version };
}

export const accountOfName = (database: pg.Pool, signInName: string, accounts: LocalAccounts): Promise<LocalAccount | undefined> => accountOf(database, BY_NAME, signInName, accounts);

export const accountOfId = (database: pg.Pool | pg.PoolClient, userId: string, accounts: LocalAccounts): Promise<LocalAccount | undefined> => accountOf(database, BY_ID, userId, accounts);
