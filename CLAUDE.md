# CLAUDE.md

Guidance for Claude Code in this repository. This file is public. Keep it free of anything you
wouldn't want a reader to see.

## What this is

Neburyx is a graph investigation workbench that runs on top of an existing Neo4j database. It
explores a bounded network around an entity, explains each link with its source evidence, and stays
safe on very high-degree nodes. The repo is **pre-release**: the build tooling, an API server that serves the web build, the database migrations, `GET /v1/me`, the health probes, the container image and the Community compose file; no product features yet.

## Layout

| Path | Purpose |
|---|---|
| `apps/web` | Web client |
| `services/api` | Backend API |
| `packages/contracts` | API contract and generated client types |
| `packages/test-containers` | How tests and tools start a container (retries the port-binding timeout) |
| `packages/test-idp` | An OpenID Connect provider with synthetic people for tests and development, on the loopback address only; `pnpm dev:idp` runs it; no shipped package depends on it (see its README) |
| `packages/test-neo4j` | How the Neo4j tests reach a Neo4j Enterprise server of their own: the connection, a database per test file, the sweep of leftovers (see its README) |
| `domain-packs` | Ready-made mapping files, one directory per domain; YAML and Markdown only, no code, and the data files of an `ask/` folder (see its README) |
| `deploy/docker` | Container image build (`Dockerfile`; see its README) |
| `deploy/compose` | Community install: image + Postgres, loopback only (see its README) |
| `deploy/release` | Release image: the script that builds it for both platforms and pushes the checked archive, the image target, and the workflow that runs it on a version tag (see its README) |
| `deploy/demo` | Demo environment: the product and two synthetic demo graphs, loopback only (see its README) |
| `tools/demo-graph` | Synthetic demo graph generator |
| `tools/dev` | The `pnpm dev` command: runs the app locally against your own Neo4j and Postgres, starting no container (see `docs/run-locally.md`) |
| `tools/ci` | The script the CI workflow runs to decide from the changed files whether the arm64 image build and the README quickstart test are needed, and the script that prints the packages each root script builds first (both tested in `tools/workspace-checks`) |
| `tools/renderer-spike` | Harness that draws one synthetic graph with two graph renderers and measures frame rate, node movement on incremental layout, grouping and keyboard access (see its README) |
| `tools/ux` | Browser tests (Playwright, Chromium) of the web app on a built copy with a small synthetic API: shells, keyboard paths, canvas behaviour, a benchmark guard (see its README) |
| `tools/cancellation-suite` | Tests of what a cancel, a timeout and a source outage leave of the client: the real API and the real web client and stores in one process, over a scripted source (in `pnpm test`) and over a real Neo4j (in `pnpm test:neo4j`); compares the whole client state before and after (see its README) |
| `tools/concurrency-suite` | Tests of the read slots (2 per person, 32 per source, the wait, a lease that expires), the request rate (120 a minute over a sliding window) and the circuit breaker (trip, cool-down, one trial) under many simultaneous requests: the real API, gate, slots, limiter and breaker over a scripted source, on one clock the test moves (in `pnpm test`), and the slots over a real Neo4j (in `pnpm test:neo4j`) (see its README) |
| `tools/save-suite` | Tests that a saved investigation comes back as it was left: the real API and the real web client, draft sync and client state in one process, over the in-memory store and a scripted source (in `pnpm test`), over real Postgres (in `pnpm test:integration`: races, stored hashes, the purge date, odd identifiers, the real rebind command) and over a real Neo4j (in `pnpm test:neo4j`); lists the tests that prove each promise and fails when one is missing (see its README) |
| `tools/evidence-suite` | Tests that an evidence pack is what it says it is, end to end: a pack made by the real capture route (the real API and gate over a scripted source, a store behind the seam, the local-key signer) checked by the offline `verify-pack` command; every check has a canary that proves it can fail, and its table of named tests lists the proof of each promise and fails when one is missing (see its README) |
| `tools/ask-safety-suite` | Tests of the safety rules of Ask, one hostile case at a time from the question to the source and every record: the real application and the real enterprise extension with its own classifier over a stand-in of the model service on the loopback address, the real gate over a scripted source; proves that an instruction in a question runs nothing, that a value reaches the source only as a parameter, that a file query that writes is refused (and, in `pnpm test:neo4j`, by a real read transaction), what the provider receives and that no record holds a value; also, through the assistant's route, the hostile follow-ups, the hostile messages, that every read has a gate event, the per-turn limits and that a streamed turn carries no model text; every check has a canary that proves it can fail, and its table of named tests lists the assistant's guarantees and fails when one has no test (see its README) |
| `tools/identity-suite` | The register of the identity cases and what proves each, which `pnpm test:identity` runs and prints what is not proved yet (see its README) |
| `tools/audit-suite` | The register of what the audit trail promises and what proves each claim, which `pnpm test:audit` runs: tampering found by `verify-audit` on a trail the application wrote, a read the database will not record releasing nothing, and an action whose event it refuses changing nothing (see its README) |
| `tools/test-register` | The register checker the identity, audit and authorization suites share: its tables, and that a named test is declared, run by the suite's command and run by CI |
| `tools/authorization-suite` | The register of the test of each promise about who may read what, by read path, which `pnpm test:authorization` runs, and `pnpm test:authorization:mutants`, which takes a check out in memory and expects its test to fail (see its README) |
| `tools/summary-suite` | Tests of the safety and quality claims of the AI case summary: the real enterprise summarizer (assembly, size guard, drafting loop, checks, sealing, run record, audit events) over a scripted model, on a labelled set of 17 synthetic views; every check helper has a canary that proves it can fail; the assistant's checks on a reply (the answer from the view, after tool steps, a table) are mutation-tested the same way. Also the evaluation command, `pnpm summary-eval`: scores real summaries against the labelled set within a call budget and measures the size of what the model is sent (`--stub` for no key and no call; a live run only with the agreed model, views and number of calls) (see its README) |
| `tools/ask-eval` | Scores how well Ask classifies a question (the right intent and the right inputs) on the demo packs' `questions.yaml`: the product's own classifier over recorded replies of the model, no model call; refusals and plans apart, a baseline, a nightly replay run, a recorder that makes one call per question within an agreed budget and keeps a run log so a stopped recording can be counted and resumed, and a private question set that stays outside every repository (see its README) |
| `tools/driver-check` | By-hand check of how `neo4j-driver` and Neo4j behave on a transaction timeout and on a close mid-query (see its README) |
| `tools/release-checks` | The release checks in one command: the fuzz suite, domain neutrality on every pack, the supernode suite, the fuzz suite against a real Neo4j test database, and the demo install timed against 15 minutes; and, with `--gate ask-preview`, the checks of the Ask preview (accuracy against the committed baselines, the safety suite, the cited summary, the summary's and the assistant's replies, any source under the data rules and the audit), each criterion with its figure and no model call; writes a record of the run to a folder outside the repository (see its README) |
| `docs/` | Public technical documentation |

