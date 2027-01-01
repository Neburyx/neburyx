import type pg from 'pg';
import { ANONYMOUS_ACTOR_ID, SYSTEM_ACTOR_ID, commitTransaction, type AuditResult } from '@neburyx/contracts';

/** What decides which events a person may see. It is applied in the query, so an event left out is never counted or paged over. */
interface AuditViewScope {
  /** The sources the person may see events of. */
  readonly sourceIds: readonly string[];
  /** Those of them of which something is hidden from the person: of their refused or denied events only the kept ones are seen. */
  readonly restrictedSourceIds: readonly string[];
  readonly keptRefusals: readonly { readonly action: string; readonly detail: object }[];
  /** The actions whose successful and partial events name only an investigation that was checked for the person who acted. */
  readonly checkedActions: readonly string[];
  /** The actions of which every event, a refusal included, names only the investigation of the person who acted. */
  readonly checkedOnEveryResult: readonly string[];
  /** The actions whose events are shown although they name no source and no investigation. */
  readonly sourcelessActions: readonly string[];
}

/** Where an event stands in the newest-first order. `at` keeps the microseconds the database stores. */
export interface AuditViewPosition {
  readonly at: string;
  readonly id: string;
}

/** The events of a range of time that a person may see. */
export interface AuditViewRange extends AuditViewScope {
  /** The start of the range, included, and its end, not included. */
  readonly since: string;
  readonly before: string;
}

/** What narrows the events seen; each one that is absent narrows nothing. */
export interface AuditViewFilters {
  readonly actorId?: string | undefined;
  readonly action?: string | undefined;
  readonly result?: AuditResult | undefined;
}

export interface AuditViewQuery extends AuditViewRange, AuditViewFilters {
  /** Only events of these actions; every action where absent. */
  readonly actions?: readonly string[] | undefined;
  readonly after: AuditViewPosition | undefined;
  readonly limit: number;
  /** The longest the database may take; the connection's own limit where absent. */
  readonly timeoutMs?: number | undefined;
}

export interface StoredAuditView {
  readonly id: string;
  readonly at: string;
  readonly actorId: string;
  /** None where no account has the actor's id. */
  readonly actorName: string | null;
  readonly actorRole: string | null;
  readonly action: string;
  readonly result: AuditResult;
  readonly sourceId: string | null;
  readonly resourceType: string | null;
  readonly resourceRef: string | null;
  /** The name of the account the resource is, where the resource is a user with one. */
  readonly resourceName: string | null;
  /** The names of the two accounts a transfer's detail holds; absent for every other event. */
  readonly transfer?: { readonly from: string | null; readonly to: string | null } | undefined;
  /** The case reference of the event's investigation, only while it is live on the event's source. */
  readonly caseRef: string | null;
  /** The event's detail as stored: what of it is released is decided by the reader of this row. */
  readonly detail: unknown;
  /** Whether the resource is an investigation that is live on the event's source. */
  readonly resourceIsLive: boolean;
  /** The investigations the event points to that are not deleted, by its own column or as its resource, each with the source it is on now. */
  readonly investigations: readonly { readonly id: string; readonly sourceId: string }[];
}

export interface AuditViewCount extends AuditViewRange {
  /** Only events of these actions; every action where absent. */
  readonly actions?: readonly string[] | undefined;
  readonly results: readonly AuditResult[];
  /** Leaves out what the application did itself. */
  readonly peopleOnly?: boolean | undefined;
  /** The longest the database may take. */
  readonly timeoutMs: number;
}

export interface AuditViewStore {
  /** The UTC months, newest first, that hold an event of these actions and results that may be seen, with how many each holds. */
  listTrailMonths(query: AuditViewCount): Promise<readonly { readonly month: string; readonly events: number }[]>;
  /** How many events a person did that may be seen, and how many requests they are of. */
  countTrail(query: AuditViewCount): Promise<{ readonly events: number; readonly requests: number }>;
  listTrailEvents(query: AuditViewQuery): Promise<readonly StoredAuditView[]>;
  /** Who acted and what was done, among the events of the range that may be seen: at most `limit` of each. */
  listTrailChoices(range: AuditViewRange, limit: number): Promise<AuditViewChoices>;
  liveInvestigations(ids: readonly string[]): Promise<readonly { readonly id: string; readonly sourceId: string }[]>;
}

export interface AuditViewChoices {
  readonly actors: readonly { readonly id: string; readonly name: string | null }[];
  readonly actions: readonly string[];
}

// an investigation is named by its own column or as the resource of the event
const NAMES_RESOURCE = `(e.resource_type IS NOT DISTINCT FROM 'investigation' AND e.resource_ref IS NOT NULL)`;

