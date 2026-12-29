# Architecture checks

Several checks run with the unit tests (`pnpm test`, and in CI the `unit` job, which runs the same tests as three jobs, `pnpm test:unit:web`, `pnpm test:unit:api` and `pnpm test:unit:rest`, so each has the cores of its runner; the sign-in tests are not among them and run in the `identity` job) and fail the build when code breaks a structural rule.
The first lives in `tools/workspace-checks/src/architecture/` and reports the file, line and import that breaks the
rule. The second, [no domain words in code](#no-domain-words-in-code), lives in `tools/workspace-checks/src/domain-words/`
and reports the file, line and word. The [web client rules](#the-web-client) are a third group, in the same folder as the first. A fourth, [test containers](#test-containers), reports a container started without the retry helper. A fifth, [pattern events](#pattern-events), reports a statement that changes or removes one. A sixth, [audit routing](#audit-routing), reports an audit event or sink that is not accounted for. A seventh, [the assistant sends no traces](#the-assistant-sends-no-traces), reports a way around the guard on the tracing variables. An eighth, [no schema changes of a source](#no-schema-changes-of-a-source), reports a statement that creates, changes or drops an index or a constraint. A ninth, [saved checked lists](#saved-checked-lists), reports a list saved anywhere but its route. A tenth, [one question about a source](#one-question-about-a-source), reports a policy asked about a source anywhere but the one resolver. An eleventh, [the register of caches](#the-register-of-caches), reports a collection that outlives a call and does not say how it follows a change of access. A twelfth, [a version in every list cursor](#a-version-in-every-list-cursor), reports a cursor bound to no version of the person's access.

## No way around the gate

Every source read goes through the gate. The check reads imports: a file in `services/`,
`packages/` or `apps/` may import these only where the table says.

| Import | Allowed in |
|---|---|
| the `neo4j-driver` package or a subpath | `services/api/src/sources/` |
| a module under `services/api/src/sources/` | `services/api/src/gate/` and `services/api/src/sources/` |
| the gate's executor modules: `gate/executor.ts`, `gate/execute.ts`, `gate/deps.ts`, and the two that take an executor to build a gate, `gate/gate.ts` and `gate/assemble.ts` | `services/api/src/gate/` and `services/api/src/sources/` |

- Test files (`*.test.*` in any scanned extension), `services/api/src/testing/`, the `testing/` folders of `tools/ask-eval/src` and `tools/summary-suite/src`, and `packages/test-neo4j/` (the package the Neo4j tests use to reach their server) are exempt, because they fake or seed the
  outside world. Production code may not import or re-export them.
- A re-export of a restricted module is allowed only in a restricted module, so `gate/types.ts` cannot pass `executeRead`
  on. Re-exports read: `export … from`, `export *`, an import followed by `export { x }`, `export default x`, `export = x`, an
  exported constant that is just the binding or a property of it, `module.exports = x`, and an exported type written with an
  inline `import('…')`.
- Routes use the `Gate` they are handed, through the types `Gate`, `GateRequest` and `GatePage`. Outside `gate/` and `sources/`, production code can reach the gate only through the module that exports `createSourceGate` (next section).
- A relative specifier names a file when it carries an extension (`./sources.js` is a file next to a folder `sources/`, not
  the folder), a folder when it ends in `/index` (with or without an extension), and either when it has no extension; the
  check reads an extensionless specifier whichever way is stricter for the rule at hand.
- Reads: `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs`. Static imports, type-only imports, inline type
  imports (`import('…')` in a type, also `typeof import('…')`), `import x = require('…')`, `export … from`, and `import()`
  and `require()` with a literal specifier. A query or fragment on a relative specifier is ignored.

Plain values are made in `services/api/src/sources/plain-values.ts`, on the way out of the adapter: the gate and the normalizer never see a driver object, and a value the adapter does not know becomes `{ $type: 'unsupported' }`, not the raw value.

A profiled template (its Cypher starts with `PROFILE`, declared with `profile` and only for system templates) is a read like any other: it runs in a read transaction through the same executor, so the zones above are unchanged, and the plan comes back in the executor's outcome to the template's `normalize`.

When a new place must build the gate with the adapter, change the zones in `adapter.ts`, so the change is visible in review.

## The system principal and the system runner

`createSourceGate` builds the gate and the Neo4j executor from the mapping, and returns the user `Gate` (which has `run` only), a separate
system runner and a `close()`. Routes receive only the `Gate`; the system runner goes to the startup check, the scheduled ping and the schema reads of `neburyx init`. Two rules
keep the capabilities where they belong (`tools/workspace-checks/src/architecture/gate-capabilities.ts`):

| Import | Allowed in |
|---|---|
| the system-principal module, `gate/system-principal.ts` | `services/api/src/gate/` |
| the module that exports `createSourceGate`, `gate/source-gate.ts` | `services/api/src/gate/`, `services/api/src/start.ts`, `services/api/src/source-test/command.ts` (the `test-source` command builds its own gate and uses only the `Gate` it returns) and `services/api/src/init/command.ts` (the `init` command builds its own gate and runs its fixed schema reads through the system runner, so it needs no application database) |

Test files (`*.test.*`) and `services/api/src/testing/` are exempt, as above. A re-export of either module is never allowed, even from a file
that may import it, so `gate/types.ts`, `start.ts`, `source-test/command.ts` and `init/command.ts` cannot pass the system principal or the system runner on. Both rules read the same
imports and re-exports as the adapter check, in the folders `services/`, `packages/` and `apps/`, and report the file, line and import.

## The write probe

The product reads. The one place that writes is the opt-in write probe of `neburyx test-source --write-probe`: it opens its own driver, runs `CREATE ()` in a write
transaction and always rolls it back (see the probe's module, `services/api/src/sources/write-probe.ts`). It does not go through the gate, so three rules confine it:

| Rule | Import | Allowed in |
|---|---|---|
| `adapter-access` | the one module under `services/api/src/sources/` that a file outside `gate/` and `sources/` may import: `sources/write-probe.ts` | `services/api/src/source-test/command.ts` (one exception in `adapter.ts`; every other `sources/` module is still reported there) |
| `write-probe` | `sources/write-probe.ts` | `services/api/src/source-test/command.ts` only. A file under `gate/` or `sources/` is reported too, and the command never re-exports it |
| `test-source-command` | the command module, `services/api/src/source-test/command.ts` | `services/api/src/cli.ts` only, with no re-export |
| `init-command` | the command module, `services/api/src/init/command.ts` | `services/api/src/cli.ts` only, with no re-export |

The tester takes the probe as an optional function whose type is declared in `source-test/probe.ts`, so it imports nothing from `sources/`; the route builds its tester without
one. Test files and `services/api/src/testing/` are exempt, as above, and static, type-only and dynamic imports and every form of re-export are read the same way.
`services/api/src/sources/readonly.test.ts` adds a scan: no file of the adapter names a write access mode or a managed or one-shot query method, and `commit` is among
those words; only the probe's module is exempt from the write access mode, and it is checked instead for the absence of `commit` and the managed and one-shot methods.

## What a statement may contain

A template's statement is fixed text with markers; the gate writes in only names from the source's allowlist, each quoted by the one helper (`quoteName`), and every other value is a parameter. The template catalog refuses, when it is built, a template whose declaration does not match its statement: a marker for an entity type, a relationship type or a stable ID that no declared parameter backs; a gate-filled parameter used and not declared; and, for a template that repeats a branch for each target of a list, a branch marker that is not used exactly once for that list, a branch text that holds anything but the label and property placeholders, a statement without an enclosing `LIMIT $limit + 1`, or no `usedProperties` naming the targets. A target that is not an allowlisted pair of entity type and property, or that appears twice, makes the request `INVALID_REQUEST` before any read.

A search branch also returns the entity type of its target as a parameter, never as text in the statement: the gate writes `$branchEntityTypes[i]` for the branch at position `i` and fills `branchEntityTypes` itself with the entity types of the validated, allowlisted targets in branch order. The name is reserved: a template may not declare it in its parameter schema or read it in its own Cypher, so a request cannot set it. A search template that pages reads after the cursor in element ID order (`ORDER BY elementId(…)`, with the keyset predicate on `$cursor`) in every branch and in the union; the type-ahead prefix read is the one search template that is not paged, and neither its branches nor its statement may read `$cursor` or sort.

The relationship context template is declared the same way: its Cypher is exactly the one `@relatedContext(hits)` marker, it is not paged, it names its stable-ID indexes and its empty case, and it lists its two parameters (the hits and the exact matches) as lists of references, whose keyed stable IDs the gate reads back from their tokens before the parameters are checked. The gate writes one branch for each mapping row that joins an entity type of one list to a type of the other, `out` before `in`, each binding both ends by their stable ID before the relationship pattern, and fills `contextBranches` itself (the name is reserved like `branchEntityTypes`). The statement returns the positions of the hit and of the exact match, the relationship type and the direction, at most one row for each hit, and no property value.

The shared-attribute template is declared the same way: its Cypher is exactly the one `@sharedAttribute(attributeType)` marker, its schema has the anchor's entity type, the attribute's entity type and the relationship type as text (declared as entity and relationship parameters), it reads its anchor by a reference, it is not paged and says that a cut means a lower bound, it names the stable-ID index and the properties it uses, and its schema has neither a limit nor a count cap, which the gate fills. The gate writes the statement from the one mapping row that joins the anchor's type to the attribute's type by the relationship type: every name is quoted from the allowlist, the stop-list property comes from the derived rules over the same types, and every request value is a parameter. The anchor's attribute nodes and the pairs it reads are bounded by `$countCap + 1`, the matches by `$limit + 1`, and the evidence shown for a match by a fixed number.

The linked-entities template is declared the same way: its Cypher is exactly the one `@linkedEntities(targetType)` marker, its schema has the anchor's entity type and the target's entity type as text and the relationship types as a list (declared as entity and relationship parameters), it reads its anchor by a reference, it is not paged and says that a cut means a lower bound, it names the stable-ID index and the properties it uses, and its schema has neither a limit nor a count cap, which the gate fills. It also declares its hop parameter and the most hops it reads; the gate refuses a request for more than the lower of that and the source's `max_hops` with `QUERY_BUDGET_EXCEEDED` and the cap in `details.maxHops`, and the catalog refuses a declaration whose parameter is not a whole number in its schema or whose maximum is outside 1 to 4. The gate writes the statement from the mapping rows of the listed relationship types: every name is quoted from the allowlist, the direction is the request's or the one the anchor's type has in the rows, and every request value is a parameter; the statement has no variable-length pattern. The anchor's neighbors, the second steps and the relationships counted around each intermediate entity are bounded by `$countCap + 1`, an intermediate entity with more relationships than `$countCap` is not traversed, and the matches are bounded by `$limit + 1`.

The count each of the two pattern templates reads before it runs (the heavy-operation estimate) is declared with the same shape and `count: true`: it is a built-in template of its own (`shared-attribute-count`, `linked-entities-count`) that is not in `PRESET_TEMPLATES`, has no name or description, and is never named by a route, a list or a preset. Its statement is written by the gate from the mapping, stops at `$countCap + 1`, and returns a count and flags only. The checks above apply to it unchanged, and the fuzz closed set holds its statements.

A template a pattern can bind (`PRESET_TEMPLATES`) is listed to clients by `GET /v1/templates`, so the catalog refuses, when it is built, one that has no `name` or no `description`; the list names only the templates the catalog the gate validates against has and allows for the source, and reads no source.

A pattern definition is defined once, in `packages/contracts/src/pattern.ts`: a workspace check fails when any other file in `apps`, `packages`, `services`, `tools` or `ee` builds an object schema with a step key (`arrivesAt`), so the API and the web import the one definition. `POST /v1/patterns/validate` and `POST /v1/patterns/preview` read no source: they answer from the mapping and the definition, so they are on the list of routes that read no source of the fuzz completeness test, the cancellation suite and the concurrency suite, with the reason, and they are counted by the rate limiter as coverage is. `POST /v1/patterns/run` reads the source through the gate, so it is on the other lists: it has a case in the cancellation routes test and the cancellation suite, a reason in the concurrency suite (the slot is the gate's), an entry in the rate routes test (counted once) and in the response sweep and the contract check, and a case, `pattern:run`, in the closed-set builder of the fuzz suite, whose pattern statements are a sample and not every statement the compiler can write. Its request holds `definition` as an object and restates no step schema. `POST /v1/patterns/{id}/run` reads the source only through the same two services, so it is on the same lists (a case in the cancellation routes test, a reason in the concurrency suite, the rate routes test, the response sweep, the contract check and the case `saved-pattern:run` of the closed-set builder, which writes no statement of its own).

The edge template is declared the same way: its Cypher is exactly the one `@edgeLoad(type)` marker, its schema has the edge type, the two entity types and the stable ID as text, it is not paged and says that a row beyond its limit means a duplicate, and it names the index of the relationship's `stable_id` property and the properties it uses. The gate writes the statement from the one mapping row that joins the two entity types by the edge type and holds a `stable_id`, each name quoted by `quoteName`, and refuses a request that names no such row before any read.

The batched reads of entities and of stored edges (`entity-load-many`, `edge-load-many`) are declared as bounded reads of a list: the template names the list parameter that bounds it (`boundedBy`), declares `rows: 'bounded'`, is not paged, and its schema has that parameter as a list (the catalog refuses a template that does not). The schemas themselves hold the list to at most 100 elements, each a strict object; the entity read's elements are references, whose keyed stable IDs the gate reads back from their tokens before the parameters are checked, and every one names the entity type of the read. The gate refuses, before any read, a list longer than the limit of the request, so a row is never cut. The statement is fixed text with the same markers as the single read (`@entity`, `@stableId` or `@edgeLoad`, written from the allowlist, the list name a plain name the template declares); the stable IDs are elements of a list parameter, matched as text and as the integer they may be, and each ID reads at most two nodes or relationships through the index and answers its first by element ID, so no neighborhood is read. Both statements carry an index seek hint, so the planner never scans the index or starts from an end whatever the statistics say; the hint needs the range index on the stable ID property, which the gate checks before the read when it can list the indexes (a source with only a text index on that property is refused by the server when the list cannot be read, so the request answers `INTERNAL_ERROR` and never answers as missing). Each row names its position in the list (inside it, increasing, none twice, or the read is refused) and whether another record has the ID; the normalizer reads each row as the single read does, and the redact stage and the audit event are those of a single read.

The catalog also refuses a template that does not say what its row limit means. A paged template declares nothing more; one that is not paged declares exactly one of `rows: 'one'` (a single aggregate row), `rows: 'bounded'` (a read whose rows its input bounds, so a row beyond the limit is refused), `cutMeans: 'duplicate'` (a second row means a second record with the same stable ID) or `cutMeans: 'lowerBound'` (the rows are the first ones of more, and the count is a lower bound). A read of a template that is not paged and declares no `cutMeans` that returns more rows than its limit is refused as `INTERNAL_ERROR` (tagged `read-cut` in the log), audited, with no row returned, so no list is ever cut short silently.

The gate's index guard reads the schema through the system runner only, with the one fixed `schema-indexes` template, for a template that declares `indexNeeds`; the reader the gate hands out (`IndexReader`) runs nothing else, and only for a principal the policy allows, whatever the source's last check showed. The `Gate` itself has the one member `run`.

The paged expand read takes an optional time window the same way. The window is two instants, `windowFrom` and `windowTo`, given together or not at all, and they are parameters: the statement compares each relationship's own `observed_at` property (a name from the mapping allowlist, quoted by `quoteName`) with them and never writes a date into the text. A relationship type with no `observed_at` in the mapping is not filtered, and the answer says so. The count form of the read takes the same two parameters. The three window comparisons (expand, shared-attribute and linked-entities) are written by the one module `gate/templates/window-condition.ts`. See [Filtered expansion](filtered-expansion.md).

Every statement that finds an element by its stable ID names the index in a `USING INDEX SEEK` hint: the entity and edge reads (single and batched), the anchors of the expand, degree, shared-attribute, linked-entities, pattern, shortest-paths, derived and aggregate statements, and the per-row lookups of the relationship context. The hint keeps the planner from scanning the index when the server has no statistics of it (a fresh index, or one filled after the last sample), so whether a read seeks does not depend on a state the server fills in the background. A hint does not protect a read whose index is gone, so the gate's index guard refuses such a read first. When the source will not list its indexes the statement is sent as it is, for a single read as for a batched one: with no index at all the server answers with a warning and a scan, and with a TEXT index only it fails, which the person sees as the gate's mapped error `INTERNAL_ERROR` with the reason `read-failed` (audited), never as the server's own text. A check (`gate/stable-id-seek.test.ts`) renders every template of the catalog and fails for a lookup with no hint.

A property of a node or a relationship that a condition reads, in a match that already has an anchor, is written `coalesce(x.property)` and not `x.property`. The two have the same value, but a plain read lets the planner start the match from an index on the property and join to the anchor instead of expanding from it, and on Neo4j 5.26 a plan driven from an index by a negated type test returned rows missing the elements that have no value for the property (one row short in an expand, a short count in an aggregate), with or without statistics. The wrapped read cannot be served by an index. This holds only while the planner does not see through the wrapper, and it was measured on 5.26 only: a check (`gate/predicate-reads.test.ts`) fails for a direct read in such a condition, and two Neo4j tests are the guard, to be rechecked on every Neo4j upgrade, `gate/anchor-seek.neo4j.test.ts` (every anchor statement seeks on a database with no index statistics) and `gate/index-oracle.neo4j.test.ts` (every template returns the rows of the same data with the indexes dropped, with and without statistics). The lookups that a seek hint serves are the one exception: the hint needs the direct read. The wrapper has a measured cost, accepted: against the statements before it, on a 100,000-relationship node (5.26.33, median of three runs of the refined-read benchmark, same db hits), the pages ranked by a relationship property and the loose-filter page are 15 to 19% slower at p50, a page ranked by a neighbor property about 7%, while the page with no filter, most recent first, is 31% faster at 100,000 and 77% faster at 10,000.

A file query is the one read whose statement is not written by the code: its text is the query of an intent in the operator's Ask folder, never text of a request or of a template (the template's own Cypher is empty, and the catalog refuses any other template that has none). The gate finds it by the request's source and the intent's name, so a query runs only for the source whose folder holds it; checks it again (the clause allowlist and the names of its parameters, and the SHA-256 the folder holds for it); and sends it with the request's values, as text, as its only parameters. The read is a read transaction on the source's database, with the source's `max_page` as its row cap and its timeouts; the gate's limit is the only limit the request can have. A result is refused, before any row is returned, unless every column is a node or a relationship of the source's mapping, and the distinct nodes and relationships of a whole result may not pass the source's `heavy_op_threshold`; the adapter never converts a data map that holds a `$type` key, so a query cannot build a node. A read transaction allows `LOAD CSV` and read procedures; only the clause check stops them, so it is not optional. The audit event of a run holds the intent's name and the hash of its query, never a value.

The checks read the code. The [input fuzz suite](fuzz-suite.md) tests the same rule at run time: it sends hostile requests and shows that every statement the executor sees is a fixed template with allowlisted names, except the file query, which has no route of its own and whose statement is the folder's text.

## Community code never imports `ee/`

`ee/` holds the code of sign-in, policy, audit, evidence packs and AI. It is open source and ships in the one image, but Community code never depends on it: `ee/` plugs in through the contract Community defines (`ProfileExtension` in `packages/contracts`) and the registry in `services/api/src/profile/`.

| Rule | Reported |
|---|---|
| `open-core` | A production file under `services/`, `packages/`, `apps/`, `tools/` or `deploy/` that imports a path inside `ee/`, or a package named `@neburyx/ee-*`, in any form: static, type-only, side-effect, `import()` or `require()` with a literal, `export … from`, `export *` |
| the workspace check | A package outside `ee/` that lists an `@neburyx/ee-*` package in `dependencies`, `peerDependencies` or `optionalDependencies` |

- Test files (`*.test.*`), `services/api/src/testing/`, `tools/ask-eval/src/testing/`, `tools/concurrency-suite/src/testing/`, `tools/evidence-suite/src/testing/` and `tools/summary-suite/src/testing/` are exempt, as in the other checks, and so is `devDependencies`: a test of the real extension in `services/api` uses `@neburyx/ee-ask` that way. A production file next to a test file is still reported.
- Four files may import `ee/`: `deploy/docker/entrypoint.mjs`, the entry script of the image, `tools/dev/entry/enterprise-entry.mjs`, the one `pnpm dev` starts the migrate step and the API through, `tools/ask-eval/entry/ask-eval-entry.mjs`, which hands the classifier of the enterprise code to the evaluation tool, and `tools/summary-suite/entry/summary-eval-entry.mjs`, which hands the summarizer of the enterprise code to the summary evaluation command. The first two register the loader of the enterprise code; the rest of `deploy/` and `tools/` is scanned like any other folder. The scripts are exempt by name, not by folder.
- `ee/` code is scanned by the other checks that apply to it: the adapter and gate-capability checks read `ee/` (so it cannot import the Neo4j driver, `sources/`, the gate's executor or the system principal), the test container check reads it, and the domain-word check reads `ee/ask`. `ee/` code may import the types of Community packages.
- The check reads literal specifiers. A specifier built at run time cannot be read, like the cases in [What the checks cannot see](#what-the-checks-cannot-see); review covers it.
- Fixtures: one tree for each import form and exemption under `tools/workspace-checks/fixtures/architecture/ee-*`.

### The imports of the AI packages

The `ai-imports` check (`tools/workspace-checks/src/architecture/ai-imports.ts`, run by its test on the real tree) gives each package of `ee/` a short list of the packages its production files may import, besides its own files and Node built-ins. Inside `ee/ask`, the agent's folders (each folder directly under `ee/ask/src` whose name starts with `agent`, matched on a directory boundary, so a new file or folder is covered with no edit) have a narrower list: `@neburyx/contracts`, `@neburyx/ee-assistant-agent` (the host dispatch and its tools), `@neburyx/ee-audit`, `pg` and `zod`. No model runtime, provider, agent framework, Neo4j driver or path into the API. A relative import that leaves those folders may reach only the provider-free seams the check names: the types of `ee/ask/src/assistant/thread-store.ts`, `ee/ask/src/assistant/analysis-input.ts` with the projection folder it imports, and `ee/ask/src/assistant/thread-delivery.ts`, which stores the event of a delivery. The code that composes the agent with the settings of the extension (`ee/ask/src/compose-agent.ts`) is outside the folders and keeps the rules of `ee/ask`. A report names the file, the line, the import and the rule.

## The vendored libraries

The `kit-imports` check (`tools/workspace-checks/src/architecture/kit-imports.ts`) fails when a file imports `@neburyx-kit/graph-analysis` (a library of the [Neburyx Kit](https://github.com/Neburyx/neburyx-kit)), with one exception, or `@neburyx-kit/screening` from outside `services/api/src`; it also fails on the `testing` entry of `screening` in a file that is not a test file, on a path inside either package, and on a manifest that names `graph-analysis`, or `screening` other than the manifest of `services/api`. `graph-analysis` is loaded at run time only through `agent-kit`. The one exception is for tests: the test files under `ee/ask/src/assistant/projection/` may import its package entry (the analysis runner), to prove that a projection fits the runner the analysis tools use, and the manifest of `ee/ask` may name it as a development dependency only, never as a production one. A non-test file of that folder, a test file elsewhere, the `testing` entry, another manifest and a production dependency are all refused, and the check has a test for each. `services/api` imports `screening` to check the lists an operator approves.

No file uses a starter-tool factory of `agent-kit`, with three exceptions. `ee/assistant-agent/src/host-dispatch.ts` may use `createToolSet`: it assembles the tools the host supplies, so the other factories stay banned in it. `ee/assistant-agent/src/starter-specs.ts` may use `createGetElementsSpec`, `createSearchEntitiesSpec`, `createExpandToolSpec` and `createPathToolSpec`, which are pure descriptions of a tool (descriptor, schema, parameters, result) that do no I/O; every read they describe runs through the host dispatch and its gate reader. `ee/assistant-agent/src/starter-analysis.ts` may use the four analysis tools (`createFindCyclesTool`, `createRankAndGroupTool`, `createFlowSummaryTool`, `createSharedIdentifiersTool`) and `createStarterAnalysisRunner`, the factory of the runner that serves them: the runner and its registry of algorithms are agent-kit's own, so the module writes no algorithm, and `@neburyx-kit/graph-analysis` stays reached only through agent-kit. Every other factory (including `createScreenListTool`) stays banned in each of the three files, each factory of the three exceptions is banned in every other file, `ee/ask` imports nothing from `@neburyx-kit/agent-kit` and the tool catalogue nothing from the libraries, and the check has a test for each. The AI code of `ee/ask` imports only `@neburyx-kit/contracts` (the types and checks of a projection) and the libraries its model adapters use, nothing from the other kit libraries: it reaches the dispatch and the analysis settings through `@neburyx/ee-assistant-agent`, whose loader clears the tracing variables first.

`ee/assistant-agent/src/analysis-installer.ts` builds the analysis tools through `starterAnalysisTools` and registers them on the host dispatch; it imports types of the library only and no factory, which this check keeps true.

The runner of the analysis tools that tests build for themselves (`analysisRunnerForTest`, any settings, a clock and a worker module of the test's own, outside the process's one runner) is not on the main entry of `@neburyx/ee-assistant-agent`: it is exported by the `@neburyx/ee-assistant-agent/testing` subpath, from the package's module `src/testing.ts`, which holds only test helpers. The check (`tools/workspace-checks/src/architecture/agent-testing-entry.ts`) reads the production files of `ee/*/src` and `services/api/src` and reports an import, a type import, a re-export or an `import()` of that subpath; in `ee/assistant-agent` it also reports a production module that imports `src/testing.ts` (the main entry re-exporting it among them) and the name of the helper written in any of its production modules but that one. Test files and the test-support folders (`ee/ask/src/testing/`, `services/api/src/testing/` and `ee/assistant-agent/src/testing/`) are exempt; a test of the package (`src/entries.test.ts`) requires that the main entry has no such name and that the subpath exports the helper alone.

## What is scanned

The adapter check reads files under `services/`, `packages/`, `apps/` and `ee/`. The [open-core rule](#community-code-never-imports-ee) reads `services/`, `packages/`, `apps/`, `tools/` and `deploy/`.
The adapter, gate-capabilities and web-client checks do not parse a file whose text cannot hold what they look for: each has a pattern of the words a violation needs (a folder or module name, `cytoscape`, `fetch`, a query keyword) and a file holding none of them, and no escape sequence that could spell one (`\u0065`, `\x65`, an octal escape), is skipped. The real-tree tests of the first two and of the web-client check run in one file (`src/architecture/real-tree.test.ts`) that reads the tree once and parses a file for both import checks once; the limit on those tests is set from measurements, with the figures, in that file.
Both skip `node_modules/`, `dist/`, `dist-ux/` (the build of the browser tests) and `.git/` folders and do not follow symbolic links (a scanned folder that is itself a
link is skipped). A requested folder the repository does not
have is skipped; any other failure, such as a file or a parent folder that cannot be read, fails the check.

## What the checks cannot see

They read imports, not calls. They cannot see:

- a specifier built at run time, an absolute path or `file:` URL, or a path alias or package `exports` mapping that points
  into a restricted folder;
- a loader called some other way than `require('…')` or `import('…')` (for example `module.require(…)`, or `require`
  stored under another name);
- an executor or adapter handed to a function that declares only a structural type;
- a value forwarded some way other than the listed re-exports (a local copy exported later, a function that wraps a
  restricted one, a class that extends one).

Review covers those. The gate has one place that builds it, and the checks keep the modules that hold the executor closed.

The node search branches (`entity-search`, `entity-search-prefix`, `entity-related`, `relationship-evidence` and the facet probes of `search-facets`) are not covered by the two string checks above: they have no anchor, read properties on purpose and are not hinted, so their plans can depend on index statistics in the same way. The oracle suite runs them on its data, with and without statistics and with the indexes dropped, and requires no scan and the oracle's rows; that is a test of the fixture's data, not a guarantee for every graph, and stays a known residual risk.

## No domain words in code

No entity type, label, relationship type or property key of a shipped domain pack appears as a string literal in
`services/api`, `apps/web` or `packages/contracts`. Domain wording belongs in a pack under `domain-packs/`, so one image
serves any domain with no code change.

**What it reads.** Every `domain-packs/*/neburyx.yaml`: each entity `type`, `label` and `stable_id`; each relationship
`type`, `stable_id` and `observed_at`; every property named in `search`, `pii`, `filterable`, `sortable`, `reference`, `evidence` or
`key_properties`; the `property` and `observed_at` of each `degree` entry; the `state_property` and the `stop_list_property`; and the property names inside `title` placeholders.
Preset and rule ids and names, the vocabulary, source ids, addresses, credential variable names and link templates are not
identifiers. If no pack is found, a pack file is missing, is not valid YAML or has another shape, or a pack yields no
identifiers, the check fails and names the file; it never passes for nothing.

**What counts as a match.** A string literal, or a template literal with no substitutions, whose whole value equals an
identifier, compared exactly and with the same case. A phrase that only contains the word ("account settings") is not a match.
Quoted object keys, element accesses such as `row['x']`, JSX attribute values and import specifiers are string literals and
are matched; a JSX attribute value is read after its numeric and basic named character references (`&#100;`, `&amp;`) are decoded. Tests and fixtures are scanned too, so a test holds no pack name and reads names from the packs. The check reads
`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` files in the three directories, skips `node_modules/`,
`dist/`, `dist-ux/` and `.git/`, and does not follow symbolic links.

**When it fails.** Each line gives the file and line, the word, and what the word is in which pack. Rename the literal, move
the wording into a pack (and read it from there), or, for a word the product itself uses, add it to the allowlist with a reason.

**The allowlist.** `tools/workspace-checks/src/domain-words/allowlist.ts` lists a word and the reason for it. It holds only
words that are ordinary in code or part of the product's own vocabulary, such as a property called `name`. An entry may name
the files (paths from the repository root) that alone may hold the word; in any other scanned file it is still reported. Use
that for a word of one screen's copy that a pack also uses; an entry with no files allows the word everywhere. Its tests require
a reason on every entry, no repeats, that each word is an identifier of a shipped pack, and that the scanned code still uses
each word as a literal, in each file an entry names, so an entry that nothing uses has to be removed.

**Instruction text.** A second scan, `tools/workspace-checks/src/domain-words/ai-text.ts`, reads the text the product sends a
model as instructions: the prompt files in `ee/ask/prompts` and the sentences in the string literals of `ee/ask/src`,
`ee/assistant-agent/src` and `ee/ai-runtime/src` (test files and test stand-ins are exempt). It fails on any whole word, in
any case, that is a type, label, relationship type or property key of any shipped pack, read from the packs themselves, so a
new pack is covered with no change of code: the assistant must work on another data model with no change, and the names it
uses come from the mapping at run time. Its allowlist (`AI_TEXT_ALLOWLIST`) names a word and the reason, for the whole text
or for one file, and an entry that no text uses fails the check.

**What it cannot see.** Strings built at run time; comments; JSX text, which is where interface copy usually lives; template
parts that have substitutions; a word spelled or cased differently from the pack; and domain wording in interface copy beyond
identifiers. Review covers those.

## The web client

Rules for `apps/web/src`, checked in `tools/workspace-checks/src/architecture/web-client.ts` (file, line and reason are reported; test files are exempt from the first three):

| Rule | What fails the build |
|---|---|
| Reads go through the API client | a call to `fetch` with a path that starts with `/v1` outside `apps/web/src/api/` |
| No second type for an API shape | an `interface` or an object-shaped `type` alias, in `apps/web/src` including the client folder, whose name is also an export of `@neburyx/contracts` or ends in `Response`, `Request`, `Payload`, `Body` or `Dto`. A type derived with `z.infer` from a contracts schema, one imported from contracts, and a client-only type (transport options, a failure union, component props) pass |
| No query text | an upper-case Cypher clause keyword (`MATCH`, `OPTIONAL MATCH`, `MERGE`, `CREATE`, `RETURN`, `WITH`, `UNWIND`, `SET`, `REMOVE`, `DETACH`, `DELETE`, `CALL`, `LOAD CSV`) followed by a space and a parenthesis, bracket, brace, identifier or number, in a string, a template or a JSX text |
| No database client | a dependency of `apps/web` on a graph or database client (a package name that contains `neo4j`, `cypher`, `bolt`, `postgres`, `kysely`, `mongodb`, `mysql`, `sqlite`, `redis` or `valkey`, or is `pg`) |

The checks are by name and shape, so a duplicate of a contracts type under an unrelated name, or query text assembled from fragments or written in lower case, is for review. Domain words in `.tsx` files are covered by the check above; ESLint's rules apply to `.tsx` files too.

## Test containers

Every container that a test or a tool starts with `testcontainers` is started inside `startWithRetry` of `packages/test-containers`
(`tools/workspace-checks/src/architecture/containers.ts`). testcontainers waits a fixed 30 s for a container's host port to be
bound and has no setting for it, so a stall of the Docker daemon fails a start; the helper starts again after exactly that
error (three attempts in all) and removes the containers of a failed attempt first. The check reads every file under
`services/`, `apps/`, `packages/` and `tools/`, tests included, and reports the file and line of a `.start()` call on
`new …Container(…)` (or on a variable that holds one, found by its scope and by later assignments) that is not inside a `startWithRetry(…)` call.

## Pattern events

The `pattern_events` table is append-only until a row passes the retention: the database refuses an update, a delete and a truncate (the application role has no right to them, and a trigger stops the owner), and no code may try one. The one way a row goes is the database function that removes history past the retention.
The check (`tools/workspace-checks/src/architecture/pattern-events.ts`) reads every source file under `services/`, `apps/`, `packages/`, `tools/` and `ee/` and reports the file and line of an `UPDATE`, a `DELETE FROM` or a `TRUNCATE` of that table, written in any case, with or without the `public` schema or quotes.
Test files and `services/api/src/testing/` are not read, because they prove that the table refuses these statements. The migrations are read too, and one statement is permitted: the delete in `services/api/migrations/0040-audit-retention.sql`, inside the body of the function that removes history past the retention. A statement assembled from fragments is for review.

## Saved checked lists

A checked list is saved by one route, `POST /v1/investigations/{id}/checked-lists`, and nothing else: no run end, no close, no read and no job stores one.
The check (`tools/workspace-checks/src/architecture/saved-lists.ts`) reads every source file under `services/`, `apps/`, `packages/`, `tools/` and `ee/` and reports the file and line of an `INSERT INTO checked_lists` outside the store (`ee/ask/src/agent-run/saved-list-store.ts`), a call of the store's `replaceOwn` outside the route (`ee/ask/src/agent-run/saved-list.ts`), an import of the store or a use of its factory outside the route, the composition that opens it and the extension's entries, and any mention of a saved list in the host's own code under `services/api/src/` (its close, delete, purge, jobs and routes), which leaves a list to the table's cascade; the exceptions are the host's mapping of an extension's answers (`services/api/src/profile/mount.ts` and `compose.ts`), which passes on an already-saved refusal's details and whether a list is shown, the list of routes that take `mask` (`services/api/src/masking/floor.ts`), which names a route's path, and the table of audit rules (`services/api/src/audit/route-rules.ts`), which names each route with what it records.
Test files, their `-test-support` modules and `services/api/src/testing/` are not read, because they drive the store to prove its rules.

## One question about a source

The policy is asked what a person may do on a source in one place, `services/api/src/identity/source-decision.ts`, which refuses an answer the application cannot honor: a wrong shape, a version that does not name what it answers, or a restricted type.
The check (`tools/workspace-checks/src/architecture/policy-source.ts`) reads every source file under `services/`, `apps/`, `packages/`, `tools/` and `ee/` and reports the file and line of `authorizeSource` or `decideSource` taken off a policy anywhere else, whether it is called there or handed on.
Test files and `services/api/src/testing/` are not read, because they ask a policy to prove what it answers.

## Audit routing

An event that records an outcome or a refusal with no source data is queued and never fails or delays a request; the event of a read of a source, of a model call and of a delivery of stored or source-derived content is stored before the answer is released, and the answer is refused with `AUDIT_UNAVAILABLE` when it cannot be; the event of a privileged action is written directly, through the transaction of its change. [Audit events](audit-events.md) lists every event, which path writes it and why.
The check (`tools/workspace-checks/src/architecture/audit-routing.ts`) reads every source file under `services/`, `ee/` and `packages/`, test files and `services/api/src/testing/` apart, and reports the file and line of:

- an audit sink, the built-in audit store or a queue built (`createAuditSink`, `createAuditStore`, `createStdoutSink`, `createAuditQueue`, `createEventQueue`) anywhere but the audit module, the start-up module and the sink's own package (the extension builds none, and its stores are opened through `openStores`);
- any use of the sink the store mounted (`mounted.sink`), called or only named, outside the wiring and the start-up module, so an alias cannot hide a call and an event goes through the queued or the privileged member of the seams and never to the store's sink directly;
- the member of the seams that holds the event of a read of a source (`readAudit`) named anywhere but the seams (where it is a required member, so a seam without it does not type-check), the wiring, the start-up module, the gate, `services/api/src/app.ts`, `services/api/src/source-test/command.ts`, the Community seams and the `init` command, whose writer keeps nothing and is named as the bootstrap exception; a wiring whose `readAudit` does not write to the built-in store and await it, or is the queue or the Community default; a gate that records through the queued `seams.audit` or not through `readAuditOf`; and a start-up module that does not hand the wiring's member on, so a read is never answered before its event is stored and no other handle takes the member's place;
- an event named in code (an `action:` or `auditAction:` of a literal such as `export.create`, a constant ending in `ACTION`, the pattern event table, the status change function) that has no row in `docs/audit-events.md`, or that is written in a file the row does not name;
- a row for an event that is no longer written in the file it names; a privileged row whose writer records through a call on the audit handle that does not pass `{ transaction }` as its options (a call on `refusalAudit` and a call that records `result: 'failed'` are not the privileged success), or, for a writer with no such call, with no file beside it that passes one; and a row about refusals (the table has a result column, so a refused export is queued and a made one is privileged) whose writer has no `refusalAudit.record(` call.
- an event a migration under `services/api/migrations` or `ee/migrations` records itself, with `audit_append`, that has no privileged row naming that migration;
- a row for an event written under `ee/`, held to its stated path file by file: a durable row whose file shows no write through the attached durable writer (a call on it, a delivery helper, the audited model call or the refusal of a call whose event could not be stored); a write on the durable writer, or a call of a delivery helper, that is not awaited or returned, or is followed by a `.catch` that swallows its rejection; a file whose rows are all durable that records through the queued handle (`audit` or `sink`); a file whose rows are all queued that writes on the durable writer, or shows no write through the queued handle; and a queued row of the extension with no reason in its last column. Where a file carries both a durable and a queued row, each row needs its own evidence only. The table has no row left that is labelled an exception.

Which handle a call site holds is not read from the text: the wiring matrix, the export path test and the Postgres tests prove it.

An event assembled from fragments is for review.

## The tools the Assistant offers a model

The Assistant's agent (the loop of the vendored `@neburyx-kit/agent-kit` library on LangChain deepagents, run by `ee/assistant-agent`) may be offered only the tools of the application: the reads that go through the gate (the built-in templates, the intents of the operator's folder, the view read, the saved patterns), the application's own tools (the notes, the summary, the typology) and `answer`. The loop that filters each request to those tools is the library's. The guard has three parts:

- **The allowlist suite** (`ee/ask/src/assistant/tool-allowlist.test.ts`, with the list written out in `ee/ask/src/testing/tool-allowlist.ts`) runs a real agent turn on a scripted model and compares the tools at two points: what deepagents assembled for each model request (before its own exclusion and before the product's filter), which may hold the allowlist and a short named list of framework tools that are always created and always removed (`read_file`, `task`), and what the model was sent, which must be the allowlist exactly (and `answer` alone on the last allowed call). A failure names the tool and says whether it is extra or missing. Middleware in the tail of deepagents runs inside the first capture, so a tool added there is seen only by the second.
- **Canaries** show each rule failing: a planted extra tool, a default tool named `delete`, a hole that lets framework tools reach the model (a copy of the installed library's loop with the filter of the last call taken out, written next to it for the test and removed after), and the checks that a text the model writes after or instead of `answer` is shown nowhere.
- **The upgrade guard** (`tools/workspace-checks/src/tool-guard-versions.ts`) requires exact versions for the five direct packages of `ee/assistant-agent` and compares the versions `pnpm-lock.yaml` resolves for them and for the peers deepagents uses (`@langchain/langgraph`, `@langchain/langgraph-checkpoint`, `@langchain/langgraph-sdk`, `langsmith`) with `ee/assistant-agent/tool-guard-versions.json`, and a test in `ee/assistant-agent` requires that the record holds, for the packages the library loop pins (`deepagents`, `langchain`, `@langchain/core`), the versions the library pins. A version that changed fails the check, naming the package and both versions, until the guarded suites have been run against it: `NBX_UPDATE_TOOL_GUARD=1 pnpm --filter @neburyx/workspace-checks exec vitest run src/tool-guard-versions.test.ts` runs them and writes the record only if they pass. The check runs in the `unit` job of CI with the rest of `tools/workspace-checks`. The record is the acknowledgement of a version change, not the guard: a hand edit that sets it to the new versions passes the record check, and what holds the line is that the allowlist suite and the canaries run in the same `unit` job on every change, whatever the record says.

## The assistant sends no traces

The LangChain stack under the assistant sends traces to a tracing service when `LANGSMITH_*` or `LANGCHAIN_*` variables in the environment ask for it, and a trace carries the question and the case data. `ee/assistant-agent` deletes those variables from the environment when it is loaded and again each time a turn starts, and passes four of them on only when the operator sets `NEBURYX_ASSISTANT_TRACING=on` (see [Traces stay off](ai-preview.md#traces-stay-off)); the setting never turns on verbose output, because `LANGCHAIN_VERBOSE` is never one of the four. Two guards do this: the product's (`ee/ai-runtime/src/tracing-guard.ts`, which `ee/assistant-agent` re-exports and loads first) and the one in the vendored `@neburyx-kit/agent-kit` library that runs the loop, which clears the same names at load and again in `runAgent`. Five checks hold them:

- **The package test** (`ee/ai-runtime/src/tracing-guard.order.test.ts`) loads the built package in a fresh Node process whose environment sets the variables and requires that none is left as soon as the import returns, in the process, a copy of its environment and a child process. In the same process it requires that every other variable behaves as without the guard: read, write, delete, enumerate, spread, assign, and what a child process inherits. It also covers the setting: what is passed on, what is ignored, the incomplete opt-ins, and that a notice names variables and never a value.
- **The loop test** (`ee/assistant-agent/src/agent-port.process.test.ts`) runs a turn of the library's loop through the package in a fresh Node process whose environment sets the variables: with no opt-in none is left in a tool or after the turn, and with the opt-in the four supported variables are kept through the turn and the others are not. The library keeps a guard of its own, so the package hands it the opt-in at the start of each turn; the test fails when it does not.
- **The turn tests** (`ee/ask/src/assistant/tracing.test.ts` and `tracing-opt-in.test.ts`) run a real assistant turn through the route on a scripted model, with `fetch` and the `http` and `https` request functions replaced by recorders. With the setting off (the variables set before the start, or after it), with it on but a required variable missing, and with only the older names set, they require that no request was made. The second file is the control: with the opt-in the trace is uploaded to the endpoint the operator named, with the question in it, so the first file could have failed. Each file is its own so that the stack's trace client, which is made once from the first environment that traces, is not made by an earlier case.
- **The egress check** (`ee/ask/src/assistant/tracing-egress.test.ts`, with `tracing-egress.unguarded.test.ts` as its control) runs a full assistant turn with the variables set, through the library's `runNoTracingEgressTurn`, and requires that no request was made (`fetch`, `http` or `https`) and no payload was logged, with the setting off or absent, with only one family of names set, with `LANGCHAIN_VERBOSE` alone, with the names in lower case and when a variable is set just before the library's own clear. The control removes the clear and requires that the turn then shows a trace, so the check could have failed.
- **The check** (`tools/workspace-checks/src/architecture/tracing-guard.ts`) reads the syntax of every production file under `ee/`, `services/` and `packages/` and reports the file and line of: a load of the stack (`langchain`, `deepagents`, `langsmith` or a `@langchain/*` package, by import, re-export, `import()` or `require`) outside `ee/ai-runtime` and `ee/assistant-agent`; a file of those packages that loads it without the loader of the guard as its first import; a load of it by `import()`, `require` or a function made by `createRequire`; any load in `ee/assistant-agent` whose module is computed; a loader that does not call the guard at the top of the module or loads anything but the guard; and `agent-port.ts` or `chat-port.ts` without a call of the guard. Type-only imports and re-exports, test files and `testing/` folders are exempt.

What these do not cover: a LangSmith run opened by code of the product around an assistant turn (the check refuses any load of `langsmith`, so none exists), a variable set by code of the product in the middle of a turn (it stays in effect until that turn ends and is removed when the next one starts), and a change of the setting while the process runs (it is read at start).

## No schema changes of a source

The product reads the graph it is pointed at. An index that would speed a ranked read is the operator's to add; the product measures it and says so ([ranked reads](benchmarks/ranked-read.md)), and never creates one.

The check (`tools/workspace-checks/src/architecture/source-schema.ts`) reads every script file under `services/`, `apps/`, `packages/` and `ee/` and reports the file and line of a `CREATE`, `DROP` or `ALTER` of an `INDEX` or a `CONSTRAINT`, written in any case. Test files, the test support folder `services/api/src/testing/` (which builds test graphs) and the SQL migrations are exempt.

## The register of caches

A result kept in memory can be served again after the person's access changed. The `cache-register` check (`tools/workspace-checks/src/architecture/cache-register.ts`, run by its test on the real tree) reads the production files of `services/api`, `packages/contracts` and `ee/*/src` and finds each empty `Map`, `Set`, `WeakMap` or `WeakSet` made at the top of a module, in a field of a class, or in a `create…` function or `buildApp`. Each one is listed in the register in the same file with how it follows the version of a person's decision (the key holds it), or why it need not (it lives for one request, it holds nothing a decision covers, or only tests build it). One entry, the screening results, says that refusing a result made under another version is not done yet. A new collection with no entry fails the test, and so does an entry that names no collection. It finds collections of these four types only: a cache kept in a plain object, an array or a variable is not seen, so review it by hand.

## A version in every list cursor

A page cursor must end when the access it was made under changes. The `cursor-version` check (`tools/workspace-checks/src/architecture/cursor-version.ts`, run by its test on the real tree) reads the same production files and reports an object that names a `filterHash` and a `target`, which is how a cursor is bound, when it has no `policyVersion` or `version`, or has one that is a written value or the Community constant. It sees what is written in the object: a version that reaches it through a spread is not looked at, and the route tests of each list prove those.
