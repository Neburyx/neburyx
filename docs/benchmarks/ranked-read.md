# Ranking the neighbors of a supernode

What it costs to rank the neighbors of one node by a property of the neighbor, and the neighbor count above which Neburyx refuses the ranking before it reads. The figures of the generated graph are in [supernode.md](supernode.md#filtered-ranked-and-counted-reads); this page adds the figures of an existing graph and derives the threshold.

## What was measured

- **Generated graph.** One anchor of 10,000, 100,000 and 200,000 neighbors in a database of its own, through the gate: the first page of 25, 30 timed reads after 5 untimed (warm). Ranking by a neighbor property takes about 0.1 s at 10,000, 0.55 s at 100,000 and 1.1 s at 200,000 (median), and grows with the neighbor count, because a page matches every relationship of the type on the node before it sorts and cuts. No read timed out.
- **An existing synthetic graph** on a Neo4j 5.26 Enterprise server (its hardware is not recorded; the benchmark was timed from a client machine of 18 cores and 36 GB), read through the gate with a read-only login (`pnpm bench:existing`; it builds, writes and drops nothing and sends no statement that could). Anchors of 11,000, 20,497, 103,018 and 168,672 neighbors of one type, 5 timed reads after 2 untimed (warm), and the two largest again with no untimed read (cold, the first read of each case):

| Neighbors | Read | p50 (ms) | p95 (ms) |
|---|---|---|---|
| 11,000 | rank by a neighbor property | 97 | 104 |
| 20,497 | rank by a neighbor property | 157 | 239 |
| 103,018 | rank by a neighbor property | 841 | 932 |
| 168,672 | rank by a neighbor property, warm | 1,087 | 1,661 |
| 169,756 (both directions) | rank by a neighbor property, cold | 1,297 | 2,512 |
| 103,018 (both directions) | rank by a neighbor property, cold | 719 | 815 |

Ranking by a property of the relationship costs the same within about 10 %, at the generated sizes and on the existing graph, so the rule below applies to both ranks.

A hand test on the same graph, with other work running on the server, ended in the source's 5 s transaction timeout; which read it ran was not recorded here. The figures above are of an otherwise quiet server: a ranking of about 170,000 neighbors finishes in 1 to 2.5 s there and can pass the timeout when the server is busy. That is why the threshold is set from the slowest figure and not the median. The refusal covers a ranked expand of the expand route only: a read that sends no rank (the assistant's `expand` tool sends none) is not refused by it.

The largest node of this graph has 184,533 relationships in all. They are 168,672 of one type out, 1,084 of one type in, and the rest of other types; a ranking reads one neighbor type and direction at a time, so it was measured at 168,672 and at 169,756 (both directions) and not as one ranking over all 184,533.

## The threshold

A ranking (by a property of the neighbor or of the relationship) is refused before it is read when the number of relationships it must match is above `ranked_read_max_neighbors` (budgets of the mapping). The default is the largest measured neighbor count whose p95 stays under half of the read budget (`timeout_ms`, 5,000 ms by default; half is 2,500 ms) on the slowest graph measured.

| Neighbors | Slowest p95 measured | Under 2,500 ms |
|---|---|---|
| 100,000 (generated 0.82 s; existing 103,018: 0.93 s) | 0.93 s | yes |
| 169,756 (existing, cold) | 2.51 s | no |
| 200,000 (generated) | 1.3 s | yes, but the existing graph fails at 169,756 |

So the default is **100,000**, a size of this benchmark. A source with a slower server sets a lower number; a source that measures higher may set a higher one (`ranked_read_max_neighbors` has no ceiling).

## Index

The statement Neburyx runs starts at the anchor and expands from it, so an index on the ranked property is not what it reads by (its plan does not use one: the figures are the same with and without it). A statement ordered by the index is fast only when the anchor owns the best values: on the generated graph it took 25 ms at 200,000, 206 ms at 100,000 and 507 ms at 10,000, because it walks the index of the neighbor type across the whole graph and keeps the nodes the anchor is joined to. It does not make the cost of a ranking bounded, so no index requirement is added. The test-source hint is an index on the ranked property of the neighbor type, for a founder or an administrator to create on a test source; Neburyx never creates an index.
