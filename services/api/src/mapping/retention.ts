import { DAY_RETENTION_KEYS, EXPORT_RETENTION_KEY, MAX_DAY_RETENTION_DAYS, MIN_DAY_RETENTION_DAYS } from '@neburyx/contracts';
import { z } from 'zod';
import type { MappingModel, RetentionModel } from './model.js';

export const RETENTION_DEFAULTS: RetentionModel = { deletedInvestigationsDays: 30, exportsDays: 7 };

/** A sanity cap on the evidence pack period (100 years), not a recommendation: evidence is usually kept for years, so it does not share the cap of the other two. */
export const MAX_EVIDENCE_PACK_RETENTION_DAYS = 36500;

const days = z.number().int().min(MIN_DAY_RETENTION_DAYS).max(MAX_DAY_RETENTION_DAYS);
const evidencePackDays = z.number().int().min(MIN_DAY_RETENTION_DAYS).max(MAX_EVIDENCE_PACK_RETENTION_DAYS);

export const retentionSchema = z.strictObject({
  deleted_investigations_days: days.optional(),
  exports_days: days.optional(),
  evidence_packs_days: evidencePackDays.optional(),
});

export type RawRetention = z.infer<typeof retentionSchema>;

export function resolveRetention(raw: RawRetention | undefined): RetentionModel {
  const pinned = DAY_RETENTION_KEYS.filter((key) => raw?.[key === EXPORT_RETENTION_KEY ? 'exports_days' : 'deleted_investigations_days'] !== undefined);
  return {
    ...(pinned.length === 0 ? {} : { pinned }),
    deletedInvestigationsDays: raw?.deleted_investigations_days ?? RETENTION_DEFAULTS.deletedInvestigationsDays,
    exportsDays: raw?.exports_days ?? RETENTION_DEFAULTS.exportsDays,
    ...(raw?.evidence_packs_days === undefined ? {} : { evidencePacksDays: raw.evidence_packs_days }),
  };
}

/** The retention of a mapping; a model built without a file (or by hand) has the defaults. */
export function retentionOf(mapping: MappingModel): RetentionModel {
  return mapping.retention ?? RETENTION_DEFAULTS;
}
