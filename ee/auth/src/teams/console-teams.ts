import type { AuditSink, AuditTransaction, ConsoleTeams, TeamChangesStore, TeamCreate, TeamListRead, TeamListRequest, TeamMembersRead, TeamMembersRequest, TeamRemoval, TeamRemoved, TeamRename, TeamSaved } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';

interface Row {
  total: number;
  anchor_name: string | null;
  id: string | null;
  name: string;
  version: number;
  members: number;
  created_at: Date | null;
  synced_at: Date | null;
}

// The statements stay whole literals: the check of the team tables reads each one as it is written.
async function list(pool: pg.Pool, mode: 'user_based' | 'sso', issuer: string | undefined, { after, limit }: TeamListRequest): Promise<TeamListRead> {
  const answer = await pool.query<Row>(
    `WITH listed AS (
       SELECT t.id, t.name, t.version, t.created_at, t.synced_at
         FROM teams t
        WHERE t.origin = CASE WHEN $1::text = 'sso' THEN 'sso' ELSE 'local' END
     ), anchor AS (
       SELECT name, id FROM listed WHERE id = $3::uuid
     )
     SELECT counted.total, counted.anchor_name, page.id, page.name, page.version, page.created_at, page.synced_at,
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
  const teams = answer.rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id, name: row.name, memberCount: row.members, version: row.version, createdAt: sso ? null : (row.created_at?.toISOString() ?? null), syncedAt: sso ? (row.synced_at?.toISOString() ?? null) : null }]));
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

/** The form of a name that two teams made in the application may not share. */
const nameKey = (name: string): string => name.normalize('NFC').toLowerCase();

interface Writing {
  readonly pool: pg.Pool;
  readonly writer: AuditSink;
  readonly newId: () => string;
}

interface Held {
  readonly name: string;
  readonly version: number;
}

class NotRecorded extends Error {}

const taken = (error: unknown): boolean => (error as { code?: string; constraint?: string }).code === '23505' && (error as { constraint?: string }).constraint === 'teams_local_name_key';

/** Holds the caller's row, then looks at them again: the lock order is the rows of people, then the team's. */
async function mayChange(client: pg.PoolClient, { actorId, confirm }: TeamCreate | TeamRemoval): Promise<boolean> {
  const actor = (await client.query<{ role: string | null; status: string }>('SELECT role, status FROM users WHERE id = $1 FOR NO KEY UPDATE', [actorId])).rows[0];
  await confirm();
  return actor?.status === 'active' && actor.role === 'administrator';
}

/** The team made in the application, held, at the version the change was made from. */
async function heldTeam(client: pg.PoolClient, { teamId, expectedVersion }: TeamRemoval | TeamRename): Promise<Held | 'unknown-team' | 'stale-version'> {
  const team = (await client.query<Held>(`SELECT name, version FROM teams WHERE id = $1 AND origin = 'local' FOR UPDATE`, [teamId])).rows[0];
  if (team === undefined) return 'unknown-team';
  return team.version === expectedVersion ? team : 'stale-version';
}

/** An event of the change, stored in its transaction; where it cannot be, nothing is changed. */
async function record(writer: AuditSink, transaction: AuditTransaction, { actorId, traceId }: TeamCreate | TeamRemoval, event: Pick<Parameters<AuditSink['record']>[0], 'action' | 'resourceRef' | 'detail'>): Promise<void> {
  try {
    await writer.record({ actorId, actorRole: 'administrator', traceId, result: 'success', resourceType: 'team', ...event }, { transaction });
  } catch (error) {
    throw new NotRecorded('the change could not be recorded', { cause: error });
  }
}

/** One change of one team in one transaction, which a failed audit event undoes. */
function changing<Answer>(pool: pg.Pool, notRecorded: Answer, work: (client: pg.PoolClient, transaction: AuditTransaction) => Promise<Answer>): Promise<Answer> {
  return inTransaction(pool, work).catch((error: unknown): Answer => {
    if (error instanceof NotRecorded) return notRecorded;
    throw error;
  });
}

/** A name another team took undoes the change the same way. */
const namedOnce = (saving: Promise<TeamSaved>): Promise<TeamSaved> =>
  saving.catch((error: unknown): TeamSaved => {
    if (taken(error)) return { outcome: 'refused', refusal: 'team-name-in-use' };
    throw error;
  });

function create({ pool, writer, newId }: Writing, change: TeamCreate): Promise<TeamSaved> {
  const refused = (refusal: Extract<TeamSaved, { outcome: 'refused' }>['refusal']): TeamSaved => ({ outcome: 'refused', refusal });
  return namedOnce(changing(pool, refused('not-recorded'), async (client, transaction) => {
    if (!(await mayChange(client, change))) return refused('not-allowed');
    const id = newId();
    const made = await client.query<{ version: number }>(`INSERT INTO teams (id, origin, name, name_key, created_at) VALUES ($1, 'local', $2, $3, clock_timestamp()) RETURNING version`, [id, change.name, nameKey(change.name)]);
    const { version } = made.rows[0] as { version: number };
    await record(writer, transaction, change, { action: 'team.create', resourceRef: id, detail: { teamChange: { version } } });
    return { outcome: 'saved', id, version };
  }));
}

function rename({ pool, writer }: Writing, change: TeamRename): Promise<TeamSaved> {
  const refused = (refusal: Extract<TeamSaved, { outcome: 'refused' }>['refusal']): TeamSaved => ({ outcome: 'refused', refusal });
  return namedOnce(changing(pool, refused('not-recorded'), async (client, transaction) => {
    if (!(await mayChange(client, change))) return refused('not-allowed');
    const team = await heldTeam(client, change);
    if (typeof team === 'string') return refused(team);
    if (team.name === change.name) return { outcome: 'unchanged', id: change.teamId, version: team.version };
    const renamed = await client.query<{ version: number }>('UPDATE teams SET name = $2, name_key = $3, version = version + 1 WHERE id = $1 RETURNING version', [change.teamId, change.name, nameKey(change.name)]);
    const { version } = renamed.rows[0] as { version: number };
    await record(writer, transaction, change, { action: 'team.rename', resourceRef: change.teamId, detail: { teamChange: { version } } });
    return { outcome: 'saved', id: change.teamId, version };
  }));
}

function remove({ pool, writer }: Writing, change: TeamRemoval): Promise<TeamRemoved> {
  const refused = (refusal: Extract<TeamRemoved, { outcome: 'refused' }>['refusal']): TeamRemoved => ({ outcome: 'refused', refusal });
  return changing(pool, refused('not-recorded'), async (client, transaction) => {
    if (!(await mayChange(client, change))) return refused('not-allowed');
    const team = await heldTeam(client, change);
    if (typeof team === 'string') return refused(team);
    const ended = await client.query('DELETE FROM team_members WHERE team_id = $1', [change.teamId]);
    await client.query('DELETE FROM teams WHERE id = $1', [change.teamId]);
    await record(writer, transaction, change, { action: 'team.delete', resourceRef: change.teamId, detail: { teamChange: { version: team.version, removed: ended.rowCount ?? 0 } } });
    return { outcome: 'removed' };
  });
}

/** The teams as the console reads and changes them. A team gives no access, so nothing that decides one may use this. */
export function createConsoleTeams({ pool, mode, issuer, writing }: { readonly pool: pg.Pool; readonly mode: 'user_based' | 'sso'; readonly issuer: string | undefined; readonly writing?: Writing }): ConsoleTeams {
  const changes: TeamChangesStore | undefined = mode === 'user_based' && writing !== undefined ? { create: (change) => create(writing, change), rename: (change) => rename(writing, change), remove: (change) => remove(writing, change) } : undefined;
  return { list: (request) => list(pool, mode, issuer, request), members: (request) => members(pool, mode, issuer, request), ...(changes === undefined ? {} : { changes }) };
}
