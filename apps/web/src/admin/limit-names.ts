import type { AdminLimitKey } from '@neburyx/contracts';

/** The words for a query limit, on its page and in the audit log. */
export const LIMIT_NAMES: Readonly<Record<AdminLimitKey, string>> = {
  maxPage: 'Neighbors per expansion page',
  maxHops: 'Max hops for paths',
  timeoutMs: 'Request timeout',
  pathResultsCap: 'Path results cap',
  userConcurrency: 'Concurrent reads per user',
  sourceConcurrency: 'Concurrent reads per source',
  queueWaitMs: 'Wait for a read slot',
  heavyOpThreshold: 'Heavy-operation warning threshold',
};

const count = (value: number) => value.toLocaleString('en-US');
const seconds = (value: number) => `${value / 1000} s`;

/** The short words for a limit and how its value is written, in the Change history and wherever a change is said in a line. */
export const LIMIT_FORMS: Readonly<Record<AdminLimitKey, { readonly short: string; readonly format: (value: number) => string }>> = {
  maxPage: { short: 'Neighbors per page', format: count },
  maxHops: { short: 'Max hops', format: count },
  timeoutMs: { short: 'Timeout', format: seconds },
  pathResultsCap: { short: 'Path results cap', format: count },
  userConcurrency: { short: 'Concurrent reads per user', format: count },
  sourceConcurrency: { short: 'Concurrent reads per source', format: count },
  queueWaitMs: { short: 'Slot wait', format: seconds },
  heavyOpThreshold: { short: 'Warning threshold', format: count },
};
