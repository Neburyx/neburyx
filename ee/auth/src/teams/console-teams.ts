import type { ConsoleTeams, TeamListRead, TeamListRequest, TeamMembersRead, TeamMembersRequest } from '@neburyx/contracts';
import type pg from 'pg';

interface Row {
  total: number;
  anchor_name: string | null;
  id: string | null;
  name: string;
  members: number;
  created_at: Date | null;
  synced_at: Date | null;
}

// The statements stay whole literals: the check of the team tables reads each one as it is written.
async function list(pool: pg.Pool, mode: 'user_based' | 'sso', issuer: string | undefined, { after, limit }: TeamListRequest): Promise<TeamListRead> {
  const answer = await pool.query<Row>(
    `WITH listed AS (
       SELECT t.id, t.name, t.created_at, t.synced_at
         FROM teams t
        WHERE t.origin = CASE WHEN $1::text = 'sso' THEN 'sso' ELSE 'local' END
     ), anchor AS (
       SELECT name, id FROM listed WHERE id = $3::uuid
     )
     SELECT counted.total, counted.anchor_name, page.id, page.name, page.created_at, page.synced_at,
            (SELECT COUNT(*) FROM team_members m JOIN users u ON u.id = m.user_id
              WHERE m.team_id = page.id
                AND (u.issuer, u.subject) <> ('local', 'local')
                AND (($1::text = 'user_based' AND u.issuer = 'local' AND NOT u.break_glass)
                  OR ($1::text = 'sso' AND (u.issuer = $2 OR u.break_glass))))::integer AS members
       FROM (SELECT (SELECT COUNT(*) FROM listed)::integer AS total,
                    (SELECT name FROM anchor) AS anchor_name) AS counted
       LEFT JOIN LATERAL (
         SELECT * FROM listed l
          WHERE $3::uuid IS NULL OR (l.name, l.id) > (SELECT name, id FROM anchor)
          ORDER BY l.name, l.id
          LIMIT $4
       ) AS page ON true
      ORDER BY page.name, page.id`,
    [mode, issuer ?? null, after ?? null, limit],
  );
  const [first] = answer.rows;
  if (first === undefined) throw new Error('the team list answered nothing');
  const sso = mode === 'sso';
  const teams = answer.rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id, name: row.name, memberCount: row.members, createdAt: sso ? null : (row.created_at?.toISOString() ?? null), syncedAt: sso ? (row.synced_at?.toISOString() ?? null) : null }]));
  return { mode, total: first.total, teams, ...(first.anchor_name === null ? {} : { anchorName: first.anchor_name }) };
}

interface MemberRow {
  total: number;
  anchor_name: string | null;
  id: string | null;
  display_name: string;
  email: string | null;
  sign_in_name: string | null;
  role: 'administrator' | 'investigator' | 'viewer' | null;
  status: 'active' | 'disabled';
  locked: boolean;
  synced_at: Date | null;
}

// The people of a team are those its count in the list above covers, in the order of the Users page. No row at all says there is no such team.
async function members(pool: pg.Pool, mode: 'user_based' | 'sso', issuer: string | undefined, { teamId, after, limit }: TeamMembersRequest): Promise<TeamMembersRead | undefined> {
  const answer = await pool.query<MemberRow>(
    `WITH team AS (
       SELECT t.id FROM teams t WHERE t.id = $3::uuid AND t.origin = CASE WHEN $1::text = 'sso' THEN 'sso' ELSE 'local' END
     ), listed AS (
       SELECT u.id, u.display_name, u.email, u.role, u.status, u.break_glass, m.synced_at,
              CASE WHEN $1::text = 'user_based' THEN u.login_name END AS sign_in_name,
              $1::text = 'user_based' AND u.status = 'active' AND COALESCE(c.locked_until > now(), false) AS locked
         FROM team
         JOIN team_members m ON m.team_id = team.id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN local_credentials c ON c.user_id = u.id
        WHERE (u.issuer, u.subject) <> ('local', 'local')
          AND (($1::text = 'user_based' AND u.issuer = 'local' AND NOT u.break_glass)
            OR ($1::text = 'sso' AND (u.issuer = $2 OR u.break_glass)))
     ), anchor AS (
       SELECT break_glass, display_name, id FROM listed WHERE id = $4::uuid
     )
     SELECT counted.total, counted.anchor_name, page.id, page.display_name, page.email, page.sign_in_name, page.role, page.status, page.locked, page.synced_at
       FROM (SELECT (SELECT COUNT(*) FROM listed)::integer AS total,
                    (SELECT display_name FROM anchor) AS anchor_name
               FROM team) AS counted
       LEFT JOIN LATERAL (
         SELECT * FROM listed l
          WHERE $4::uuid IS NULL OR (l.break_glass, l.display_name, l.id) > (SELECT break_glass, display_name, id FROM anchor)
          ORDER BY l.break_glass, l.display_name, l.id
          LIMIT $5
       ) AS page ON true
      ORDER BY page.break_glass, page.display_name, page.id`,
    [mode, issuer ?? null, teamId, after ?? null, limit],
  );
  const [first] = answer.rows;
  if (first === undefined) return undefined;
  const sso = mode === 'sso';
  const listed = answer.rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id, name: row.display_name, email: row.email, signInName: row.sign_in_name, role: row.role, status: row.status, locked: row.locked, syncedAt: sso ? (row.synced_at?.toISOString() ?? null) : null }]));
  return { mode, total: first.total, members: listed, ...(first.anchor_name === null ? {} : { anchorName: first.anchor_name }) };
}

/** The teams as the console reads them. A team gives no access, so nothing that decides one may use this. */
export function createConsoleTeams({ pool, mode, issuer }: { readonly pool: pg.Pool; readonly mode: 'user_based' | 'sso'; readonly issuer: string | undefined }): ConsoleTeams {
  return { list: (request) => list(pool, mode, issuer, request), members: (request) => members(pool, mode, issuer, request) };
}
