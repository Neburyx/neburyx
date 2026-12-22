import type { AuditTransaction, ResolvedPrincipal } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';
import type { SessionLimits } from './settings.js';
import { hashSessionToken, isSessionToken, newSessionToken, type RandomSource } from './token.js';

/** How often the activity of a session, and of its person, is written at most. */
const ACTIVITY_WRITE_INTERVAL_MS = 60_000;

type SessionPerson = ResolvedPrincipal;

export interface SessionStoreOptions {
  readonly pool: pg.Pool;
  readonly limits: SessionLimits;
  readonly now?: () => Date;
  readonly random?: RandomSource;
}

/** The sign-in's own check and writes, run in the transaction that makes the session, after the person's row is locked and the session is written; `transaction` is what an audit event of them is recorded through, and `token` is the new session's. A `false` makes no session. */
type IssueCheck = (client: pg.PoolClient, transaction: AuditTransaction, token: string) => Promise<boolean>;

/** Writes the person in that same transaction, before their row is locked, and gives their id; undefined makes no session and keeps nothing written. */
type PersonWrite = (client: pg.PoolClient) => Promise<string | undefined>;

export interface SessionStore {
  /** A new token for an active person, given only after the transaction committed; undefined when there is no session. */
  issue(userId: string, check?: IssueCheck): Promise<string | undefined>;
  /** As `issue`, for a person the sign-in creates or refreshes. */
  issueFor(person: PersonWrite, check?: IssueCheck): Promise<string | undefined>;
  /** Brings a session made in the caller's transaction to an end no later than `at`, as for one that replaces another; false where that moment has passed. */
  endBy(client: pg.PoolClient, token: string, at: Date): Promise<boolean>;
  /** The person of a live session; writes nothing. */
  lookup(token: string): Promise<SessionPerson | undefined>;
  /** An active person by ID, as they are now, whatever their sessions; undefined for any other; writes nothing. */
  personNow(userId: string): Promise<SessionPerson | undefined>;
  /** Records the activity of a live session and of its person, each at most once a minute, and moves the idle deadline, never past the absolute one. */
  renew(token: string): Promise<void>;
  /** Whether a live session was ended. */
  revoke(token: string): Promise<boolean>;
  /** Ends every session of a person inside the caller's transaction, but the one to keep. */
  revokeAll(client: pg.PoolClient, userId: string, options?: { readonly keep?: string }): Promise<void>;
  /** When a session ends whatever is done with it; undefined when it is not live. Its row is held until the caller's transaction ends, so nothing ends the session in between. */
  expiryOf(client: pg.PoolClient, token: string): Promise<Date | undefined>;
  /** Where the local account of a live session stands, read in one statement and holding nothing; undefined when the session or the account is over. */
  standingOf(token: string): Promise<{ readonly credentialVersion: number; readonly lockedForMs: number } | undefined>;
  /** Deletes the sessions that are revoked or past a limit, and says how many. */
  deleteDead(): Promise<number>;
}

const LIVE = 's.revoked_at IS NULL AND s.expires_at > $2 AND s.idle_expires_at > $2';

/** Every path that changes who may hold a session takes this lock, so a session being made cannot slip past a revocation. */
const LOCK_PERSON = 'SELECT status FROM users WHERE id = $1 FOR NO KEY UPDATE';

/** Ends every session of a person inside the caller's transaction, but the one to keep. */
export async function revokeSessions(client: pg.PoolClient, userId: string, at: Date, keep?: string): Promise<void> {
  const kept = keep !== undefined && isSessionToken(keep) ? hashSessionToken(keep) : null;
  await client.query(LOCK_PERSON, [userId]);
  await client.query('UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL AND id IS DISTINCT FROM $3', [userId, at, kept]);
}

