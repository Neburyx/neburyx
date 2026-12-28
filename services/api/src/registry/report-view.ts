import { UNVERIFIED_CHECKS, type MappingChecks, type MappingFinding, type SourceTestReport } from '@neburyx/contracts';
import type { SourceView } from '../gate/source-view.js';
import type { SourceModel } from '../mapping/model.js';
import { degreesSeenIn, NOT_RUN_DEGREES } from '../source-test/degree-stage.js';
import { verdictOf } from '../source-test/report.js';
import { mappingSummaryOf } from './mapping-summary.js';

function visibleFinding(finding: MappingFinding, view: SourceModel): boolean {
  if (finding.entityType !== undefined && !view.entities.some((entity) => entity.type === finding.entityType)) return false;
  if (finding.relationshipType === undefined) return true;
  return view.relationships.some((row) => row.type === finding.relationshipType && row.from === finding.from && row.to === finding.to);
}

function statusOf(findings: readonly MappingFinding[]): MappingChecks['status'] {
  if (findings.some((finding) => finding.severity === 'fail')) return 'fail';
  if (findings.some((finding) => UNVERIFIED_CHECKS.includes(finding.check))) return 'not-verified';
  return findings.some((finding) => finding.severity === 'warn') ? 'warn' : 'pass';
}

/** What the mapping checks found about a source as it is seen. */
export function mappingSeenIn(checks: MappingChecks, seen: SourceModel): MappingChecks {
  if (checks.status === 'not-run') return checks;
  const findings = checks.findings.filter((finding) => visibleFinding(finding, seen));
  return { status: statusOf(findings), findings };
}

/** The verdict worked out from the findings the person may see; a source that did not answer has nothing of a mapping in its own. */
function verdictInView(report: SourceTestReport, mapping: MappingChecks): Partial<SourceTestReport> {
  if (report.server === null) return {};
  return verdictOf({ supported: report.versionSupported === true, loginCanWrite: report.loginCanWrite, unreadable: report.privilegesUnreadable === true, mapping });
}

/** Whether a report settles the verdict on a source as it is seen. Where it cannot tell whether the privileges could be read, only a failed mapping that is seen does. */
export function settlesVerdictInView(report: SourceTestReport, view: SourceView | undefined): boolean {
  if (view?.restriction === undefined || report.server === null || report.privilegesUnreadable !== null) return true;
  return mappingSeenIn(report.mappingChecks, view.source).status === 'fail';
}

/** A report as a person may see it. The stored report is not changed: it is the operator's and keeps everything. */
export function reportInView(report: SourceTestReport, whole: SourceModel, view: SourceView | undefined): SourceTestReport {
  const seen = view?.source ?? whole;
  const narrowed = view?.restriction !== undefined;
  const mappingChecks = narrowed ? mappingSeenIn(report.mappingChecks, seen) : report.mappingChecks;
  // the counts are of no use where the mapping does not fit
  const degreeChecks = mappingChecks.status === 'fail' ? NOT_RUN_DEGREES : degreesSeenIn(report.degreeChecks, seen);
  if (!narrowed) return { ...report, degreeChecks };
  return { ...report, ...verdictInView(report, mappingChecks), mappingChecks, degreeChecks, mappingSummary: mappingSummaryOf(seen) };
}
