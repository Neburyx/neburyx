# Authorization suite

Shows that the tests of who may read what would notice if a check were gone.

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

## Adding a mutant

Add it to `src/mutants.ts`: the source files and the exact texts to replace, and for each case its file, suite, title
and the text of the assertion that fails when the check is gone. Choose a change that shows what the check protects. A
check that a second one repeats may only turn an answer into a refusal, which says less.

`pnpm test` in this package checks, without running a mutant, that each one still matches its source and names tests
that are there.

## What a run does differently

- Every workspace package that is normally loaded as built output is loaded from its source, so that a mutant of it
  takes effect without a build.
- The test runner's module cache is off. It is not keyed by the mutant, so with it on, one mutant's code is served to
  the next.
