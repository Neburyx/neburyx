# Durable audit of a read

A source read through the gate is answered only after its audit event is stored (the audit fails closed). This record compares that with the earlier behaviour, where the event went to a queue that a single writer drained after the answer.

## Workload

- 32 reads at once through the real gate and API, 2,000 timed requests after 200 warm-up requests, per case.
- A scripted source that answers after 0 ms and after 5 ms. A read stores one `entity.load` event.
- A request budget of 8 reads at once per person, 32 per source (the product's own limits).
- The audit store pool is the default of 5 connections, on a PostgreSQL server reached over the network. Its commit round trip, not the product, sets the durable figure.
- The queued case is the earlier path (the same writer behind a queue); the run checks that every event of both cases is stored.

## Result

| Source delay | Path | p50 | p95 | p99 | Requests per second |
|---|---|---|---|---|---|
| 0 ms | queued | 1.61 ms | 3.57 ms | 7.36 ms | 15,890 |
| 0 ms | durable | 176.54 ms | 213.04 ms | 232.80 ms | 183 |
| 5 ms | queued | 22.72 ms | 24.29 ms | 24.91 ms | 1,411 |
| 5 ms | durable | 183.99 ms | 217.68 ms | 236.50 ms | 175 |

## Criteria, set before the run

Group commit of the audit writes is considered when the durable p95 is above twice the queued p95, or the throughput is more than 20% lower.

Both cases meet it: the p95 ratio is 59.7 at 0 ms and 9.0 at 5 ms, and the throughput loss is 99% and 88%. The durable figure is about the pool of 5 divided by one commit round trip (about 27 ms here), so a server nearer than this one gives a higher figure, and a larger pool also does. Whether to group the writes is a decision for the maintainers; nothing is grouped today, because a group's acknowledgement must still be stored before the answer.

## What this does not cover

One run on one server. Only reads of one event each. No count of Neo4j load. The queued path stores events after the answer, so its latency leaves the write out by design.

`pnpm exec vitest run -c vitest.integration.config.ts src/audit/durable-read-measure.integration.test.ts` (in `services/api`, with the PostgreSQL connection of the integration tests and `NEBURYX_MEASURE_RECORD_DIR` set) writes the figures again.
