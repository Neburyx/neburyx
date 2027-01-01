# Authorization suite

Names the test of each promise about who may read what, and shows that those tests would notice if a check were gone.

```bash
pnpm test:authorization
```

It runs every test the register below names as proved, each with the config its CI job runs it with, and the checks of
this package. It needs Docker. It reads what each run reports, and fails when a named test is not there under its whole
title, was skipped or did not pass, whatever the exit of the run.

One title can stand for many tests: a row of a table each, or suites that hold a test of the same name. `cases.json`
lists the full name of each, as the last full run gave them, and the run fails when it gives other names. After adding,
renaming or removing such a test on purpose, build what `pnpm test:authorization` builds, write the list again and read
what changed in it:

```bash
pnpm --filter @neburyx/authorization-suite proofs --write
```

The register has a cell for each read path and concern: proved (a file and a test title), run once per epic (with the
recorded run), pending (what is missing) or not applicable (why). `src/paths.ts` lists the paths, their routes and the
concerns. The tests of this package fail when:

- a cell has no row, or a row names no cell;
- a named test is gone, renamed or skipped, or its file holds a group that can be left out or a mark to run alone;
- a result the application keeps of a source has no cell for it: each row of `tools/workspace-checks`' register of
  stored results names a test of refusal after a change of access and one for a type hidden from the reader, and both are
  to be proved rows here, the second under `hidden types`;
- a filled cell has no mutant that proves it: a test listed under several concerns of a path proves, for a mutant,
  only the concerns its case names;
- a named file is run by no CI job or by more than one (the job that runs the mutants runs the named cases again and is
  not counted);
- a route of the application is on no read path and is not listed as releasing nothing, or is listed so and releases
  source data by its audit rule.

The routes come from the API's list of what each route records (`services/api/src/audit/route-rules.ts`). The test
beside it holds that list to the routes the application registers, and `pnpm test:authorization` runs it too; the
suite also fails on an operation of the contract that the list leaves out.

Sharing an investigation with another person is not built, so what a share shows has no case yet. A test fails when a
route or a table of shares appears.

The operations of the console, which only an Administrator may use, are listed in `services/api/src/testing/console-inventory.ts`. The tests of this
package fail when a route under `/v1/admin`, or one whose record is an oversight or an audit export, is not in that list, or
when an operation that stores something names no test of an Administrator demoted while it waited. Each operation is
refused to everyone else by `services/api/src/identity/console-refusals.integration.test.ts`, which the identity tests run.

No concern is named for the record of a read, so a case that shows a read is recorded before it is answered is listed
under the concern whose answer it records: oversight's are under `source grant`.

## The cases on a real Neo4j Enterprise server

```bash
pnpm test:authorization:neo4j
```

It runs the cases that no container of CI can: the statements of a person a type is hidden from, every case of the gate's
register of reads and the counts among them; the derived routes and a saved derived link; and what an aggregate edge
says of its members. It needs a Neo4j Enterprise server you own, found as `pnpm test:neo4j` finds it (see
`packages/test-neo4j/README.md`). Each file makes and drops a database of its own, and reads with a login that can only
read it. No CI job runs it.

A run that passes is recorded below under "Run once per epic", one row for each cell it settles: the date, the commit and
the image tag of the server, as `2026-01-31, commit abc1234, image neo4j:5.26.0-enterprise`.

## The mutants

```bash
pnpm test:authorization:mutants
```

A **mutant** takes one check out of the product and names the test cases that must then fail. The command runs the
named cases unchanged, then applies one mutant at a time and runs them again. The change is made in memory, as the test
runner loads the file, so no file is written and an interrupted run leaves nothing to undo. Needs Docker where a named
case needs a database.

Name a path or a mutant to run only that:

```bash
pnpm test:authorization:mutants search
```

A run can be split: `--shard=2/3` runs the second of three shares, in which the mutants are dealt in turn, so the shares
together run each mutant once. CI runs six shards side by side.

```bash
pnpm test:authorization:mutants --shard=2/3
```

Within one run, mutants are applied several at a time where the machine has the cores for it: one for every four cores,
at most four. `--jobs=1` runs them one after another. The last line says how long the run took and how many ran at once.

The command exits 0 only when every mutant that ran is caught.

| Answer | Meaning |
|---|---|
| `CAUGHT` | every named case failed, with the failure the mutant records |
| `SURVIVED` | a named case still passes: no test holds the check |
| `ERROR` | the run says nothing about the check: the text to replace is not in the file exactly once, the changed file does not load, no case loads it, a case did not run or failed in another way, also beside the recorded one, something failed outside the tests, or the run took too long |

### Adding a mutant

Add it to `src/mutants.ts`: the source files and the exact texts to replace, and for each case its read path, file,
suite, title and the text of the assertion that fails when the check is gone. Each case is also a proved row of its
path. Choose a change that shows what the check protects. A
check that a second one repeats may only turn an answer into a refusal, which says less: test it on one layer alone,
with the gate called directly or the service over a stand-in gate. Where no test can reach one layer without the
other, one mutant takes both out and says why.

The check of the rows a source returns has a case for each half on a search and an entity read. Over a source that
answers hidden records whatever a statement asks, it also has a case for each part of the application that then gives
out something of the record: for a node the reads of the graph, an export, an evidence pack, a question, a case summary
and an agent run; for a relationship a search, the run of a pattern, the resume of a confirmation and a question that
continues one. Each of those cases holds one part's own requests, so a record one part gives out earns another nothing.
The other parts give out nothing of a hidden relationship with the check gone, since normalization drops it there too.

Every cell the register fills needs a mutant: `pnpm test` in this package fails and names a cell none of whose tests a
mutant makes fail.

`pnpm test` in this package checks, without running a mutant, that each one still matches its source, names test files
that are there and names cases a full run recorded. A run of the mutants first has Vitest list what each named file
registers, and fails a mutant whose case is not there: one that is gone, renamed, skipped or left out by `only`. A test
that skips itself as it runs is listed, and is found by the run.

### What a run does differently

- Every workspace package that is normally loaded as built output is loaded from its source, so that a mutant of it
  takes effect without a build.
- The test runner's module cache is off. It is not keyed by the mutant, so with it on, one mutant's code is served to
  the next.

## Checks of the console

The console's writes and reads are on no read path. Their checks have mutants of their own (`src/console-mutants.ts`),
one for each place the product asks whether the person is an Administrator, and the tests they make fail are listed here.

| Check | File | Test |
|---|---|---|
| a route asks for an Administrator | `services/api/src/identity/console-refusals.integration.test.ts` | are each refused to a Viewer and to an Investigator in %s, with nothing changed |
| an invite revocation asks under its lock | `services/api/src/identity/console-refusals.integration.test.ts` | revokes no invite for one demoted while the revocation waited |
| a budget save and the removal of chats look at the person again | `services/api/src/identity/console-refusals.integration.test.ts` | saves no query budget for one demoted while the save waited |
| a budget save and the removal of chats look at the person again | `services/api/src/identity/console-refusals.integration.test.ts` | keeps the chats for one demoted while the rule that removes them waited |
| an account change is not made for one demoted while it waited | `services/api/src/identity/console-refusals.integration.test.ts` | enables nobody for one demoted while the change waited |
| a transfer is not made for one demoted while it waited | `services/api/src/identity/console-refusals.integration.test.ts` | moves no investigations for one demoted while the transfer waited |
| an audit export is not made for one demoted while it waited | `services/api/src/identity/console-refusals.integration.test.ts` | makes no audit export for one demoted while it waited |
| the record of an export with no file is its Administrator’s | `services/api/src/audit/admin-export.test.ts` | is refused to a maker who is no longer an Administrator, and recorded, where it is %s |
| an invite is not stored for one demoted while the request runs | `services/api/src/identity/user-invites.integration.test.ts` | stores nothing when the caller is demoted while the request runs |

## Two looks at a write of the console

Where a second check stands behind the first, each is taken out alone and both together:

| Write | First look | Second look | The first alone | The second alone | Both |
|---|---|---|---|---|---|
| A role change, a disable, an enable | the route | the store, under its lock | the reads of the same route check (grants, invites); the writes are still refused | nothing | the refusal of a Viewer and an Investigator |
| A save of grants | the route | the store, under its lock | the same | nothing | the same |
| An invite | the route | the store, under its lock | the same | the demotion while the request runs | the same |
| A revocation of an invite | the route | the store, under its lock | the same | the demotion while it waits | the same |
| An audit export | the route | the look at the scope before the file is kept | the refusal: the request answers `409` | nothing | the refusal: the file is made |
| A transfer of investigations | the route | the store, under its lock (the one of the account changes) | the same | nothing | the demotion while it waits: the investigations move |
| A team made, renamed or deleted | the route | the store, under its lock | the reads of the same route check | nothing | the refusal of a Viewer and an Investigator |
| A team member added or removed | the route | the store, under its lock | the same | nothing | the same |
| A recovery link | the route | the store, under its lock | the same | nothing | the same |

Where "nothing" stands, no test notices that look when it alone is gone: it is the second line of defence, behind the
look at the person just before the change (the release check).

The query budgets and the settings have one look at the route and the release check behind it.

## Proved

