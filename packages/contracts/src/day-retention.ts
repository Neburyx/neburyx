import { z } from 'zod';

/** The days a file made by an export is kept, and a deleted investigation or saved pattern can be restored. Each is the mapping file's when it sets the key, else the value saved in the console, else the default. */
export const EXPORT_RETENTION_KEY = 'retention.exports_days';
export const DELETED_RETENTION_KEY = 'retention.deleted_investigations_days';
export const DAY_RETENTION_KEYS = [EXPORT_RETENTION_KEY, DELETED_RETENTION_KEY] as const;
export type DayRetentionKey = (typeof DAY_RETENTION_KEYS)[number];
export const MIN_DAY_RETENTION_DAYS = 1;
export const MAX_DAY_RETENTION_DAYS = 365;
export const dayRetentionValueSchema = z.number().int().min(MIN_DAY_RETENTION_DAYS).max(MAX_DAY_RETENTION_DAYS);