## Licensing

- Everything is Apache-2.0 (`LICENSE`, `NOTICE`).
- Don't add third-party code or dependencies without checking their licence is compatible with Apache-2.0.

## Rules that hold for all code

1. **Read-only** access to the customer's Neo4j. No write queries, ever, but one: the opt-in write probe of `test-source --write-probe`, which creates one empty node in a write transaction it always rolls back. No route, setting or screen reaches it; an architecture check confines it ([docs/architecture-checks.md](docs/architecture-checks.md)).
2. **One investigation per source.** Never combine sources silently.
3. **All source reads go through one gate**: resolve context, validate, authorize, execute, normalize,
   redact, audit. No code path reaches the database around it. An architecture check enforces it ([docs/architecture-checks.md](docs/architecture-checks.md)).
4. **No arbitrary query text reaches Neo4j.** Queries come from built-in templates or from parameterised, read-only queries in the operator's own mapping folder, run bounded through the gate; values only as parameters. Ask maps a question to an intent and its inputs; the model never writes Cypher, and every answer is cited.
5. **Never fetch a full neighborhood.** Expansion is paged and bounded. Counts are labelled exact,
   estimated, lower-bound or unknown. Never present a guessed number as exact.
6. **Boring to operate**: one container image, config-driven, no customer-specific code. Domain words live in
   `domain-packs/`, never in code; a check fails the build if a pack's entity type, label, relationship type or
   property key appears as a string literal in `services/api`, `apps/web` or `packages/contracts`.

