import { DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY, type AuditTransaction, type DayRetentionKey, type DayRetentionSetting } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { SettingsStore } from '../db/settings-repository.js';
import { AppError } from '../errors.js';
import type { MappingModel } from '../mapping/model.js';
import { retentionOf } from '../mapping/retention.js';

/** The code the log line carries when a saved value cannot be read: the driver's own text is never logged. */
const FAILURE_CODE = 'RETENTION_SETTING_UNREADABLE';

export interface DayRetentionDeps {
  readonly mapping: MappingModel;
  readonly store: Pick<SettingsStore, 'readSavedDays'>;
  readonly logger: Pick<FastifyBaseLogger, 'error'>;
}

/** The days in force for what is made or deleted now. A saved value that cannot be read is never replaced by another: nothing is made or deleted on a number nobody chose. */
export async function dayRetentionOf({ mapping, store, logger }: DayRetentionDeps, key: DayRetentionKey, on?: AuditTransaction): Promise<number> {
  const retention = retentionOf(mapping);
  const held = key === EXPORT_RETENTION_KEY ? retention.exportsDays : retention.deletedInvestigationsDays;
  if (retention.pinned?.includes(key) === true) return held;
  try {
    return (await store.readSavedDays(key, on))?.days ?? held;
  } catch {
    logger.error({ event: 'settings.retention_unreadable', code: FAILURE_CODE, setting: key }, 'the saved retention could not be read, so the request is refused');
    throw new AppError('RETENTION_UNAVAILABLE');
  }
}

/** What the console shows, in the same order of precedence, with a saved value that cannot be read said as such and never replaced. */
export async function shownDayRetention({ mapping, store }: Pick<DayRetentionDeps, 'mapping' | 'store'>, key: DayRetentionKey): Promise<DayRetentionSetting> {
  const retention = retentionOf(mapping);
  const held = key === EXPORT_RETENTION_KEY ? retention.exportsDays : retention.deletedInvestigationsDays;
  let saved: { readonly version: number; readonly days: number } | undefined;
  let savedUnreadable = false;
  try {
    saved = await store.readSavedDays(key);
  } catch {
    savedUnreadable = true;
  }
  const shown = { saved: saved?.days ?? null, savedUnreadable, version: saved?.version ?? 1, changeable: retention.pinned?.includes(key) !== true && !savedUnreadable };
  if (retention.pinned?.includes(key) === true) return { days: held, origin: 'deployment', ...shown };
  if (savedUnreadable) return { days: null, origin: null, ...shown };
  return saved === undefined ? { days: held, origin: 'default', ...shown } : { days: saved.days, origin: 'console', ...shown };
}

/** How long what a person deletes stays restorable: read by the delete itself, and said on the lists. */
export interface DeletedRetention {
  /** The days of a deletion made on this transaction. */
  days(on: AuditTransaction): Promise<number>;
  /** The days a list says, or `undefined` while the saved value cannot be read. */
  shown(): Promise<number | undefined>;
}

export function deletedRetentionOf(deps: DayRetentionDeps): DeletedRetention {
  return {
    days: (on) => dayRetentionOf(deps, DELETED_RETENTION_KEY, on),
    shown: async () => (await shownDayRetention(deps, DELETED_RETENTION_KEY)).days ?? undefined,
  };
}
