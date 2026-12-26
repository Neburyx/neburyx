import type { LastTest, SourceSummary, SourceTestReport } from '@neburyx/contracts';
import type { SourceRow } from '../db/sources-repository.js';
import type { SourceView } from '../gate/source-view.js';
import type { ReferenceKeys } from '../reference/keys.js';
import { makeToken } from '../reference/token.js';
import { isKeyed, type MappingModel, type SourceModel } from '../mapping/model.js';
import { isFixedReason, MAPPING_UNCONFIRMED_REASON } from '../source-test/reasons.js';
import { mappingSummaryOf } from './mapping-summary.js';
import { reportInView } from './report-view.js';

/** A fixed list of fields of a report, so nothing else of it can reach the sources answer. */
function lastTestOf(report: SourceTestReport): LastTest {
  return {
    checkedAt: report.checkedAt,
    outcome: report.outcome,
    server: report.server === null ? null : { product: report.server.product, version: report.server.version },
    versionSupported: report.versionSupported,
    readOnlyCheck: report.readOnlyCheck,
    loginCanWrite: report.loginCanWrite,
    degreeStatus: report.degreeChecks.status,
    degreeWarnings: [...report.degreeChecks.warnings],
  };
}

/** The demo case a source names; its starting entity carries the token of a keyed type, never the value. */
function demoCaseOf(source: SourceModel, references: ReferenceKeys | undefined): SourceSummary['demoCase'] {
  const demo = source.demoCase;
  if (demo === undefined) return null;
  const type = source.entities.find((entity) => entity.type === demo.entityType);
  if (type === undefined || !isKeyed(type)) return demo;
  if (references === undefined) throw new Error('the keyed references need the reference keys');
  return { ...demo, stableId: makeToken(references, { sourceId: source.id, entityType: demo.entityType }, demo.stableId) };
}

/** The row's reason for a narrowed view: written again only from the report of the check the row was read from, and otherwise a sentence that names nothing: two runs can word one reason alike over different findings. */
function stateReasonInView(row: SourceRow, checkId: string | undefined, report: SourceTestReport | undefined, viewed: SourceTestReport | undefined): string | null {
  if (row.stateReason === null || isFixedReason(row.stateReason)) return row.stateReason;
  return report !== undefined && checkId !== undefined && checkId === row.lastTestId && report.state === row.state && report.stateReason === row.stateReason ? (viewed?.stateReason ?? null) : MAPPING_UNCONFIRMED_REASON;
}

/** A source this process may not serve: what the person knows without its mapping and its checks, and why as far as that is theirs. */
function unservedSummaryOf(row: SourceRow, stateReason: string): SourceSummary {
  return { id: row.id, alias: row.alias, state: 'unavailable', stateReason, readOnly: true, synthetic: row.synthetic, lastTestAt: row.lastTestAt, lastTest: null, mappingSummary: null, demoCase: null };
}

interface UnservedSources {
  readonly sourceIds: ReadonlySet<string>;
  readonly reason: string;
}

/** `views` holds what the person may be told of each source; without one a source is summarized whole. `checkIds` names the check each report of `latest` is of. */
export function summariesOf(rows: readonly SourceRow[], mapping: MappingModel, latest: ReadonlyMap<string, SourceTestReport> = new Map(), references?: ReferenceKeys, views: ReadonlyMap<string, SourceView> = new Map(), checkIds: ReadonlyMap<string, string> = new Map(), unserved?: UnservedSources): SourceSummary[] {
  return [...rows].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)).flatMap((row) => {
    const source = mapping.sources.find((candidate) => candidate.id === row.id);
    if (source === undefined) return [];
    if (unserved?.sourceIds.has(row.id) === true) return [unservedSummaryOf(row, unserved.reason)];
    const view = views.get(row.id);
    const seen = view?.source ?? source;
    const report = latest.get(row.id);
    const viewed = report === undefined || view === undefined ? report : reportInView(report, source, view);
    return [
      {
        id: row.id,
        alias: row.alias,
        state: row.state,
        stateReason: view?.restriction === undefined ? row.stateReason : stateReasonInView(row, checkIds.get(row.id), report, viewed),
        readOnly: true,
        synthetic: row.synthetic,
        lastTestAt: row.lastTestAt,
        lastTest: viewed === undefined ? null : lastTestOf(viewed),
        mappingSummary: mappingSummaryOf(seen),
        demoCase: demoCaseOf(seen, references),
        timeoutMs: source.budgets.timeoutMs,
        maxHops: source.budgets.maxHops,
      },
    ];
  });
}
