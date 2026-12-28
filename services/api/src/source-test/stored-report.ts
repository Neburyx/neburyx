import { sourceTestReportSchema, type SourceTestReport } from '@neburyx/contracts';
import { z } from 'zod';
import { PRIVILEGES_UNREADABLE_REASON } from './reasons.js';

const NOT_RUN = { status: 'not-run', findings: [] };
const NOT_RUN_DEGREES = { status: 'not-run', foundOn: null, types: [], warnings: [] };

const unjudgedSchema = z.looseObject({ server: z.looseObject({}), loginCanWrite: z.null(), stateReason: z.string().nullable(), mappingChecks: z.looseObject({ status: z.string() }) });

/** An earlier version kept an unreadable privilege listing in the reason only, which a failed mapping replaces: of such a report it cannot be told (null). */
function unreadableBefore(report: unknown): boolean | null {
  const unjudged = unjudgedSchema.safeParse(report);
  if (!unjudged.success) return false;
  if (unjudged.data.stateReason === PRIVILEGES_UNREADABLE_REASON) return true;
  return unjudged.data.mappingChecks.status === 'fail' ? null : false;
}

/** A report stored by an earlier version lacks the fields added since: no mapping checks and no degree checks were made (`not-run`) and no verdict on the login was recorded (null). */
function withDefaults(stored: unknown): unknown {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return stored;
  const report = { loginCanWrite: null, mappingChecks: NOT_RUN, degreeChecks: NOT_RUN_DEGREES, ...stored };
  return { privilegesUnreadable: unreadableBefore(report), ...report };
}

/** Reads a report as it is stored in `source_checks.report`, whichever version of the product wrote it. */
export function readStoredReport(stored: unknown): SourceTestReport {
  return sourceTestReportSchema.parse(withDefaults(stored));
}
