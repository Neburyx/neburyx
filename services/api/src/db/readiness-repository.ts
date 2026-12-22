import type { AuditPartitions, AuditRetention, ReadyChecks } from '@neburyx/contracts';
import type pg from 'pg';
import { errorCode } from '../database-errors.js';

const UNDEFINED_FUNCTION = '42883';

export async function pingDatabase(pool: pg.Pool): Promise<void> {
  await pool.query('SELECT 1');
}

export function migrationsState(shipped: readonly string[], applied: readonly string[]): ReadyChecks['migrations'] {
  const done = new Set(applied);
  return shipped.every((name) => done.has(name)) ? 'ok' : 'pending';
}

async function appliedState(pool: pg.Pool, listing: string, shipped: readonly string[]): Promise<ReadyChecks['migrations']> {
  try {
    const result = await pool.query<{ name: string }>(`SELECT ${listing} AS name`);
    return migrationsState(shipped, result.rows.map((row) => row.name));
  } catch (error) {
    return errorCode(error) === UNDEFINED_FUNCTION ? 'pending' : 'unknown';
  }
}

/** Whether every shipped migration is applied: the product's, and with the preview on the preview's own, which have a history table of their own. */
export async function checkMigrations(pool: pg.Pool, shipped: readonly string[], shippedPreview?: readonly string[]): Promise<ReadyChecks['migrations']> {
  const states = [await appliedState(pool, 'public.applied_migrations()', shipped)];
  if (shippedPreview !== undefined) states.push(await appliedState(pool, 'public.applied_preview_migrations()', shippedPreview));
  if (states.includes('pending')) return 'pending';
  return states.includes('unknown') ? 'unknown' : 'ok';
}

/** What the audit store can say of itself: whether an event would be taken now, and how many partitions are usable. */
export interface AuditStoreState {
  readonly append: ReadyChecks['auditAppend'];
  readonly partitions: AuditPartitions;
}

/** The partitions that count are the current UTC month and the months after it, read from their names; a partition of the past counts for nothing. */
const AUDIT_STORE_STATE = `
  SELECT
    COALESCE((SELECT seals.window_end >= clock_timestamp() FROM public.audit_seals AS seals ORDER BY seals.seq DESC LIMIT 1), false) AS sealed_ahead,
    count(*) FILTER (WHERE months.stamp = to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMM'))::int AS current_month,
    count(*) FILTER (WHERE months.stamp >= to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMM'))::int AS usable
  FROM (
    SELECT substring(parts.relname FROM 'y([0-9]{4})m') || substring(parts.relname FROM 'm([0-9]{2})$') AS stamp
    FROM pg_catalog.pg_inherits AS inherited
    JOIN pg_catalog.pg_class AS parts ON parts.oid = inherited.inhrelid
    WHERE inherited.inhparent = 'public.audit_events'::regclass AND parts.relname ~ '^audit_events_y[0-9]{4}m[0-9]{2}$'
  ) AS months`;

/** A result counts for two days, two turns of the daily task; a run that is going or did not end has no result. */
const AUDIT_RETENTION_STATE = `SELECT blocked_months FROM public.audit_retention_state WHERE completed_at >= clock_timestamp() - interval '48 hours'`;

export const UNKNOWN_AUDIT_RETENTION: AuditRetention = { status: 'unknown', blockedMonths: null };
const UNKNOWN_AUDIT_STORE: AuditStoreState = { append: 'unknown', partitions: { usable: null, status: 'unknown' } };
const PARTITIONS_LOW_BELOW = 2;

export function auditRetentionOf(blockedMonths: number | undefined): AuditRetention {
  if (blockedMonths === undefined) return UNKNOWN_AUDIT_RETENTION;
  return blockedMonths === 0 ? { status: 'ok', blockedMonths } : { status: 'blocked', blockedMonths };
}

export function auditStoreStateOf(facts: { readonly sealed_ahead: boolean; readonly current_month: number; readonly usable: number }): AuditStoreState {
  return {
    append: facts.sealed_ahead || facts.current_month === 0 ? 'rejecting' : 'ok',
    partitions: { usable: facts.usable, status: facts.usable < PARTITIONS_LOW_BELOW ? 'low' : 'ok' },
  };
}

/** Reads what the last removal of old months left; anything that goes wrong is `unknown`. */
export async function probeAuditRetention(pool: pg.Pool): Promise<AuditRetention> {
  try {
    const found = await pool.query<{ blocked_months: number }>(AUDIT_RETENTION_STATE);
    return auditRetentionOf(found.rows[0]?.blocked_months);
  } catch {
    return UNKNOWN_AUDIT_RETENTION;
  }
}

/** Reads the state in one statement; anything that goes wrong, a table or function not there yet included, is `unknown` and nothing of it is passed on. */
export async function probeAuditStoreState(pool: pg.Pool): Promise<AuditStoreState> {
  try {
    const found = await pool.query<{ sealed_ahead: boolean; current_month: number; usable: number }>(AUDIT_STORE_STATE);
    const facts = found.rows[0];
    return facts === undefined ? UNKNOWN_AUDIT_STORE : auditStoreStateOf(facts);
  } catch {
    return UNKNOWN_AUDIT_STORE;
  }
}
