import { DEFAULT_AUDIT_RETENTION_DAYS, type AuditRetentionSetting, type ReadRetention } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { SettingsStore } from '../db/settings-repository.js';

/** The code the log line carries when a saved retention cannot be read: the driver's own text is never logged. */
const FAILURE_CODE = 'RETENTION_SETTING_UNREADABLE';

class RetentionSettingError extends Error {
  constructor() {
    super(FAILURE_CODE);
  }
}

export interface RetentionReadDeps {
  /** The days of the variable when the deployment sets it; then no saved value is read. */
  readonly pinned: number | undefined;
  readonly store: Pick<SettingsStore, 'readSavedRetention'>;
  readonly logger: Pick<FastifyBaseLogger, 'error'>;
}

/** The variable when it is set, else the newest saved value, else the default. A saved value that cannot be read is never replaced by another: the removal it was for does not happen. */
export function createRetentionRead({ pinned, store, logger }: RetentionReadDeps): ReadRetention {
  return async () => {
    if (pinned !== undefined) return { days: pinned, origin: 'deployment' };
    let saved;
    try {
      saved = (await store.readSavedRetention())?.days;
    } catch {
      logger.error({ event: 'settings.retention_unreadable', code: FAILURE_CODE }, 'the saved audit retention could not be read, so nothing is removed');
      throw new RetentionSettingError();
    }
    return saved === undefined ? { days: DEFAULT_AUDIT_RETENTION_DAYS, origin: 'default' } : { days: saved, origin: 'console' };
  };
}

/** What the console shows: the same order of precedence as a removal reads, with a saved value that cannot be read said as such and never replaced. */
export async function shownRetention(pinned: number | undefined, store: Pick<SettingsStore, 'readSavedRetention'>): Promise<AuditRetentionSetting> {
  let saved: { readonly version: number; readonly days: number } | undefined;
  let savedUnreadable = false;
  try {
    saved = await store.readSavedRetention();
  } catch {
    savedUnreadable = true;
  }
  const held = { saved: saved?.days ?? null, savedUnreadable, version: saved?.version ?? 1, changeable: pinned === undefined && !savedUnreadable, asOf: new Date().toISOString() };
  if (pinned !== undefined) return { days: pinned, origin: 'deployment', ...held };
  if (savedUnreadable) return { days: null, origin: null, ...held };
  return saved === undefined ? { days: DEFAULT_AUDIT_RETENTION_DAYS, origin: 'default', ...held } : { days: saved.days, origin: 'console', ...held };
}
