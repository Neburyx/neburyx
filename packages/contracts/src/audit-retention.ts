import { z } from 'zod';

/** How long the audit trail and the pattern history are kept: whole days of 24 hours after a month, or a record, ends. */
export const AUDIT_RETENTION_SETTING = 'NEBURYX_AUDIT_RETENTION_DAYS';
export const DEFAULT_AUDIT_RETENTION_DAYS = 365;
export const MIN_AUDIT_RETENTION_DAYS = 90;
/** The largest number the database function takes. */
export const MAX_AUDIT_RETENTION_DAYS = 2_147_483_647;

/** The retention from the setting: absent or empty is the default; `undefined` is a value that is not a whole number of days in range. */
export function parseAuditRetentionDays(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return DEFAULT_AUDIT_RETENTION_DAYS;
  if (!/^\d+$/.test(value)) return undefined;
  const days = Number(value);
  return days >= MIN_AUDIT_RETENTION_DAYS && days <= MAX_AUDIT_RETENTION_DAYS ? days : undefined;
}

/** The key the console saves the retention under. */
export const AUDIT_RETENTION_KEY = 'retention.audit_days';
export const auditRetentionValueSchema = z.number().int().min(MIN_AUDIT_RETENTION_DAYS).max(MAX_AUDIT_RETENTION_DAYS);

/** The retention a removal works with, and who decided it: the variable, a value saved in the console, or neither. */
export interface RetentionInForce {
  readonly days: number;
  readonly origin: 'deployment' | 'console' | 'default';
}

/** Reads the retention in force now. Rejects when a saved value cannot be read, and then nothing may be removed. */
export type ReadRetention = () => Promise<RetentionInForce>;
