import type { MeResponse } from '@neburyx/contracts';
import type pg from 'pg';
import type { SessionLimits } from './settings.js';
import { hashSessionToken, isSessionToken, newSessionToken, type RandomSource } from './token.js';

/** How often the activity of a session, and of its person, is written at most. */
const ACTIVITY_WRITE_INTERVAL_MS = 60_000;

type SessionPerson = MeResponse['principal'];

export interface SessionStoreOptions {
  readonly pool: pg.Pool;
  readonly limits: SessionLimits;
  readonly now?: () => Date;
  readonly random?: RandomSource;
}

/** The sign-in's own check and writes, run in the transaction that makes the session, after the person's row is locked. A `false` makes no session. */
type IssueCheck = (client: pg.PoolClient) => Promise<boolean>;

export interface SessionStore {
  /** A new token for an active person, given only after the transaction committed; undefined when there is no session. */
  issue(userId: string, check?: IssueCheck): Promise<string | undefined>;
  /** The person of a live session; writes nothing. */
  lookup(token: string): Promise<SessionPerson | undefined>;
  /** Records the activity of a live session and of its person, each at most once a minute, and moves the idle deadline, never past the absolute one. */
  renew(token: string): Promise<void>;
  /** Whether a live session was ended. */
  revoke(token: string): Promise<boolean>;
  /** Ends every session of a person inside the caller's transaction, but the one to keep. */
  revokeAll(client: pg.PoolClient, userId: string, options?: { readonly keep?: string }): Promise<void>;
  /** Deletes the sessions that are revoked or past a limit, and says how many. */
  deleteDead(): Promise<number>;
}

const LIVE = 's.revoked_at IS NULL AND s.expires_at > $2 AND s.idle_expires_at > $2';

/** Every path that changes who may hold a session takes this lock, so a session being made cannot slip past a revocation. */
const LOCK_PERSON = 'SELECT status FROM users WHERE id = $1 FOR NO KEY UPDATE';

async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T | undefined>): Promise<T | undefined> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query(result === undefined ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

export function createSessionStore({ pool, limits, now = () => new Date(), random }: SessionStoreOptions): SessionStore {
  return {
    issue(userId, check) {
      return inTransaction(pool, async (client) => {
        const person = await client.query<{ status: string }>(LOCK_PERSON, [userId]);
        if (person.rows[0]?.status !== 'active') return undefined;
        if (check !== undefined && !(await check(client))) return undefined;
        const token = newSessionToken(random);
        const at = now();
        const expiresAt = new Date(at.getTime() + limits.absoluteMs);
        const idleExpiresAt = new Date(Math.min(at.getTime() + limits.idleMs, expiresAt.getTime()));
        await client.query('INSERT INTO sessions (id, user_id, created_at, last_seen_at, idle_expires_at, expires_at) VALUES ($1, $2, $3, $3, $4, $5)', [hashSessionToken(token), userId, at, idleExpiresAt, expiresAt]);
        return token;
      });
    },

    async lookup(token) {
      if (!isSessionToken(token)) return undefined;
      const found = await pool.query<{ id: string; display_name: string; role: SessionPerson['role'] }>(
        `SELECT u.id, u.display_name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND ${LIVE} AND u.status = 'active'`,
        [hashSessionToken(token), now()],
      );
      const row = found.rows[0];
      return row === undefined ? undefined : { id: row.id, displayName: row.display_name, role: row.role };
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

    async revokeAll(client, userId, options = {}) {
      const keep = options.keep !== undefined && isSessionToken(options.keep) ? hashSessionToken(options.keep) : null;
      await client.query(LOCK_PERSON, [userId]);
      await client.query('UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL AND id IS DISTINCT FROM $3', [userId, now(), keep]);
    },

    async deleteDead() {
      const result = await pool.query('DELETE FROM sessions WHERE revoked_at IS NOT NULL OR expires_at <= $1 OR idle_expires_at <= $1', [now()]);
      return result.rowCount ?? 0;
    },
  };
}
