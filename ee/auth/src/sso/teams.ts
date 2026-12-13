import type pg from 'pg';

/** How many memberships a sync made and ended. */
export interface MembershipChange {
  readonly added: number;
  readonly removed: number;
}

/**
 * Makes the person's teams of the identity provider exactly these groups: a team for each, made where there is none, and no other membership of such a team.
 * A team no one belongs to stays, and so does every membership of a team made in the application.
 * Teams are written in the order of their names, so that two sign-ins naming the same new groups cannot wait for each other in a ring.
 * `now()` is when a transaction began, so a sign-in that began earlier and writes later keeps the later time.
 */
export async function syncTeams(client: Pick<pg.ClientBase, 'query'>, userId: string, groups: readonly string[], newId: () => string): Promise<MembershipChange> {
  const names = [...new Set(groups)].sort();
  const teams = await client.query<{ id: string }>(
    `INSERT INTO teams (id, origin, external_group_id, name, synced_at)
     SELECT id, 'sso', name, name, now() FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS named (id, name, place) ORDER BY place
     ON CONFLICT (external_group_id) DO UPDATE SET synced_at = GREATEST(teams.synced_at, EXCLUDED.synced_at)
     RETURNING id`,
    [names.map(newId), names],
  );
  const ids = teams.rows.map((team) => team.id);
  const removed = await client.query(`DELETE FROM team_members m USING teams t WHERE t.id = m.team_id AND t.origin = 'sso' AND m.user_id = $1 AND m.team_id <> ALL ($2::uuid[])`, [userId, ids]);
  const added = await client.query(
    `INSERT INTO team_members (team_id, user_id, synced_at) SELECT id, $2, now() FROM unnest($1::uuid[]) AS named (id)
     ON CONFLICT (team_id, user_id) DO NOTHING`,
    [ids, userId],
  );
  await client.query('UPDATE team_members SET synced_at = now() WHERE user_id = $2 AND team_id = ANY ($1::uuid[]) AND (synced_at IS NULL OR synced_at < now())', [ids, userId]);
  return { added: added.rowCount ?? 0, removed: removed.rowCount ?? 0 };
}
