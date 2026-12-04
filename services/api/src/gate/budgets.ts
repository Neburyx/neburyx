import { SOURCE_REQUEST_DEADLINE_MS } from '@neburyx/contracts';
import { BUDGET_DEFAULTS, VALUE_BYTES_DEFAULT } from '../mapping/budgets.js';
import type { Budgets } from './types.js';

export const DEFAULT_BUDGETS: Budgets = {
  timeoutMs: 5000,
  maxPage: 50,
  requestTimeoutMs: SOURCE_REQUEST_DEADLINE_MS,
  countCap: 500,
  maxHops: BUDGET_DEFAULTS.maxHops,
  pathResultsCap: BUDGET_DEFAULTS.pathResultsCap,
  userConcurrency: 2,
  sourceConcurrency: 32,
  queueWaitMs: 2000,
  breaker: { failures: 5, windowMs: 60_000, cooldownMs: 30_000 },
  maxValueBytes: VALUE_BYTES_DEFAULT,
};
