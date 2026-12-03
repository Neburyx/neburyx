# Durable audit of a read

A source read through the gate is answered only after its audit event is stored (the audit fails closed). This record compares that with the earlier behaviour, where the event went to a queue that a single writer drained after the answer.

## Workload

- 32 reads at once through the real gate and API, 2,000 timed requests after 200 warm-up requests, per case.
- A scripted source that answers after 0 ms and after 5 ms. A read stores its events one after the other: the one of the check of the source's indexes, then `entity.load`.
- A request budget of 8 reads at once per person, 32 per source (the product's own limits).
- The audit store pool is the default of 5 connections, on a PostgreSQL server reached over the network. Its commit round trip, not the product, sets the durable figure.
- The queued case is the earlier path (the same writer behind a queue); the run checks that every event of every case is stored.

## Result

Each event written alone (one statement and one commit per event) against events grouped (`NEBURYX_AUDIT_BATCH_WAIT_MS` 2, `NEBURYX_AUDIT_BATCH_ROWS` 64, the defaults), with the queued path of before for reference. The same workload and settings for both.

| Source delay | Path | p50 | p95 | p99 | Requests per second |
|---|---|---|---|---|---|
| 0 ms | queued (before) | 1.61 ms | 3.57 ms | 7.36 ms | 15,890 |
| 0 ms | durable, each event alone | 176.54 ms | 213.04 ms | 232.80 ms | 183 |
| 0 ms | durable, grouped | 33.63 ms | 41.14 ms | 48.19 ms | 926 |
| 5 ms | queued (before) | 22.72 ms | 24.29 ms | 24.91 ms | 1,411 |
| 5 ms | durable, each event alone | 183.99 ms | 217.68 ms | 236.50 ms | 175 |
| 5 ms | durable, grouped | 39.41 ms | 50.87 ms | 62.66 ms | 789 |

Grouping raised the throughput five times at 0 ms and 4.5 times at 5 ms and cut p95 from 213 to 41 ms and from 218 to 51 ms. (The queued figures were taken in a separate run of the same workload; in the second run the queued path measured 18,713 and 1,486 requests per second, p95 2.66 and 23.69 ms.)

## Criteria, set before the run

A grouped write is considered enough when the durable p95 is within twice the queued p95 and the throughput is less than 20% lower.

Grouped, the p95 ratio is 15.5 at 0 ms and 2.15 at 5 ms, and the throughput loss is 95% and 47%. So the criteria are not met at 0 ms, where the source costs nothing and the queued path does no work at all but hand the event on, and they are close at 5 ms. With a source that answers in 5 ms the durable read costs about 27 ms more at the median. What is left is the commit round trip of this server: a read stores its events one after the other (the check of the source's indexes, then the read), and each commit waits for the acknowledgement, so a read costs at least that many round trips whatever the grouping. A server nearer than this one, and a source that takes longer than a scripted one, shrink the difference; the figures above are the worst case for the ratio.

## What this does not cover

One run on one server (the round trip to it dominates the figures). Only the defaults of the two grouping settings: a longer wait groups more reads and adds the same wait to each. No count of Neo4j load. The queued path stores events after the answer, so its latency leaves the write out by design.

`pnpm exec vitest run -c vitest.integration.config.ts src/audit/durable-read-measure.integration.test.ts` (in `services/api`, with the PostgreSQL connection of the integration tests and `NEBURYX_MEASURE_RECORD_DIR` set) writes the figures again. The first rows of "each event alone" were measured before the grouping was built, with the same test.
