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
