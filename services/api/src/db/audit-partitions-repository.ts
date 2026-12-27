import type { AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';

const CREATE_PARTITION = 'SELECT public.audit_create_partition($1::date)';

/** Makes the partition of the audit table for a month, given as the first day of the month in the form `2026-12-01`; a month that has one is left as it is. */
export async function ensureAuditPartition(pool: pg.Pool, month: string): Promise<void> {
  await pool.query(CREATE_PARTITION, [month]);
}

/** As `ensureAuditPartition`, inside a transaction, so a partition made there goes with it. One made meanwhile by another connection fails the first try only. */
export async function ensureAuditPartitionWithin(transaction: AuditTransaction, month: string): Promise<void> {
  await transaction.query('SAVEPOINT audit_partition');
  try {
    await transaction.query(CREATE_PARTITION, [month]);
  } catch {
    await transaction.query('ROLLBACK TO SAVEPOINT audit_partition');
    await transaction.query(CREATE_PARTITION, [month]);
  }
  // what is written next is of the transaction itself and not of the savepoint
  await transaction.query('RELEASE SAVEPOINT audit_partition');
}
