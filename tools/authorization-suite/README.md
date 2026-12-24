# Authorization suite

Names the test of each promise about who may read what, and shows that those tests would notice if a check were gone.

```bash
pnpm test:authorization
```

It runs every test the register below names as proved, each with the config its CI job runs it with, and the checks of
this package. It needs Docker.

The register has a cell for each read path and concern: proved (a file and a test title), run once per epic (with the
recorded run), pending (what is missing) or not applicable (why). `src/paths.ts` lists the paths, their routes and the
concerns. The tests of this package fail when:

- a cell has no row, or a row names no cell;
- a named test is gone, renamed or skipped, or its file holds a group that can be left out or a mark to run alone;
- a named file is run by no CI job or by more than one (the job that runs the mutants runs the named cases again and is
  not counted);
- a route of the application is on no read path and is not listed as releasing nothing, or is listed so and releases
  source data by its audit rule.

The routes come from the API's list of what each route records (`services/api/src/audit/route-rules.ts`). The test
beside it holds that list to the routes the application registers, and `pnpm test:authorization` runs it too; the
suite also fails on an operation of the contract that the list leaves out.

Sharing an investigation with another person is not built, so what a share shows has no case yet. A test fails when a
route or a table of shares appears.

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

The command exits 0 only when every mutant that ran is caught.

| Answer | Meaning |
|---|---|
| `CAUGHT` | every named case failed, with the failure the mutant records |
| `SURVIVED` | a named case still passes: no test holds the check |
| `ERROR` | the run says nothing about the check: the text to replace is not in the file exactly once, the changed file does not load, no case loads it, a case did not run or failed in another way, or the run took too long |

### Adding a mutant

Add it to `src/mutants.ts`: the source files and the exact texts to replace, and for each case its read path, file,
suite, title and the text of the assertion that fails when the check is gone. Each case is also a proved row of its
path. Choose a change that shows what the check protects. A
check that a second one repeats may only turn an answer into a refusal, which says less: test it on one layer alone,
with the gate called directly or the service over a stand-in gate.

Every cell the register fills needs a mutant: `pnpm test` in this package fails and names a cell none of whose tests a
mutant makes fail.

`pnpm test` in this package checks, without running a mutant, that each one still matches its source and names tests
that are there.

### What a run does differently

- Every workspace package that is normally loaded as built output is loaded from its source, so that a mutant of it
  takes effect without a build.
- The test runner's module cache is off. It is not keyed by the mutant, so with it on, one mutant's code is served to
  the next.

## Proved

| Path | Concern | File | Test |
|---|---|---|---|
| search | source grant | `services/api/src/identity/grant-parity.integration.test.ts` | answers $label as a source that is not configured, and reads nothing |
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
| search | derived links | `services/api/src/search/search-hidden-types.test.ts` | names with a hit that stays shown no derived rule that ends at a hidden type |
| search | counts | `services/api/src/search/search-hidden-types.test.ts` | leaves a restricted relationship type out of the evidence search, its pages, the counts and the context |
| search | masked values | `services/api/src/search/search-pii.test.ts` | finds an entity by a property that is not personal data while masked, with its personal-data properties masked |
| search | masked values | `services/api/src/search/search-policy.test.ts` | masks the rows for a person the policy masks, though the request asks for no mask |
| search | masked values | `services/api/src/masking/floor.test.ts` | reaches the handler of %s with the mask on, whether it was sent off, on or not at all |
| search | masked values | `services/api/src/masking/sweep.test.ts` | every read a viewer can make |
| search | masked values | `services/api/src/search/search-policy.test.ts` | masks the rows for a person who may reveal and has no reveal on record |
| search | masked values | `services/api/src/search/search-unreferenced.test.ts` | has its personal-data properties and its title masked as a node is, when the search asks for masking |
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

## Run once per epic

| Path | Concern | File | Test | Run |
|---|---|---|---|---|

## Pending

