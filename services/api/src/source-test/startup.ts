import { AppError, RulesRefusal } from '../errors.js';
import type { Clock, SystemRunner } from '../gate/types.js';
import type { MappingModel } from '../mapping/model.js';
import type { MappingFinding } from '@neburyx/contracts';
import { identityHashOf } from '../registry/identity-hash.js';
import type { SourceHashes } from '../source-state/decide.js';
import { checkSource, type CheckStore } from './check.js';
import { FIX_THE_SOURCE, NOT_CHECKED_SINCE_START } from './reasons.js';

/**
 * What the startup check found for one source: the outcome of the report, or `error` when the run did not settle; whether the server answered the capabilities read
 * (also when a later read did not settle); and the findings of the mapping checks.
 */
export interface StartupResult {
  readonly sourceId: string;
  readonly outcome: 'pass' | 'warn' | 'fail' | 'error';
  readonly answered: boolean;
  readonly findings: readonly MappingFinding[];
  /** Set when the check ended because the event of one of its reads could not be stored: the start stops on it, and a check made later in the background just ends without a verdict and is made again. */
  readonly auditUnavailable?: true;
}

interface StartupLogger {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

interface StartupStore extends CheckStore {
  markSourceUnchecked(sourceId: string, reason: string, source: SourceHashes): Promise<void>;
}

export interface StartupCheckerDeps {
  readonly system: SystemRunner;
  readonly mapping: MappingModel;
  readonly store: StartupStore;
  readonly logger: StartupLogger;
  readonly clock?: Clock;
}

export interface StartupChecker {
  run(): Promise<readonly StartupResult[]>;
}

/** The most findings the message that stops the start lists; the rest are counted. */
const LISTED_FINDINGS = 20;

/**
 * Why `start` should stop after the checks: a source whose mapping does not fit it, with one line per failing finding that names the source, the entity type or relationship type,
 * the property and the check. A source that did not answer, a warning and something that could not be verified do not stop it.
 */
export function startupProblem(results: readonly StartupResult[]): string | undefined {
  const lines = results.flatMap((result) => result.findings.filter((finding) => finding.severity === 'fail').map((finding) => `source ${result.sourceId}: ${finding.message}`));
  if (lines.length === 0) return undefined;
  const listed = lines.slice(0, LISTED_FINDINGS);
  const more = lines.length > LISTED_FINDINGS ? [`and ${lines.length - LISTED_FINDINGS} more`] : [];
  return [...listed, ...more, FIX_THE_SOURCE].join('\n');
}

/** Tests every mapped source at once through the system runner and stores each result; each run makes several reads one after another, each bounded by the gate's request deadline. */
export function createStartupChecker(deps: StartupCheckerDeps): StartupChecker {
  const clock = deps.clock ?? Date.now;
  async function checkOne(sourceId: string): Promise<StartupResult> {
    const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
    if (source === undefined) return { sourceId, outcome: 'error', answered: false, findings: [] };
    let outcome: StartupResult['outcome'];
    let answered = false;
    let findings: readonly MappingFinding[] = [];
    let auditUnavailable = false;
    try {
      const report = await checkSource({ store: deps.store, mapping: deps.mapping, clock, logger: deps.logger, onAnswered: () => void (answered = true) }, source, (request) => deps.system.run(request), `tr-startup-${sourceId}`, null);
      outcome = report.outcome;
      answered = report.server !== null;
      findings = report.mappingChecks.findings;
    } catch (error) {
      // a failure of the gate says nothing about the source; a failure of the database is not caught here and stops the start
      if (!(error instanceof AppError) || error instanceof RulesRefusal) throw error;
      outcome = 'error';
      auditUnavailable = error.code === 'AUDIT_UNAVAILABLE';
      // nothing was stored: mark the source as not checked unless a check of any copy qualifies, so a state another copy decided stays
      await deps.store.markSourceUnchecked(sourceId, NOT_CHECKED_SINCE_START, { identityHash: identityHashOf(source), configHash: source.configHash });
    }
    const log = outcome === 'pass' ? deps.logger.info : deps.logger.warn;
    log.call(deps.logger, { event: 'source.startup_check', sourceId, outcome }, 'source startup check');
    if (findings.some((finding) => finding.check === 'schema-refused')) {
      deps.logger.warn({ event: 'source.mapping_not_verified', sourceId }, 'source mapping checks were not verified');
    }
    return { sourceId, outcome, answered, findings, ...(auditUnavailable ? { auditUnavailable: true as const } : {}) };
  }
  // a process whose rules for a source are not the recorded ones writes and says nothing of it; the start compares again before it listens
  const checkUnlessRefused = (sourceId: string): Promise<StartupResult> =>
    checkOne(sourceId).catch((error: unknown) => {
      if (!(error instanceof RulesRefusal)) throw error;
      return { sourceId, outcome: 'error', answered: false, findings: [] };
    });
  return { run: () => Promise.all(deps.mapping.sources.map((source) => checkUnlessRefused(source.id))) };
}