## Data and secrets

- Synthetic data only. Never commit real customer, employer or personal data.
- Never commit secrets, keys or `.env` files (`.env.example` is fine).
- Never commit `.docx` files.
- Don't write names of real organizations or their internal tools in code, tests, fixtures,
  comments or docs.

## Build, test and run

Node 24 LTS (`.nvmrc`; with nvm, `nvm use`) and pnpm through Corepack, at the version pinned in
`package.json`. Commands run from the repo root:

| Task | Command |
|---|---|
| Install | `corepack enable`, then `pnpm install --frozen-lockfile` |
| Build | `pnpm build` |
| Type-check | `pnpm typecheck` |
| Lint (eslint, then knip, which fails on unused files, exports, types and dependencies; see `docs/unused-code.md`) | `pnpm lint` |
| Vendored kit libraries: checksum check, then licence and notices check (see `docs/kit-artifacts.md`) | `pnpm check:kit-artifacts`, `pnpm check:kit-licences` |
| Unused code only | `pnpm knip` |
| Unit tests (include the input fuzz suite, [docs/fuzz-suite.md](docs/fuzz-suite.md)) | `pnpm test` |
| The unit tests as CI runs them, in three groups with one package at a time in each, so a run has the cores of its machine to itself: the web client, the API, and every other package (`tools/workspace-checks` fails when a package with tests is in no group, or in two) | `pnpm test:unit:web`, `pnpm test:unit:api`, `pnpm test:unit:rest` |
| Evidence suite alone (a pack made by the capture route and checked by `verify-pack`: tamper cases, partial capture, unavailable evidence, the store conformance suite, the size at the limits; no container; also in `pnpm test`, and its Postgres cases in `pnpm test:integration`) | `pnpm test:evidence` |
| Identity tests: the accounts package, the application (unit and Postgres together) and the browser specs of sign-in, then the cases not proved yet (needs Docker and the browser of `pnpm test:ux`; CI runs them in the `identity` job and in no other, so `test:unit:api`, `test:unit:rest` and `test:integration` leave them out) | `pnpm test:identity` |
| Single sign-on against a real identity provider: starts a pinned Keycloak container with synthetic people, once over a certificate of a private authority made with `openssl` (needs Docker, `openssl` and, the first time, a download of about 260 MB); not part of `pnpm test`, the integration or identity tests, or CI | `pnpm test:identity:keycloak` |
| Sign-in and sign-out in a real browser against the built application and Postgres: a person invited by the host command in user-based mode, and a person of a mapped group and one of no mapped group against a pinned Keycloak container in single sign-on mode (needs Docker and the browser of `pnpm test:ux`; not part of `pnpm test`, the integration or identity tests, or CI) | `pnpm test:identity:paths` |
| Audit suite: the register of the trail's claims, the tampering and refused-read tests and the trail's Postgres tests (needs Docker; CI runs the Postgres tests, `pnpm test:audit:postgres`, in the `audit` job and in no other, so `test:integration` leaves them out) | `pnpm test:audit` |
| Authorization suite: every test the register of read paths names, and the checks of the register and of the application's routes (needs Docker) | `pnpm test:authorization` |
| Takes one policy check out of the product at a time, in memory, and expects the named cases to fail (needs Docker for the Postgres ones; a path or a mutant named after it runs that only) | `pnpm test:authorization:mutants` |
| Authorization cases on a Neo4j Enterprise server you own, not in CI: hidden types on every gate read and on derived links | `pnpm test:authorization:neo4j` |
| Contract test | `pnpm test:contract` |
| Integration tests (a Postgres container; needs Docker; the API's, except its identity and audit trail tests, the save suite's and the evidence suite's) | `pnpm test:integration` |
| Neo4j tests, the adapter's, the demo graph tool's, the cancellation suite's, the concurrency suite's, the save suite's and the ask safety suite's (run against a Neo4j Enterprise 5.26 server you own, not in CI; `NBX_EE_URI`, `NBX_EE_USER` and `NBX_EE_PASSWORD` in the environment or in `~/.config/neburyx/dev-neo4j.env`; each file makes and drops its own `nbx-test-` database; see `packages/test-neo4j/README.md`) | `pnpm test:neo4j` |
| Supernode suite alone (anchors of 1,000, 10,000 and 100,000 relationships built once in a `nbx-test-` database of the Neo4j server that `test:neo4j` uses; payload bounds, count labels, stable load-more, the cost of each page, written to the file `NBX_SUPERNODE_RECORD` names; also run by `test:neo4j`; takes about 12 minutes on the dev 5.26 server; see `docs/benchmarks/README.md`) | `pnpm test:supernodes` |
| Build a pack's demo graph into a demo Neo4j (see `tools/demo-graph/README.md`) | `pnpm demo-graph build --pack banking-fraud --uri bolt://localhost:7687` |
| Image tests (builds the image and runs it; needs Docker, takes minutes) | `pnpm test:image` |
| Compose tests (bring the Community stack up and upgrade it, bring the demo stack up, and the operations suite in `services/api/src/compose/operations.compose.test.ts`: fresh install, rollback by one image tag and a change of a source's login; need Docker, take minutes; each file builds its own images unless `NEBURYX_TEST_IMAGE` and `NEBURYX_TEST_LOADER_IMAGE` name ones built already, as CI does; a file path after the command runs that file only) | `pnpm test:compose [file]` |
| Run the app locally against your own Neo4j and Postgres, with the API and web app in watch mode (reads the settings file `~/.config/neburyx/dev.env`, or the one `NEBURYX_DEV_CONFIG` names; starts no container and never calls Docker; see `docs/run-locally.md`) | `pnpm dev` |
| Run the test identity provider for trying single sign-on (prints its issuer, client and synthetic people; `--port`, and `--public-url` for another address of the app; see `packages/test-idp/README.md`) | `pnpm dev:idp` |
| Run the demo (the product and two synthetic demo graphs; see `deploy/demo/README.md`) | `cd deploy/demo && cp .env.example .env`, fill it in, then `docker compose up --wait` |
| Browser (UX) tests, after `pnpm build`, `pnpm --filter @neburyx/web build:ux` and `pnpm --filter @neburyx/renderer-spike build:node` (Chromium; `NEBURYX_UX_CHROME` may name an installed Chrome) | `pnpm test:ux` |
| Driver timeout check (starts Neo4j containers; needs Docker, takes about ten minutes; not in CI) | `pnpm check:driver` |
| Supernode benchmark (builds synthetic nodes of 1,000, 10,000 and 100,000 relationships in a database of its own on the Neo4j Enterprise server that `test:neo4j` uses, times a page of the paged expand through the gate and writes `docs/benchmarks/supernode.md` and `.json`; takes hours; not in CI; see `docs/benchmarks/README.md`) | `pnpm bench:supernode` |
| Filtered, ranked and counted reads, only (10,000 and 100,000 relationships; adds a section to `docs/benchmarks/supernode.md` and `.json` and changes nothing else; about 20 to 30 minutes; not in CI) | `pnpm bench:refined` |
| Score the demo questions on the committed replay of the model's replies (no model call; `record` makes a live run within a call budget; see `tools/ask-eval/README.md`) | `pnpm ask-eval --packs domain-packs --replay tools/ask-eval/data/replay.json --baseline tools/ask-eval/data/baseline.json` |
| Render `docs/benchmarks/supernode.md` again from the stored `supernode.json` (no server) | `pnpm bench:render` |
| The Ask-preview release check: the accuracy of Ask and of the assistant against the committed baselines, the safety suite, the cited summary, the summary's and the assistant's replies, any source under the data rules and the audit; needs the Neo4j connection of `test:neo4j`; `--dry-run` marks a record that does not count; `--cut summary` or `--cut assistant` drops the criteria of a cut feature | `pnpm check:ask-preview --record-dir <folder outside the repository> [--dry-run]` |
| The release checks: fuzz, domain neutrality, supernode suite, fuzz against a real Neo4j test database, demo install timing; needs Docker and the Neo4j connection of `test:neo4j`, and takes minutes; not in CI; `--dry-run` marks a record that does not count (see `tools/release-checks/README.md`) | `pnpm check:release --record-dir <folder outside the repository> [--dry-run]` |
| The live tests of the Enterprise read path on a Neo4j Enterprise 2026 server you own, not in CI: the read-only verdicts and the degree probe, with a record; needs `NBX_EE_URI`, `NBX_EE_USER`, `NBX_EE_PASSWORD`, `NBX_EE_ALLOW_LIVE=yes` and `NBX_EE_ALLOW_WRITES=yes` in the environment, and writes to that server, dropping leftovers of the test package's own names that are over three hours old (see `tools/release-checks/README.md`) | `pnpm check:enterprise --record-dir <folder outside this repository> [--dry-run]` |
| Regenerate `packages/contracts/openapi.json` | `pnpm --filter @neburyx/contracts generate` |
| Print the packages each root script builds first, in build order (`--from-git <revision>` reads the scripts at that revision) | `pnpm build:lists` |

Root scripts build the packages they need by dependency (`pnpm --filter "<package>..." build`, or `build:deps` (`*^...`) for the packages any workspace package depends on), so a new package needs no edit to the root `package.json`. Every `--filter` step carries `--fail-if-no-match`, and `tools/workspace-checks` fails on a hand-kept package list, an unknown package name, a package a script runs in without building its dependencies, or an import of a workspace package that is not declared.

To run the API with the built web app (after `pnpm build` and `neburyx migrate`; `DATABASE_URL` is the app role's connection string):

```bash
DATABASE_URL=… NEBURYX_WEB_ROOT=apps/web/dist node services/api/dist/main.js
```

To test a configured source (after `pnpm build`, `neburyx migrate` and one start of the API; it prints the server version, a mapping summary, whether the login can write, whether the mapping fits the source (labels, relationship types, indexes, stable ids) and how the server counts the neighbors of each entity type (cheap, not cheap or could not tell), and exits `0` for pass and warn, `1` for fail, `2` for a usage error): `DATABASE_URL=… NEBURYX_CONFIG=… node services/api/dist/cli.js test-source --name <source>`. `--write-probe` also tries one write in a transaction it rolls back, to confirm that a login cannot write; use it in a test environment, never against a source you cannot afford to touch.

To create or upgrade the database (after `pnpm build`): `DATABASE_MIGRATION_URL=… DATABASE_APP_ROLE=… node services/api/dist/cli.js migrate`.

The API listens on `127.0.0.1:8080` unless `NEBURYX_HOST` and `NEBURYX_PORT` say otherwise, and logs a
warning if started outside a container on a non-loopback address.

CI (`.github/workflows/ci.yml`) runs on pushes to branches and on pull requests, not on tags. Its jobs are separate: lint, unused code (`pnpm knip`), type-check, unit tests (`unit`, three jobs by group of packages, see above), the contract test, the integration tests, the audit trail's Postgres tests (`audit`), the mutants of the authorization suite (`authorization`, in six shards), the identity tests (`identity`), the build, `image` (the image test on every push, and the build for both platforms only when `pnpm-lock.yaml`, a `package.json` at the root, `.nvmrc`, a file under `deploy/` or `.github/workflows/` changed, decided by the `changes` job (`tools/ci/changed-paths.mjs`); a release builds both platforms itself), the compose tests (`compose-images` builds the image and the demo loader image once, and the `compose` jobs run the compose test files in parallel on that archive; the README quickstart test runs in the `quickstart` job when the README, `deploy/` or the files it reads changed, and in the release workflow), and the browser tests (`ux` in three shards, and `ux-benchmark` alone). A release refuses a commit that has no green CI run on `main` (`deploy/release/README.md`). The demo
environment is in `deploy/demo`.

## Conventions

- Keep changes small and focused. One concern per commit, with a plain-language message.
- Write code to [docs/coding-guidelines.md](docs/coding-guidelines.md): TypeScript rules, when to
  comment and when not to, tests, and what differs between the API and the web client.
- Add tests with code. Cover the failure paths of the gate and the paging behaviour on high-degree nodes.
- Public docs describe what the product does and how to run it. Don't put roadmap dates, pricing or
  internal planning in them.
- Match the spelling and style of the file you're editing.

## Git

- Commit only when asked. Do not push unless asked.
- Don't rewrite pushed history, and don't change global git config.
