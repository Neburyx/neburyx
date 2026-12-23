import { UNVERIFIED_CHECKS, type DegreeChecks, type MappingChecks, type MappingFinding, type SourceTestReport } from '@neburyx/contracts';
import type { SourceView } from '../gate/source-view.js';
import type { SourceModel } from '../mapping/model.js';
import { degreeWarningOf, NOT_RUN_DEGREES } from '../source-test/degree-stage.js';
import { isFixedReason, MAPPING_UNCONFIRMED_REASON } from '../source-test/reasons.js';
import { mappingReason } from '../source-test/report.js';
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

function mappingInView(checks: MappingChecks, view: SourceModel): MappingChecks {
  if (checks.status === 'not-run') return checks;
  const findings = checks.findings.filter((finding) => visibleFinding(finding, view));
  return { status: statusOf(findings), findings };
}

/** One verdict covers every relationship of its entity type, so it is served only when the person may see all of them. */
function degreesInView(checks: DegreeChecks, whole: SourceModel, view: SourceModel): DegreeChecks {
  const types = checks.types.filter((entry) => {
    const rows = whole.relationships.filter((row) => row.from === entry.entityType || row.to === entry.entityType);
    return view.entities.some((entity) => entity.type === entry.entityType) && rows.every((row) => view.relationships.includes(row)) && entry.relationshipTypes.every((type) => rows.some((row) => row.type === type));
  });
  if (types.length === 0) return NOT_RUN_DEGREES;
  const warnings = types.flatMap((entry) => degreeWarningOf(entry) ?? []);
  return { status: warnings.length === 0 ? 'pass' : 'warn', foundOn: checks.foundOn, types, warnings };
}

/** A reason the product did not fix is made of findings, so it is written again from those the person may see; a failure none of them explains names nothing. */
function reasonInView(report: SourceTestReport, checks: MappingChecks): string | null {
  if (report.stateReason === null || isFixedReason(report.stateReason)) return report.stateReason;
  if (report.mappingChecks.status === 'fail' && checks.status !== 'fail') return MAPPING_UNCONFIRMED_REASON;
  return mappingReason(checks) ?? MAPPING_UNCONFIRMED_REASON;
}

/** A report as a person may see it. The stored report is not changed: it is the operator's and keeps everything. */
export function reportInView(report: SourceTestReport, whole: SourceModel, view: SourceView): SourceTestReport {
  if (view.restriction === undefined) return report;
  const mappingChecks = mappingInView(report.mappingChecks, view.source);
  return {
    ...report,
    stateReason: reasonInView(report, mappingChecks),
    mappingChecks,
    degreeChecks: degreesInView(report.degreeChecks, whole, view.source),
    mappingSummary: mappingSummaryOf(view.source),
  };
}
