import { AUDIT_RETENTION_KEY, DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY, SETTING_KEYS, THREAD_RETENTION_KEY } from '@neburyx/contracts';

/** Every key the console changes a setting by: the switches and the retention rules. */
export const WRITABLE_SETTING_KEYS = [...SETTING_KEYS, AUDIT_RETENTION_KEY, EXPORT_RETENTION_KEY, DELETED_RETENTION_KEY, THREAD_RETENTION_KEY] as const;