export function createSessionStore({ pool, limits, now = () => new Date(), random }: SessionStoreOptions): SessionStore {
  const issueFor: SessionStore['issueFor'] = (write, check) =>
    inTransaction(pool, async (client, transaction) => {
      const userId = await write(client);
      if (userId === undefined) return undefined;
      const person = await client.query<{ status: string }>(LOCK_PERSON, [userId]);
      if (person.rows[0]?.status !== 'active') return undefined;
      const token = newSessionToken(random);
      const at = now();
      const expiresAt = new Date(at.getTime() + limits.absoluteMs);
      const idleExpiresAt = new Date(Math.min(at.getTime() + limits.idleMs, expiresAt.getTime()));
      await client.query('INSERT INTO sessions (id, user_id, created_at, last_seen_at, idle_expires_at, expires_at) VALUES ($1, $2, $3, $3, $4, $5)', [hashSessionToken(token), userId, at, idleExpiresAt, expiresAt]);
      // after the session, so that an event the check writes is the last write before the commit: a `false` undoes all of it
      if (check !== undefined && !(await check(client, transaction, token))) return undefined;
      return token;
    }, (token) => token !== undefined);

  /** One person with their role and grants, read in one statement; `source` is one of the two fixed row sources below, never text from a caller. */
  const personOf = async (source: string, values: readonly unknown[]): Promise<SessionPerson | undefined> => {
    const found = await pool.query<{ id: string; display_name: string; role: SessionPerson['role']; local_account: boolean; grants_version: number; grants: { sourceId: string; viewSensitive: boolean }[] }>(
      `SELECT u.id, u.display_name, u.role, u.grants_version,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceId', g.source_id, 'viewSensitive', g.view_sensitive) ORDER BY g.source_id) FROM source_grants g WHERE g.user_id = u.id), '[]'::jsonb) AS grants,
         EXISTS (SELECT 1 FROM local_credentials c WHERE c.user_id = u.id) AS local_account FROM ${source}`,
      [...values],
    );
    const row = found.rows[0];
    return row === undefined ? undefined : { id: row.id, displayName: row.display_name, role: row.role, grantsVersion: row.grants_version, grants: row.grants, ...(row.local_account ? { localAccount: true as const } : {}) };
  };

  return {
    issueFor,
    issue: (userId, check) => issueFor(async () => userId, check),

    async endBy(client, token, at) {
      const result = await client.query('UPDATE sessions SET expires_at = LEAST(expires_at, $2::timestamptz), idle_expires_at = LEAST(idle_expires_at, $2::timestamptz) WHERE id = $1 AND $2::timestamptz > $3::timestamptz', [hashSessionToken(token), at, now()]);
      return result.rowCount === 1;
    },

    async lookup(token) {
      if (!isSessionToken(token)) return undefined;
      return personOf(`sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND ${LIVE} AND u.status = 'active'`, [hashSessionToken(token), now()]);
    },

    async personNow(userId) {
      return personOf(`users u WHERE u.id = $1 AND u.status = 'active'`, [userId]);
    },

    async renew(token) {
      if (!isSessionToken(token)) return;
      const id = hashSessionToken(token);
      const at = now();
      const due = new Date(at.getTime() - ACTIVITY_WRITE_INTERVAL_MS);
      await pool.query(
        `UPDATE sessions s SET last_seen_at = $2, idle_expires_at = LEAST($3::timestamptz, s.expires_at) FROM users u
         WHERE s.id = $1 AND u.id = s.user_id AND u.status = 'active' AND ${LIVE} AND s.last_seen_at <= $4`,
        [id, at, new Date(at.getTime() + limits.idleMs), due],
      );
      await pool.query(
        `UPDATE users u SET last_active_at = $2 FROM sessions s
         WHERE s.id = $1 AND u.id = s.user_id AND u.status = 'active' AND ${LIVE} AND (u.last_active_at IS NULL OR u.last_active_at <= $3)`,
        [id, at, due],
      );
    },

    async revoke(token) {
      if (!isSessionToken(token)) return false;
      const result = await pool.query(`UPDATE sessions s SET revoked_at = $2 WHERE s.id = $1 AND ${LIVE}`, [hashSessionToken(token), now()]);
      return result.rowCount === 1;
    },

    revokeAll: (client, userId, options = {}) => revokeSessions(client, userId, now(), options.keep),

    async expiryOf(client, token) {
      if (!isSessionToken(token)) return undefined;
      const id = hashSessionToken(token);
      await client.query('SELECT 1 FROM sessions WHERE id = $1 FOR NO KEY UPDATE', [id]);
      // the clock is read once the row is held: the wait for it may have crossed a limit
      const found = await client.query<{ expires_at: Date }>(`SELECT s.expires_at FROM sessions s WHERE s.id = $1 AND ${LIVE}`, [id, now()]);
      return found.rows[0]?.expires_at;
    },

    async standingOf(token) {
      if (!isSessionToken(token)) return undefined;
      const found = await pool.query<{ credential_version: number; locked_for_ms: number }>(
        `SELECT c.credential_version, COALESCE(GREATEST(ceil(extract(epoch FROM c.locked_until - clock_timestamp()) * 1000), 0), 0)::int AS locked_for_ms
         FROM sessions s JOIN users u ON u.id = s.user_id JOIN local_credentials c ON c.user_id = u.id
         WHERE s.id = $1 AND ${LIVE} AND u.status = 'active' AND u.issuer = 'local'`,
        [hashSessionToken(token), now()],
      );
      const row = found.rows[0];
      return row === undefined ? undefined : { credentialVersion: row.credential_version, lockedForMs: row.locked_for_ms };
    },

    async deleteDead() {
      // a row another transaction holds waits for the next run: waiting for it here could close a circle of waits
      const result = await pool.query(
        `WITH dead AS (SELECT id FROM sessions WHERE revoked_at IS NOT NULL OR expires_at <= $1 OR idle_expires_at <= $1 FOR UPDATE SKIP LOCKED)
         DELETE FROM sessions s USING dead WHERE s.id = dead.id`,
        [now()],
      );
      return result.rowCount ?? 0;
    },
  };
}
