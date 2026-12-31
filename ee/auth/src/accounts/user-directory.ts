import type { DirectoryAccount, DirectoryRead, DirectoryRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { accountsOfMode } from './listed-accounts.js';

interface Row {
  total: number;
  anchor_name: string | null;
  id: string | null;
  display_name: string;
  email: string | null;
  role: DirectoryAccount['role'];
  status: DirectoryAccount['status'];
  grants: DirectoryAccount['grants'] | null;
}

/** One statement, so the page, the total and the anchor are of one state of the accounts. */
export async function userDirectory(pool: pg.Pool, mode: 'user_based' | 'sso', issuer: string | undefined, { after, limit, readable }: DirectoryRequest): Promise<DirectoryRead> {
  const answer = await pool.query<Row>(
    `WITH listed AS (
       SELECT u.id, u.display_name, u.email, u.role, u.status, u.break_glass FROM users u
        WHERE ${accountsOfMode(1, 2)}
     ), anchor AS (
       SELECT break_glass, display_name, id FROM listed WHERE id = $3::uuid
     )
     SELECT counted.total, counted.anchor_name, page.id, page.display_name, page.email, page.role, page.status,
            (SELECT json_agg(json_build_object('sourceId', g.source_id, 'viewSensitive', g.view_sensitive))
               FROM source_grants g WHERE g.user_id = page.id AND g.source_id = ANY($5::text[])) AS grants
       FROM (SELECT (SELECT COUNT(*) FROM listed)::integer AS total, (SELECT display_name FROM anchor) AS anchor_name) AS counted
       LEFT JOIN LATERAL (
         SELECT * FROM listed l
          WHERE $3::uuid IS NULL OR (l.break_glass, l.display_name, l.id) > (SELECT break_glass, display_name, id FROM anchor)
          ORDER BY l.break_glass, l.display_name, l.id
          LIMIT $4
       ) AS page ON true
      ORDER BY page.break_glass, page.display_name, page.id`,
    [mode, issuer ?? null, after ?? null, limit, readable],
  );
  const [first] = answer.rows;
  if (first === undefined) throw new Error('the directory read answered nothing');
  const accounts = answer.rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id, name: row.display_name, email: row.email, role: row.role, status: row.status, grants: row.grants ?? [] }]));
  return { mode, total: first.total, accounts, ...(first.anchor_name === null ? {} : { anchorName: first.anchor_name }) };
}
