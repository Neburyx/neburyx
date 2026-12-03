# Durable audit of a read

A source read through the gate is answered only after its audit event is stored (the audit fails closed). This record compares three ways of writing the event of a read, in one run so that the three share the same server at the same time:

- **queued**: the earlier behaviour, where the event went to a queue that a single writer drained after the answer;
- **alone**: the read waits for its own event, one statement and one commit for each event;
- **grouped**: the read waits for its event, and the events of concurrent reads are stored by one statement and one commit (the defaults `NEBURYX_AUDIT_BATCH_WAIT_MS` 2 and `NEBURYX_AUDIT_BATCH_ROWS` 64).

## Workload

- 32 reads at once through the real gate and API, 2,000 timed requests after 200 warm-up requests, per case.
- A scripted source that answers after 0 ms and after 5 ms. A read stores its events one after the other: the one of the check of the source's indexes, then `entity.load`.
- A request budget of 8 reads at once per person, 32 per source (the product's own limits).
- The audit store pool is the default of 5 connections, on a PostgreSQL server reached over the network. Its commit round trip dominates the durable figures, and it varies from one run to the next.
- The run checks that every event of every case is stored.

## Result

| Source delay | Path | p50 | p95 | p99 | Requests per second |
|---|---|---|---|---|---|
| 0 ms | queued | 1.19 ms | 2.62 ms | 11.43 ms | 19,737 |
| 0 ms | durable, alone | 293.21 ms | 314.99 ms | 359.84 ms | 112 |
| 0 ms | durable, grouped | 33.47 ms | 56.68 ms | 67.45 ms | 880 |
| 5 ms | queued | 22.49 ms | 24.56 ms | 26.38 ms | 1,405 |
| 5 ms | durable, alone | 294.52 ms | 403.63 ms | 509.64 ms | 110 |
| 5 ms | durable, grouped | 38.72 ms | 79.79 ms | 84.65 ms | 684 |

Grouping raised the throughput 7.9 times at 0 ms and 6.2 times at 5 ms, and cut the p95 5.6 and 5.1 times.

## Criteria, set before the run

A durable write is considered enough when the durable p95 is within twice the queued p95 and the throughput is less than 20% lower.

**Both workloads miss both thresholds**, grouped as well as alone. Grouped, the p95 ratio against queued is 21.6 at 0 ms and 3.25 at 5 ms, and the throughput loss is 96% and 51%. The median of a read grows by 32.3 ms at 0 ms and by 16.2 ms at 5 ms. A read stores its events one after the other, so it pays at least two commit round trips to this server whatever the grouping; a server nearer than this one, or a source that takes longer than a scripted one, shrinks the difference, and the figures are the worst case for the ratio. An earlier run of the same workload on the same server gave 926 and 789 requests per second grouped and 183 and 175 alone, so the figures vary by run.

## What this does not cover

One run on one server. Only the defaults of the two grouping settings: a longer wait groups more reads and adds the same wait to each. No count of Neo4j load. The queued path stores events after the answer, so its latency leaves the write out by design.

`pnpm exec vitest run -c vitest.integration.config.ts src/audit/durable-read-measure.integration.test.ts` (in `services/api`, with the PostgreSQL connection of the integration tests and `NEBURYX_MEASURE_RECORD_DIR` set) runs the three paths side by side and writes the figures again.
