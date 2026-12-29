# docs

Public technical documentation.

- [guide/index.md](guide/index.md): the user guide for an analyst: first run and tour, finding a starting point, reading the canvas, expanding safely, evidence, finding connections, saving and exporting, the optional AI features, with pictures from the synthetic demo data.
- [using-neburyx.md](using-neburyx.md): what a person sees and can do in the app: search, an investigation, expanding, filters and grouping, the table, compare, paths, saved views, patterns, exports, the tour, Ask, the summary, the assistant, the agent and evidence packs, with the setting each needs and what the app does not do.
- [install.md](install.md): choose a path (install on your own graph database without cloning, demo data, build from source), then install Community with Docker Compose on your own machine, keep it loopback-only, connect your graph database with a read-only login, rotate a login, set retention, upgrade and roll back.
- [try-with-demo-data.md](try-with-demo-data.md): no data of your own yet: start a throwaway Neo4j, load a few hundred synthetic nodes with one script, point your install at it and walk through the data. [demo-seed.md](demo-seed.md) holds the scripts and mappings in full to copy; [demo-stack.md](demo-stack.md) is the bigger demo that needs a clone.
- [compose-template.md](compose-template.md): the files of the install without cloning, in full, to copy and paste instead of downloading them: the compose file, the database script, the sample mapping and the settings file.
- [identity.md](identity.md): turn on sign-in on a fresh install, user-based or single sign-on at your identity provider: the authenticator key, loopback or TLS at a reverse proxy, the first invite, joining and signing in, lockout, limits and sessions, the break-glass account and the known limits.
- [grants.md](grants.md): who reads which source once sign-in is on: what a grant gives, how to give, take back and list grants with the host command, the sensitive-properties grant that lets a person turn masking off, hiding entity and relationship types from a role and the limits.
- [signed-links.md](signed-links.md): deep links another system signs: the settings, the address, the signed text with a worked example, what a link does and does not give, and keeping it out of logs.
- [ai-preview.md](ai-preview.md): switch the AI features on with one Anthropic key: what Ask, the case summary, the assistant and the agent each need, the key file, the Ask folder, the summary's token key, every setting, what the app shows and how a wrong key looks.
- [audit-events.md](audit-events.md): every audit event the product writes, which are written before the answer is released and which are queued, the settings of the audit queue and what an event never holds.
- [audit-storage.md](audit-storage.md): how the audit table is stored: its monthly partitions, who can write to it, the seals, checking the trail, retention, what the upgrade costs and how to go back to version 0.2.2 or earlier.
- [technical-architecture.md](technical-architecture.md): how Neburyx is built: the gate, the schema mapping, the templates, the API, security, deployment and testing, with the decisions behind them.
- [kit-artifacts.md](kit-artifacts.md): where the vendored Neburyx Kit libraries come from, the checksum and licence checks (`pnpm check:kit-artifacts`, `pnpm check:kit-licences`) and how to move to a new version.
- [unused-code.md](unused-code.md): find unused files, exports, types and dependencies with knip, and how to add an entry or an ignore.
- [run-locally.md](run-locally.md): run the whole app on your machine with one command, against your own graph database and Postgres.
- [mapping-guide.md](mapping-guide.md): write a mapping for your own graph database: every key, how to check it with `test-source`, what each check means, a worked example on the demo graph and what happens to saved investigations when a mapping changes.
- [coding-guidelines.md](coding-guidelines.md): how code is written here (TypeScript rules, comments, tests, API and web client).
- [architecture-checks.md](architecture-checks.md): the checks that fail the build (nothing outside the gate reaches the adapter; no domain words in code) and what they cannot see.
- [external-lookup.md](external-lookup.md): the operator's lookup destinations file, the address policy, the limits and the request format a destination receives.
- [watchlists.md](watchlists.md): the operator's watchlists folder, the approval file and its checksums, the limits, how to update a list and what is refused at start.
- [configuration.md](configuration.md): the deployment settings of the mapping file: sign-in (lockout, limits, the break-glass account, invites, recovery, disabling accounts), the watchlist and lookup pointers, and how long deleted investigations and exports are kept, with their ranges and what a refused value says.
- [pattern-definition.md](pattern-definition.md): the pattern definition: its fixed forms, the fan, time order and cycle, their limits and refusals, versions and what the checks prove.
- [aml-typologies.md](aml-typologies.md): the four AML typologies the banking pack ships as built-in definitions, their public basis, how to change them and what is not expressible yet.
- [api-conventions.md](api-conventions.md): the rules every endpoint follows: pagination, field limits, idempotency keys, concurrency and the permission each route declares.
- [cancellation.md](cancellation.md): what happens when a request is cancelled, what is not promised, what was tested and what was not verified.
- [query-timeout.md](query-timeout.md): the limit on every read, what a timed-out request answers and shows, what was measured and what was not verified.
- [filtered-expansion.md](filtered-expansion.md): filtering and ranking an expansion by the properties a mapping declares, the operators, the count, what masking does and what it costs.
- [fuzz-suite.md](fuzz-suite.md): the input fuzz suite, what it proves about statement text and refusals, a recorded run and how to replay a failure.
- [circuit-breaker.md](circuit-breaker.md): the rule that stops a source being asked when its reads keep timing out, how it recovers, what a person sees and the three settings.
- [source-rebind.md](source-rebind.md): what a person sees when a source name is pointed at another database or removed, and how an operator confirms the change with `neburyx source rebind`.
- [source-state.md](source-state.md): which stored check decides the state a source shows when several API copies run, and what stays different between copies.
- [evidence-packs.md](evidence-packs.md): evidence packs: the two settings that turn them on (the signing key file and the store folder), what happens with one or none, the status route, capturing, listing and downloading a pack, where a pack is kept and how `verify-pack` checks one offline.
- [concurrency.md](concurrency.md): the read-slot, request-rate and breaker limits with their numbers, and what the concurrency suite proves about them.
- [layouts.md](layouts.md): the layouts, the Physics switch, how a pinned entity is treated, the limits of live physics and what was measured.
- [benchmarks/](benchmarks/README.md): the benchmarks and their records: the supernode benchmark and its test suite, the ranked read, the AI runtime and the durable audit of a read; what each measures and how to run it by hand.
- [contributing-docs.md](contributing-docs.md): the documentation website at <https://neburyx.com/neburyx/docs/>: what it holds, how to preview it and run its strict build on your machine, and how it is deployed.