const VISIBLE = `
  (
    (e.source_id = ANY($3::text[])
      -- whether a request was refused, or denied, can say that a type the person may not see is declared
      AND NOT (e.source_id = ANY($7::text[]) AND e.result IN ('denied', 'refused')
        AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($8::jsonb) AS kept(action text, detail jsonb) WHERE kept.action = e.action AND coalesce(e.detail, '{}'::jsonb) @> kept.detail))
      AND (i.id IS NULL OR i.deleted_at IS NOT NULL OR i.source_id = ANY($3::text[]))
      AND (r.id IS NULL OR r.deleted_at IS NOT NULL OR r.source_id = ANY($3::text[]))
      AND ((e.action = ANY($4::text[]) AND e.result IN ('success', 'partial'))
        OR e.action = ANY($9::text[])
        OR ((e.investigation_id IS NULL OR (i.id IS NOT NULL AND i.deleted_at IS NULL AND i.source_id = e.source_id))
          AND (NOT ${NAMES_RESOURCE} OR (r.id IS NOT NULL AND r.deleted_at IS NULL AND r.source_id = e.source_id)))))
    OR (e.source_id IS NULL AND e.investigation_id IS NULL AND NOT ${NAMES_RESOURCE} AND e.action = ANY($5::text[])
      -- a viewer, and a person with no role, can be refused in a way that tells a configured source from another
      AND (e.action <> 'access.denied' OR e.actor_id = $6::uuid OR e.actor_role IN ('administrator', 'investigator', 'system')))
    -- the one repeat with no source that is listed: others are of a source that is no longer configured, and would tell which are
    OR (e.source_id IS NULL AND e.investigation_id IS NULL AND e.action = 'request.replay' AND e.resource_type = 'audit.export.create')
  )`;

const SEEN = `
  FROM audit_events e
  LEFT JOIN users u ON u.id = e.actor_id
  LEFT JOIN users t ON e.resource_type = 'user' AND t.id::text = e.resource_ref
  LEFT JOIN investigations i ON i.id = e.investigation_id
  LEFT JOIN investigations r ON e.resource_type = 'investigation' AND r.id::text = e.resource_ref
  WHERE e.at >= $1::timestamptz AND e.at < $2::timestamptz AND ${VISIBLE}`;

const ACTORS = `SELECT DISTINCT e.actor_id, u.display_name ${SEEN} ORDER BY u.display_name, e.actor_id LIMIT $10`;
const ACTIONS = `SELECT DISTINCT e.action ${SEEN} ORDER BY e.action LIMIT $10`;

const transferred = (side: 'from' | 'to') => `CASE WHEN e.detail ? 'ownerTransfer' THEN (SELECT display_name FROM users WHERE id::text = e.detail #>> '{ownerTransfer,${side}}') END AS transfer_${side}`;

const READ = `
  SELECT e.id, to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, e.actor_id, u.display_name, e.actor_role, e.action, e.detail, e.result, e.source_id, e.resource_type, e.resource_ref, t.display_name AS resource_name,
    CASE WHEN i.deleted_at IS NULL AND i.source_id = e.source_id THEN i.case_ref WHEN r.deleted_at IS NULL AND r.source_id = e.source_id THEN r.case_ref END AS case_ref,
    COALESCE(r.deleted_at IS NULL AND r.source_id = e.source_id, false) AS resource_is_live,
    ${transferred('from')}, ${transferred('to')},
    CASE WHEN i.deleted_at IS NULL THEN i.id END AS investigation_id, i.source_id AS investigation_source_id,
    CASE WHEN r.deleted_at IS NULL THEN r.id END AS named_id, r.source_id AS named_source_id
  ${SEEN}
    AND ($10::uuid IS NULL OR e.actor_id = $10::uuid)
    AND ($11::text IS NULL OR e.action = $11::text)
    AND ($12::text IS NULL OR e.result = $12::text)
    AND ($13::timestamptz IS NULL OR (e.at, e.id) < ($13::timestamptz, $14::uuid))
    AND ($16::text[] IS NULL OR e.action = ANY($16::text[]))
  ORDER BY e.at DESC, e.id DESC
  LIMIT $15`;

const COUNT = `SELECT count(*)::int AS events, count(DISTINCT e.trace_id)::int AS requests ${SEEN}
    AND ($10::text[] IS NULL OR e.action = ANY($10::text[]))
    AND e.result = ANY($11::text[])
    AND ($12::uuid IS NULL OR e.actor_id <> $12::uuid)`;

const MONTHS = `SELECT to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(*)::int AS events ${SEEN}
    AND ($10::text[] IS NULL OR e.action = ANY($10::text[]))
    AND e.result = ANY($11::text[])
    AND ($12::uuid IS NULL OR e.actor_id <> $12::uuid)
  GROUP BY 1 ORDER BY 1 DESC`;

