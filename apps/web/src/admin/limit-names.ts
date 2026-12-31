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
