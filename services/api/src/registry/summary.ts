import type { LastTest, SourceSummary, SourceTestReport } from '@neburyx/contracts';
import type { SourceRow } from '../db/sources-repository.js';
import type { SourceView } from '../gate/source-view.js';
import type { ReferenceKeys } from '../reference/keys.js';
import { makeToken } from '../reference/token.js';
import { isKeyed, type MappingModel, type SourceModel } from '../mapping/model.js';
import { failureOfSentence, NOT_CHECKED_SINCE_START, RULES_DIFFER_REASON } from '../source-test/reasons.js';
import { mappingSummaryOf } from './mapping-summary.js';
import { reportInView, settlesVerdictInView } from './report-view.js';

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

/**
 * The state of a row for a narrowed view. The row holds what the whole mapping gave, so it is worked out again from the view of the newest check that reached the
 * source, which is what the row is read from while the source answers.
 */
function stateInView(row: SourceRow, reached: SourceTestReport | undefined): Pick<SourceSummary, 'state' | 'stateReason'> {
  // a source that did not answer: nothing of a mapping is in what is said of it
  if (failureOfSentence(row.stateReason) !== undefined || row.stateReason === RULES_DIFFER_REASON) return { state: row.state, stateReason: row.stateReason };
  if (row.state !== 'unknown' && reached !== undefined) return { state: reached.state, stateReason: reached.stateReason };
  return { state: 'unknown', stateReason: row.state === 'unknown' && row.stateReason === null ? null : NOT_CHECKED_SINCE_START };
}

/** A source this process may not serve: what the person knows without its mapping and its checks, and why as far as that is theirs. */
function unservedSummaryOf(row: SourceRow, stateReason: string): SourceSummary {
  return { id: row.id, alias: row.alias, state: 'unavailable', stateReason, readOnly: true, synthetic: row.synthetic, lastTestAt: row.lastTestAt, lastTest: null, mappingSummary: null, demoCase: null };
}

interface UnservedSources {
  readonly sourceIds: ReadonlySet<string>;
  readonly reason: string;
}

/** `views` holds what the person may be told of each source; without one a source is summarized whole. `reached` holds, for a narrowed source, the newest report that reached it. */
export function summariesOf(rows: readonly SourceRow[], mapping: MappingModel, latest: ReadonlyMap<string, SourceTestReport> = new Map(), references?: ReferenceKeys, views: ReadonlyMap<string, SourceView> = new Map(), reached: ReadonlyMap<string, SourceTestReport> = new Map(), unserved?: UnservedSources): SourceSummary[] {
  return [...rows].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)).flatMap((row) => {
    const source = mapping.sources.find((candidate) => candidate.id === row.id);
    if (source === undefined) return [];
    if (unserved?.sourceIds.has(row.id) === true) return [unservedSummaryOf(row, unserved.reason)];
    const view = views.get(row.id);
    const seen = view?.source ?? source;
    // a report that does not settle what they would be told is left out, so the source is listed as not checked
    const viewOf = (report: SourceTestReport | undefined): SourceTestReport | undefined => (report === undefined || !settlesVerdictInView(report, view) ? undefined : reportInView(report, source, view));
    const viewed = viewOf(latest.get(row.id));
    return [
      {
        id: row.id,
        alias: row.alias,
        ...(view?.restriction === undefined ? { state: row.state, stateReason: row.stateReason } : stateInView(row, viewOf(reached.get(row.id)))),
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
