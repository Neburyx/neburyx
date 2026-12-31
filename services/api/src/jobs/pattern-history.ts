import type { ReadRetention } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Task } from './tasks.js';

const TASK = 'purge-pattern-history';
/** Every day at 03:53, after the purges of what was deleted. */
const SCHEDULE = '53 3 * * *';
/** The code the log line and the error carry: the driver's own text is never logged. */
const FAILURE_CODE = 'PATTERN_HISTORY_PURGE_FAILED';

class PatternHistoryError extends Error {
  constructor() {
    super(FAILURE_CODE);
  }
}

/** What the task needs of the store. */
export interface PatternHistoryStore {
  purgeExpiredPatternHistory(retentionDays: number, eventId: string, traceId: string): Promise<number>;
}

export interface PatternHistoryDeps {
  readonly store: PatternHistoryStore;
  readonly logger: FastifyBaseLogger;
  /** The retention of the audit trail, read at each run: the history goes at the same age. */
  readonly retention: ReadRetention;
  /** A version 7 id for the event the database writes. */
  readonly newId: () => string;
}

/** Removes the pattern history that has passed the retention, in every install. Safe to run twice and at the same moment: a row is removed once, and a run that removes nothing records nothing. */
async function purgePatternHistory(deps: PatternHistoryDeps): Promise<void> {
  let count: number;
  let retention;
  try {
    retention = await deps.retention();
    count = await deps.store.purgeExpiredPatternHistory(retention.days, deps.newId(), 'purge');
  } catch {
    deps.logger.error({ event: 'pattern.history_purge_failed', code: FAILURE_CODE }, 'the expired pattern history could not be removed');
    throw new PatternHistoryError();
  }
  deps.logger.info({ event: 'pattern.history_purged', count, retentionDays: retention.days, retentionOrigin: retention.origin }, 'expired pattern history removed');
}

export function patternHistoryTask(deps: PatternHistoryDeps): Task {
  return { name: TASK, schedule: SCHEDULE, queue: TASK, jobKey: TASK, run: async () => purgePatternHistory(deps) };
}
