import { adminLimitKeys, type AdminLimitKey } from '@neburyx/contracts';
import { z } from 'zod';
import { FULL_MASK } from '../gate/redact/mask.js';
import type { BudgetsModel } from './model.js';

/** The default of `ranked_read_max_neighbors`. It is not in the resolved budgets when the mapping does not set it, so a mapping that never names it keeps the configuration hash it had. */
export const RANKED_READ_MAX_NEIGHBORS = 100_000;

/** The next power of two at or above 16 times the measured p99.9 size of a mapped value; the rule is in docs/mapping-guide.md. */
export const VALUE_BYTES_DEFAULT = 1024;
/** 16 times the default, a judgment: the most a mapping may raise the bound to, see docs/mapping-guide.md. */
export const VALUE_BYTES_CEILING = 16_384;

/** The smallest `max_value_bytes`: the full mask always fits, so a masked value is never cut. */
export const VALUE_BYTES_MINIMUM = Buffer.byteLength(FULL_MASK, 'utf8');

export const BUDGET_DEFAULTS: BudgetsModel = {
  timeoutMs: 5000,
  maxPage: 50,
  defaultPage: 25,
  maxHops: 4,
  pathResultsCap: 25,
  userConcurrency: 2,
  sourceConcurrency: 32,
  queueWaitMs: 2000,
  breakerFailures: 5,
  breakerWindowMs: 60_000,
  breakerCooldownMs: 30_000,
  heavyOpThreshold: 500,
  requestsPerMinute: 120,
  maxValueBytes: VALUE_BYTES_DEFAULT,
};

const MIN_DEFAULT_PAGE = 10;

const CEILINGS = {
  timeoutMs: 10_000,
  maxPage: 50,
  maxHops: 4,
  pathResultsCap: 25,
  userConcurrency: 8,
  sourceConcurrency: 256,
  queueWaitMs: 5000,
  breakerFailures: 100,
  breakerTimeMs: 600_000,
  valueBytes: VALUE_BYTES_CEILING,
} as const;

/** The most each limit an Administrator sees may be; the heavy-operation threshold has no product ceiling. */
export const PRODUCT_CEILINGS: Readonly<Record<AdminLimitKey, number | null>> = {
  maxPage: CEILINGS.maxPage,
  maxHops: CEILINGS.maxHops,
  timeoutMs: CEILINGS.timeoutMs,
  pathResultsCap: CEILINGS.pathResultsCap,
  userConcurrency: CEILINGS.userConcurrency,
  sourceConcurrency: CEILINGS.sourceConcurrency,
  queueWaitMs: CEILINGS.queueWaitMs,
  heavyOpThreshold: null,
};

const RAW_LIMIT_KEYS: Readonly<Record<AdminLimitKey, keyof RawBudgets>> = {
  maxPage: 'max_page',
  maxHops: 'max_hops',
  timeoutMs: 'timeout_ms',
  pathResultsCap: 'path_results_cap',
  userConcurrency: 'user_concurrency',
  sourceConcurrency: 'source_concurrency',
  queueWaitMs: 'queue_wait_ms',
  heavyOpThreshold: 'heavy_op_threshold',
};

/** The limits the mapping file sets itself, which alone are ceilings of the source. */
export function declaredLimitsOf(raw: RawBudgets | undefined): readonly AdminLimitKey[] {
  return adminLimitKeys.filter((key) => raw?.[RAW_LIMIT_KEYS[key]] !== undefined);
}

/** The most hops the budget `max_hops` may name. */
export const MAX_HOPS_CEILING = CEILINGS.maxHops;

/** The most paths the budget `path_results_cap` may name. */
export const PATH_RESULTS_CEILING = CEILINGS.pathResultsCap;

function bounded(minimum: number, maximum: number): z.ZodNumber {
  return z.number().int().min(minimum).max(maximum);
}

export const budgetsSchema = z.strictObject({
  timeout_ms: bounded(1, CEILINGS.timeoutMs).optional(),
  max_page: bounded(1, CEILINGS.maxPage).optional(),
  default_page: bounded(MIN_DEFAULT_PAGE, CEILINGS.maxPage).optional(),
  max_hops: bounded(1, CEILINGS.maxHops).optional(),
  path_results_cap: bounded(1, CEILINGS.pathResultsCap).optional(),
  user_concurrency: bounded(1, CEILINGS.userConcurrency).optional(),
  source_concurrency: bounded(1, CEILINGS.sourceConcurrency).optional(),
  queue_wait_ms: bounded(1, CEILINGS.queueWaitMs).optional(),
  breaker_failures: bounded(1, CEILINGS.breakerFailures).optional(),
  breaker_window_ms: bounded(1000, CEILINGS.breakerTimeMs).optional(),
  breaker_cooldown_ms: bounded(1000, CEILINGS.breakerTimeMs).optional(),
  heavy_op_threshold: z.number().int().min(1).optional(),
  ranked_read_max_neighbors: z.number().int().min(1).optional(),
  requests_per_minute: z.number().int().min(1).optional(),
  max_value_bytes: bounded(VALUE_BYTES_MINIMUM, CEILINGS.valueBytes).optional(),
});

export type RawBudgets = z.infer<typeof budgetsSchema>;

export function resolveBudgets(raw: RawBudgets | undefined): BudgetsModel {
  return {
    timeoutMs: raw?.timeout_ms ?? BUDGET_DEFAULTS.timeoutMs,
    maxPage: raw?.max_page ?? BUDGET_DEFAULTS.maxPage,
    defaultPage: raw?.default_page ?? BUDGET_DEFAULTS.defaultPage,
    maxHops: raw?.max_hops ?? BUDGET_DEFAULTS.maxHops,
    pathResultsCap: raw?.path_results_cap ?? BUDGET_DEFAULTS.pathResultsCap,
    userConcurrency: raw?.user_concurrency ?? BUDGET_DEFAULTS.userConcurrency,
    sourceConcurrency: raw?.source_concurrency ?? BUDGET_DEFAULTS.sourceConcurrency,
    queueWaitMs: raw?.queue_wait_ms ?? BUDGET_DEFAULTS.queueWaitMs,
    breakerFailures: raw?.breaker_failures ?? BUDGET_DEFAULTS.breakerFailures,
    breakerWindowMs: raw?.breaker_window_ms ?? BUDGET_DEFAULTS.breakerWindowMs,
    breakerCooldownMs: raw?.breaker_cooldown_ms ?? BUDGET_DEFAULTS.breakerCooldownMs,
    heavyOpThreshold: raw?.heavy_op_threshold ?? BUDGET_DEFAULTS.heavyOpThreshold,
    requestsPerMinute: raw?.requests_per_minute ?? BUDGET_DEFAULTS.requestsPerMinute,
    ...(raw?.ranked_read_max_neighbors === undefined ? {} : { rankedReadMaxNeighbors: raw.ranked_read_max_neighbors }),
    ...(raw?.max_value_bytes === undefined ? {} : { maxValueBytes: raw.max_value_bytes }),
  };
}
