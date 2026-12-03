# Durable audit of a read

A source read through the gate is answered only after its audit event is stored (the audit fails closed). This record compares three ways of writing the event of a read, in one run so that the three share the same server at the same time:

- **queued**: the earlier behaviour, where the event went to a queue that a single writer drained after the answer;
- **alone**: the read waits for its own event, one statement and one commit for each event;
- **grouped**: the read waits for its event, and the events of concurrent reads are stored by one statement and one commit (the defaults `NEBURYX_AUDIT_BATCH_WAIT_MS` 2 and `NEBURYX_AUDIT_BATCH_ROWS` 64).

## Workload

- 32 reads at once through the real gate and API, 2,000 timed requests after 200 warm-up requests, per case.
- A scripted source that answers after 0 ms and after 5 ms. A read stores two events: the one of the check of the source's indexes (started at once, and stored while the data read runs) and `entity.load`. The read is released when both are stored. The two writes overlap and, when they arrive within the grouping window (2 ms), share one statement and one commit.
- A request budget of 8 reads at once per person, 32 per source (the product's own limits).
- The audit store pool is the default of 5 connections, on a PostgreSQL server reached over the network. Its commit round trip dominates the durable figures, and it varies from one run to the next.
- The run checks that every event of every case is stored.

## Result

| Source delay | Path | p50 | p95 | p99 | Requests per second |
|---|---|---|---|---|---|
| 0 ms | queued | 1.28 ms | 2.62 ms | 8.92 ms | 19,831 |
| 0 ms | durable, alone | 207.01 ms | 262.88 ms | 273.22 ms | 148 |
| 0 ms | durable, grouped | 18.46 ms | 22.45 ms | 24.64 ms | 1,720 |
| 5 ms | queued | 22.62 ms | 25.01 ms | 26.66 ms | 1,404 |
| 5 ms | durable, alone | 206.88 ms | 262.27 ms | 271.71 ms | 149 |
| 5 ms | durable, grouped | 24.21 ms | 63.98 ms | 77.86 ms | 1,112 |

Grouped, the median of a read is 17.2 ms longer than queued at 0 ms and 1.6 ms longer at 5 ms; the p95 is 8.6 and 2.6 times the queued p95; the throughput is 91% and 21% below queued. Grouping raised the throughput 11.6 times at 0 ms and 7.5 times at 5 ms.

These are the cost of storing the event before the answer, as measured on this server, and the price of that decision. With a source that takes no time at all the queued path does nothing but hand the event on, so the ratio is largest there. For comparison, an earlier run of the same workload in which a read waited for its two events one after the other (two commits) gave 880 and 684 requests per second grouped, p95 56.68 and 79.79 ms.

## What this does not cover

One run on one server, whose round trip dominates the figures and varies by run (the "alone" figure was 112 to 183 requests per second in earlier runs). Only the defaults of the two grouping settings: a longer wait groups more reads and adds the same wait to each. No count of Neo4j load. The queued path stores events after the answer, so its latency leaves the write out by design.

`pnpm exec vitest run -c vitest.integration.config.ts src/audit/durable-read-measure.integration.test.ts` (in `services/api`, with the PostgreSQL connection of the integration tests and `NEBURYX_MEASURE_RECORD_DIR` set) runs the three paths side by side and writes the figures again.
