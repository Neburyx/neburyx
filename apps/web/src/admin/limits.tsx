import type { AdminSource } from '@neburyx/contracts';

type Effective = NonNullable<AdminSource['limits']>;

export function limitSummary({ maxPage, maxHops, timeoutMs }: Effective) {
  return `Page ${maxPage} · ${timeoutMs / 1000} s · ${maxHops} ${maxHops === 1 ? 'hop' : 'hops'}`;
}

export function EffectiveLimits({ limits }: { readonly limits: Effective | null }) {
  if (limits === null) return <>Unavailable</>;
  return (
    <ul className="admin-limit-values">
      <li>{limitSummary(limits)}</li>
      <li>Default page {limits.defaultPage} · Path results {limits.pathResultsCap}</li>
      <li>{limits.requestsPerMinute} requests per minute · Queue wait {limits.queueWaitMs / 1000} s</li>
      <li>Concurrent reads · {limits.userConcurrency} per person · {limits.sourceConcurrency} per source</li>
      <li>Circuit breaker · {limits.breakerFailures} failures in {limits.breakerWindowMs / 1000} s · {limits.breakerCooldownMs / 1000} s cooldown</li>
      <li>Heavy operation warning · {limits.heavyOpThreshold}</li>
      <li>Ranked read · {limits.rankedReadMaxNeighbors.toLocaleString('en-US')} neighbors</li>
      <li>Value size · {limits.maxValueBytes.toLocaleString('en-US')} bytes</li>
    </ul>
  );
}
