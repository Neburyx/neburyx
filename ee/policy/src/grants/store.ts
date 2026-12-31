import { SYSTEM_ACTOR_ID, type AuditSink, type AuditTransaction, type PersonGrantsRead, type PersonGrantsSave, type PersonGrantsSaveOutcome } from '@neburyx/contracts';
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

/** Who made a change, as its event names them; a host command is the system. */
interface Actor {
  readonly id: string;
  readonly role: 'system' | 'administrator';
  readonly traceId: () => string;
}

const hostActor = ({ newId }: Dependencies): Actor => ({ id: SYSTEM_ACTOR_ID, role: 'system', traceId: newId });

/** The event could not be written, which is before the commit: the change is rolled back and known not to be stored. */
class NotRecorded extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'the audit event could not be written', { cause });
  }
}

type Change = 'granted' | 'revoked' | 'sensitive-on' | 'sensitive-off';

/** Records what changed and the version of the person's grants after it, read in the transaction that made the change. */
async function recordUpdate(client: pg.PoolClient, transaction: AuditTransaction, writer: AuditSink, actor: Actor, personId: string, sourceId: string, change: Change, viewSensitive: boolean): Promise<void> {
  const version = await client.query<{ grants_version: number }>('SELECT grants_version FROM users WHERE id = $1', [personId]);
  try {
    await writer.record(
      {
        actorId: actor.id,
        actorRole: actor.role,
        action: GRANTS_UPDATE_ACTION,
        result: 'success',
        resourceType: 'user',
        resourceRef: personId,
        sourceId,
        traceId: actor.traceId(),
        detail: { grantChange: { change, grantsVersion: version.rows[0]?.grants_version ?? 0, viewSensitive } },
      },
      { transaction },
    );
  } catch (cause) {
    throw new NotRecorded(cause);
  }
}

/** The one write of a grant, with its event: a grant held as asked writes nothing. The host commands and the console both change grants through this and `dropGrant`. */
async function putGrant(client: pg.PoolClient, transaction: AuditTransaction, writer: AuditSink, actor: Actor, personId: string, sourceId: string, viewSensitive: boolean): Promise<'granted' | 'changed' | 'held'> {
  const held = await client.query<{ view_sensitive: boolean }>('SELECT view_sensitive FROM source_grants WHERE user_id = $1 AND source_id = $2', [personId, sourceId]);
  const current = held.rows[0];
  if (current !== undefined && current.view_sensitive === viewSensitive) return 'held';
  await client.query(
    `INSERT INTO source_grants (user_id, source_id, view_sensitive, granted_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, source_id) DO UPDATE SET view_sensitive = EXCLUDED.view_sensitive, granted_by = EXCLUDED.granted_by, granted_at = now()`,
    [personId, sourceId, viewSensitive, actor.id],
  );
  await recordUpdate(client, transaction, writer, actor, personId, sourceId, current === undefined ? 'granted' : viewSensitive ? 'sensitive-on' : 'sensitive-off', viewSensitive);
  return current === undefined ? 'granted' : 'changed';
}

async function dropGrant(client: pg.PoolClient, transaction: AuditTransaction, writer: AuditSink, actor: Actor, personId: string, sourceId: string): Promise<boolean> {
  const deleted = await client.query('DELETE FROM source_grants WHERE user_id = $1 AND source_id = $2', [personId, sourceId]);
  if (deleted.rowCount === 0) return false;
  await recordUpdate(client, transaction, writer, actor, personId, sourceId, 'revoked', false);
  return true;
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
    return { outcome: await putGrant(client, transaction, dependencies.writer, hostActor(dependencies), person.id, request.sourceId, request.viewSensitive) };
  });
}

/** Deletes a grant with its audit event in the same transaction; a grant that is not held writes nothing. */
export function revokeAccess(pool: pg.Pool, request: { readonly person: string; readonly sourceId: string }, dependencies: Dependencies): Promise<RevokeOutcome> {
  return inTransaction(pool, async (client, transaction): Promise<RevokeOutcome> => {
    const person = await lockPerson(client, request.person);
    // taking access away is always allowed, so a disabled person's grants can be removed before they are enabled again
    if (person === undefined) return { outcome: 'refused', refusal: 'unknown-person' };
    const revoked = await dropGrant(client, transaction, dependencies.writer, hostActor(dependencies), person.id, request.sourceId);
    return { outcome: revoked ? 'revoked' : 'not-held' };
  });
}

