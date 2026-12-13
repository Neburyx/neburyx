# tools/concurrency-suite

Tests that the read slots, the request rate and the circuit breaker hold under many simultaneous requests. The limits and their numbers are in [docs/concurrency.md](../../docs/concurrency.md).

The rig starts the real API on a Unix socket of its own (the real gate, read slots, request limiter and circuit breaker, composed as the Community install composes them) over a scripted source that holds, answers or times out each data read on the test's command. The gate, the slots' timers, the breaker and the limiter share one clock that the test moves, so a wait, a lease's expiry, the rate window and a cool-down pass only when the test says. A case starts its own rig; nothing carries over between cases. A Unix socket rather than a port, because a port a run has just used can be given out again while its old connections are still closing, and a connect to it then stalls. The load driver answers reads and moves the clock only once every unanswered request is at the read slots, so what it measures does not depend on how fast the machine delivered a request.

| Command | Runs |
|---|---|
| `pnpm test` (from the root, or in this folder) | The scripted cases. No server is needed. They run in CI. |
| `pnpm test:neo4j` (from the root) | Also ten simultaneous reads of one person against the real adapter on a database of this run's own. Needs a Neo4j Enterprise server you own, as the other Neo4j tests do (see [`packages/test-neo4j`](../../packages/test-neo4j/README.md)); not in CI. |

`ai-load.test.ts` also runs the manual expand beside a mix of Ask questions, summary clicks and real assistant turns (the route `assistant` of the rig, the real extension over a stand-in model that sends each turn to a first read and a second one), at the recorded share and workload (every one of those turns must be answered 200 with its checked answer after both reads, none 500, in the timing cases and in `assistant-turns.test.ts`, so the load measures the real path; the model stand-in of the turns, `assistant-model.ts`, answers each request from its own body so turns that run together do not meet): it stays within the recorded margin, and the same run with the share off goes over it.

The stored edge read, the derived edge read, the derived neighbors read and the source link share the slots, the request rate and the breaker of the entity read (`edge.test.ts`, `derived.test.ts`, `link.test.ts`). `routes.test.ts` compares the rig's routes with the routes the API registers, less a named list with a reason for each, so a new route cannot be left out.

The index-list read that comes before each data read is answered at once and not counted: the cases count, hold and assert on the data read.

The Neo4j case borrows the real-adapter rig of [`tools/cancellation-suite`](../cancellation-suite/README.md) by relative import.

Synthetic data only. Nothing here prints an address or a login.