interface Row {
  readonly id: string;
  readonly at: string;
  readonly actor_id: string;
  readonly display_name: string | null;
  readonly actor_role: string | null;
  readonly action: string;
  readonly detail: unknown;
  readonly result: AuditResult;
  readonly source_id: string | null;
  readonly resource_type: string | null;
  readonly resource_ref: string | null;
  readonly resource_name: string | null;
  readonly transfer_from: string | null;
  readonly transfer_to: string | null;
  readonly case_ref: string | null;
  readonly resource_is_live: boolean;
  readonly investigation_id: string | null;
  readonly investigation_source_id: string | null;
  readonly named_id: string | null;
  readonly named_source_id: string | null;
}

const pointedTo = (row: Row): StoredAuditView['investigations'] =>
  [[row.investigation_id, row.investigation_source_id], [row.named_id, row.named_source_id]].flatMap(([id, sourceId]) => (typeof id === 'string' && typeof sourceId === 'string' ? [{ id, sourceId }] : []));

const seenBy = (range: AuditViewRange): unknown[] => [range.since, range.before, range.sourceIds, range.checkedActions, range.sourcelessActions, ANONYMOUS_ACTOR_ID, range.restrictedSourceIds, JSON.stringify(range.keptRefusals), range.checkedOnEveryResult];

export async function listTrailChoices(pool: pg.Pool, range: AuditViewRange, limit: number): Promise<AuditViewChoices> {
  const actors = await pool.query<{ actor_id: string; display_name: string | null }>(ACTORS, [...seenBy(range), limit]);
  const actions = await pool.query<{ action: string }>(ACTIONS, [...seenBy(range), limit]);
  return { actors: actors.rows.map((row) => ({ id: row.actor_id, name: row.display_name })), actions: actions.rows.map((row) => row.action) };
}

/** One read, given up by the database after `timeoutMs`. */
async function bounded<T extends pg.QueryResultRow>(pool: pg.Pool, timeoutMs: number, sql: string, values: unknown[]): Promise<T[]> {
  const client = await pool.connect();
  let failed: Error | undefined;
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SELECT set_config('statement_timeout', $1, true)", [String(timeoutMs)]);
    const { rows } = await client.query<T>(sql, values);
    await commitTransaction(client);
    return rows;
  } catch (error) {
    failed = error instanceof Error ? error : new Error('the read failed');
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release(failed);
  }
}

const aggregated = <T extends pg.QueryResultRow>(pool: pg.Pool, sql: string, query: AuditViewCount): Promise<T[]> =>
  bounded<T>(pool, query.timeoutMs, sql, [...seenBy(query), query.actions ?? null, query.results, query.peopleOnly === true ? SYSTEM_ACTOR_ID : null]);

export async function countTrail(pool: pg.Pool, query: AuditViewCount): Promise<{ readonly events: number; readonly requests: number }> {
  const [counted] = await aggregated<{ events: number; requests: number }>(pool, COUNT, query);
  if (counted === undefined) throw new Error('nothing was counted');
  return counted;
}

export async function listTrailMonths(pool: pg.Pool, query: AuditViewCount): Promise<readonly { readonly month: string; readonly events: number }[]> {
  return aggregated<{ month: string; events: number }>(pool, MONTHS, query);
}

export async function listTrailEvents(pool: pg.Pool, query: AuditViewQuery): Promise<readonly StoredAuditView[]> {
  const values = [...seenBy(query), query.actorId ?? null, query.action ?? null, query.result ?? null, query.after?.at ?? null, query.after?.id ?? null, query.limit, query.actions ?? null];
  const rows = query.timeoutMs === undefined ? (await pool.query<Row>(READ, values)).rows : await bounded<Row>(pool, query.timeoutMs, READ, values);
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actorId: row.actor_id,
    actorName: row.display_name,
    actorRole: row.actor_role,
    action: row.action,
    result: row.result,
    sourceId: row.source_id,
    resourceType: row.resource_type,
    resourceRef: row.resource_ref,
    resourceName: row.resource_name,
    ...(row.transfer_from === null && row.transfer_to === null ? {} : { transfer: { from: row.transfer_from, to: row.transfer_to } }),
    caseRef: row.case_ref,
    detail: row.detail,
    resourceIsLive: row.resource_is_live,
    investigations: pointedTo(row),
  }));
}

/** Of these investigations, those that are not deleted, with the source each is on now. */
export async function liveInvestigations(pool: pg.Pool, ids: readonly string[]): Promise<readonly { readonly id: string; readonly sourceId: string }[]> {
  const { rows } = await pool.query<{ id: string; source_id: string }>(`SELECT id, source_id FROM investigations WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [ids]);
  return rows.map((row) => ({ id: row.id, sourceId: row.source_id }));
}