| Path | Concern | Missing |
|---|---|---|
| expand | source grant | a named test for a source the person holds no grant on |
| expand | role | a named test of what each role may do here |
| expand | hidden types | a named test for a person a type is hidden from |
| expand | derived links | a named test of a derived link that passes through something hidden |
| expand | counts | a named test of a count that could tell what is hidden |
| expand | masked values | a named test of a masked value in what is answered |
| expand | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| expand | access changed since | a named test of access that changes after something was made |
| counts | source grant | a named test for a source the person holds no grant on |
| counts | role | a named test of what each role may do here |
| counts | hidden types | a named test for a person a type is hidden from |
| counts | derived links | a named test of a derived link that passes through something hidden |
| counts | counts | a named test of a count that could tell what is hidden |
| counts | masked values | a named test of a masked value in what is answered |
| counts | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| counts | access changed since | a named test of access that changes after something was made |
| derived-links | source grant | a named test for a source the person holds no grant on |
| derived-links | role | a named test of what each role may do here |
| derived-links | hidden types | a named test for a person a type is hidden from |
| derived-links | derived links | a named test of a derived link that passes through something hidden |
| derived-links | counts | a named test of a count that could tell what is hidden |
| derived-links | masked values | a named test of a masked value in what is answered |
| derived-links | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| derived-links | access changed since | a named test of access that changes after something was made |
| entity-and-edge-reads | source grant | a named test for a source the person holds no grant on |
| entity-and-edge-reads | role | a named test of what each role may do here |
| entity-and-edge-reads | hidden types | a named test for a person a type is hidden from |
| entity-and-edge-reads | derived links | a named test of a derived link that passes through something hidden |
| entity-and-edge-reads | counts | a named test of a count that could tell what is hidden |
| entity-and-edge-reads | masked values | a named test of a masked value in what is answered |
| entity-and-edge-reads | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| entity-and-edge-reads | access changed since | a named test of access that changes after something was made |
| paths | source grant | a named test for a source the person holds no grant on |
| paths | role | a named test of what each role may do here |
| paths | hidden types | a named test for a person a type is hidden from |
| paths | derived links | a named test of a derived link that passes through something hidden |
| paths | counts | a named test of a count that could tell what is hidden |
| paths | masked values | a named test of a masked value in what is answered |
| paths | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| paths | access changed since | a named test of access that changes after something was made |
| patterns-and-templates | source grant | a named test for a source the person holds no grant on |
| patterns-and-templates | role | a named test of what each role may do here |
| patterns-and-templates | hidden types | a named test for a person a type is hidden from |
| patterns-and-templates | derived links | a named test of a derived link that passes through something hidden |
| patterns-and-templates | counts | a named test of a count that could tell what is hidden |
| patterns-and-templates | masked values | a named test of a masked value in what is answered |
| patterns-and-templates | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| patterns-and-templates | access changed since | a named test of access that changes after something was made |
| ask | source grant | a named test for a source the person holds no grant on |
| ask | role | a named test of what each role may do here |
| ask | hidden types | a named test for a person a type is hidden from |
| ask | derived links | a named test of a derived link that passes through something hidden |
| ask | counts | a named test of a count that could tell what is hidden |
| ask | masked values | a named test of a masked value in what is answered |
| ask | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| ask | access changed since | a named test of access that changes after something was made |
| assistant-and-summary | source grant | a named test for a source the person holds no grant on |
| assistant-and-summary | role | a named test of what each role may do here |
| assistant-and-summary | hidden types | a named test for a person a type is hidden from |
| assistant-and-summary | derived links | a named test of a derived link that passes through something hidden |
| assistant-and-summary | counts | a named test of a count that could tell what is hidden |
| assistant-and-summary | masked values | a named test of a masked value in what is answered |
| assistant-and-summary | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| assistant-and-summary | access changed since | a named test of access that changes after something was made |
| agent-runs-lists-and-notes | source grant | a named test for a source the person holds no grant on |
| agent-runs-lists-and-notes | role | a named test of what each role may do here |
| agent-runs-lists-and-notes | hidden types | a named test for a person a type is hidden from |
| agent-runs-lists-and-notes | derived links | a named test of a derived link that passes through something hidden |
| agent-runs-lists-and-notes | counts | a named test of a count that could tell what is hidden |
| agent-runs-lists-and-notes | masked values | a named test of a masked value in what is answered |
| agent-runs-lists-and-notes | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| agent-runs-lists-and-notes | access changed since | a named test of access that changes after something was made |
| saved-work | source grant | a named test for a source the person holds no grant on |
| saved-work | role | a named test of what each role may do here |
| saved-work | hidden types | a named test for a person a type is hidden from |
| saved-work | derived links | a named test of a derived link that passes through something hidden |
| saved-work | counts | a named test of a count that could tell what is hidden |
| saved-work | masked values | a named test of a masked value in what is answered |
| saved-work | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| saved-work | access changed since | a named test of access that changes after something was made |
| exports | source grant | a named test for a source the person holds no grant on |
| exports | role | a named test of what each role may do here |
| exports | hidden types | a named test for a person a type is hidden from |
| exports | derived links | a named test of a derived link that passes through something hidden |
| exports | counts | a named test of a count that could tell what is hidden |
| exports | masked values | a named test of a masked value in what is answered |
| exports | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| exports | access changed since | a named test of access that changes after something was made |
| evidence-packs | source grant | a named test for a source the person holds no grant on |
| evidence-packs | role | a named test of what each role may do here |
| evidence-packs | hidden types | a named test for a person a type is hidden from |
| evidence-packs | derived links | a named test of a derived link that passes through something hidden |
| evidence-packs | counts | a named test of a count that could tell what is hidden |
| evidence-packs | masked values | a named test of a masked value in what is answered |
| evidence-packs | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| evidence-packs | access changed since | a named test of access that changes after something was made |
| outside-lookups | source grant | a named test for a source the person holds no grant on |
| outside-lookups | role | a named test of what each role may do here |
| outside-lookups | hidden types | a named test for a person a type is hidden from |
| outside-lookups | derived links | a named test of a derived link that passes through something hidden |
| outside-lookups | counts | a named test of a count that could tell what is hidden |
| outside-lookups | masked values | a named test of a masked value in what is answered |
| outside-lookups | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| outside-lookups | access changed since | a named test of access that changes after something was made |
| listings | source grant | a named test for a source the person holds no grant on |
| listings | role | a named test of what each role may do here |
| listings | hidden types | a named test for a person a type is hidden from |
| listings | derived links | a named test of a derived link that passes through something hidden |
| listings | counts | a named test of a count that could tell what is hidden |
| listings | masked values | a named test of a masked value in what is answered |
| listings | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| listings | access changed since | a named test of access that changes after something was made |
| signed-and-deep-links | source grant | a named test for a source the person holds no grant on |
| signed-and-deep-links | role | a named test of what each role may do here |
| signed-and-deep-links | hidden types | a named test for a person a type is hidden from |
| signed-and-deep-links | derived links | a named test of a derived link that passes through something hidden |
| signed-and-deep-links | counts | a named test of a count that could tell what is hidden |
| signed-and-deep-links | masked values | a named test of a masked value in what is answered |
| signed-and-deep-links | conditions on a masked property | a named test of a filter, a rank or a condition on a masked property |
| signed-and-deep-links | access changed since | a named test of access that changes after something was made |
| oversight | source grant | oversight is not built |
| oversight | role | oversight is not built |
| oversight | hidden types | oversight is not built |
| oversight | derived links | oversight is not built |
| oversight | counts | oversight is not built |
| oversight | masked values | oversight is not built |
| oversight | conditions on a masked property | oversight is not built |
| oversight | access changed since | oversight is not built |

## Not applicable

| Path | Concern | Why |
|---|---|---|
