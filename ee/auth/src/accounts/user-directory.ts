import { commitTransaction, type DirectoryAccount, type DirectoryRead, type DirectoryRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { accountsOfMode } from './listed-accounts.js';

interface Row {
  total: number;
  active: number;
  anchor_name: string | null;
  open_invites: number | null;
  id: string | null;
  display_name: string;
  email: string | null;
  role: DirectoryAccount['role'];
  status: DirectoryAccount['status'];
  last_active_at: Date | null;
  sign_in_name: string | null;
  locked: boolean;
  break_glass: boolean;
  account_version: number;
  grants: DirectoryAccount['grants'] | null;
}

/** Runs one read under a statement timeout of its own, where one is asked for. */
async function bounded<T>(pool: pg.Pool, timeoutMs: number | undefined, read: (queries: Pick<pg.Pool, 'query'>) => Promise<T>): Promise<T> {
  if (timeoutMs === undefined) return read(pool);
  const client = await pool.connect();
  let failed = true;
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SELECT set_config('statement_timeout', $1, true)", [String(timeoutMs)]);
    const answer = await read(client);
    await commitTransaction(client);
    failed = false;
    return answer;
  } finally {
    // a connection whose transaction did not finish is closed, never handed to the next caller
    client.release(failed);
  }
}

/** One statement, so the page, the total and the anchor are of one state of the accounts. */
export async function userDirectory(pool: pg.Pool, mode: 'user_based' | 'sso', issuer: string | undefined, { after, limit, readable, activeSince, timeoutMs }: DirectoryRequest): Promise<DirectoryRead> {
  const text = `WITH listed AS (
       SELECT u.id, u.display_name, u.email, u.role, u.status, u.break_glass, u.account_version, u.last_active_at,
              CASE WHEN $1::text = 'user_based' THEN u.login_name END AS sign_in_name,
              $1::text = 'user_based' AND u.status = 'active' AND COALESCE(c.locked_until > now(), false) AS locked
         FROM users u
         LEFT JOIN local_credentials c ON c.user_id = u.id
        WHERE ${accountsOfMode(1, 2)}
     ), anchor AS (
       SELECT break_glass, display_name, id FROM listed WHERE id = $3::uuid
     )
     SELECT counted.total, counted.active, counted.anchor_name, counted.open_invites, page.id, page.display_name, page.email, page.role, page.status, page.last_active_at, page.sign_in_name, page.locked, page.break_glass, page.account_version,
            (SELECT json_agg(json_build_object('sourceId', g.source_id, 'viewSensitive', g.view_sensitive))
               FROM source_grants g WHERE g.user_id = page.id AND g.source_id = ANY($5::text[])) AS grants
       FROM (SELECT (SELECT COUNT(*) FROM listed)::integer AS total,
                    (SELECT COUNT(*) FROM listed WHERE last_active_at >= $6::timestamptz)::integer AS active,
                    (SELECT display_name FROM anchor) AS anchor_name,
                    CASE WHEN $1::text = 'user_based' THEN (SELECT COUNT(*) FROM user_invites WHERE purpose = 'invite' AND used_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp())::integer END AS open_invites) AS counted
       LEFT JOIN LATERAL (
         SELECT * FROM listed l
          WHERE $3::uuid IS NULL OR (l.break_glass, l.display_name, l.id) > (SELECT break_glass, display_name, id FROM anchor)
          ORDER BY l.break_glass, l.display_name, l.id
          LIMIT $4
       ) AS page ON true
      ORDER BY page.break_glass, page.display_name, page.id`;
  const values = [mode, issuer ?? null, after ?? null, limit, readable, activeSince ?? null];
  const answer = await bounded(pool, timeoutMs, (queries) => queries.query<Row>(text, values));
  const [first] = answer.rows;
  if (first === undefined) throw new Error('the directory read answered nothing');
  const accounts = answer.rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id, name: row.display_name, email: row.email, role: row.role, status: row.status, lastActiveAt: row.last_active_at?.toISOString() ?? null, signInName: row.sign_in_name, locked: row.locked, breakGlass: row.break_glass, version: row.account_version, grants: row.grants ?? [] }]));
  return { mode, total: first.total, ...(first.open_invites === null ? {} : { openInvites: first.open_invites }), ...(activeSince === undefined ? {} : { active: first.active }), accounts, ...(first.anchor_name === null ? {} : { anchorName: first.anchor_name }) };
}

/** Whether the directory of this mode lists the account with this id, and whether it is the emergency one. */
export async function directoryAccountKind(pool: pg.Pool, mode: 'user_based' | 'sso', issuer: string | undefined, personId: string): Promise<'ordinary' | 'emergency' | undefined> {
  const found = await pool.query<{ break_glass: boolean }>(`SELECT u.break_glass FROM users u WHERE u.id = $3::uuid AND ${accountsOfMode(1, 2)}`, [mode, issuer ?? null, personId]);
  const [row] = found.rows;
  return row === undefined ? undefined : row.break_glass ? 'emergency' : 'ordinary';
}
