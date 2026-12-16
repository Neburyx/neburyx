import { SYSTEM_ACTOR_ID, type AuditSink, type AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GRANTS_UPDATE_ACTION = 'admin.grants.update';

interface Person {
  readonly id: string;
  readonly displayName: string;
  readonly role: string | null;
}

interface GrantRow {
  readonly sourceId: string;
  readonly viewSensitive: boolean;
}

export interface PersonWithGrants extends Person {
  readonly disabled: boolean;
  readonly grants: readonly GrantRow[];
}

export type Refusal = 'unknown-person' | 'disabled-person' | 'unknown-source' | 'removed-source';

export type GrantOutcome =
  | { readonly outcome: 'granted' | 'changed' | 'held' }
  | { readonly outcome: 'refused'; readonly refusal: Refusal };

export type RevokeOutcome = { readonly outcome: 'revoked' | 'not-held' } | { readonly outcome: 'refused'; readonly refusal: 'unknown-person' };

interface Dependencies {
  readonly writer: AuditSink;
  readonly newId: () => string;
}

interface PersonRow {
  id: string;
  display_name: string;
  role: string | null;
  status: string;
}

/** A person is named by id or, for a local account, by sign-in name (the active account of that name, else the latest disabled one); the row is locked, so a change of their grants waits for another change of the same person. */
async function lockPerson(client: pg.PoolClient, reference: string): Promise<PersonRow | undefined> {
  const found = UUID.test(reference)
    ? await client.query<PersonRow>('SELECT id, display_name, role, status FROM users WHERE id = $1 FOR NO KEY UPDATE', [reference.toLowerCase()])
    : await client.query<PersonRow>("SELECT id, display_name, role, status FROM users WHERE issuer = 'local' AND login_name = $1 ORDER BY (status = 'active') DESC, created_at DESC LIMIT 1 FOR NO KEY UPDATE", [reference.toLowerCase()]);
  return found.rows[0];
}

/** Records what changed and the version of the person's grants after it, read in the transaction that made the change. */
async function recordUpdate(client: pg.PoolClient, transaction: AuditTransaction, dependencies: Dependencies, personId: string, sourceId: string, change: 'granted' | 'revoked' | 'sensitive-on' | 'sensitive-off', viewSensitive: boolean): Promise<void> {
  const version = await client.query<{ grants_version: number }>('SELECT grants_version FROM users WHERE id = $1', [personId]);
  await dependencies.writer.record(
    {
      actorId: SYSTEM_ACTOR_ID,
      actorRole: 'system',
      action: GRANTS_UPDATE_ACTION,
      result: 'success',
      resourceType: 'user',
      resourceRef: personId,
      sourceId,
      traceId: dependencies.newId(),
      detail: { grantChange: { change, grantsVersion: version.rows[0]?.grants_version ?? 0, viewSensitive } },
    },
    { transaction },
  );
}

/** Stores a grant, or changes the sensitive flag of the one held, with its audit event in the same transaction; a grant that is held as asked writes nothing. */
export function grantAccess(pool: pg.Pool, request: { readonly person: string; readonly sourceId: string; readonly viewSensitive: boolean }, dependencies: Dependencies): Promise<GrantOutcome> {
  return inTransaction(pool, async (client, transaction): Promise<GrantOutcome> => {
    const person = await lockPerson(client, request.person);
    if (person === undefined) return { outcome: 'refused', refusal: 'unknown-person' };
    if (person.status !== 'active') return { outcome: 'refused', refusal: 'disabled-person' };
    const source = await client.query<{ removed_at: Date | null }>('SELECT removed_at FROM sources WHERE id = $1', [request.sourceId]);
    if (source.rows[0] === undefined) return { outcome: 'refused', refusal: 'unknown-source' };
    if (source.rows[0].removed_at !== null) return { outcome: 'refused', refusal: 'removed-source' };
    const held = await client.query<{ view_sensitive: boolean }>('SELECT view_sensitive FROM source_grants WHERE user_id = $1 AND source_id = $2', [person.id, request.sourceId]);
    const current = held.rows[0];
    if (current !== undefined && current.view_sensitive === request.viewSensitive) return { outcome: 'held' };
    await client.query(
      `INSERT INTO source_grants (user_id, source_id, view_sensitive, granted_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, source_id) DO UPDATE SET view_sensitive = EXCLUDED.view_sensitive, granted_by = EXCLUDED.granted_by, granted_at = now()`,
      [person.id, request.sourceId, request.viewSensitive, SYSTEM_ACTOR_ID],
    );
    await recordUpdate(client, transaction, dependencies, person.id, request.sourceId, current === undefined ? 'granted' : request.viewSensitive ? 'sensitive-on' : 'sensitive-off', request.viewSensitive);
    return { outcome: current === undefined ? 'granted' : 'changed' };
  });
}

/** Deletes a grant with its audit event in the same transaction; a grant that is not held writes nothing. */
export function revokeAccess(pool: pg.Pool, request: { readonly person: string; readonly sourceId: string }, dependencies: Dependencies): Promise<RevokeOutcome> {
  return inTransaction(pool, async (client, transaction): Promise<RevokeOutcome> => {
    const person = await lockPerson(client, request.person);
    // taking access away is always allowed, so a disabled person's grants can be removed before they are enabled again
    if (person === undefined) return { outcome: 'refused', refusal: 'unknown-person' };
    const deleted = await client.query('DELETE FROM source_grants WHERE user_id = $1 AND source_id = $2', [person.id, request.sourceId]);
    if (deleted.rowCount === 0) return { outcome: 'not-held' };
    await recordUpdate(client, transaction, dependencies, person.id, request.sourceId, 'revoked', false);
    return { outcome: 'revoked' };
  });
}

/** The active people with their grants, or the one named (disabled or not); undefined when none is named by that reference. Reads only. */
export async function listGrants(pool: pg.Pool, reference?: string): Promise<readonly PersonWithGrants[] | undefined> {
  const clause = reference === undefined ? "u.status = 'active'" : UUID.test(reference) ? 'u.id = $1' : "u.issuer = 'local' AND u.login_name = $1";
  const found = await pool.query<{ id: string; display_name: string; role: string | null; status: string; grants: GrantRow[] }>(
    `SELECT u.id, u.display_name, u.role, u.status,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceId', g.source_id, 'viewSensitive', g.view_sensitive) ORDER BY g.source_id) FROM source_grants g WHERE g.user_id = u.id), '[]'::jsonb) AS grants
     FROM users u WHERE ${clause} ORDER BY (u.status = 'active') DESC, ${reference === undefined ? 'u.display_name, u.id' : 'u.created_at DESC, u.id'}`,
    reference === undefined ? [] : [reference.toLowerCase()],
  );
  if (reference !== undefined && found.rows.length === 0) return undefined;
  const rows = reference === undefined || found.rows.length <= 1 ? found.rows : found.rows.slice(0, 1);
  return rows.map((row) => ({ id: row.id, displayName: row.display_name, role: row.role, disabled: row.status !== 'active', grants: row.grants }));
}