| Path | Concern | File | Test |
|---|---|---|---|
| search | source grant | `services/api/src/identity/grant-parity.integration.test.ts` | answers $label as a source that is not configured, and reads nothing |
| search | source grant | `services/api/src/identity/admin-teams.integration.test.ts` | gives a person nothing to search through a team, whatever is done to the team |
| search | source grant | `services/api/src/gate/search-exact.test.ts` | still refuses a principal the policy refuses without calling the executor |
| search | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| search | role | `services/api/src/masking/sweep.test.ts` | every read a viewer can make |
| search | role | `services/api/src/search/search-policy.test.ts` | is refused at the route, with no read |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | answers %o as the source without the hidden records would, when one of them sorts before a full page |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | names no hidden type in its notes of what could not be searched |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | writes the condition into every branch of every search statement |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | is refused, with nothing of the record, when a read returns a hidden record its statement should have left out |
| search | hidden types | `services/api/src/search/search-policy.test.ts` | refuses a target of a type hidden from the person and reads no data |
| search | hidden types | `services/api/src/search/search-degree-hidden-types.test.ts` | targets no degree property in %s, its related records and facets included |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | fails the group of a read that returns a relationship of a restricted type its statement should have left out |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | refuses a filter on a hidden type as it refuses one on a type the source does not declare |
| search | hidden types | `services/api/src/search/search-hidden-types.test.ts` | refuses a next page asked with an exact match of a hidden type, before any read |
| search | hidden types | `services/api/src/search/search-policy.test.ts` | records as denied a context read that names a record of a hidden type, and reads no data |
| search | hidden types | `services/api/src/search/search-policy.test.ts` | answers a filter on the other type as one on a type the source does not declare, and reads nothing |
| search | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers |
| search | hidden types | `services/api/src/gate/hidden-read-register.test.ts` | %s, %s: refuses the hidden label on every node before it is chosen, counted or returned |
| search | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold nothing of %s on the later pages of a search where it is hidden |
| search | derived links | `services/api/src/search/search-hidden-types.test.ts` | names with a hit that stays shown no derived rule that ends at a hidden type |
| search | counts | `services/api/src/search/search-hidden-types.test.ts` | leaves a restricted relationship type out of the evidence search, its pages, the counts and the context |
| search | masked values | `services/api/src/search/search-pii.test.ts` | finds an entity by a property that is not personal data while masked, with its personal-data properties masked |
| search | masked values | `services/api/src/search/search-policy.test.ts` | masks the rows for a person the policy masks, though the request asks for no mask |
| search | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| search | masked values | `services/api/src/masking/sweep.test.ts` | every read a viewer can make |
| search | masked values | `services/api/src/search/search-policy.test.ts` | masks the rows for a person who may reveal and has no reveal on record |
| search | masked values | `services/api/src/search/search-unreferenced.test.ts` | has its personal-data properties and its title masked as a node is, when the search asks for masking |
| search | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| search | masked values | `services/api/src/masking/sweep.test.ts` | reports a marked value that only a cursor holds, and one that only the degree cache holds |
| search | conditions on a masked property | `services/api/src/search/search-pii.test.ts` | does not search a personal-data property while masked, and finds the entity by it when not masked |
| search | conditions on a masked property | `services/api/src/search/search-more.test.ts` | names no personal-data property on an exact page of a masked search |
| search | conditions on a masked property | `services/api/src/gate/search-prefix.test.ts` | refuses a target that names a personal-data property, reads nothing and records it as refused |
| search | conditions on a masked property | `services/api/src/search/search-pii.test.ts` | refuses a run that names a personal-data property while masking is asked, reads nothing and records it as refused |
| search | conditions on a masked property | `services/api/src/search/search-pii.test.ts` | plans no personal-data property, though the request asks for no mask |
| search | conditions on a masked property | `services/api/src/search/search-pii.test.ts` | refuses the type-ahead group before any read is asked of the gate, though the request asks for no mask |
| search | conditions on a masked property | `services/api/src/graph/changing-mask-reads.test.ts` | refuses the next page of the type-ahead group before any read |
| search | access changed since | `services/api/src/search/search-hidden-types.test.ts` | is refused whichever single question after its first finds a type %s |
| search | access changed since | `services/api/src/search/search-hidden-types.test.ts` | refuses the next page of %s the same way when a type is %s |
| search | access changed since | `services/api/src/search/search-hidden-types.test.ts` | delivers nothing from a source the person was refused while it ran |
| search | access changed since | `services/api/src/search/search-hidden-types.test.ts` | sends no records and no rule names once the access differs after the last read |
| search | access changed since | `services/api/src/search/search-policy.test.ts` | refuses the cursor of a page made under another version of the policy for the person, and reads no data |
| search | access changed since | `services/api/src/search/search-policy.test.ts` | refuses a read planned under masking that no longer holds, and reads no data |
| search | access changed since | `services/api/src/search/search-hidden-types.test.ts` | answers a search that fails as a whole as a change when the access differs by then |
| search | access changed since | `services/api/src/search/search-hidden-types.test.ts` | answers a next page of %s that fails as a whole the same way |
| search | access changed since | `services/api/src/search/search-policy.test.ts` | refuses the cursor of a page made for another person of the same role and grants, and reads no data |
| search | access changed since | `services/api/src/search/search-policy.test.ts` | refuses the cursor of a page read unmasked when the next page asks for the mask, and reads no data |
| expand | source grant | `services/api/src/graph/expand-route.test.ts` | answers NOT_FOUND to a person who may not read the source, whatever neighbor type they ask |
| expand | source grant | `services/api/src/graph/changing-view-reads.test.ts` | answers no page at any later decision, the count after a filtered page included |
| expand | source grant | `services/api/src/gate/policy-cursor.route.test.ts` | is answered as a source the person may not read, and runs no statement, once the grant is removed |
| expand | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| expand | role | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| expand | hidden types | `services/api/src/graph/expand-hidden-types.test.ts` | refuses a hidden label on the anchor and on every neighbor of %s, before its order and limit |
| expand | hidden types | `services/api/src/graph/expand-hidden-types.test.ts` | answers a restricted relationship type as an undeclared one |
| expand | hidden types | `services/api/src/graph/read-degree-hidden-types.test.ts` | answers %s with nothing of it, where a person nothing is hidden from gets it |
| expand | hidden types | `services/api/src/graph/changing-view-reads.test.ts` | refuses %s as changed at every later decision, and mixes no statement of the two views |
| expand | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers |
| expand | counts | `services/api/src/graph/read-degree-hidden-types.test.ts` | answers %s with nothing of it, where a person nothing is hidden from gets it |
| expand | counts | `services/api/src/graph/expand-hidden-types.test.ts` | refuses a hidden label on the anchor and on every neighbor of %s, before its order and limit |
| expand | counts | `services/api/src/masking/counts.test.ts` | refuses an expansion %s by a masked property before any read, a count and a degree read included |
| expand | counts | `services/api/src/graph/changing-view-reads.test.ts` | refuses %s as changed at every later decision, and mixes no statement of the two views |
| expand | counts | `services/api/src/identity/type-rules-reads.test.ts` | is answered $name alike, its counts and pages included |
| expand | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| expand | masked values | `services/api/src/graph/changing-view-reads.test.ts` | is answered an expansion and a degree preview, both masked |
| expand | masked values | `services/api/src/gate/expand-keyed.test.ts` | does not refuse a masked request that pages keyed neighbors, and shows no raw value |
| expand | masked values | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed, though it was planned masked |
| expand | masked values | `services/api/src/graph/changing-view-reads.test.ts` | refuses it as changed at every later decision when masking begins, with no degree read once it has |
| expand | masked values | `services/api/src/gate/expand-keyed.test.ts` | expands from a keyed node by its token, reads the token back, and refuses a token of another type or source |
| expand | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| expand | conditions on a masked property | `services/api/src/graph/expand-route.test.ts` | refuses a condition on a personal-data property while masking is asked, and allows it when it is not |
| expand | conditions on a masked property | `services/api/src/graph/expand-route.test.ts` | refuses a rank on a personal-data property while masking is asked, and allows it when not |
| expand | conditions on a masked property | `services/api/src/masking/counts.test.ts` | refuses an expansion %s by a masked property before any read, a count and a degree read included |
| expand | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | answers no page at any later decision, the count after a filtered page included |
| expand | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed, though it was planned masked |
| expand | access changed since | `services/api/src/gate/policy-cursor.route.test.ts` | is CURSOR_INVALIDATED and runs no statement when %s |
| expand | access changed since | `services/api/src/gate/cursor.gate.test.ts` | refuses another principal |
| expand | access changed since | `services/api/src/gate/expand.test.ts` | refuses, as CURSOR_INVALIDATED and before any read, a cursor used for another node, neighbor type, direction, relationship types or masking |
| expand | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed |
| expand | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | refuses %s as changed at every later decision, and mixes no statement of the two views |
| expand | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | refuses it as changed at every later decision when masking begins, with no degree read once it has |
| counts | source grant | `services/api/src/graph/coverage-route.test.ts` | answers NOT_FOUND once the person may no longer read the source, and still answers after a failed mapping check |
| counts | source grant | `services/api/src/graph/changing-view-reads.test.ts` | answers %s as not found, with nothing read |
| counts | source grant | `services/api/src/graph/degree-preview-cache.test.ts` | is neither served nor counted, and nothing is read, once the grant on the source is removed |
| counts | source grant | `services/api/src/graph/coverage-route.test.ts` | refuses an entity of another source with SOURCE_MISMATCH before looking anything up |
| counts | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| counts | role | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| counts | hidden types | `services/api/src/graph/degree-hidden-types.test.ts` | answers a type left with no pair as a type the mapping gives no relationship |
| counts | hidden types | `services/api/src/graph/degree-hidden-types.test.ts` | writes the condition into the anchor lookup and nowhere inside a mapped name that holds the text it follows |
| counts | hidden types | `services/api/src/graph/degree-preview-route.test.ts` | answers NOT_FOUND for a missing node, with the same body whatever the cause |
| counts | hidden types | `services/api/src/patterns/hidden-pattern-checks.test.ts` | answers a hidden type as one the source does not declare, with the same events and no read |
| counts | hidden types | `services/api/src/graph/degree-hidden-types.test.ts` | answers NOT_FOUND for a hidden anchor, also one that carries a visible label |
| counts | hidden types | `services/api/src/graph/degree-hidden-types.test.ts` | counts the pairs of the narrowed view, each bounded and refusing a hidden label on the far node |
| counts | hidden types | `services/api/src/gate/hidden-read-register.test.ts` | %s, %s: refuses the hidden label on every node before it is chosen, counted or returned |
| counts | hidden types | `services/api/src/graph/degree-cache.test.ts` | does not serve an answer stored under one rule to a request under another, or under none |
| counts | counts | `services/api/src/graph/degree-hidden-types.test.ts` | takes no number from a degree property, which counts what is hidden too |
| counts | counts | `services/api/src/graph/degree-hidden-types.test.ts` | counts the pairs of the narrowed view, each bounded and refusing a hidden label on the far node |
| counts | counts | `services/api/src/graph/degree-hidden-types.test.ts` | leaves the count of a neighbor type unknown where its pair has several permitted neighbor types |
| counts | counts | `services/api/src/graph/degree-preview-cache.test.ts` | counts nothing from a preview kept before the restriction, and reads nothing, even when the next decision the request asks for is unrestricted |
| counts | counts | `services/api/src/graph/degree-preview-cache.test.ts` | is neither stored nor served while the decision restricts a type, which only a test policy does |
| counts | counts | `services/api/src/graph/degree-preview-cache.test.ts` | reads again after a newer check changed the degree verdict |
| counts | counts | `services/api/src/graph/degree-preview-cache.test.ts` | returns but does not keep an answer read while a newer verdict arrived |
| counts | counts | `services/api/src/count-register.test.ts` | has one row for every numeric field of the contract and every field that says more exists, and no row for a field that is gone |
| counts | counts | `services/api/src/count-register.test.ts` | names for every count code and a test that are there |
| counts | counts | `services/api/src/count-register.test.ts` | has a row for every number of a produced evidence capture and export file, and no row for one that is gone |
| counts | counts | `services/api/src/identity/type-rules-reads.test.ts` | leave the hidden relationships out of the degree preview of an entity |
| counts | counts | `services/api/src/identity/type-rules-reads.test.ts` | give no number for what is left of an entity on the canvas, which a person with no rule is given |
| counts | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| counts | masked values | `services/api/src/graph/coverage-route.test.ts` | never serves a preview made under the other mask setting |
| counts | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| counts | access changed since | `services/api/src/graph/coverage-route.test.ts` | answers NOT_FOUND once the person may no longer read the source, and still answers after a failed mapping check |
| counts | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | answers %s as not found, with nothing read |
| counts | access changed since | `services/api/src/graph/degree-preview-cache.test.ts` | serves no kept answer to a view that restricts a type, even when the next decision the request asks for does not: the request is refused as changed, with no read |
| counts | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | refuses %s as changed at every later decision, and mixes no statement of the two views |
| counts | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | is counted under the version that authorized the count and no other |
| counts | access changed since | `services/api/src/graph/coverage-route.test.ts` | never serves a preview made under the other mask setting |
| counts | access changed since | `services/api/src/graph/degree-preview-cache.test.ts` | is neither served to nor counted for another person with the same role and grants |
| counts | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | is refused as changed, with no read, when the reveal is %s |
| counts | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | is refused as changed, and not kept, when %s |
| counts | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | is not kept when the version has moved by the time it would be |
| counts | access changed since | `services/api/src/graph/degree-cache.test.ts` | does not serve an answer stored for %s |
| derived-links | source grant | `services/api/src/graph/derived-neighbors-route.test.ts` | answers NOT_FOUND to a person who may not read the source, also for an entity type with no rule |
| derived-links | source grant | `services/api/src/graph/derived-neighbors-route.test.ts` | answers NOT_FOUND, with nothing read, when access to the source ends after the check in front |
| derived-links | source grant | `services/api/src/graph/derived-neighbors-route.test.ts` | answers NOT_FOUND, with nothing read, to a person the role policy gives no grant on the source |
| derived-links | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| derived-links | role | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| derived-links | hidden types | `services/api/src/graph/derived-hidden-types.test.ts` | answer no rules and no error, and run nothing, when every rule goes through a restricted type |
| derived-links | hidden types | `services/api/src/graph/derived-hidden-types.test.ts` | refuse a hidden label on every node of the chain, in the run and in the support read |
| derived-links | hidden types | `services/api/src/graph/derived-neighbors-route.test.ts` | answers NOT_FOUND, with one body, for an unknown source, an unknown entity type and a source the person may not read, and audits the denial |
| derived-links | hidden types | `services/api/src/graph/derived-hidden-types.test.ts` | are listed by the statement of anyone, with the hidden label refused on every node, so the cap counts only what they can see |
| derived-links | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers |
| derived-links | derived links | `services/api/src/graph/derived-hidden-types.test.ts` | answer no rules and no error, and run nothing, when every rule goes through a restricted type |
| derived-links | derived links | `services/api/src/graph/derived-hidden-types.test.ts` | are listed by the statement of anyone, with the hidden label refused on every node, so the cap counts only what they can see |
| derived-links | derived links | `services/api/src/graph/derived-neighbors-route.test.ts` | neither counts nor returns a derived edge whose end the person cannot see, nor its other end, middle entity or supporting edges, and says nothing of it: no warning, no count of what was left out |
| derived-links | derived links | `services/api/src/graph/derived-hidden-types.test.ts` | keep the derived edge of an end the statement lists |
| derived-links | derived links | `services/api/src/identity/type-rules-reads.test.ts` | holds nothing hidden in $name |
| derived-links | derived links | `services/api/src/identity/type-rules-reads.test.ts` | answers $name as one that does not exist |
| derived-links | counts | `services/api/src/graph/derived-hidden-types.test.ts` | are listed by the statement of anyone, with the hidden label refused on every node, so the cap counts only what they can see |
| derived-links | counts | `services/api/src/graph/derived-hidden-types.test.ts` | is an exact 0 when no end is listed, as for anyone |
| derived-links | counts | `services/api/src/graph/derived-hidden-types.test.ts` | is labelled as anyone’s: exact when the read was not cut, a lower bound of the cap when it was |
| derived-links | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| derived-links | masked values | `services/api/src/graph/derived-neighbors-route.test.ts` | masks the personal properties of the nodes when masking is asked |
| derived-links | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| derived-links | conditions on a masked property | `services/api/src/graph/derived-neighbors-route.test.ts` | answers INVALID_REQUEST, reading nothing, when masking is asked and the stop list of the rule is personal data |
| derived-links | access changed since | `services/api/src/graph/derived-neighbors-route.test.ts` | answers NOT_FOUND, with nothing read, when access to the source ends after the check in front |
| derived-links | access changed since | `services/api/src/graph/derived-hidden-types.test.ts` | refuse a decision that changed after the request was planned, so no answer is of a view it was not planned for |
| derived-links | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed |
| entity-and-edge-reads | source grant | `services/api/src/investigations/source-access.test.ts` | answers an entity read as an unconfigured source and as a missing entity, whatever the type and ID |
| entity-and-edge-reads | source grant | `services/api/src/investigations/source-access.test.ts` | answers an entity read the same when the policy allows the check in front and the gate refuses the read, and the gate records the one denial |
| entity-and-edge-reads | source grant | `services/api/src/masking/reveal.test.ts` | is refused as today, with nothing on record of a reveal, without a grant on the source, an Administrator too |
| entity-and-edge-reads | source grant | `services/api/src/source-links/source-link-route.test.ts` | answers as for a source that is not configured, for an entity and for a record, with no address and no read |
| entity-and-edge-reads | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| entity-and-edge-reads | role | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| entity-and-edge-reads | hidden types | `services/api/src/edges/edge-hidden-types.test.ts` | answers %s with NOT_FOUND, records the refusal and reads nothing |
| entity-and-edge-reads | hidden types | `services/api/src/source-links/source-link-service.test.ts` | gives no link of a type that is hidden from the person, and reads nothing for it |
| entity-and-edge-reads | hidden types | `services/api/src/graph/read-refs-hidden-types.test.ts` | asks nothing about a restricted reference and answers it as missing, in its place |
| entity-and-edge-reads | hidden types | `services/api/src/graph/entity-degree-hidden-types.test.ts` | holds no precomputed degree or its date when the record is read as %s |
| entity-and-edge-reads | hidden types | `services/api/src/edges/edge-hidden-types.test.ts` | refuses a hidden label on both ends of a stored edge before the choice among edges of one ID |
| entity-and-edge-reads | hidden types | `services/api/src/edges/edge-hidden-types.test.ts` | refuses a hidden label on both ends of an aggregate before its sample and its count |
| entity-and-edge-reads | hidden types | `services/api/src/gate/hidden-types.test.ts` | answers nothing from a row that holds %s |
| entity-and-edge-reads | hidden types | `services/api/src/gate/hidden-refusals.test.ts` | is answered %s as for a type the source does not declare |
| entity-and-edge-reads | hidden types | `services/api/src/graph/read-refs.test.ts` | lists as missing an aggregate that the gate takes one end out of after the read |
| entity-and-edge-reads | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers |
| entity-and-edge-reads | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold no name, label, relationship type or value of %s where it is hidden |
| entity-and-edge-reads | derived links | `services/api/src/graph/read-refs-hidden-types.test.ts` | asks nothing about a restricted reference and answers it as missing, in its place |
| entity-and-edge-reads | derived links | `services/api/src/graph/derived-hidden-types.test.ts` | are read by the statement of anyone, with the hidden label refused on every node |
| entity-and-edge-reads | derived links | `services/api/src/graph/derived-hidden-types.test.ts` | answer past the cap as anyone is answered: the chains of the cap, a lower bound and a read logged as cut |
| entity-and-edge-reads | derived links | `services/api/src/gate/derived-edge-support.test.ts` | drops the derived edge when an end is hidden |
| entity-and-edge-reads | derived links | `services/api/src/identity/type-rules-reads.test.ts` | holds nothing hidden in $name |
| entity-and-edge-reads | derived links | `services/api/src/identity/type-rules-reads.test.ts` | answers $name as one that does not exist |
| entity-and-edge-reads | counts | `services/api/src/graph/entity-degree-hidden-types.test.ts` | holds no precomputed degree or its date when the record is read as %s |
| entity-and-edge-reads | counts | `services/api/src/edges/edge-hidden-types.test.ts` | refuses a hidden label on both ends of an aggregate before its sample and its count |
| entity-and-edge-reads | counts | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed |
| entity-and-edge-reads | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| entity-and-edge-reads | masked values | `services/api/src/masking/reveal.test.ts` | is masked with %s |
| entity-and-edge-reads | masked values | `services/api/src/entities/entity-route.test.ts` | masks each personal-data value the node has when asked, and a title built from one, with maskedBy request |
| entity-and-edge-reads | masked values | `services/api/src/edges/edge-route.test.ts` | masks the title of an end when asked, and sends no personal value either way in a property |
| entity-and-edge-reads | masked values | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed, though it was planned masked |
| entity-and-edge-reads | masked values | `services/api/src/reference/lookup.test.ts` | refuses %s with the same body as any other bad reference |
| entity-and-edge-reads | masked values | `services/api/src/graph/read-refs.test.ts` | refuses %s and reads nothing |
| entity-and-edge-reads | masked values | `services/api/src/source-links/source-link-service.test.ts` | gives no link from a stable ID the gate returned masked |
| entity-and-edge-reads | masked values | `services/api/src/reference/lookup.test.ts` | refuses a raw value of a keyed type while masked, and reads nothing |
| entity-and-edge-reads | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| entity-and-edge-reads | masked values | `services/api/src/masking/pack-sweep.test.ts` | shows the %s every entity with a marked field, and no marked value |
| entity-and-edge-reads | conditions on a masked property | `services/api/src/reference/lookup.test.ts` | refuses %s with the same body as any other bad reference |
| entity-and-edge-reads | conditions on a masked property | `services/api/src/graph/read-refs.test.ts` | refuses %s and reads nothing |
| entity-and-edge-reads | conditions on a masked property | `services/api/src/gate/derived-edge-support.test.ts` | is INVALID_REQUEST while masking is asked and the rule uses a pii property for its stop list |
| entity-and-edge-reads | conditions on a masked property | `services/api/src/reference/lookup.test.ts` | refuses a raw value of a keyed type while masked, and reads nothing |
| entity-and-edge-reads | access changed since | `services/api/src/investigations/source-access.test.ts` | answers an entity read the same when the policy allows the check in front and the gate refuses the read, and the gate records the one denial |
| entity-and-edge-reads | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed, though it was planned masked |
| entity-and-edge-reads | access changed since | `services/api/src/graph/changing-mask-reads.test.ts` | refuses %s as changed |
| entity-and-edge-reads | access changed since | `services/api/src/gate/hidden-types.test.ts` | answers no read made for a view the person no longer has |
| entity-and-edge-reads | access changed since | `services/api/src/identity/access-tag-routes.test.ts` | is one text on /v1/me, the investigation answers and the reads of entities and references |
| paths | source grant | `services/api/src/graph/paths-route.test.ts` | audits each gate read once with the template action, holding no entity value, and audits a denial |
| paths | source grant | `services/api/src/graph/changing-view-reads.test.ts` | answers %s as not found, with nothing read |
| paths | source grant | `services/api/src/graph/paths-route.test.ts` | answers NOT_FOUND to a person the role policy gives no grant on the source |
| paths | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| paths | role | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| paths | hidden types | `services/api/src/graph/paths-hidden-types.test.ts` | refuses a hidden label on each end before the choice among duplicates and on every node of the search |
| paths | hidden types | `services/api/src/graph/paths-hidden-types.test.ts` | traverses no restricted relationship type and answers a request for one as for an undeclared one |
| paths | hidden types | `services/api/src/graph/paths-hidden-types.test.ts` | answers %s as a missing one |
| paths | hidden types | `services/api/src/graph/read-degree-hidden-types.test.ts` | answers %s with nothing of it, where a person nothing is hidden from gets it |
| paths | hidden types | `services/api/src/graph/paths-hidden-types.test.ts` | counts the ends of the heavy probe to nodes that may be seen only |
| paths | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers |
| paths | counts | `services/api/src/graph/paths-hidden-types.test.ts` | counts the ends of the heavy probe to nodes that may be seen only |
| paths | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| paths | masked values | `services/api/src/graph/paths-route.test.ts` | masks the pii properties of the nodes when the request asks |
| paths | masked values | `services/api/src/graph/paths-route.test.ts` | refuses an end given as the value of a keyed type and not as its token |
| paths | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| paths | conditions on a masked property | `services/api/src/graph/paths-route.test.ts` | refuses an end given as the value of a keyed type and not as its token |
| paths | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | answers %s as not found, with nothing read |
| paths | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | refuses %s as changed at every later decision, and mixes no statement of the two views |
| patterns-and-templates | source grant | `services/api/src/patterns/saved-pattern-list.test.ts` | answers NOT_FOUND for a source the caller may not read |
| patterns-and-templates | source grant | `services/api/src/patterns/run-service.test.ts` | answers not found, and runs nothing, when the gate denies the probe |
| patterns-and-templates | source grant | `services/api/src/patterns/saved-pattern-viewer.test.ts` | refuses an Investigator without the grant as before, on their own pattern too |
| patterns-and-templates | source grant | `services/api/src/patterns/saved-pattern-viewer.test.ts` | is refused without the grant: the list, a fresh run and a next page read as not there, and a repeat of an earlier run releases nothing |
| patterns-and-templates | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| patterns-and-templates | role | `services/api/src/patterns/saved-pattern-viewer.test.ts` | is refused for %s, with or without the grant, and nothing is written |
| patterns-and-templates | role | `services/api/src/patterns/saved-pattern-viewer.test.ts` | is refused for %s, leaves the table as it was and records it |
| patterns-and-templates | role | `services/api/src/patterns/saved-pattern-viewer.test.ts` | refuses one who %s it, and leaves the table as it was |
| patterns-and-templates | role | `services/api/src/patterns/saved-pattern-viewer.test.ts` | is answered as an Investigator is, for the list, a shared built pattern and its next page, and a shared preset run |
| patterns-and-templates | role | `services/api/src/identity/route-capability-list.test.ts` | asks Save of every change of an investigation or a pattern and Export of an export |
| patterns-and-templates | role | `services/api/src/identity/route-capability-list.test.ts` | is declared by the route, or the route is on the reviewed list with its reason |
| patterns-and-templates | role | `services/api/src/patterns/saved-pattern-sharing-route.test.ts` | answers ACCESS_DENIED to another person for every change and a delete, in any order of checks, and changes nothing |
| patterns-and-templates | hidden types | `services/api/src/graph/template-hidden-types.test.ts` | answers %s as an undeclared one, and reads nothing |
| patterns-and-templates | hidden types | `services/api/src/graph/template-hidden-types.test.ts` | answers a restricted relationship type as an undeclared one |
| patterns-and-templates | hidden types | `services/api/src/patterns/run-hidden-types.test.ts` | refuse a hidden label on the anchor and on every node read by %s |
| patterns-and-templates | hidden types | `services/api/src/graph/template-hidden-types.test.ts` | refuses a hidden label on every node of a linked-entities run and its count, the heavy-node checks included |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | answers every request about another person’s withheld shared pattern as not found, with nothing written or read |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | gives no next page when all that is left is withheld |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | shows the person’s own pattern that reaches it by name only, as unavailable for a type the source does not declare |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | answers a change or a copy of the person’s own withheld pattern as not found, a run as unavailable with no read, and deletes it |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | is not answered to the person who just sent it |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | asks the store for no copy of a pattern that is withheld as it is read |
| patterns-and-templates | hidden types | `services/api/src/patterns/saved-pattern-withheld.test.ts` | has the store refuse a pattern that is withheld by the time it is copied, and answers it as not found |
| patterns-and-templates | hidden types | `services/api/src/graph/template-run-route.test.ts` | leaves a hidden match out of the matches and out of the count |
| patterns-and-templates | hidden types | `services/api/src/patterns/run-route.test.ts` | leaves a hidden match out of the matches and out of the count |
| patterns-and-templates | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers |
| patterns-and-templates | counts | `services/api/src/graph/template-hidden-types.test.ts` | refuses a hidden label on every node of a linked-entities run and its count, the heavy-node checks included |
| patterns-and-templates | counts | `services/api/src/graph/template-run-route.test.ts` | leaves a hidden match out of the matches and out of the count |
| patterns-and-templates | counts | `services/api/src/patterns/run-route.test.ts` | leaves a hidden match out of the matches and out of the count |
| patterns-and-templates | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| patterns-and-templates | masked values | `services/api/src/patterns/run-route.test.ts` | masks the personal properties of the nodes when mask is asked, and shows them when it is not |
| patterns-and-templates | masked values | `services/api/src/patterns/masked-condition-route.test.ts` | judges POST /v1/patterns/%s, which names a condition on a masked property whatever mask the request says |
| patterns-and-templates | masked values | `services/api/src/patterns/saved-pattern-masked.test.ts` | is listed for its owner with no value they typed |
| patterns-and-templates | masked values | `services/api/src/patterns/saved-pattern-masked.test.ts` | is renamed with no value in the answer |
| patterns-and-templates | masked values | `services/api/src/patterns/masked-condition-route.test.ts` | shows a person the policy masks no stored value in the answer to a copy, also for a type the mapping no longer names |
| patterns-and-templates | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| patterns-and-templates | conditions on a masked property | `services/api/src/graph/template-run-route.test.ts` | masks the personal properties of the nodes when mask is asked, and refuses a masked run whose stop-list property is personal |
| patterns-and-templates | conditions on a masked property | `services/api/src/patterns/masked-condition-route.test.ts` | refuses %s with the property, before any read |
| patterns-and-templates | conditions on a masked property | `services/api/src/patterns/masked-condition-route.test.ts` | judges POST /v1/patterns/%s, which names a condition on a masked property whatever mask the request says |
| patterns-and-templates | conditions on a masked property | `services/api/src/patterns/masked-condition-route.test.ts` | refuses a save with the property, for a person who is not masked too, and writes nothing |
| patterns-and-templates | conditions on a masked property | `services/api/src/patterns/masked-condition-route.test.ts` | refuses %s a stored pattern with the property, and writes nothing |
| patterns-and-templates | conditions on a masked property | `services/api/src/patterns/saved-pattern-sharing-route.test.ts` | leaves out, for another person only, a shared pattern that now holds a condition on personal data, with no cursor at it |
| patterns-and-templates | access changed since | `services/api/src/patterns/run-service.test.ts` | answers not found, and runs nothing, when the gate denies the probe |
| patterns-and-templates | access changed since | `services/api/src/patterns/saved-pattern-list.test.ts` | refuses a cursor once the decision on its source changed, and gives the next page until then |
| patterns-and-templates | access changed since | `services/api/src/patterns/saved-pattern-list.test.ts` | refuses an altered cursor, one of another person and an expired one, each as CURSOR_INVALIDATED |
| patterns-and-templates | access changed since | `services/api/src/patterns/run-service.test.ts` | gives no page of a cursor made without masking to a request that masks |
| patterns-and-templates | access changed since | `services/api/src/graph/changing-view-reads.test.ts` | refuses %s as changed at every later decision, and mixes no statement of the two views |
| patterns-and-templates | access changed since | `services/api/src/patterns/saved-run-route.test.ts` | answers %s as a conflict to try again, reading nothing, never as not valid or not there |
| patterns-and-templates | access changed since | `services/api/src/patterns/masked-condition-route.test.ts` | refuses the run as changed, with no read, when masking of the source %s after it is planned |
| patterns-and-templates | access changed since | `services/api/src/patterns/run-route.test.ts` | answers NOT_FOUND for a replay after the access to the source was withdrawn, and CONFLICT after the policy changed |
| patterns-and-templates | access changed since | `services/api/src/patterns/run-route.test.ts` | refuses the cursor of a page once the grants of the person change, and runs no statement |
| patterns-and-templates | access changed since | `services/api/src/patterns/saved-run-service.test.ts` | says a replay may be answered only while the caller still finds the pattern and the source is still configured |
| listings | source grant | `services/api/src/source-test/route.test.ts` | answers NOT_FOUND to a person who may not read the source, and tests nothing |
| listings | source grant | `services/api/src/identity/me-capabilities.test.ts` | does not name a source to a person with no grant on it |
| listings | source grant | `services/api/src/registry/sources.test.ts` | follows the policy from one request to the next |
| listings | source grant | `services/api/src/registry/readable-descriptions.test.ts` | is answered 304 to a person who may read the source and sends it back, and not once they may not |
| listings | source grant | `services/api/src/lookup/destinations-route.test.ts` | answers NOT_FOUND for a source that is not configured and for one the person may not read |
| listings | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| listings | role | `services/api/src/identity/me-capabilities.test.ts` | asks the policy about no source for a person with no role |
| listings | hidden types | `services/api/src/registry/hidden-profile.test.ts` | names no hidden type, row, rule, preset, style rule or excerpt line, and keeps the rest |
| listings | hidden types | `services/api/src/registry/hidden-source-list.test.ts` | counts what they may see and names no demo case of a hidden type |
| listings | hidden types | `services/api/src/registry/hidden-source-list.test.ts` | leaves out every finding, verdict and count of what they may not see, and stores all of it |
| listings | hidden types | `services/api/src/registry/hidden-source-list.test.ts` | writes the state reason again from the findings they may see, counting no other |
| listings | hidden types | `services/api/src/gate/hidden-types.test.ts` | asks the schema for the indexes of what the person may see, and apart from the listing of another restriction |
| listings | derived links | `services/api/src/registry/hidden-profile.test.ts` | leaves out a hidden relationship type and keeps the entity types it joins |
| listings | derived links | `services/api/src/identity/type-rules-reads.test.ts` | holds nothing hidden in $name |
| listings | counts | `services/api/src/registry/hidden-source-list.test.ts` | counts what they may see and names no demo case of a hidden type |
| listings | counts | `services/api/src/registry/hidden-source-list.test.ts` | leaves out every finding, verdict and count of what they may not see, and stores all of it |
| listings | counts | `services/api/src/registry/hidden-source-list.test.ts` | makes each degree verdict of the relationships they may see, and never calls nothing a pass |
| listings | counts | `services/api/src/registry/hidden-source-list.test.ts` | writes the state reason again from the findings they may see, counting no other |
| listings | masked values | `services/api/src/registry/summary-demo-case.test.ts` | carries the token, never the value, for a keyed type, readable for that source and type only |
| listings | access changed since | `services/api/src/registry/sources.test.ts` | follows the policy from one request to the next |
| listings | access changed since | `services/api/src/registry/readable-descriptions.test.ts` | is answered 304 to a person who may read the source and sends it back, and not once they may not |
| listings | access changed since | `services/api/src/registry/hidden-profile.test.ts` | answers 304 to its own tag and 200 to the tag of another view |
| listings | access changed since | `services/api/src/gate/schema-read-reuse.test.ts` | does not reuse the schema read of another trace, another source, or the same trace and source under another policy version |
| listings | source grant | `services/api/src/identity/console-hidden.integration.test.ts` | gives the counts, filters, cursors and rows of an installation without them, in %s |
| listings | source grant | `services/api/src/identity/admin-overview.integration.test.ts` | counts the refusals of the last 24 hours as the Audit log lists them, and names the newest by role |
| listings | source grant | `services/api/src/identity/admin-sources.integration.test.ts` | omits an ungranted configured source from the answer and audit in %s |
| listings | source grant | `services/api/src/identity/user-directory.integration.test.ts` | cannot be told apart, in %s, between a person with no grant and one whose grants the caller cannot read |
| listings | source grant | `services/api/src/audit/admin-view.integration.test.ts` | shows nothing of a source without a grant, configured or not, and both answer alike |
| listings | source grant | `services/api/src/audit/admin-export.integration.test.ts` | holds the events the list shows, in its order, and not its own |
| listings | source grant | `services/api/src/audit/admin-export.integration.test.ts` | writes a file of exactly the limit and refuses one event more |
| listings | source grant | `services/api/src/registry/admin-limits.test.ts` | answers a source without a grant and one that is not configured alike, naming only the configured one in the record |
| outside-lookups | source grant | `services/api/src/lookup/prepare.test.ts` | refuses in front of the gate a person who may not read the source, whatever the gate would allow |
| outside-lookups | source grant | `services/api/src/lookup/send.test.ts` | sends nothing for a person who may no longer read the source of what they approved |
| outside-lookups | source grant | `services/api/src/lookup/send.test.ts` | prepares nothing and reads nothing under the role policy |
| outside-lookups | source grant | `services/api/src/lookup/prepare.test.ts` | refuses at the gate a person it will not read for, whatever the check in front allows |
| outside-lookups | source grant | `services/api/src/lookup/send.test.ts` | lets a person who may no longer read the source decline what they approved, without asking about the source |
| outside-lookups | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| outside-lookups | role | `services/api/src/lookup/send.test.ts` | names neither a source nor a destination for a Viewer who sends an approval that is not theirs or not one |
| outside-lookups | role | `services/api/src/lookup/send.test.ts` | refuses a Viewer a preparation before anything is read, and records what was asked |
| outside-lookups | role | `services/api/src/lookup/send.test.ts` | refuses a person who became a Viewer the send of what they approved, sends nothing, and still lets them decline it |
| outside-lookups | hidden types | `services/api/src/lookup/prepare.test.ts` | holds no precomputed degree, which is listed as not sent, where a person nothing is hidden from is offered it |
| outside-lookups | hidden types | `services/api/src/lookup/prepare.test.ts` | answers a hidden type as one the source does not declare where %s, with one denied event, no read and no approval |
| outside-lookups | hidden types | `services/api/src/lookup/prepare.test.ts` | offers nothing of a hidden record the source answers in place of the one asked for |
| outside-lookups | hidden types | `services/api/src/lookup/send.test.ts` | has lapsed under a rule that hides %s, with nothing read or sent |
| outside-lookups | counts | `services/api/src/lookup/prepare.test.ts` | holds no precomputed degree, which is listed as not sent, where a person nothing is hidden from is offered it |
| outside-lookups | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| outside-lookups | masked values | `services/api/src/lookup/send.test.ts` | leaves the masked field out, whatever mask is asked, and sends only what was approved |
| outside-lookups | masked values | `services/api/src/lookup/prepare.test.ts` | lists a masked, a partly masked and an empty field as not sent with one identical reason, and sends the rest |
| outside-lookups | masked values | `services/api/src/lookup/send.test.ts` | the mask, the access, and the status of the investigation |
| outside-lookups | access changed since | `services/api/src/lookup/send.test.ts` | is expired once the access changed, with nothing read or sent, and is used up |
| outside-lookups | access changed since | `services/api/src/lookup/send.test.ts` | sends nothing when the person becomes a Viewer while their send is under way |
| outside-lookups | access changed since | `services/api/src/lookup/send.test.ts` | withholds a result that says the value back when the grant is withdrawn while %s |
| outside-lookups | access changed since | `services/api/src/lookup/send.test.ts` | runs, follows and fetches nothing from the text of a result, and keeps nothing of it after the answer |
| exports | source grant | `services/api/src/exports/export-png.test.ts` | answers NOT_FOUND and audits a denial when the policy denies the source, reading nothing |
| exports | source grant | `services/api/src/exports/export-download.test.ts` | refuses with ACCESS_DENIED when the source is no longer authorized, deletes the file and expires the row, and a second download is NOT_FOUND |
| exports | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| exports | role | `services/api/src/exports/export-download.test.ts` | refuses a Viewer a new export under the role policy, with no row and no file |
| exports | source grant | `services/api/src/exports/export-download.test.ts` | refuses a file to a person who lost the grant and is a Viewer now as access changed, and deletes it |
| exports | role | `services/api/src/exports/table-export.test.ts` | is refused at create before anything is read, and the refusal is recorded |
| exports | source grant | `services/api/src/exports/export-routes.test.ts` | answers %s, and sends no stored answer |
| exports | source grant | `services/api/src/exports/export-download.test.ts` | refuses a new export to a person with no grant on the source, with no row and no file |
| exports | source grant | `services/api/src/exports/export-download.test.ts` | refuses at the gate an export for a person it will not read for, whatever the check in front allows |
| exports | source grant | `services/api/src/exports/export-download.test.ts` | answers NOT_FOUND to a replay once the source is no longer readable, and returns nothing stored |
| exports | role | `services/api/src/exports/export-routes.test.ts` | refuses the replay of a table file to a person who is a Viewer now, with the refusal of the route |
| exports | role | `services/api/src/exports/table-export.test.ts` | cannot download a file made before the requester became a Viewer: the file is deleted and the export expires |
| exports | role | `services/api/src/exports/table-export.test.ts` | is told neither the name nor the size of an export made before the requester became a Viewer |
| exports | hidden types | `services/api/src/exports/export-hidden-types.test.ts` | answers %s as it answers one the source never declared, and asks nothing about it |
| exports | hidden types | `services/api/src/exports/export-hidden-types.test.ts` | refuses a column of a property only a hidden type has as one no type has |
| exports | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers or keeps |
| exports | hidden types | `services/api/src/exports/export-hidden-types.test.ts` | is refused and deleted: the read asked for the download leaves that element out |
| exports | hidden types | `services/api/src/identity/type-rules-running-work.test.ts` | gives neither the file nor the figure on any way back to them, under the rule recorded for the source |
| exports | hidden types | `services/api/src/exports/idempotency.test.ts` | does not send a stored success that %s: CONFLICT, recorded, and no event of a delivery |
| exports | hidden types | `services/api/src/exports/export-summary.test.ts` | refuses a token sealed before a rule hid a type |
| exports | derived links | `services/api/src/exports/export-hidden-types.test.ts` | leave it out of a %s export of a view and keep the other |
| exports | counts | `services/api/src/exports/export-hidden-types.test.ts` | writes nothing of it into a %s export of a view |
| exports | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| exports | masked values | `services/api/src/exports/changing-view-reading.test.ts` | of a %s is kept as masked and says so, though it holds no property to mask |
| exports | masked values | `services/api/src/exports/export-masking.test.ts` | is the masked file whatever was asked |
| exports | masked values | `services/api/src/exports/export-masking.test.ts` | is not handed to a person the policy now masks |
| exports | masked values | `services/api/src/masking/sweep.test.ts` | every file an export writes, and every answer about it |
| exports | masked values | `services/api/src/masking/reveal-sweep.test.ts` | each held a value while the grant stood, none gives one afterwards, and no log line or event ever held one |
| exports | access changed since | `services/api/src/exports/changing-view-reading.test.ts` | is refused once masking begins: $name |
| exports | access changed since | `services/api/src/exports/changing-view-reading.test.ts` | is refused once a type becomes hidden: $name |
| exports | access changed since | `services/api/src/exports/export-routes.test.ts` | answers %s, and sends no stored answer |
| exports | access changed since | `services/api/src/exports/export-routes.test.ts` | refuses the replay of a table file to a person who is a Viewer now, with the refusal of the route |
| exports | access changed since | `services/api/src/exports/table-export.test.ts` | cannot download a file made before the requester became a Viewer: the file is deleted and the export expires |
| exports | access changed since | `services/api/src/exports/export-download.test.ts` | refuses with ACCESS_DENIED when the source is no longer authorized, deletes the file and expires the row, and a second download is NOT_FOUND |
| exports | access changed since | `services/api/src/exports/export-download.test.ts` | refuses with ACCESS_DENIED when what the source allows changed since the file was made |
| exports | access changed since | `services/api/src/exports/export-masking.test.ts` | is not handed to a person the policy now masks |
| exports | access changed since | `services/api/src/exports/export-summary.test.ts` | refuses a token sealed under the policy version of before a change |
| evidence-packs | source grant | `ee/evidence/src/pack-routes.test.ts` | refuses the %s to a person who may not read the source any more, whatever version they are under |
| evidence-packs | source grant | `services/api/src/evidence/list-route.test.ts` | lists no pack of an own investigation whose source can no longer be read |
| evidence-packs | source grant | `services/api/src/evidence/list-route.test.ts` | answers the list of one investigation as an unknown one once its source can no longer be read, and lists it again after |
| evidence-packs | source grant | `services/api/src/evidence/capture-route.test.ts` | refuses a person who may not read the source any more, with no read and no pack stored |
| evidence-packs | source grant | `services/api/src/evidence/capture-route.test.ts` | refuses a person with no grant on the source under the role policy, with no read and no pack stored |
| evidence-packs | source grant | `services/api/src/evidence/capture-route.test.ts` | refuses at the gate a person it will not read for, whatever the check in front allows, with no pack stored |
| evidence-packs | role | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts, %s |
| evidence-packs | role | `services/api/src/evidence/capture-route.test.ts` | refuses a missing or malformed key, a body that is not valid and a viewer, and stores nothing |
| evidence-packs | role | `services/api/src/evidence/capture-route.test.ts` | answers %s to a replay of a capture, with no stored answer and no second pack |
| evidence-packs | role | `services/api/src/evidence/list-route.test.ts` | answers EVIDENCE_UNAVAILABLE with the reason when the store is not ready, and an empty page with a zero count to a viewer, reading no source and writing no audit event |
| evidence-packs | role | `services/api/src/evidence/pack-read-route.test.ts` | answers the %s of a pack to a Viewer with a refusal, before any byte is read |
| evidence-packs | hidden types | `services/api/src/exports/export-hidden-types.test.ts` | writes nothing of it into the files of an evidence pack, and states no number for what is not retrieved |
| evidence-packs | hidden types | `services/api/src/exports/export-hidden-types.test.ts` | answers an evidence capture of a hidden type as one of a type the source never declared |
| evidence-packs | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in what $name answers or keeps |
| evidence-packs | hidden types | `services/api/src/evidence/pack-read-route.test.ts` | refuses the %s of a pack that names an element the source no longer answers, and serves it once it does again |
| evidence-packs | hidden types | `services/api/src/identity/type-rules-running-work.test.ts` | is refused at its next download by the process started with the rule, an evidence pack too |
| evidence-packs | hidden types | `services/api/src/evidence/list-route.test.ts` | names the investigation of a pack by the plain title once a rule hides a type, and by the made one before |
| evidence-packs | derived links | `services/api/src/exports/export-hidden-types.test.ts` | capture a derived link past the cap as anyone’s capture does, for a person something is hidden from |
| evidence-packs | counts | `services/api/src/exports/export-hidden-types.test.ts` | writes nothing of it into the files of an evidence pack, and states no number for what is not retrieved |
| evidence-packs | counts | `services/api/src/exports/export-hidden-types.test.ts` | is unknown in what is captured as evidence, whatever preview is kept |
| evidence-packs | counts | `services/api/src/graph/capture-reader.test.ts` | states no number of what the pack does not list, a zero among them |
| evidence-packs | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| evidence-packs | masked values | `services/api/src/evidence/capture-route.test.ts` | records a masked capture, and the pack holds no unmasked name |
| evidence-packs | masked values | `services/api/src/evidence/pack-read-route.test.ts` | refuses the %s of a pack captured unmasked to a person the policy masks now |
| evidence-packs | masked values | `services/api/src/evidence/capture-route.test.ts` | says masked and keeps no picture when the reveal stops holding before the capture is planned |
| evidence-packs | access changed since | `services/api/src/exports/changing-view-reading.test.ts` | is refused once masking begins: $name |
| evidence-packs | access changed since | `services/api/src/exports/changing-view-reading.test.ts` | is refused once a type becomes hidden: $name |
| evidence-packs | access changed since | `services/api/src/evidence/capture-route.test.ts` | answers %s to a replay of a capture, with no stored answer and no second pack |
| evidence-packs | access changed since | `ee/evidence/src/pack-routes.test.ts` | refuses the %s under another version of the policy than the pack was captured under |
| evidence-packs | access changed since | `ee/evidence/src/pack-routes.test.ts` | refuses the %s once the source of the investigation is another than the pack was captured from |
| evidence-packs | access changed since | `services/api/src/evidence/pack-read-route.test.ts` | refuses the %s of a pack captured unmasked to a person the policy masks now |
| oversight | source grant | `services/api/src/investigations/oversight-open.test.ts` | answers an unknown, a malformed, an own, a deleted and an ungranted one alike, each with one stored event, and names the source only for the last |
| oversight | source grant | `services/api/src/investigations/oversight-open.test.ts` | answers none of them NOT_FOUND when the event cannot be stored, and all of them alike |
| oversight | source grant | `services/api/src/investigations/oversight-list.test.ts` | counts what it may show whatever the filters, keeps the caller's own counts and leaves an ungranted source out of every number |
| oversight | source grant | `services/api/src/investigations/oversight-open.test.ts` | answers nothing of the investigation when the open cannot be recorded |
| oversight | source grant | `services/api/src/investigations/oversight-list.test.ts` | answers no row and no count when the event cannot be stored |
| oversight | source grant | `tools/audit-suite/src/refused-read.integration.test.ts` | lists and opens nothing of another person’s investigation for an Administrator, and answers once it can be recorded |
| oversight | role | `services/api/src/investigations/oversight-open.test.ts` | refuses a person of the role %s, with a denied event and nothing of it |
| oversight | role | `services/api/src/investigations/oversight-list.test.ts` | refuses a person of the role %s, with a denied event and nothing read |
| oversight | hidden types | `services/api/src/investigations/oversight-open.test.ts` | holds nothing of a type restricted for the reader, and no sign that anything was left out |
| oversight | hidden types | `services/api/src/investigations/oversight-list.test.ts` | withholds a row of a source on which a type is restricted for the reader |
| oversight | hidden types | `services/api/src/investigations/oversight-list.test.ts` | matches a search of the oversight list against what each row shows, and counts the rows that match |
| oversight | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold nothing of %s in what work saved before it was hidden now answers |
| oversight | derived links | `services/api/src/investigations/oversight-hidden-types.test.ts` | leaves out a derived link that passes through something hidden, and keeps the one that does not, where $hidden is hidden |
| oversight | derived links | `services/api/src/investigations/oversight-hidden-types.test.ts` | leaves out a derived link whose support has since become hidden, and keeps its ends, where $hidden is hidden |
| oversight | counts | `services/api/src/investigations/oversight-list.test.ts` | lists everyone's on the granted sources with the owner and the access, and no count of what a row holds |
| oversight | counts | `services/api/src/investigations/oversight-open.test.ts` | holds the owner's name and no version, save, note, view name or count, and changes nothing stored |
| oversight | counts | `services/api/src/investigations/oversight-list.test.ts` | counts what it may show whatever the filters, keeps the caller's own counts and leaves an ungranted source out of every number |
| oversight | counts | `services/api/src/investigations/oversight-list.test.ts` | matches a search of the oversight list against what each row shows, and counts the rows that match |
| oversight | masked values | `services/api/src/investigations/oversight-masked.test.ts` | is a token in every place of the open, and no part of its generated title |
| oversight | masked values | `services/api/src/investigations/oversight-masked.test.ts` | is a token in the row of the list, and no part of its generated title |
| oversight | conditions on a masked property | `services/api/src/investigations/oversight-open.test.ts` | leaves out a filter on personal data without listing it as dropped, and keeps the others |
| oversight | conditions on a masked property | `services/api/src/investigations/oversight-masked.test.ts` | cannot be found by searching the list for it, while the title the row shows can |
| oversight | conditions on a masked property | `services/api/src/investigations/oversight-open.test.ts` | leaves out, unlisted, a filter that names a type the mapping no longer has and a key that is personal data on another |
| oversight | access changed since | `services/api/src/investigations/oversight-list.test.ts` | refuses a cursor of the own list and one made before a grant changed |
| oversight | access changed since | `services/api/src/investigations/oversight-open.test.ts` | judges each open by the access of that moment: none without the grant, and nothing of a type hidden since |
| ask | source grant | `services/api/src/profile/ee-ai-role-lock.test.ts` | answers a question as a source that is not there, before the model or the source is reached |
| ask | source grant | `services/api/src/profile/ee-ask-questions.test.ts` | refuses a source the person may not read as not found, before the classifier is asked |
| ask | source grant | `ee/ask/src/questions/question-routes.test.ts` | refuses a source the person may not read before the classifier is asked |
| ask | source grant | `ee/ask/src/questions/question-routes.test.ts` | refuses before anything when the application gives no signing capability, and a source the person may not read after the token |
| ask | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer a question before the provider or the source is reached, and records it as denied |
| ask | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer at %s before the body is judged |
| ask | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer a continued answer the same way, one whose token was made before the role changed included |
| ask | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | gets an intent over it as one the folder does not have, with no read of the source |
| ask | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | gets it so from a classifier that names it though it was not offered, with no read of the source |
| ask | hidden types | `services/api/src/ask/ask-runner.searchable.test.ts` | is refused, with no read, where it counts what a type hidden from the person adds to |
| ask | hidden types | `services/api/src/ask/ask-runner.searchable.test.ts` | are those of the types they may see, and no hidden type is named |
| ask | hidden types | `ee/ask/src/questions/question-routes.test.ts` | gets no intent that names one and no query of the folder, each as an intent the folder does not have |
| ask | hidden types | `ee/ask/src/questions/question-routes.test.ts` | leaves out a relationship type that is hidden, and runs an intent that names none |
| ask | hidden types | `services/api/src/gate/file-query-restricted.test.ts` | is refused before it is sent when %s is hidden, masked or not |
| ask | hidden types | `services/api/src/ask/ask-runner.hidden-types.test.ts` | answers a pack pattern that names a hidden type as one the list does not hold, and runs one that does not |
| ask | hidden types | `ee/ask/src/questions/question-routes.test.ts` | looks nothing up for a value whose role needs a type the person does not see |
| ask | hidden types | `services/api/src/ask/patterns-lister.test.ts` | holds none that names a type the person may not see, in the list and by id |
| ask | hidden types | `services/api/src/ask/patterns-lister.test.ts` | holds none the narrowed mapping cannot run, though nothing says the view was narrowed |
| ask | hidden types | `ee/ask/src/questions/question-routes.test.ts` | runs nothing and says which (%s) |
| ask | hidden types | `ee/ask/src/questions/question-routes.test.ts` | does not reach the person from %s: not in the answer, an event or a row, and nothing runs |
| ask | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in the AI answer of $name, or in what was sent to the model or kept |
| ask | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold nothing of %s in what Ask answers where it is hidden |
| ask | hidden types | `ee/ask/src/questions/question-routes.test.ts` | refuses a continue token issued before a rule that hides %s, with nothing run and no model call |
| ask | derived links | `services/api/src/ask/ask-runner.hidden-types.test.ts` | answers a rule through a hidden type as one the mapping does not declare, and never with a zero under its name |
| ask | derived links | `ee/ask/src/assistant/permitted-folder.test.ts` | leaves out an intent over a derived rule the view does not hold, and one that names what nothing declares, alike |
| ask | counts | `services/api/src/ask/ask-runner.hidden-types.test.ts` | gives the count of a rule as the route gave it, with no number when it has none |
| ask | masked values | `services/api/src/profile/ee-ai-withheld.test.ts` | gets no marked value in an answer to a question, though the request asks for no mask |
| ask | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| ask | masked values | `ee/ask/src/questions/question-routes.test.ts` | passes the mask of the request to the run |
| ask | masked values | `services/api/src/masking/sweep.test.ts` | AI delivery: $name |
| ask | masked values | `services/api/src/masking/stores.integration.test.ts` | after $name |
| ask | conditions on a masked property | `services/api/src/ask/ask-runner.searchable.test.ts` | is not listed for a masked request where it is personal data |
| ask | conditions on a masked property | `services/api/src/ask/ask-runner.masked-condition.test.ts` | refuses it under the mask and reads nothing |
| ask | conditions on a masked property | `services/api/src/ask/ask-runner.masked-condition.test.ts` | refuses it and asks the gate for nothing, without relying on the gate to see it |
| ask | conditions on a masked property | `services/api/src/gate/file-query-mask.test.ts` | refuses %s under the mask before the source is called, and runs it without |
| ask | access changed since | `ee/ask/src/questions/question-routes.test.ts` | refuses a token issued before %s, runs nothing and writes an event with the refusal |
| assistant-and-summary | source grant | `services/api/src/profile/ee-ai-role-lock.test.ts` | drafts no case summary |
| assistant-and-summary | source grant | `services/api/src/profile/ee-ai-role-lock.test.ts` | takes no assistant turn |
| assistant-and-summary | source grant | `services/api/src/profile/ee-ai-role-lock.test.ts` | names the investigation in neither the list of chats nor the lookup |
| assistant-and-summary | source grant | `services/api/src/graph/elements-reader.test.ts` | reads nothing for a person with no grant on the source, by the check of the source alone |
| assistant-and-summary | source grant | `services/api/src/investigations/chat-investigations.test.ts` | names none of an investigation that is closed, archived or deleted, that another person owns, on a source the caller may not read, or that does not exist, and says nothing of which it was |
| assistant-and-summary | source grant | `ee/ask/src/assistant/turn-route.test.ts` | answers NOT_FOUND for a source the caller cannot read, with no model call |
| assistant-and-summary | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer %s |
| assistant-and-summary | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer a draft, the copy to the notes and the notes, whatever the request holds |
| assistant-and-summary | role | `services/api/src/profile/ee-summary.test.ts` | refuses a viewer with ACCESS_DENIED and does not call the summarizer |
| assistant-and-summary | role | `ee/ask/src/assistant/agent-turn.test.ts` | is refused a question the router sends to the agent, before its model is asked |
| assistant-and-summary | role | `ee/ask/src/assistant/meaning.test.ts` | refuses a viewer as the view route does, before anything is answered, and writes no answered event |
| assistant-and-summary | role | `ee/ask/src/assistant/agent-turn.test.ts` | is refused a question the router sends to the view, before an element is read |
| assistant-and-summary | role | `ee/ask/src/assistant/verdict-overview.test.ts` | is the plain refusal for a viewer, with no read and no overview call, and never ACCESS_DENIED |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | is answered by the assistant with no name of it in the answer, the stored turn or any request to the model |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | has what is of it left out of the view it sends, before any request to the model |
| assistant-and-summary | hidden types | `services/api/src/ask/ask-runner.searchable.test.ts` | is refused, with no read, where it counts what a type hidden from the person adds to |
| assistant-and-summary | hidden types | `services/api/src/ask/ask-runner.searchable.test.ts` | are those of the types they may see, and no hidden type is named |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | gets a case summary that says nothing of a reference of it |
| assistant-and-summary | hidden types | `tools/summary-suite/src/hidden-names.test.ts` | is, for a draft that names it, the summary of a draft that names nothing declared, and no request sends the model the hidden names |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/restricted-registry.test.ts` | name no intent, label, parameter or type that is hidden, in any request to a model |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/permitted-folder.test.ts` | leaves out every query and each intent that names the hidden entity type %s |
| assistant-and-summary | hidden types | `services/api/src/gate/file-query-restricted.test.ts` | is refused before it is sent when %s is hidden, masked or not |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/written-value-check.test.ts` | is not checked when its role needs a hidden type: nothing is read and nothing is named |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | looks nothing up, before the choices are offered, for a value whose role needs a type the person does not see |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/step-events.test.ts` | tells no such subject for the one read of a turn with no tool loop |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/step-events.test.ts` | tells no subject for a read whose value names, where the read takes a type, one the person does not see |
| assistant-and-summary | hidden types | `services/api/src/ask/patterns-lister.test.ts` | holds none that names a type the person may not see, in the list and by id |
| assistant-and-summary | hidden types | `services/api/src/ask/patterns-lister.test.ts` | holds none the narrowed mapping cannot run, though nothing says the view was narrowed |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/agent-turn.test.ts` | gives the answer, and tells the model, exactly as for a name nothing declares, for %s |
| assistant-and-summary | hidden types | `ee/ask/src/case-summary/summary-route.test.ts` | gives the summarizer the names of the hidden types beside what the gate returned, and no name when nothing is hidden |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | send no part of the instructions for a case summary, and draft it as for a name nothing declares |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | send no part of the instructions, and give for %s the answer and the stored turn of a name nothing declares |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/view-answer.test.ts` | leaves a description that names what is hidden from the person out of the view call, and names by its identifier a type whose display name does |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/agent-turn.test.ts` | asks for its instructions and the typology without what is hidden from the person |
| assistant-and-summary | hidden types | `ee/ask/src/case-summary/load-instructions.test.ts` | leave out the whole typology where it names a hidden type, and hash what is sent |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/view-instructions.test.ts` | leave out the whole typology, of the instructions and of its read as a tool, where it names a hidden type |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/screening-route.test.ts` | shows an element that no longer resolves as skipped (unavailable), as it does one the viewer may not read |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/told.test.ts` | leaves out a made-up value, the title of an element, and the id of an element of another type |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/told.test.ts` | leaves out an element whose type has been hidden from the person |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/told.test.ts` | holds an input a question type declares under that name to the rule of every other input |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/told.test.ts` | tells no name of a type or of a rule for %s |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/step-events.test.ts` | tells no line a value the person does not hold (%s) |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/step-events.test.ts` | asks nobody to confirm a read whose subject they cannot be shown: the step ends as not read |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/verdict-overview.test.ts` | hands the view path the names hidden from the person on the source of the turn |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | ends as unplaced, with the text in no answer, when another value is one the person does not hold and %s |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | offers no choice that names a type hidden from the person |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | sends back no input the question type does not declare |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | leaves in the stored turn no element made of what the model wrote for it |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/step-events.test.ts` | tells no line a value the person does not hold for a read that found nothing |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/step-events.test.ts` | tells no line of a turn with no tool loop a value the person does not hold |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | does not look up a value the person does not hold |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/model-text.test.ts` | does not reach the person: %s |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/model-text.test.ts` | is shown only as what the read ran with, for %s |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/model-text.test.ts` | holds nothing a step the gate refused was given |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/model-text.test.ts` | shows nothing of %s to whoever holds it |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/turn-text-context.test.ts` | gives the model no figure of an earlier answer once a type is hidden from the person, their role, grant and masking unchanged |
| assistant-and-summary | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in the AI answer of $name, or in what was sent to the model or kept |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | is left out of the view until a read returns it, by its own ID and by a relationship to it |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | is in no request of a case summary asked for by its reference |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/told.test.ts` | keeps only what a read returns |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/agent-turn.test.ts` | holds, on a confirmation, %s |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/agent-turn.test.ts` | offers, on a confirmation, no summary of a view none of which a read still gives back, where something of the source is hidden from the person |
| assistant-and-summary | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold nothing of %s in what the assistant answers, keeps and sends to its model where it is hidden |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-thread-check.test.ts` | is drawn when its elements read again, and not when one no longer does or is of a hidden type |
| assistant-and-summary | hidden types | `services/api/src/profile/ee-thread-check.test.ts` | lists a chat by the plain title once a type is hidden from the person, and by the made one before |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/screening-route.test.ts` | is read again element by element, screened or not; what does not come back is left out and no figure is sent |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/follow-up.test.ts` | refuses a choice offered before a rule that hides %s, with nothing read or asked of the model |
| assistant-and-summary | hidden types | `ee/ask/src/assistant/confirmation.test.ts` | refuses to %s once a rule hides the intent of an earlier step, so its stored name reaches no read and no model call |
| assistant-and-summary | derived links | `services/api/src/ask/ask-runner.hidden-types.test.ts` | answers a rule through a hidden type as one the mapping does not declare, and never with a zero under its name |
| assistant-and-summary | derived links | `ee/ask/src/assistant/permitted-folder.test.ts` | leaves out an intent over a derived rule the view does not hold, and one that names what nothing declares, alike |
| assistant-and-summary | counts | `services/api/src/exports/export-hidden-types.test.ts` | is unknown in what a case summary reads, whatever preview is kept |
| assistant-and-summary | counts | `services/api/src/ask/ask-runner.hidden-types.test.ts` | gives the count of a rule as the route gave it, with no number when it has none |
| assistant-and-summary | counts | `services/api/src/profile/ee-ai-withheld.test.ts` | leaves, for a person a type is hidden from, what the same request without them leaves: $name |
| assistant-and-summary | counts | `ee/ask/src/agent/agent-widen.test.ts` | counts as selected, for a person a type is hidden from, the entities the read returned |
| assistant-and-summary | counts | `ee/ask/src/assistant/agent-turn.starter-elements.test.ts` | counts, for a person a type is hidden from, the elements the read returned, so one gone since its line leaves what a key never named leaves |
| assistant-and-summary | counts | `services/api/src/profile/agent-cycles.test.ts` | counts as selected, for a person a type is hidden from, the holders the read gives back, so one it does not give leaves the exact nothing of the other |
| assistant-and-summary | masked values | `services/api/src/profile/ee-ai-withheld.test.ts` | gets no marked value from the assistant, and none is sent to the model or stored |
| assistant-and-summary | masked values | `services/api/src/profile/ee-ai-withheld.test.ts` | gets a case summary with no marked value in it or in what was sent for it |
| assistant-and-summary | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| assistant-and-summary | masked values | `services/api/src/profile/ee-summary.test.ts` | applies the mask of the request |
| assistant-and-summary | masked values | `ee/ask/src/assistant/screening-route.test.ts` | reads the screened elements again for this viewer with the mask of the request, in calls of at most the gate’s limit, and not the skipped ones |
| assistant-and-summary | masked values | `ee/ask/src/assistant/screening-masked.test.ts` | shows no match on a name the person may not see (query "%s") |
| assistant-and-summary | masked values | `services/api/src/masking/sweep.test.ts` | AI delivery: $name |
| assistant-and-summary | masked values | `services/api/src/masking/stores.integration.test.ts` | after $name |
| assistant-and-summary | conditions on a masked property | `services/api/src/ask/ask-runner.searchable.test.ts` | is not listed for a masked request where it is personal data |
| assistant-and-summary | conditions on a masked property | `services/api/src/ask/ask-runner.masked-condition.test.ts` | refuses it under the mask and reads nothing |
| assistant-and-summary | conditions on a masked property | `services/api/src/ask/ask-runner.masked-condition.test.ts` | refuses it and asks the gate for nothing, without relying on the gate to see it |
| assistant-and-summary | conditions on a masked property | `services/api/src/gate/file-query-mask.test.ts` | refuses %s under the mask before the source is called, and runs it without |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/thread-present.test.ts` | keeps the question, the time, the route and the outcome and says so, and sends nothing else, when %s |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/thread-route.test.ts` | asks about the turns of the same access only, with every element each one holds |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/screening-route.test.ts` | answers as an expired one, with no source read: %s |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/confirmation.test.ts` | refuses %s under %s as no longer valid, with nothing read and the row left unused |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/summary-context.test.ts` | gives no model call any of its sentences, now under %s |
| assistant-and-summary | access changed since | `services/api/src/profile/ee-thread-check.test.ts` | is CONFLICT where the access changes while the thread is checked |
| assistant-and-summary | access changed since | `services/api/src/investigations/stored-check.test.ts` | is CONFLICT where the decision allows other things than the copies were judged under |
| assistant-and-summary | access changed since | `services/api/src/investigations/stored-check.test.ts` | is CONFLICT where the decision changes to %s between its two decisions |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/follow-up.test.ts` | refuses a choice offered before a rule that hides %s, with nothing read or asked of the model |
| assistant-and-summary | access changed since | `ee/ask/src/case-summary/export-render.test.ts` | answers the one refusal for a token of another person, another policy version, another investigation or no token at all |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/thread-route.test.ts` | draws a turn for %s, or says that access changed and sends none of it |
| assistant-and-summary | access changed since | `ee/ask/src/assistant/follow-up.test.ts` | refuses a choice offered before %s as no longer valid and reads nothing |
| assistant-and-summary | access changed since | `services/api/src/exports/replayed-summary.test.ts` | is CONFLICT once something the request names is gone |
| assistant-and-summary | access changed since | `services/api/src/profile/ee-ai-role-lock.test.ts` | does not replay a stored draft to a person whose role changed |
| assistant-and-summary | access changed since | `services/api/src/profile/ee-ai-reveal.test.ts` | is not replayed to a person whose grant was withdrawn while the replay was put on record |
| agent-runs-lists-and-notes | source grant | `services/api/src/profile/ee-ai-role-lock.test.ts` | starts no run |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/record-masking.test.ts` | is not available where %s |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/agent-run/continuation-refuse.test.ts` | answers NOT_FOUND to a person who no longer holds the grant of the source, records the refusal and ends the run access-lost, deciding and reading nothing |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/agent-run/continuation-refuse.test.ts` | answers SOURCE_UNAVAILABLE to a person who may no longer read the source, before anything about the wait, records the refusal and ends the run access-lost |
| agent-runs-lists-and-notes | source grant | `services/api/src/profile/ai-notes-capability.test.ts` | refuses %s as not found, and writes nothing |
| agent-runs-lists-and-notes | source grant | `services/api/src/profile/ee-ai-reveal.test.ts` | is refused, with nothing saved, for a person whose grant on the source is gone |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/agent-run/run-status.test.ts` | is the one NOT_FOUND with one denied event once the grant of the source is gone, the event writer failing: %s |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/agent-run/agent-result-route.test.ts` | answers the one NOT_FOUND with one denied event once the grant of the source is gone, reading nothing, the event writer failing: %s |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/agent-run/checked-list-ended.test.ts` | answers the one not found for a removed shell, another person's run and a closed investigation, and reads no event for them |
| agent-runs-lists-and-notes | source grant | `ee/ask/src/agent-run/saved-list-audience.test.ts` | is NOT_FOUND with one denied event, told nothing of the list or of its saver |
| agent-runs-lists-and-notes | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer %s, and changes no run |
| agent-runs-lists-and-notes | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer the decision on a run that waits, which the owner can then make |
| agent-runs-lists-and-notes | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | refuses a Viewer a draft, the copy to the notes and the notes, whatever the request holds |
| agent-runs-lists-and-notes | role | `services/api/src/profile/ee-ai-role-lock.test.ts` | leaves the notes as they were when it refuses the copy of a draft made before the role changed |
| agent-runs-lists-and-notes | role | `ee/ask/src/case-summary/copy-route.test.ts` | appends nothing for a viewer, by the role itself |
| agent-runs-lists-and-notes | hidden types | `services/api/src/profile/agent-start.test.ts` | completes on the visible types with no model, and its status, checked list, result and record name nothing hidden |
| agent-runs-lists-and-notes | hidden types | `services/api/src/ask/ask-runner.hidden-types.test.ts` | answers a pack pattern that names a hidden type as one the list does not hold, and runs one that does not |
| agent-runs-lists-and-notes | hidden types | `services/api/src/profile/ee-notes.test.ts` | leaves out each sentence that cites an element of the type, and holds no name or value of it |
| agent-runs-lists-and-notes | hidden types | `services/api/src/gate/hostile-source.test.ts` | shows nothing of $of in the AI answer of $name, or in what was sent to the model or kept |
| agent-runs-lists-and-notes | hidden types | `services/api/src/profile/ee-ai-withheld.test.ts` | is in no part of an agent run started from its reference, which reaches no model |
| agent-runs-lists-and-notes | hidden types | `ee/ask/src/agent-run/hidden-patterns.test.ts` | lists only the patterns offered to the reader where they are not those of the run, with no label, position or number past the limit of the run, and counts what it lists |
| agent-runs-lists-and-notes | hidden types | `ee/ask/src/agent-run/hidden-patterns.test.ts` | lists no pattern where the source's mapping changed since, though the pack lists the same IDs |
| agent-runs-lists-and-notes | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold nothing of %s in what an agent run answers where it is hidden |
| agent-runs-lists-and-notes | hidden types | `ee/ask/src/agent-run/run-narrowed.test.ts` | is refused on every route where the run started with more in view |
| agent-runs-lists-and-notes | hidden types | `services/api/src/profile/agent-hidden-types.test.ts` | answers the same whether the pack had that pattern or not, and lists of the saved checks what a run of theirs would |
| agent-runs-lists-and-notes | hidden types | `ee/ask/src/agent-run/checked-list-ended.test.ts` | shows the fixed figures alone, with no read: %s |
| agent-runs-lists-and-notes | hidden types | `services/api/src/profile/agent-hidden-types.test.ts` | gives no checked list of the run once a type its checks found is hidden, and on the saved one no work figure and no count over what may no longer be read |
| agent-runs-lists-and-notes | derived links | `ee/ask/src/agent/plan.test.ts` | reads the keys of a view into the selection, and none of a derived relationship, another source or a repeat |
| agent-runs-lists-and-notes | derived links | `services/api/src/profile/ee-notes.test.ts` | leaves out a sentence that cites a derived link through the type |
| agent-runs-lists-and-notes | counts | `services/api/src/profile/ee-notes.test.ts` | are rebuilt through the mounted route with their sentences and no coverage line |
| agent-runs-lists-and-notes | counts | `ee/ask/src/case-summary/notes-rebuild.test.ts` | leaves out, silently, a sentence that states a member count, and sends no coverage line |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/agent-result-route.test.ts` | sends no used figure, coverage or cost for a person a type is hidden from under the same access, and keeps the states, the outcomes and the leads |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/run-status.test.ts` | answers no figure for a person a type is hidden from, under the same version of the access |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/saved-list-audience.test.ts` | answers the same fields and header shape whether one, ten or no checks are dropped, with no count of what was dropped and no total of the plan |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/saved-list-audience.test.ts` | recounts a read figure as the references still readable, never with a stronger label, and shows a fixed figure as stored |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/checked-list-display.test.ts` | recomputes the read figures of a check with a reference withheld, withholds its work, source and finding figures, and keeps every state |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/checked-list-display.test.ts` | shows no source, finding or work figure where every key is read, and keeps the states, the read and the fixed figures |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/save-stale.test.ts` | shows no source, finding or work figure where every reference is read, and keeps its states, read and fixed figures, and no limit as the cause of a stop |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/agent-result-route.test.ts` | never shows a count whose counted scope holds a withheld reference: the step and its outcomes are unknown, other steps keep their figure |
| agent-runs-lists-and-notes | counts | `ee/ask/src/agent-run/agent-result-route.test.ts` | drops a lead whose every reference is withheld and ranks the rest again; a new subject when the first is withheld |
| agent-runs-lists-and-notes | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| agent-runs-lists-and-notes | masked values | `services/api/src/profile/agent-start.test.ts` | reads with the bound actor, investigation, source and mask and the run's trace after the request's signal was aborted and its answer sent |
| agent-runs-lists-and-notes | masked values | `services/api/src/profile/ee-ai-reveal.test.ts` | is not copied without mask=false, or by a person who may no longer reveal |
| agent-runs-lists-and-notes | masked values | `services/api/src/masking/stores.integration.test.ts` | after an agent run and its saved checked list |
| agent-runs-lists-and-notes | conditions on a masked property | `services/api/src/ask/ask-runner.masked-condition.test.ts` | refuses it under the mask and reads nothing |
| agent-runs-lists-and-notes | conditions on a masked property | `services/api/src/ask/ask-runner.masked-condition.test.ts` | refuses it and asks the gate for nothing, without relying on the gate to see it |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/agent-result-route.test.ts` | answers CONFLICT with the reason record-no-longer-valid, and reads nothing, for each binding that changed, the resolved mask among them |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/checked-list-display.test.ts` | keeps each state, reason and fixed figure under a changed policy, mapping or mask, withholds every other figure, and does not say a binding changed |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/checked-list-display.test.ts` | keeps its states and the plan’s fixed figures, reads nothing and records no denied event: %s |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/saved-list-lifecycle.test.ts` | compares the policy and mapping versions on every display, the saver included, and never the mask it was saved under |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/saved-list-lifecycle.test.ts` | withholds every non-fixed figure for the saver and another reader alike after a policy or mapping change, drops no check for it and does not say so |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/saved-list-lifecycle.test.ts` | shows a list whose source was re-pointed as a changed binding, with no read of the gate |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/saved-list-lifecycle.test.ts` | answers the same not found when access is lost while the references are read, after one read and with no part of the list |
| agent-runs-lists-and-notes | access changed since | `services/api/src/profile/ee-notes.test.ts` | sends no sentence of a source since %s and reads nothing of what stands there now |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/case-summary/notes-rebuild.test.ts` | shows no sentence of an entry %s |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/case-summary/copy-route.test.ts` | refuses a token that is %s with ACCESS_DENIED and stores nothing |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/run-status.test.ts` | answers no figure for a run made under another version of the access, one made with no sign-in among them |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/run-status.test.ts` | withholds the counts of a step, with no sign, when the policy, the mapping or the mask no longer matches |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/continuation-describe.test.ts` | gives no description and no count when the source is no longer readable or a binding changed: SOURCE_UNAVAILABLE or CONTINUATION_UNAVAILABLE, one case per binding |
| agent-runs-lists-and-notes | access changed since | `ee/ask/src/agent-run/continuation-refuse.test.ts` | refuses a confirm or a decline when one binding changed, without deciding or reading, records the refusal and ends the run access-lost on the copy that owns it |
| saved-work | hidden types | `services/api/src/registry/packs-sweep.test.ts` | hold nothing of %s in what work saved before it was hidden now answers |
| saved-work | source grant | `services/api/src/investigations/saved-work-grant.test.ts` | answers a person who lost the grant as it answers an identifier that does not exist, changes nothing and records one refusal |
| saved-work | source grant | `services/api/src/investigations/investigation-list.test.ts` | leaves out the rows of a source the policy refuses, writes no audit event and reads no source |
| saved-work | source grant | `services/api/src/investigations/owned-views.test.ts` | never lists another person’s views, or those of a source the caller may not read |
| saved-work | source grant | `services/api/src/investigations/resume-and-read.test.ts` | answers it while the grant is held, and once it is removed answers as for an identifier that does not exist, with one denied event naming the source |
| saved-work | source grant | `services/api/src/identity/grant-parity.integration.test.ts` | is left out of the list, cannot be read or exported, and reads nothing |
| saved-work | role | `services/api/src/investigations/view-only-changes.test.ts` | is refused for a Viewer, changes nothing and records it |
| saved-work | role | `services/api/src/investigations/view-only-changes.test.ts` | answers %s |
| saved-work | hidden types | `services/api/src/investigations/hidden-types-reopen.test.ts` | holds nothing of the type: no node, edge, group, expansion, filter, and no word that anything was left out |
| saved-work | hidden types | `services/api/src/investigations/hidden-types-reopen.test.ts` | holds nothing of it after a view is restored, saved or deleted, or the status changes |
| saved-work | hidden types | `services/api/src/investigations/list-withheld.test.ts` | shows no generated title, starting entity or count of an %s investigation on that source, and all of the others |
| saved-work | hidden types | `services/api/src/investigations/view-names-withheld.test.ts` | answers the made title as the plain one on every answer that carries a name, and keeps what a person wrote |
| saved-work | hidden types | `services/api/src/investigations/list-cursor-version.test.ts` | ends the pages of %s once a rule hides something on a source |
| saved-work | derived links | `services/api/src/investigations/hidden-types-reopen.test.ts` | leaves out a derived edge whose support the person no longer sees, and keeps its ends |
| saved-work | counts | `services/api/src/investigations/counts-version.test.ts` | shows no count once %s |
| saved-work | masked values | `services/api/src/investigations/title-source.test.ts` | is shown as the type’s name when it was recorded as %s |
| saved-work | masked values | `services/api/src/investigations/stored-references.test.ts` | returns no raw value from the list or the read, and writes nothing back |
| saved-work | conditions on a masked property | `services/api/src/investigations/search-shown.test.ts` | finds no row by a value its title does not show, in the rows, the total or a page |
| saved-work | conditions on a masked property | `services/api/src/investigations/stored-references.test.ts` | answers no stored filter value of a property that is personal data now |
| saved-work | conditions on a masked property | `services/api/src/investigations/stored-references.test.ts` | drops a stored property filter that names a personal-data property, and keeps the others |
| saved-work | access changed since | `services/api/src/investigations/list-cursor-version.test.ts` | ends the pages of %s once %s |
| saved-work | access changed since | `services/api/src/investigations/access-narrowed.test.ts` | says so when %s, until the next accepted save, changed content or not |
| saved-work | access changed since | `services/api/src/investigations/changed-source.test.ts` | answers GET of the investigation (%s) with its state and case reference and nothing stored of the source |
| saved-work | access changed since | `services/api/src/investigations/changed-source.test.ts` | refuses %s with source-changed, stores nothing and reads nothing |
| saved-work | access changed since | `services/api/src/investigations/list-withheld.test.ts` | shows no generated title, starting entity or count of those rows, and a search finds nothing of them |
| saved-work | access changed since | `services/api/src/investigations/list-withheld.test.ts` | shows the plain title on a saved view of each of them |
| signed-and-deep-links | source grant | `services/api/src/identity/signed-links.integration.test.ts` | gives no access: after an accepted link, a source with no grant or a revoked one answers as an unknown entity does |
| signed-and-deep-links | source grant | `services/api/src/investigations/source-access.test.ts` | answers an open as a source that is not configured and as an entity the source does not hold: one status, one body, no read, no row |
| signed-and-deep-links | source grant | `services/api/src/investigations/source-isolation.test.ts` | refuses a request that names one source and %s, before any read or write |
| signed-and-deep-links | source grant | `services/api/src/investigations/source-isolation.integration.test.ts` | writes nothing for a reference that names the other source, and nothing when the second source times out, and leaves the first source’s rows as they were |
| signed-and-deep-links | role | `services/api/src/identity/signed-links.integration.test.ts` | judges nothing for a request with no session, no proof or no role, or one outside its bounds |
| signed-and-deep-links | hidden types | `services/api/src/investigations/hidden-types-open.test.ts` | answers the open of a type hidden since a link was accepted as an unknown entity, with no read and a denied event, for a signed link and a plain one |
| signed-and-deep-links | hidden types | `services/api/src/investigations/hidden-types-open.test.ts` | answers NOT_FOUND for the hidden type %s, reads nothing and makes no investigation |
| signed-and-deep-links | hidden types | `services/api/src/investigations/hidden-types-open.test.ts` | answers NOT_FOUND for a hidden type whose investigation is of a source that now points elsewhere, where no read could refuse it |
| signed-and-deep-links | hidden types | `services/api/src/identity/signed-links.integration.test.ts` | gives nothing of a type the mapping file hides: after an accepted link the open answers as for a type the mapping does not declare, with no read and a denied event |
| signed-and-deep-links | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| signed-and-deep-links | masked values | `services/api/src/masking/sweep.test.ts` | every read an investigator can make with every choice the mapping allows |
| signed-and-deep-links | access changed since | `services/api/src/identity/signed-links.integration.test.ts` | gives no access: after an accepted link, a source with no grant or a revoked one answers as an unknown entity does |
| signed-and-deep-links | access changed since | `services/api/src/investigations/hidden-types-open.test.ts` | answers the open of a type hidden since a link was accepted as an unknown entity, with no read and a denied event, for a signed link and a plain one |
| signed-and-deep-links | access changed since | `services/api/src/investigations/hidden-types-open.test.ts` | answers NOT_FOUND for a hidden type whose investigation is of a source that now points elsewhere, where no read could refuse it |

## Run once per epic

| Path | Concern | File | Test | Run |
|---|---|---|---|---|

## Pending

| Path | Concern | Missing |
|---|---|---|
| counts | hidden types | a recorded run on a Neo4j Enterprise server of the counts of a restricted person, `services/api/src/gate/hidden-reads.neo4j.test.ts` |
| derived-links | hidden types | a recorded run on a Neo4j Enterprise server of the derived routes of a restricted person, `services/api/src/gate/derived-visibility.neo4j.test.ts` |

## Not applicable

| Path | Concern | Why |
|---|---|---|
| expand | derived links | an expansion follows the stored relationships of the mapping only |
| counts | derived links | only stored relationships are counted |
| counts | conditions on a masked property | a preview and a coverage request take no condition, rank or filter |
| paths | derived links | a path search walks stored relationships only |
| patterns-and-templates | derived links | patterns and templates match stored relationships only |
| listings | conditions on a masked property | a listing takes no filter or condition on a property |
| outside-lookups | derived links | what is sent is made from the fields of one record, and no relationship is read |
| outside-lookups | conditions on a masked property | a preparation takes a record and a destination, and no condition or filter |
| exports | conditions on a masked property | an export request holds references and column names, and no condition or filter |
| evidence-packs | conditions on a masked property | a capture takes references, and a list takes a limit and a cursor |
| signed-and-deep-links | derived links | a link names one entity: its check reads no source, and the open it leads to reads that entity and follows no relationship |
| signed-and-deep-links | counts | a check answers an outcome alone, and the open it leads to counts nothing |
| signed-and-deep-links | conditions on a masked property | a link names an entity by its type and ID, and takes no condition, rank or filter |
