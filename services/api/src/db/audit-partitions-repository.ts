import type pg from 'pg';

/** Makes the partition of the audit table for a month, given as the first day of the month in the form `2026-12-01`; a month that has one is left as it is. */
export async function ensureAuditPartition(pool: pg.Pool, month: string): Promise<void> {
  await pool.query('SELECT public.audit_create_partition($1::date)', [month]);
}