/** One person's grants of every source and the version they are at, in one statement. */
export async function readPersonGrants(pool: pg.Pool, personId: string): Promise<PersonGrantsRead | undefined> {
  const found = await pool.query<{ role: PersonGrantsRead['role']; status: string; grants_version: number; grants: GrantRow[] }>(
    `SELECT u.role, u.status, u.grants_version,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceId', g.source_id, 'viewSensitive', g.view_sensitive) ORDER BY g.source_id) FROM source_grants g WHERE g.user_id = u.id), '[]'::jsonb) AS grants
     FROM users u WHERE u.id = $1`,
    [personId],
  );
  const [row] = found.rows;
  return row === undefined ? undefined : { role: row.role, disabled: row.status !== 'active', version: row.grants_version, grants: row.grants };
}

/**
 * Applies the changes an administrator made to one person's grants, each with its event, in one transaction: only while the grants are at the version the changes were made against, and only to the sources named, so
 * that every other grant stays as stored. The rows of the caller and of the person are locked in the order of their ids, so that two administrators changing each other wait and never deadlock.
 */
export function changePersonGrants(pool: pg.Pool, request: PersonGrantsSave, writer: AuditSink): Promise<PersonGrantsSaveOutcome> {
  return inTransaction(pool, async (client, transaction): Promise<PersonGrantsSaveOutcome> => {
    const refused = (refusal: Extract<PersonGrantsSaveOutcome, { outcome: 'refused' }>['refusal']): PersonGrantsSaveOutcome => ({ outcome: 'refused', refusal });
    const locked = new Map<string, { role: string | null; status: string; grants_version: number }>();
    for (const id of [...new Set([request.actorId, request.personId])].sort()) {
      const row = await client.query<{ role: string | null; status: string; grants_version: number }>('SELECT role, status, grants_version FROM users WHERE id = $1 FOR NO KEY UPDATE', [id]);
      if (row.rows[0] !== undefined) locked.set(id, row.rows[0]);
    }
    await request.confirm();
    const actor = locked.get(request.actorId);
    if (actor?.status !== 'active' || actor.role !== 'administrator') return refused('not-allowed');
    const person = locked.get(request.personId);
    if (person === undefined) return refused('unknown-person');
    if (person.grants_version !== request.expectedVersion) return refused('grants-changed');
    const named = request.changes.map((change) => change.sourceId);
    // shared locks, so that a source named here is not taken out of the registry before the change is stored
    const present = await client.query<{ id: string }>('SELECT id FROM sources WHERE id = ANY($1::text[]) AND removed_at IS NULL ORDER BY id FOR SHARE', [named]);
    const configured = new Set(request.configured);
    if (present.rows.filter((row) => configured.has(row.id)).length !== named.length) return refused('source-not-configured');
    const stored = await client.query<{ source_id: string; view_sensitive: boolean }>('SELECT source_id, view_sensitive FROM source_grants WHERE user_id = $1', [request.personId]);
    const held = new Map(stored.rows.map((row) => [row.source_id, row.view_sensitive]));
    for (const change of request.changes) {
      if (!change.held || held.get(change.sourceId) === change.sensitive) continue;
      // access may be taken from a disabled person, and never given or changed
      if (person.status !== 'active') return refused('person-disabled');
      if (change.sensitive && person.role !== 'investigator') return refused('sensitive-not-allowed');
    }
    const by: Actor = { id: request.actorId, role: 'administrator', traceId: () => request.traceId };
    for (const change of request.changes) {
      if (change.held) await putGrant(client, transaction, writer, by, request.personId, change.sourceId, change.sensitive);
      else await dropGrant(client, transaction, writer, by, request.personId, change.sourceId);
    }
    const version = await client.query<{ grants_version: number }>('SELECT grants_version FROM users WHERE id = $1', [request.personId]);
    return { outcome: 'saved', version: version.rows[0]?.grants_version ?? 0 };
  }).catch((error: unknown): PersonGrantsSaveOutcome => {
    if (error instanceof NotRecorded) return { outcome: 'refused', refusal: 'not-recorded' };
    throw error;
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
