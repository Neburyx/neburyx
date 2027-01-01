# Neburyx: technical architecture

This page is the engineer's reference to how Neburyx 0.2.2 is built. It describes what ships in the release and nothing else: every route, table, setting, number and command on it can be found in the code, the migrations or `packages/contracts/openapi.json`. Things that do not exist are listed once, in [What is not built](#what-is-not-built). For how to install, configure and run it, start from the [documentation index](README.md).

## Contents

- [Scope and invariants](#scope-and-invariants)
- [The image and its processes](#the-image-and-its-processes)
- [Repository layout and components](#repository-layout-and-components)
- [Persistence](#persistence)
- [Schema mapping](#schema-mapping)
- [Adapter contract and normalized model](#adapter-contract-and-normalized-model)
- [Query templates and the safety gate](#query-templates-and-the-safety-gate)
- [Supernodes, pagination and search](#supernodes-pagination-and-search)
- [Masking](#masking)
- [Patterns and saved patterns](#patterns-and-saved-patterns), [Agent runs](#agent-runs), [External lookup](#external-lookup), [Watchlists and screening](#watchlists-and-screening)
- [AI features: Ask, case summary and the assistant](#ai-features-ask-case-summary-and-the-assistant)
- [Identity, roles and access](#identity-roles-and-access)
- [Audit](#audit)
- [Saved views, exports and evidence packs](#saved-views-exports-and-evidence-packs), [Evidence packs](#evidence-packs)
- [API](#api)
- [Cancellation and long-running work](#cancellation-and-long-running-work)
- [Configuration and operations](#configuration-and-operations)
- [Security properties and where they are enforced](#security-properties-and-where-they-are-enforced)
- [Testing](#testing)
- [Design decisions](#design-decisions)
- [What is not built](#what-is-not-built)

## Scope and invariants

Neburyx is a graph investigation workbench that runs on top of an organization's existing graph database, over Bolt and Cypher; Neo4j is one of the databases it supports. It turns a starting entity into a bounded, readable network, explains each link with its source evidence, and keeps what an analyst finds in saved investigations, exports and evidence packs. Everything in the repository, `ee/` included, is Apache-2.0 and ships in one image.

Six invariants hold in every part of the code; the sections below say where each is enforced.

1. **Neburyx never owns or mutates the customer graph.** All source access is read-only. The one statement that writes is the opt-in write probe of `neburyx test-source --write-probe`, which creates one empty node in a transaction it always rolls back; no route, setting or screen reaches it.
2. **One investigation, one source.** There is no implicit federation: a reference that names another source is refused, and a saved investigation is bound to the source it was opened on.
3. **Every source read goes through one gate**: resolve context, validate, authorize, execute, normalize, redact, audit. Search, expansion, paths, patterns, Ask, the assistant, agent runs, exports and evidence packs all use it. An architecture check fails the build on a call to the driver from anywhere else ([architecture checks](architecture-checks.md)).
4. **No arbitrary query text reaches the graph database.** Statements come from built-in templates, or from parameterised, read-only queries in the operator's own mapping folder, which the gate runs bounded. Values travel only as parameters. A model maps a question to an intent and its inputs and never writes Cypher.
5. **Never fetch a full neighborhood.** Expansion and search are paged and bounded, supernodes are summarised by counts and facets first, and every count is labelled `exact`, `estimated`, `lowerBound` or `unknown`. A number is never invented.
6. **Boring to operate.** One image, config-driven, no customer-specific code. Domain words live in `domain-packs/`, never in code; a check fails the build if a pack's entity type, label, relationship type or property key appears as a string literal in `services/api`, `apps/web`, `packages/contracts`, `ee/ask`, `ee/audit`, `ee/auth` or `ee/evidence`.

Two scope statements the rest of the page relies on:

- **One organization per deployment.** There is no tenant column anywhere in the schema.
- **Access is per source, and marked values are masked.** A signed-in person reads a source only with a grant for it, and sees the values of its `pii` properties masked; only an Administrator, or an Investigator with the sensitive-properties grant, can turn masking off ([Masking](#masking)). Beyond that a role hides inside a source only the entity types and relationship types a `hidden_types` rule of the mapping file names ([restricted types](#restricted-types); [Identity, roles and access](#identity-roles-and-access)).

## The image and its processes

Neburyx ships as one container image, built from `deploy/docker/Dockerfile` (Node 24 on Debian slim, two stages, built for `linux/amd64` and `linux/arm64`). Every process role is a command of the same image; there is no second image for the product. The demo adds a separate loader image (see [Install shapes](#install-shapes)).

### What is in the image

| Path in the image | What it holds |
|---|---|
| `/app/dist`, `/app/node_modules`, `/app/package.json` | The compiled API (`services/api`) and its production dependencies |
| `/app/migrations` | The SQL migrations of the application tables (`services/api/migrations`, plain `NNNN-name.sql` files) |
| `/app/web` | The built web app (`apps/web/dist`), served by the API |
| `/app/ee/ask`, `/app/ee/evidence`, `/app/ee/auth`, `/app/ee/policy`, `/app/ee/audit` | The compiled `ee/` packages, each with its own production `node_modules`. `ask` also carries `prompts/`; `auth` carries `data/` (the list of common passwords). The Ask package's own dependencies include `ee/ai-runtime`, `ee/assistant-agent` and `ee/audit` |
| `/app/ee/migrations`, `/app/ee/LICENSE` | The SQL migrations of the `ee/` tables and the licence |
| `/app/entrypoint.mjs` | The start script (below) |
| `/app/legal/` | `LICENSE`, `NOTICE`, `THIRD-PARTY-NOTICES.md` |
| `/data/exports` | Export files, created for the `node` user with mode `0700` |

The image holds no credentials, no mapping file and no `neburyx.yaml`: settings arrive as environment variables and the mapping file is mounted. It runs as the unprivileged `node` user, sets `NEBURYX_HOST=0.0.0.0`, `NEBURYX_CONTAINER=true` and `NEBURYX_WEB_ROOT=/app/web`, exposes port 8080 and stops cleanly on `SIGTERM` and `SIGINT` (in-flight requests get 2 seconds, the process exits by 4 seconds). It declares no `HEALTHCHECK`; the compose file runs one against `/readyz`.

`entrypoint.mjs` registers three loaders with the API (`registerProfileExtension` in `services/api/src/profile/extension.ts`) and then runs `dist/cli.js` in the same process: one loader for the AI and evidence code (`ee/ask` and `ee/evidence`, composed into one extension), one for sign-in (`ee/auth`, the role policy of `ee/policy` and the audit sealing of `ee/audit`), kept apart so that sign-in switches on no AI or evidence feature, and one for the removal of old run records, kept apart so that it runs with every feature off ([Maintenance tasks](#maintenance-tasks)). Nothing in `ee/` is imported until a loader decides to load it ([The seams, and how `ee/` plugs in](#the-seams-and-how-ee-plugs-in)).

### Commands

The image's entrypoint is `node entrypoint.mjs`; the default command is `api`. `services/api/src/cli.ts` and `commands.ts` parse the command word, and `services/api/src/profile/extension-command.ts` runs commands that the loaded `ee/` code declares.

| Command | What it is | Needs | Exit codes |
|---|---|---|---|
| `api` (default) | The server: HTTP API, the web app, the in-process job runner and the source checks | `DATABASE_URL` (app role); `NEBURYX_CONFIG` for any source | runs until `SIGTERM`/`SIGINT`; `1` on a refused start |
| `migrate` | Applies the SQL migrations, installs the job queue tables, grants the app role, and exits | `DATABASE_MIGRATION_URL`, `DATABASE_APP_ROLE`; the same AI, agent, evidence and `NEBURYX_CONFIG` settings as `api`, so that it applies the `ee/` migrations the `api` needs | `0` done or nothing to apply; `1` otherwise, with one sentence |
| `test-source --name <source> [--write-probe]` | Tests one configured source as the local identity: server version, mapping summary, whether the login can write, whether the mapping fits the source, and how the server counts neighbors. `--write-probe` opens a write transaction, creates one empty node and always rolls back | `DATABASE_URL`, `NEBURYX_CONFIG`, the source's login variables, and an `api` that has started once | `0` pass or warn; `1` fail or configuration/database problem; `2` usage error or a name that is not configured |
| `source rebind <source> [--confirm <source>]` | Confirms that a source was pointed at another database on purpose (one transaction; reads nothing from the source). On a terminal it asks for the name again instead of `--confirm`. The event `source.rebind` commits with the change. See [source-rebind.md](source-rebind.md) | `DATABASE_URL`, `NEBURYX_CONFIG`; `NEBURYX_CURSOR_KEY`, which keys the identities in the event; a `test-source` run on the new connection first | `0` / `1` / `2` |
| `type-rules` | Prints what `hidden_types` of the mapping file hides from each role on each source, types hidden through a shared label marked, and whether that is what the database has recorded. Changes nothing and reads no source | `DATABASE_URL`, `NEBURYX_CONFIG`; a migrated database, no `api` start | `0` compared, same or not; `1` refused file, or nothing to compare with; `2` usage error |
| `type-rules record` | Records what `hidden_types` of the file hides from each role, for every source of the file, and prints what each role newly hides and shows. A source the file does not name keeps its record. A recorded row that cannot be read is replaced, and the command says so. One transaction, one run at a time, with one `source.type_rules.record` event for each source that changes; without the stored event nothing is recorded. Reads no source | as `type-rules` | `0` recorded, or nothing changes; `1` refused file, nothing was recorded, or it is not known whether the rules were recorded (run `type-rules`); `2` usage error |
| `init --source <id> --uri <uri> [--database <name>] [--username-env <name>] [--password-env <name>] [--connect-wait-ms <ms>] [--out <file>]` | Reads the schema (names only, through the gate's system runner and fixed schema templates) and writes a draft mapping. Refuses to overwrite `--out` | The login in the two named variables; no application database, no mapping file | `0` draft made; `1` could not be made; `2` usage error |
| `verify-pack <pack-file> --public-key <key-file>` | Checks an evidence pack offline against a reviewer's public key. Opens no source, database or socket | Nothing | `0` pass; `1` fail; `2` unreadable input or usage error |
| `link <source> <entity-type> <stable-id> [--case-ref <reference>] [--expires-in <hours>]` | Prints a signed deep link ([signed links](signed-links.md)) | `auth.mode` set, a `links` block, the variable it names, `server.public_url`, `DATABASE_URL`, `NEBURYX_CONFIG` | `0` / `1` / `2` |
| `verify-audit [--from <time>] [--to <time>] [--public-key <key-file>]... [--log <log-file>]...` | Checks the audit trail against its seals ([audit storage](audit-storage.md#checking-the-trail)) | `auth.mode` set, `DATABASE_URL` | `0` verified; `1` mismatch; `2` not checked |
| `admin invite --role <administrator\|investigator\|viewer> [--name <name>] [--email <address>] <sign-in name>` | Prints a one-time invite link, valid 24 hours | `auth.mode: user_based` (refused with single sign-on), `DATABASE_URL`, `NEBURYX_CONFIG` | `0` / `1` / `2` |
| `admin recovery-link --reset <password\|authenticator> <sign-in name>` | Prints a one-time recovery link, valid 72 hours; signs the person out everywhere | as above, and the authenticator key variable | `0` / `1` / `2` |
| `admin disable\|enable <sign-in name> \| --id <account id> \| --email <address>` | Shuts an account out or lets it back in | `auth.mode` set | `0` / `1` / `2` |
| `grant [--sensitive] <person> <source>` / `revoke <person> <source>` / `grants [<person>]` | Gives a person a source, takes it back, or lists the grants ([grants](grants.md)); each change is one `admin.grants.update` audit event | `auth.mode` set | `0` / `1` / `2` |
| `admin break-glass create [--replace]` / `admin break-glass unlock` | The local administrator account kept for when the identity provider is down (`auth.mode: sso` only); `create` asks for a password on a terminal | `auth.mode: sso`, the authenticator key | `0` / `1` / `2` |

`admin` and `link` are declared by `ee/auth`, `grant`, `revoke` and `grants` by `ee/policy`, `verify-audit` by `ee/audit` and `verify-pack` by `ee/evidence`, not by the API: they exist only where those packages are loaded, and an extension cannot take a built-in command word. `admin` declares that it needs the installation, so the runner opens the mapping and the application database before it runs; a source is never opened. Run a one-off command in a container with the same environment and mounts as the `api` service, for example `docker compose run --rm --no-deps api test-source --name my-graph`.

There is one server role. The `api` process also runs the job queue (graphile-worker, concurrency 1, on the application database) and the source checks; they are not separate processes.

| Job | Schedule | Source |
|---|---|---|
| `purge-deleted-investigations` | daily 03:17 | `services/api/src/jobs/maintenance.ts` |
| `purge-deleted-patterns` | daily 03:29 | same |
| `expire-exports` | daily 03:41 | same |
| `remove-purged-files` | every 10 minutes | same |
| `delete-dead-sessions` | daily 03:23 | `ee/auth`, where sign-in is on |
| `audit-partitions` | daily 02:23, and at start | `services/api/src/jobs/audit-partitions.ts` |
| `audit-seals` | every minute, and at start | `ee/audit`, where sign-in is on |
| evidence pack purge | daily 03:53 | `ee/evidence`; acts only with `retention.evidence_packs_days` set and the evidence settings good |
| `purge-pattern-history` | daily 03:53 | `services/api/src/jobs/pattern-history.ts` |
| `audit-retention` | daily 02:47 | `ee/audit`, where sign-in is on |

### How the web build is served

`apps/web` is a Vite build copied to `/app/web`. The API serves it from the same origin and port as `/v1` with `@fastify/static` (`services/api/src/app.ts`): a file that exists is sent as it is, and any other `GET` or `HEAD` that is not under `/v1` gets `index.html`, so client routes load. An unknown path under `/v1` answers the JSON error `NOT_FOUND`. Where `auth.mode` is set, `index.html` is never sent as the built file: the API sends a copy with `<meta name="neburyx-identity" content="user_based|sso">` added and `Cache-Control: no-store`, so the app learns the mode before it sends anything. `NEBURYX_WEB_ROOT` must hold a readable `index.html` or the start stops. `GET /healthz` (process up) and `GET /readyz` (database reachable, migrations match what the image ships, source reachability counts, audit queue counts) are public.

### Install shapes

| Shape | Folder | What starts | Use |
|---|---|---|---|
| Community install | `deploy/compose` | `db` (Postgres 16), `migrate` (runs and exits), `api`; four one-shot checker services that stop `up` with a message if a password or the cursor key is missing or malformed | Your own Neo4j, on one machine. See [install.md](install.md) |
| Demo | `deploy/demo` | The Community services, two Neo4j 5.26 containers (one per domain pack, 1 GB heap and 256 MB page cache each), a loader per graph, and a `config` step that combines the packs' mapping files into one | Try it on synthetic graphs. See [the demo README](../deploy/demo/README.md) |
| Release image | `deploy/release` | Nothing runs here: `release-image.mjs` builds one OCI archive for `linux/amd64` and `linux/arm64`, checks the platforms, searches every layer for an unreplaced release placeholder, checks that the web app's entry page names the release on both platforms, and pushes it with `skopeo` as `ghcr.io/neburyx/neburyx:<version>` (the tag without its `v`; there is no `latest`) | What `NEBURYX_IMAGE` and `NEBURYX_TAG` point at. See [the release README](../deploy/release/README.md) |

`pnpm dev` (`tools/dev`) is a developer entry, not an install shape: it runs `migrate` and the API from the working tree against a Neo4j and a Postgres you run yourself ([run-locally.md](run-locally.md)).

What each container holds:

| Container | Image | Holds | Network |
|---|---|---|---|
| `api` | A local build (`neburyx:latest`) by default; set `NEBURYX_IMAGE=ghcr.io/neburyx/neburyx` and `NEBURYX_TAG=<version>` for the release image | The process above. Mounts: `/etc/neburyx` (mapping file, `ask/` folder; read-only), `/data/exports` (volume `neburyx-exports`); a key file only if you add one (the demo's `compose.ask.yaml` mounts `/run/ask/key`) | Port 8080, published as `127.0.0.1:${NEBURYX_PORT:-8080}`. Reaches Postgres at `db:5432`, each Neo4j at the `uri` in the mapping, and the AI provider and lookup destinations only if configured |
| `migrate` | same image, command `migrate` | Runs once with the migration login; `api` starts only after it exits successfully. Gets no app password | Reaches Postgres only |
| `db` | `postgres:16.15` | Volume `neburyx-db`. First start creates the database `neburyx` owned by `neburyx_migrate`, the login `neburyx_migrate` and the login `neburyx_app` (`deploy/compose/initdb/10-roles.sql`) | Publishes nothing |
| Neo4j (demo only) | `neo4j:5.26` | A synthetic graph | Publishes nothing (`compose.dev.yaml` adds loopback ports for development) |

The API listens on `0.0.0.0:8080` inside the container and on `127.0.0.1:8080` when run outside one (`NEBURYX_HOST` default). Outside a container, a non-loopback `NEBURYX_HOST` logs `server.exposed`. With no `auth.mode` the app has no sign-in and every request acts as one local user, so the published port stays on loopback; Docker Engine 28 or newer is needed for that to hold against other machines on the same network segment.

### Upgrades and rollback

- The API never migrates. `migrate` is a separate command and a separate login; the `api` service never sees `DATABASE_MIGRATION_URL`. A start against a schema that is behind stops with "the database schema is behind this version; run neburyx migrate" or, on the database of release 0.2.2 or earlier, at the check that the audit store can take a write. With a type rule in the mapping file and no table of recorded type rules, that release's database included, it stops and says to run `neburyx migrate` first. Where only that table is missing and the mapping file has no type rule, the API starts and is not ready until `migrate` has run. `/readyz` compares the migration files the image ships with those the database holds.
- `migrate` takes a session advisory lock (`pg_advisory_lock`, id in `services/api/src/migrate/run.ts`) so that copies started together take turns. It then (1) creates the history tables if missing and revokes the app role's access to them, (2) on the first run only, grants the app role `SELECT, INSERT, UPDATE, DELETE` on the tables the migration login creates afterwards, (3) refuses a pending migration that sorts before an applied one, (4) applies pending application migrations, (5) installs or upgrades the job queue schema and grants the app role its tables, and (6) where the `ee/` code is loaded, applies `ee/migrations` last, recorded in a history table of their own. The application migrations run as one transaction: a failed file leaves nothing of that run applied. If an `ee/` migration fails, the application migrations of the run stay applied and the earlier `ee/` ones are kept.
- The app role gets data rights only: no DDL, no write access to the history tables, and `audit_events` is append-only for it (`INSERT`, `SELECT`; since `0037` it adds an event only through `audit_append`). Whole months past the retention are removed through `audit_drop_partition` ([retention](audit-storage.md#retention)).
- Upgrade: set `NEBURYX_TAG` to the new tag and run `docker compose up --wait`; `migrate` runs before `api`.
- Rollback is by tag: set the previous tag and run again. The older image's `migrate` accepts a database that has migrations it does not ship, applies what is pending and never undoes one. Only the previous tag is supported ([install.md](install.md#roll-back-by-one-tag)).
- Sign-in sessions, sign-ins in progress and request and sign-in limits are held in the memory of one process, so run one API process where `auth.mode` is set. Read slots, the circuit breaker and the request limiter are per process.

### Trust boundaries

| Boundary | How it is secured, as implemented |
|---|---|
| Browser to API | The API speaks plain HTTP; it serves no TLS. With no `auth.mode`, there is no authentication: one local identity, loopback publish. With `auth.mode` set, `server.public_url` is required and the API accepts a sign-in or a person only over an `https` public address behind a reverse proxy listed in `server.trusted_proxies` that sets `X-Forwarded-Proto: https`, or over `http` on `localhost`, `127.0.0.1` or `[::1]`. The only credential is a session cookie `nbx_session` (`__Host-nbx_session` over https): `HttpOnly`, `SameSite=Strict`, `Secure` over https, path `/`, holding 32 random bytes; the database keeps only its SHA-256. Defaults: 30 minutes idle, 12 hours absolute. Any request that changes something must carry `Origin` equal to the public origin and an `X-Neburyx-Proof` header (an HMAC of the cookie, handed out by `GET /v1/me`); `Sec-Fetch-Site` must be same-origin or none. The API accepts no bearer tokens, API keys or basic auth from a browser, and registers no CORS support. Responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and `frame-ancestors 'none'`; `/v1` answers are `no-store`; `Strict-Transport-Security` is sent over https. Single sign-on is OpenID Connect authorization code with PKCE (`S256`). With `auth.mode` set, every role (Administrator, Investigator, Viewer) sees the `pii` properties of a source masked, until an Administrator, or an Investigator with the sensitive-properties grant, turns masking off; a role hides nothing else inside a source, unless a `hidden_types` rule names entity types or relationship types to hide from it ([restricted types](#restricted-types), [masking](#masking), [identity.md](identity.md#limitations)) |
| API to Neo4j | The only code that imports the driver is `services/api/src/sources/`; the gate is the only caller (checked by `tools/workspace-checks`, see [architecture-checks.md](architecture-checks.md)). Sessions are opened with access mode `READ`; every read is a read transaction with a timeout. Statements are built-in templates or parameterised read-only file queries from the operator's folder; values go only as parameters. TLS is the scheme of the source's `uri` (`neo4j`, `neo4j+s`, `neo4j+ssc`, `bolt`, `bolt+s`, `bolt+ssc`); the mapping has no other TLS key. The login is basic auth, read from the two environment variables the mapping names, never from the file. `test-source` reports whether the login can write; `--write-probe` is the one place that writes, and it rolls back |
| API to Postgres | One connection string per login. `DATABASE_URL` is the app role, used by `api` and by `test-source`, `source rebind`, `type-rules` and `admin`; `DATABASE_MIGRATION_URL` is the owner role, read only by `migrate`. The strings are handed to the `pg` driver; the code sets no TLS option, and the shipped stacks reach Postgres over the compose network only. The start refuses a database where the audit store cannot take a write or `synchronous_commit` is `off`. Authenticator secrets are stored sealed under the key in the variable `auth.totp_key_env` names |
| API to AI provider | Only where a provider key is set (`NEBURYX_ASK_API_KEY` or a key file readable by its owner only) and the feature is on. The only provider is Anthropic and its address is fixed in code (`https://api.anthropic.com`); no setting changes it and the other `ANTHROPIC_*` variables are ignored (a set `ANTHROPIC_CUSTOM_HEADERS` stops the start). A redirect is never followed, so the key cannot go to another origin. A model call is refused before it is made unless its audit labels are valid, and an answer is refused with `AUDIT_UNAVAILABLE` when its audit record was not durably written. The model reads and writes no Cypher: it maps a question to an intent and inputs, and the reads go through the gate as AI reads (limited to `NEBURYX_AI_MAX_SLOT_SHARE` of the read slots). Tracing to a third party is off unless `NEBURYX_ASSISTANT_TRACING=on` |
| API to lookup destination | Only destinations in the operator's file (`NEBURYX_LOOKUP_CONFIG`), only after the analyst confirms the exact payload and destination (a single-use signed approval, 15 minutes). `https` only; the name is resolved at send time, every address is checked, and the connection goes to one checked address; private ranges only with `allowPrivateAddress: true`, loopback, link-local, metadata and reserved ranges never; certificates always verified; no redirect, no retry, no proxy from the environment. The optional credential goes out as `Authorization: Bearer` from the variable the file names. The result is shown as outside text. See [external-lookup.md](external-lookup.md) |
| Record-link redirect | `GET /v1/source-links/{ref}` re-reads the element through the gate (so access is re-checked), writes the audit event `source.link` before it answers, and answers `302` to the mapping's link template with the value percent-encoded. The address must parse as `https` with no user-info, keep the template's own host and stay within 4096 characters. A request that another site started or a prefetch is refused. Every refusal of a well-formed request is the same `NOT_FOUND` (an over-rate request answers `RATE_LIMITED`, a malformed reference or query `INVALID_REQUEST`); a browser tab gets a short page with a restrictive `Content-Security-Policy`. The answer is `no-store` with `Referrer-Policy: no-referrer`, and the address is never in a body |
| API to local files | The mapping, Ask folder, watchlists folder and lookup file are read at start. Exports go to `NEBURYX_EXPORT_DIR` (mode `0700` directory, `0600` files, never served by path). Evidence packs go to `NEBURYX_EVIDENCE_STORE_DIR`, signed with the Ed25519 key in `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` (owner-only file) |

## Repository layout and components

The repository is a pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `ee/*`, `services/*`, `packages/*`, `tools/*`) under Apache-2.0, including `ee/`.

| Path | Holds |
|---|---|
| `apps/web` | The web client: React 19, React Router, Vite, Cytoscape.js for the graph canvas |
| `services/api` | The API server (Fastify), the gate, the mapping loader, the commands and the SQL migrations |
| `ee/*` | The sign-in, role policy, audit sealing, AI and evidence code, loaded through an interface the API defines (below) |
| `packages/contracts` | Zod schemas shared by the API, the web app and `ee/`, the error table, the `ProfileExtension` contract and the generated `openapi.json` |
| `packages/test-containers`, `test-neo4j`, `test-idp` | Test support: container start with retry, access to a Neo4j server of your own, an OpenID Connect provider with synthetic people. None ships in the image |
| `domain-packs` | Ready-made mapping files and Ask folders (`banking-fraud`, `insurance-claims`), plain YAML and Markdown, synthetic only |
| `deploy/docker`, `compose`, `demo`, `release` | The image build, the install, the demo and the release script |
| `vendor/neburyx-kit` | Eight pinned library tarballs and `checksums.txt` |
| `tools/*` | Developer and verification tools (below); none ships in the image |
| `docs` | This documentation |

### `ee/` packages

| Package | Name | One line |
|---|---|---|
| `ee/ai-runtime` | `@neburyx/ee-ai-runtime` | Provider settings and key reading, the model call wrapped in the audit rule, the gate client the AI features read through, the tracing guard |
| `ee/ask` | `@neburyx/ee-ask` | The AI extension: Ask, the case summary, the assistant and its threads, and the agent runs and checked lists; the Ask folder loader, classifier, prompts, evidence assembly and the evaluation harness |
| `ee/assistant-agent` | `@neburyx/ee-assistant-agent` | The thin port over the agent loop of `agent-kit`, the chat models, the analysis tool installer and the call guard |
| `ee/audit` | `@neburyx/ee-audit` | The sealing of the audit trail, its retention and the `verify-audit` command, loaded with sign-in; also an audit sink that only tests use. The application's own audit writer is in `services/api` |
| `ee/auth` | `@neburyx/ee-auth` | Sign-in: server-side sessions, local accounts with password and authenticator code, invites and recovery links, OpenID Connect, the break-glass account and the `admin` command |
| `ee/evidence` | `@neburyx/ee-evidence` | The evidence pack builder, reader, local store, signer and verifier, the capture and read routes and the `verify-pack` command |
| `ee/policy` | `@neburyx/ee-policy` | The role policy (grants per source, masking, hidden types) and the `grant`, `revoke` and `grants` commands, loaded with sign-in |
| `ee/migrations` | none | SQL for the tables of the `ee/` packages (Ask, summary, assistant and agent run and thread tables, checked lists, `evidence_packs`, `sessions`, local credentials, invites, teams, source grants) |

### The vendored libraries

`vendor/neburyx-kit/` holds eight tarballs of the Apache-2.0 `@neburyx-kit/*` libraries of the [Neburyx Kit](https://github.com/Neburyx/neburyx-kit), each pinned by SHA-256 in `checksums.txt` and mapped by `overrides` in `pnpm-workspace.yaml`; nothing is fetched from a registry ([kit-artifacts.md](kit-artifacts.md)).

| Tarball | Used by |
|---|---|
| `contracts` 0.2.0 | `services/api`, `ee/ai-runtime`, `ee/ask`, `ee/assistant-agent` |
| `llm-runtime` 0.2.1, `llm-providers` 0.2.1 | The model request and the Anthropic client: `ee/ai-runtime`, `ee/assistant-agent`, `ee/ask` (runtime) |
| `grounded-answers` 0.3.0 | The answer check and its worker runner: `ee/ask` |
| `agent-kit` 0.6.0 | The assistant's agent loop and tool guard: `ee/assistant-agent` |
| `screening` 0.1.1 | The watchlist check: `services/api` (also reached by `agent-kit`) |
| `graph-analysis` 0.2.0 | The analysis tools, reached only through `agent-kit` |
| `evals` 0.1.1 | The evaluation tools `tools/ask-eval` and `tools/summary-suite`; not in the image |

### `services/api/src`

Main top-level files: `main.ts` (starts the server), `cli.ts` and `commands.ts` (command words and flags), `serve.ts` (signals and shutdown), `start.ts` (the start sequence), `app.ts` (the Fastify app and the core routes), `app-store.ts` (the application database), `config.ts` (environment settings), `permissions.ts` (the permission each route declares), `exposure.ts`, `errors.ts`, `logger.ts`.

| Folder | One line |
|---|---|
| `gate/` | The one gate every source read passes: resolve context, validate, authorize, execute, normalize, redact, audit; the template catalog and the cursor codec |
| `sources/` | The Neo4j adapter, the only code that imports the driver; the write probe |
| `mapping/` | Loading, checking and projecting the mapping file; link templates; dev reload |
| `graph/` | Expand, paths, coverage, neighbor counts, degree preview, template runs, derived neighbors |
| `search/`, `entities/`, `edges/`, `reference/` | Search, entity and relationship reads, and the signed references clients hold |
| `patterns/` | Pattern validate, preview, run, and saved patterns with their event history |
| `investigations/`, `exports/` | Saved investigations, drafts, named views, deletion and restore; export files |
| `registry/`, `source-ping/`, `source-state/`, `source-test/`, `source-rebind/`, `source-links/` | Source rows and profiles, scheduled reachability checks, state rules, the `test-source` command, the `source rebind` command, the record-link redirect |
| `init/` | The `init` command and its draft mapping |
| `lookup/`, `watchlists/` | Outside lookup and approved watchlists |
| `identity/` | What the API does around sign-in: mode, request checks and headers, the principal of a request |
| `profile/` | The extension contract on the API side: loader registry, composition, route mounting, extension commands, AI enablement and the older switch |
| `seams/` | The Community defaults and in-process read slots and breaker (below) |
| `audit/` | The durable and queued audit writers, the store and standard-output sinks |
| `db/`, `migrate/`, `health/`, `jobs/` | Postgres access and repositories, the `migrate` command, `/readyz`, the job runner and maintenance tasks |
| `rate/`, `ask/` | The request limiter; the Ask runner and file queries |
| `testing/`, `compose/`, `image/`, `fuzz/`, `readme/` | Test rigs and test suites (compose, image, fuzz, documentation checks); `testing/` is never imported by production code |

### The seams, and how `ee/` plugs in

`services/api/src/seams/seams.ts` defines the interfaces the API depends on, and `community-seams.ts` supplies the defaults.

| Seam | Default (no `ee/` code) | Supplied by |
|---|---|---|
| `policy` (`authorizeSource`, `decidePerson`, `decideSource`) | Allows the one local person every source | `ee/policy`, where `auth.mode` is set: a source only with a grant, `pii` values masked unless a permitted person asks for them, `hidden_types` applied. A start with a mode and no policy is refused |
| `audit`, `privilegedAudit`, `readAudit` | a writer that keeps nothing (`communityAudit`) | the API's own wiring (`audit/wiring.ts`): `readAudit` is the durable writer to `audit_events`; the others queue or write in the caller's transaction |
| `coordinator` (read slots with the circuit breaker) | In-process slots and breaker | not replaced |
| `principals` | The one local identity | `ee/auth`, where `auth.mode` is set |
| `askClassifier`, `caseSummarizer` | Answer "not available" | `ee/ask`, once configured |
| `evidencePacks` | Answers "not available" | `ee/evidence`, once configured |

An extension is an object of the `ProfileExtension` contract in `packages/contracts/src/extension.ts`: route groups with the permission each route declares, sign-in routes, a principal resolver and request guard, maintenance tasks, commands, a migrations folder, `configure`, `openStores` and the hooks that hand it the logger and the audit writers. `start.ts` loads, configures and mounts it before it opens the database stores, and refuses a start that asks for a feature the build does not carry.

| Loaded when (any one) | Code loaded |
|---|---|
| `NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE` is set, and Ask, the summary or the assistant is not turned `off` (`NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED`, `NEBURYX_ASSISTANT_ENABLED`) | AI and evidence extension. The routes of the features that are on are mounted; `GET /v1/ai/status` says which can run |
| `NEBURYX_AGENT_ENABLED` is unset, empty or `on` (the image default) | The same extension, with the agent alone: it plans from the pack's patterns and calls no model, so it needs no key |
| `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` or `NEBURYX_EVIDENCE_STORE_DIR` is set | The same extension; evidence packs are on only when both settings are good ([evidence-packs.md](evidence-packs.md)) |
| `NEBURYX_PROFILE=enterprise` together with `ai.preview: true` in the mapping (one without the other is refused) | The same extension, and `edition` in `GET /v1/me` is `enterprise` |
| `auth.mode` is set in the mapping | The sign-in code (`ee/auth`), the role policy with the grant commands (`ee/policy`), and the sealing, retention and checking of the audit trail (`ee/audit`). It switches on no AI or evidence feature |

Setting `NEBURYX_AGENT_ENABLED=off` and giving no key, evidence setting, older switch or `auth.mode` loads no `ee/` code and applies no `ee/` migration. `migrate` makes the same decision from the same environment, which is why it needs the same settings. In a build with no entry script that registers loaders, a setting that asks for `ee/` code stops the start with a message that names it.

There is one image and no licence gate. `GET /v1/me` reports `edition` as `enterprise` only for the older switch pair (`NEBURYX_PROFILE=enterprise` together with `ai.preview: true`; one without the other is refused at start, `profile/switch.ts`) and as `community` otherwise; no route or feature branches on that value. The other places of this page that mention `edition` mean this switch. Ask, the summary and the assistant start where a provider key is set; the agent needs none; evidence packs start with their own two settings. See [ai-preview.md](ai-preview.md).

The rule that keeps the layers apart is checked at build time ([architecture-checks.md](architecture-checks.md#community-code-never-imports-ee)): a production file outside `ee/` may not import `ee/` or an `@neburyx/ee-*` package, and no package outside `ee/` may list one in `dependencies`, `peerDependencies` or `optionalDependencies` (development dependencies for tests are allowed). Only the entry scripts (`deploy/docker/entrypoint.mjs`, `tools/dev/entry/enterprise-entry.mjs` and the two evaluation entry scripts) are exempt. `ee/` code is held to the other rules: it cannot import the Neo4j driver, `sources/`, or the gate's executor, so its reads also go through the gate.

### `tools/*`

| Group | Folders |
|---|---|
| Developer entry points | `dev` (`pnpm dev`), `demo-graph` (builds a synthetic graph from a pack and loads it), `renderer-spike`, `driver-check`, `fonts` |
| Suites that test a property end to end | `cancellation-suite`, `concurrency-suite`, `save-suite`, `evidence-suite`, `identity-suite`, `audit-suite`, `ask-safety-suite`, `summary-suite`, `ux` (Playwright at 1440 and 1280 widths on the built web app) |
| Evaluation | `ask-eval` (scores Ask's classifier on recorded replies, with no model call; its `record` mode makes budgeted live calls), `summary-suite` |
| Build and release checks | `workspace-checks` (the architecture, domain-word and audit-routing checks), `kit-artifacts` (checksum and licence checks of the vendored tarballs), `release-checks`, `ci`, `dco-check`, `test-register` (the checker of the registers that the identity and audit suites keep) |

### The web app

`apps/web/src` is organised by feature folder. `api/` is the only place that calls `/v1`; it validates every answer with the `packages/contracts` schemas. Main routes (`routes.tsx`): `/` (home), `/investigations`, `/search`, `/patterns`, `/sources`, `/explore/:investigationId`, `/assistant/:investigationId`, a deep-link route, and `/invite` and `/recover` for sign-in links.

| Area | Main folders |
|---|---|
| Shell and session | `shell`, `session`, `sign-in`, `account`, `account-link`, `invite`, `recovery`, `banner`, `help`, `tour`, `first-run` |
| Graph workspace | `workspace`, `canvas` (Cytoscape renderer), `inspector`, `groups`, `compare`, `paths`, `table`, `mask`, `views`, `windows` |
| Finding and reading | `home`, `search`, `investigations`, `investigations-page`, `sources`, `evidence`, `lookup`, `screening` |
| Patterns and saving | `patterns`, `draft`, `lifecycle`, `exports` |
| AI features (shown where the API reports them available) | `ask`, `summary`, `assistant`, `agent-run`, `leads`, `ai` |
| Client state | `state` |

`state/` keeps four kinds of client state apart (`state/client-state.ts`): server state (cached results by query key), investigation state (the source and the element references), presentation state (selection, positions, pins, hidden items, filters, viewport) and job state. The loaded graph is derived from server and investigation state and is not stored. A separate masking flag travels with every read. Workspace checks fail the build if code outside `api/` calls `/v1`, if the web app declares a second type for a contracts shape, contains Cypher text, or depends on a database or graph client.

## Persistence

The application keeps its own state in one PostgreSQL database (16.15 in the compose file and the test image). Migration `0020` needs PostgreSQL 13 or newer and a UTF-8 database. Neo4j is never written: the product holds references, counts, notes and layouts about a source, and reads the source through the gate each time it needs a value.

The schema is plain SQL files run by the Kysely `Migrator`. The job queue is `graphile-worker`, in its own `graphile_worker` schema.

### Two migration histories

| | Core | Extension |
|---|---|---|
| Files | `services/api/migrations/NNNN-name.sql` | `ee/migrations/NNNN-name.sql` (36 files, numbered from `0001` to `0048` with gaps) |
| Recorded in | `kysely_migration`, `kysely_migration_lock` | `kysely_migration_ee`, `kysely_migration_lock_ee` |
| Applied when | `neburyx migrate`, always | `neburyx migrate`, when the extension is loaded |
| Applied by | the migration login (`DATABASE_MIGRATION_URL`) | the same login, after the core files and the job queue step |

Numbers are four digits and a name. A gap in the numbers is not an error. Names sort as text and the order of application is the sort order.

The two histories are separate so that a new core file never sorts before an extension file that is already applied. `ee/migrations/README.md` and `services/api/migrations/README.md` carry the rules for writing a file.

The extension is loaded under the conditions of the table under [The seams](#the-seams-and-how-ee-plugs-in) (the same test in `services/api/src/start.ts` and `services/api/src/migrate/enterprise-directory.ts`), and `auth.mode` loads the identity files apart from the AI and evidence settings.

Everything ships in one image and under Apache-2.0. Loading the extension changes which tables exist, not the licence.

What `neburyx migrate` does, in order (`services/api/src/migrate/run.ts`, `grants.ts`):

1. Takes the advisory lock `pg_advisory_lock(5156813097145562941)`, so several copies can run it at once and one works.
2. Checks that the role named by `DATABASE_APP_ROLE` exists, or stops with `unknown-role`.
3. Creates the core history tables if missing, and revokes all rights on them from the app role.
4. On the first run only, creates `neburyx_setup` and grants the app role `USAGE` on schema `public` and default privileges: `SELECT, INSERT, UPDATE, DELETE` on tables, `USAGE, SELECT` on sequences.
5. Refuses a shipped file that sorts before an applied name and is not applied (`out-of-order`). A name applied but not shipped (a rollback to an older image) gets a stand-in no-op.
6. Applies every pending core file in one transaction.
7. Grants `EXECUTE` on `public.applied_migrations()` and `public.applied_preview_migrations()` to the app role, and on `audit_append`, `audit_create_partition`, `audit_drop_partition` and `audit_purge_pattern_events` to the app role only, in every install. Through these four the app role adds an audit event, makes a month's partition, removes a month of the trail and removes expired pattern history.
8. Runs the `graphile-worker` migrations, then grants the app role `SELECT, INSERT, UPDATE, DELETE` on the queue tables (`SELECT` only on `graphile_worker.migrations`), a row-level policy `neburyx_app_access`, and `EXECUTE` on the queue functions.
9. If the extension is loaded: creates its history tables, runs the same out-of-order check, applies its pending files in one transaction, and grants `EXECUTE` on `evidence_packs_claim` and `evidence_packs_purge` to the app role only.

Failure rules:

- An extension failure exits 1 and names the file. The core files and the queue step stay committed, and so do earlier extension files.
- A queue failure says the job queue step failed after the application migrations were applied.
- Migrations are forward only. A change that removes or renames something is made in two steps across a minor version (add, then remove). The one documented exception is `ee/migrations/0004-drop-ask-plans.sql`, which drops `ask_plans` and `ask_runs.plan_id`.
- To roll back, run the previous image tag against the newer schema (`docs/install.md`, "Roll back by one tag"). The older release must tolerate the newer schema, which the expand-then-contract rule is for.

The extension files create their own tables, add triggers on `investigations`, reference `users` and `investigations` by foreign key, and adopt `audit_events` (`CREATE TABLE IF NOT EXISTS`, which the core file `0023` also uses). No extension file issues `ALTER TABLE` against a core table. No test enforces that as a rule; the separate history table is what the product relies on.

Compose runs `migrate` as a one-shot service before `api` (`deploy/compose/compose.yaml`). The API does not read `DATABASE_MIGRATION_URL`.

### Roles

| Role | Used by | May |
|---|---|---|
| Migration role (`neburyx_migrate` in compose, owner of database `neburyx`; `neburyx_dev_migrate` in `tools/dev/external-postgres.sql`) | `neburyx migrate` only | create and alter tables, own the history tables, run the extension files |
| App role (`neburyx_app`; `neburyx_dev_app`) | the API process, through `DATABASE_URL` | `SELECT, INSERT, UPDATE, DELETE` on tables made by the migration role, plus the grants in the steps above |

The app role cannot read or write the history tables. `/readyz` reads the applied names through the two `SECURITY DEFINER` functions (`search_path` pinned, `REVOKE ... FROM PUBLIC`). `applied_preview_migrations()` returns nothing while `kysely_migration_ee` does not exist.

The app pool holds at most 5 connections (`POOL_SIZE` in `services/api/src/db/pool.ts`). The store sets a statement timeout of 10 s and a query timeout of 15 s (`app-store.ts`).

### What the database refuses to change

| Table | Mechanism |
|---|---|
| `audit_events` | `UPDATE`, `DELETE` and `TRUNCATE` revoked from every holder but the owner, so the app role reads it and adds an event only through `audit_append`. No trigger. A month past the retention goes only through `audit_drop_partition`. |
| `audit_seals` | `UPDATE`, `DELETE` and `TRUNCATE` revoked from every holder but the owner, so the app role reads and adds seals. No trigger. |
| `pattern_events` | the same revoke, plus triggers refusing `UPDATE`, `DELETE` and `TRUNCATE`. A row past the retention goes only through `audit_purge_pattern_events`, which writes its event in the same transaction. |
| `file_cleanup` | `UPDATE` and `TRUNCATE` revoked; `DELETE` allowed |
| `evidence_packs` | revoke, plus a trigger. `DELETE` goes only through `evidence_packs_purge` (`SECURITY DEFINER`): the session login must not be the owner or a member of the owner role, and an `evidence.pack.purge` success event for that pack must have been written in the same transaction. A `TRUNCATE` trigger exists. |
| `evidence_pack_findings` | revoke, plus a trigger refusing `UPDATE` and `DELETE` |
| `checked_lists` | a trigger refusing `UPDATE` |
| `deployment.reference_key` | trigger `deployment_reference_key_once` refuses a change once set |

A login that owns the tables can drop a trigger. The app role cannot.

### Tables

Final shapes, after every `ALTER` and `DROP` of both histories. "Ext" marks a table made by an extension file.

**Deployment and people**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `deployment` | one row for the installation | `id boolean` primary key `CHECK (id)`; `edition` in `community`, `enterprise`; `identity_mode` in `none`, `sso`, `user_based`; `initialized_at`; `reference_key bytea` (32 bytes, see "Identifier encoding") |
| `users` | people and the local account | `issuer` + `subject` unique; `login_name`; `break_glass`; `display_name`; `email`; `role` in `administrator`, `investigator`, `viewer`; `status` in `active`, `disabled`; `grants_version`; `last_active_at`. Partial unique indexes: one active local login name, one break-glass account |
| `settings` | the installation's saved console settings, one row per change | primary key (`key`, `version`); `value jsonb`; `updated_by`, `updated_at`. The newest version of a key is in force |
| `user_preferences` | a person's saved settings | primary key (`user_id`, `key`); `value jsonb` |

The first start inserts a `local` administrator (issuer `local`, subject `local`) and fixes the identity mode. A start whose mode differs from the stored one is refused (`IdentityModeMismatchError`). `deployment.edition` is inserted as `community`. `GET /v1/me` reports `enterprise` only when the older switch is on. The value does not gate any feature.

**Sources**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `sources` | the mapping's sources, copied at each start | `id` text primary key; `alias`; `connector` = `neo4j`; `uri`; `database`; `secret_ref` (the two environment variable names, never the secret); `synthetic`; `config_hash`; `identity_hash`; `state` in `connected`, `degraded`, `unavailable`, `unknown`; `state_reason`; `removed_at` |
| `recorded_type_rules` | the `hidden_types` rules last recorded by `neburyx type-rules record`. `neburyx type-rules` compares a file with them, and so do the start and every running process: the start is refused, and a running process serves nothing of a source, where the file's rules differ | `source_id` text primary key, with no reference to `sources`; `rules jsonb`: for each role the hidden entity types, labels and relationship types. A source with no row has none. |
| `source_checks` | results of start-up and manual checks | `source_id` foreign key; `checked_at`; `outcome` in `pass`, `warn`, `fail`; `server_version`; `read_only_check` in `privileges-inspected`, `write-probe`, `not-verified`; `schema_hash`; `report jsonb`; `identity_hash`; `config_hash`. The newest 50 per source are kept (`KEPT_CHECKS`). |

**Investigations and work product**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `investigations` | one investigation, one source | `source_id` foreign key; `source_identity_hash`; `owner_id`; `title` 1 to 200 characters; `case_ref` 1 to 100; `starting_entity_type` and `starting_stable_id` (both or neither; the ID is 1 to 266,691 characters); `status` in `open`, `closed`, `archived`; `deleted_at`, `purge_after`, `deleted_by`; `version >= 1`. Trigram indexes on `title` and `case_ref`. |
| `saved_views` | the draft and named views of an investigation | `investigation_id` (cascade); `kind` in `draft`, `named`; `name` 1 to 120; `notes` up to 10,000; `ai_notes`, `layout`, `query_context` (`jsonb`); `mapping_hash`; `content_hash`; `based_on_view_id`; `node_count`, `edge_count`; one draft per (investigation, creator); soft delete with `deleted_at`, `deleted_by`, `deletion_note` (only a named view can be deleted) |
| `saved_patterns` | saved pattern runs and definitions | `owner_id`; `source_id`; `name` 1 to 100; `kind` in `preset-run`, `definition`; `preset_id`, `template_id`, `template_version`; `params`, `definition` (`jsonb`); `anchor_entity_type`, `anchor_stable_id`; `visibility` in `private`, `shared`; `deleted_at` with `purge_after` (both or neither); `version`. Unique name per owner and source, compared after trimming and Unicode NFC, case folded. |
| `pattern_events` | history of pattern changes | `action` in `saved`, `changed`, `shared`, `unshared`, `copied`, `deleted`; `pattern_id` has no foreign key, so history outlives the pattern; append only, removed at the audit retention |
| `lookup_approvals` | a waiting or used approval for an external lookup | `actor_id`; `investigation_id` (cascade); `source_id`; `status` in `waiting`, `used`; `expires_at`. Identifiers and times only. |
| `checked_lists` (ext) | a saved checklist of an investigation | one per (investigation, saver); `document jsonb` holds check IDs, labels, states, figures and element keys, never values; `content_hash`; `version = 1`; never updated |

**Exports**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `exports` | one row per export file | `investigation_id` (nullable, cascade); `view_id`; `requested_by`; `kind` in `view`, `table-csv`, `audit-csv`; `format` in `json`, `csv`, `png`; `masked`, `masked_field_count`; `status` in `pending`, `ready`, `failed`, `expired`; `filename`, `storage_key`, `size_bytes`, `sha256`; `expires_at`; `source_identity_hash`; `held_references` (`jsonb`, `0047`: the entities and relationships the file names, and for a table of entities with **Last observed (UTC)** or **Neighbors (loaded)** the supporting relationships those columns are taken from, as stored references and no value; `NULL` for a row made before the column, which is not an empty list). An `audit-csv` has no investigation. The file itself is on disk, not in the row. |
| `export_idempotency` | stored answers of calls that carry an `Idempotency-Key` | primary key (`user_id`, `key`); key matches `^[A-Za-z0-9_-]{16,64}$`; `fingerprint` (SHA-256 of method, path, query, canonical body and the source's identity); `policy_version`; `state` in `running`, `done`; `status_code`; `response jsonb`; `refusal_access` and `refusal_event` (for a refusal, whether it was recorded `denied`, and what that event named: action, resource and fixed detail, no value; also set for an answer that held a refusal beside its data). Rows older than 24 hours are deleted. |
| `file_cleanup` | export files waiting to be removed from disk | `storage_key` primary key, `created_at` |

**Audit and history**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `audit_events` | the audit log | partitioned by month (UTC) on `at`; primary key (`at`, `id`); `actor_id`; `actor_role` (nullable); `action`; `result` in `success`, `denied`, `partial`, `refused`, `failed`; `source_id`; `investigation_id`; `resource_type`; `resource_ref`; `trace_id`; `detail jsonb`. Indexes on actor, action, investigation, source and trace. |
| `audit_seals` | the chain of seals over five-minute windows of the audit log, written where sign-in is on | `seq` primary key; `window_start`, `window_end`; `event_count`; `events_hash`, `prev_seal_hash`, `seal_hash`; `signature` (null with no signing key); `sealed_at` |
| `audit_retention_state` | the last run of the removal of old audit months | one row: `run_id`, `started_at`, `completed_at`, `blocked_months` |
| `pattern_history_purges` | marks the transaction in which `audit_purge_pattern_events` is removing rows | `transaction_id`; the app role has no right on it |
| `ask_runs` (ext) | one row per Ask question | `actor_id`; `intent`; `outcome` in `complete`, `partial`, `failed`; `row_count`; `elapsed_ms`. No question text, no value. |

**AI runs, threads and agent runs (ext)**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `summary_runs`, `summary_run_calls`, `summary_run_removals` | record of each case summary and its model calls | `summary_run_calls.instructions_text`, `values_text` and `reply_text`, and `summary_run_removals.text` (each removed passage, with its `reason`), hold real names and values and the model's text. No route reads them. Removed after the retention time (default 30 days). |
| `assistant_runs`, `assistant_run_calls` | the same for assistant turns | same text columns; `error_class`, `error_code`, `error_type`; `tools_offered`; `thread_epoch`. Same retention. |
| `assistant_threads` | one thread per person per investigation | unique (`investigation_id`, `user_id`); cascade on the investigation |
| `assistant_turns` | the person's questions and the answers | `route` in `ask`, `view`, `refuse`; `outcome` in `answered`, `refused`, `waiting`; `question_hash` (64 hex); `question_text` 1 to 4,000; `mask_on`; `answer jsonb`; `intent`, `template_id`, `model_ref`, `prompt_version`, token counts; `run_id` |
| `assistant_investigation_epochs`, `assistant_thread_person_epochs`, `assistant_thread_clears` | counters that tell a client its thread was cleared | integers and times |
| `assistant_pending_confirmations` | a confirmation the assistant waits for | `status` in `waiting`, `used`, `dropped`; one waiting row per person |
| `agent_runs` | agent runs | identifiers, enums, versions, limits and usage counts, lease and owner, `steps`, `step_summary`, `leads` (`jsonb`), wait columns, `patterns_considered`, `hidden_types` (the names of the types hidden from the person at the start); one run in progress per person; cascade on the investigation |
| `agent_run_tombstones` | proof that a run existed | pruned after 30 days by the delete trigger of `agent_runs` |

A trigger on `investigations` (`assistant_clear_on_close`) clears threads and pending confirmations when an investigation is closed, archived or deleted. A second (`agent_runs_clear_on_close`) deletes its agent runs.

**Evidence packs (ext)**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `evidence_packs` | one row per pack | `pack_id` text primary key; `investigation_id`, `source_id`, `created_by` stored as text with no foreign keys, so a pack outlives its investigation; `size_bytes`; `sha256`; `zip_sha256` (null = made before the column, never served); `storage_key`; `source_identity_hash`; `policy_version`. The pack is on disk under `NEBURYX_EVIDENCE_STORE_DIR`. |
| `evidence_pack_findings` | a damaged-pack finding | primary key (`pack_id`, `kind`); `kind` is `damaged` |

**Sign-in (ext, present when `auth.mode` is set)**

| Table | Purpose | Notable columns and constraints |
|---|---|---|
| `sessions` | sign-ins | `id bytea` is the SHA-256 of the token (32 bytes), so the token is not stored; `user_id` (cascade); `created_at`, `last_seen_at`, `idle_expires_at`, `expires_at`, `revoked_at` |
| `local_credentials` | password and authenticator of a local account | `password_hash`; `totp_secret bytea` (ciphertext under the key named by `auth.totp_key_env`); `totp_enrolled_at`; `totp_last_step`; `failed_attempts`; `locked_until`; `password_changed_at`; `credential_version`; `throttle_cleared_at` |
| `user_invites` | invite, password reset and authenticator reset links | `purpose` in `invite`, `password_reset`, `mfa_reset`; `token_hash bytea` unique (32 bytes); `role`; `created_by`; `expires_at`, `used_at`, `revoked_at`; one open invite per login name and one open recovery link per user |
| `sign_in_commits` | a counter | one row, `written bigint` |
| `teams`, `team_members` | groups copied from the identity provider or made locally | `origin` in `sso`, `local`; `external_group_id` unique; `team_members` primary key (`team_id`, `user_id`). A team grants no access. |
| `source_grants` | the sources a person may read | primary key (`user_id`, `source_id`); `user_id` cascades; `view_sensitive`; `granted_by`; `granted_at`. Any insert, change or delete raises the person's `users.grants_version`. A trigger refuses moving a grant to another person or source. A source that leaves the mapping keeps its grants. |

**Created by tools, not by SQL files:** `kysely_migration`, `kysely_migration_lock`, `kysely_migration_ee`, `kysely_migration_lock_ee` (Kysely), `neburyx_setup` (`grants.ts`: one row per app role that received the first-run grants), and the `graphile_worker` schema.

### What is stored, and what is not

Never stored in Postgres: a source's property values as a record of the graph, a source credential (only the environment variable names, in `sources.secret_ref`), a password in clear (only a hash), a session token (only its hash), Cypher text, or a model provider key.

Tables that do hold values, titles or text:

| Where | What |
|---|---|
| `investigations` | `title` and `case_ref` (typed by the person, or a generated title with the type's name and, for an ordinary type, the stable ID; for a personal-data type the display name, never the value), `starting_stable_id` |
| `saved_views` | `notes` (typed), `name`, `layout` (references, positions, pinned and hidden flags, group labels; no property values), `query_context` (loaded references, expansions and the filters the person chose, including filter values; no filter on a personal-data property), `ai_notes` (sentences in placeholder form, resolved when read) |
| `saved_patterns` | `params`, `definition`, `anchor_stable_id`: values the person chose, as parameters and structure, never query text |
| `assistant_turns` | `question_text` and `answer`, cleared when the investigation is deleted, and when it closes or is archived unless the rule keeps chats |
| `summary_run_calls`, `assistant_run_calls`, `summary_run_removals` | real names and values and the model's text. This is the one place raw graph values persist. No route reads it, and the default retention is 30 days. |
| `export_idempotency.response` | the answer as sent, kept 24 hours. For a pattern or template run the answer holds its nodes and edges with their properties as the gate returned them. |
| `audit_events` | references, trace IDs and a `detail` object. The one raw personal datum is the client address in a break-glass sign-in. |
| `users` | display names and email addresses |

Outside Postgres: export files under `NEBURYX_EXPORT_DIR` hold what was exported (masked when the person asked for it, and for a signed-in person unless they had turned masking off). Evidence packs under `NEBURYX_EVIDENCE_STORE_DIR` hold the evidence and its elements.

Where an identity mode is configured, a person reads a source only with a grant for it ([grants](grants.md)); inside a source a role hides what [masking](#masking) covers and the types a `hidden_types` rule names for it ([restricted types](#restricted-types)). With no mode there is one local person, who reads every source.

### Identifier encoding

A source's stable ID can hold characters PostgreSQL cannot store, or look like the marker. Three layers keep the ID usable and, for personal data, unreadable at rest.

1. **`~e1:` marker** (`services/api/src/reference/stored-text.ts`). An ID that PostgreSQL can hold and that does not start with `~e1:` is stored as is. Any other ID is stored as `~e1:` followed by the base64url of its UTF-16LE code units. Decoding accepts only canonical encodings.
2. **Keyed `p1.` tokens** (`reference/token.ts`). An entity type whose identifier is personal data (listed as `pii` in the mapping, see [domain-packs/README.md](../domain-packs/README.md)) is stored and sent as `p1.` + base64url(IV + AES-256-CTR(UTF-16LE value)). The IV is the first 16 bytes of an HMAC-SHA256 over the version, source ID, entity type and value, each length-prefixed. A token is bound to its source and type, is deterministic (the same value gives the same token, so lookups and joins work) and authenticated. The value is at most 100,000 UTF-16 units. The value is not in a URL, a log, an audit row or a saved investigation.
3. **Reference key** (`db/reference-key-repository.ts`, `reference/keys.ts`). `deployment.reference_key` is 32 random bytes (`bytea`, `CHECK (octet_length = 32)`), set once by `UPDATE ... WHERE reference_key IS NULL`, which is safe when several copies start together. Three keys derive from it by HKDF-SHA256 with the labels `neburyx reference token mac v1`, `neburyx reference token encryption v1` and `neburyx filter hash v1`. The key lives in the application database, so a backup of the database holds it. There is no key rotation.

### In process memory only

A restart empties each of these.

| What | Notes |
|---|---|
| Read slots and their leases | `seams/read-slots.ts` |
| Request counts per person and source | `rate/request-limiter.ts`, sliding 60 s window |
| Circuit breaker state | per source, per process |
| Source reachability counts | seeded from the start-up check, refreshed by the ping every 30 s |
| Cursor key | unless `NEBURYX_CURSOR_KEY` is set: 32 random bytes made at start, logged as `cursor.key_not_set`. Cursors from before a restart stop working. The signing key derives from the same material. |
| Degree-preview cache | `graph/degree-cache.ts`: 5 minutes, at most 5,000 entries (least recently used), coverage at most 1 hour old; holds counts, never property values |
| Schema read reuse | `gate/schema-read-reuse.ts`: one read of a source's indexes serves the other reads of the same trace for 60 s; at most 256 entries |
| Database address | looked up once and refreshed in the background every minute |
| Sign-in in progress | local challenges (5 minutes, at most 10,000 held), single sign-on starts (10 minutes, at most 1,000) |
| Sign-in limits and break-glass counts | by default 5 per name, 5 per client address (IPv6 by /64) and 300 altogether in 60 s (`auth.sign_in_limits`); break-glass one attempt per 10 s per address |
| The proof that ties an invite or recovery page to a browser | |
| Finished AI screenings | `createScreeningStore` in `ee/ask` |

An account lock is stored (in `local_credentials`) and survives a restart.

## Schema mapping

The mapping file is the file `NEBURYX_CONFIG` names (the shipped packs call it `neburyx.yaml`). Unset, the server starts with no sources. The file is validated when the server starts and by `neburyx test-source --name <source>`. A file larger than 1 MiB is refused. The format is strict: every object is a closed set of keys, and an unknown key refuses the load. The schema is `services/api/src/mapping/schema.ts`; [mapping-guide.md](mapping-guide.md) is the administrator's reference for every key.

Top level keys: `sources` (required), and `retention`, `ai`, `auth`, `server`, `links`. The example below shows `sources` only; this page covers the source model.

```yaml
sources:
  - id: fraud-demo
    uri: neo4j+s://neo4j.internal:7687
    database: neo4j
    auth: { kind: basic, username_env: NEO4J_USER, password_env: NEO4J_PASSWORD }
    synthetic: true                   # shows the Synthetic data badge
    budgets: { timeout_ms: 5000, max_page: 50, default_page: 25, max_hops: 4,
               path_results_cap: 25, user_concurrency: 2, source_concurrency: 32,
               queue_wait_ms: 2000, heavy_op_threshold: 500 }
    vocabulary: { case_ref: "Referral" } # what the case reference is called in this domain

    entities:
      - type: claim
        label: Claim
        stable_id: claimId            # must be unique; test-source checks a constraint or an index
        title: "Claim {claimId}"
        search: [claimId]             # indexed properties; test-source checks the index
        display:                      # optional; defaults apply when omitted
          icon: document              # from the product's fixed icon set
          key_properties: [status, amount, filedAt]
          state_property: status      # the "Type · state" line on the node
        filterable: [status, amount]  # properties the client may filter loaded items by
      - type: account
        label: Account
        stable_id: accountId
        search: [accountId]
        filterable: [risk_flag]
        pii: [holderName, dob, phone] # fields masked when a request asks for masking
      - type: customer
        label: Customer
        stable_id: customerId
        title: "{fullName}"           # a title built from a pii field is masked with it
        pii: [fullName, { property: dob, class: date }]   # a bare name is a pii field with no class; the object form adds one: name, email, phone, date or text
        reference: [authId]           # indexed values that appear on other records; used only to list related records
        link: "https://cases.example.test/customers/{customerId}"   # optional "Open source record" target; ID only
      - type: device
        label: Device
        stable_id: fingerprint

    relationships:
      - type: USES_DEVICE
        from: account
        to: device
        stable_id: eventId            # optional; without it the type is shown as aggregate edges
        observed_at: lastSeen         # temporal property for filters and sorting
        evidence: [sourceRecordId]    # properties that reference source records
        filterable: [channel]
        evidence_link: "https://auth.example.test/events/{sourceRecordId}"   # optional; without it the record ID is plain text

    derived:                          # edges computed by Neburyx; always labelled "derived"
      - id: shared-device
        from: account
        to: account
        via: [USES_DEVICE, device, USES_DEVICE]
        rule_version: 1
        stop_list_property: isShared  # e.g. ignore NAT/shared devices

    style_rules:                      # look by property value; entity types only; [] or absent = none
      - id: review-flag
        label: Review required        # the legend's text
        applies_to: account           # one entity type of the mapping
        when: { property: risk_flag, op: eq, value: review_required }
        effect: { badge: amber }      # exactly one of badge, color, icon, size

    patterns:                         # presets: a built-in template bound to mapped types, with labels
      - id: shared-devices
        name: "Shared devices"
        template: shared-attribute
        bind: { anchor: account, attribute: device, via: USES_DEVICE }
        labels: { anchor: "Starting account", limit: "Max matching accounts" }
```

### The source keys

| Key | Rule |
|---|---|
| `id` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; not `v1`, the first path segment of the API (`reserved-source-ids.ts`); duplicates refused |
| `uri` | scheme `neo4j`, `neo4j+s`, `neo4j+ssc`, `bolt`, `bolt+s` or `bolt+ssc`; a host is required; credentials in the URI are refused |
| `database` | required |
| `auth` | `kind: basic` only; `username_env` and `password_env` are the names of environment variables (`^[A-Za-z_][A-Za-z0-9_]*$`), never the values |
| `synthetic` | shows the "Synthetic data" badge |
| `demo_case` | only with `synthetic: true` |
| `vocabulary` | one key, `case_ref` |
| `hidden_types` | optional; for each role, the entity types and relationship types hidden from it ([restricted types](#restricted-types)). It needs a sign-in mode, and a change is recorded with `neburyx type-rules record` before the API starts with it |
| `budgets` | see the table below |
| `entities` | at least one |
| `relationships`, `derived`, `patterns`, `style_rules` | optional |

**Entity types.** Required: `type`, `label`, `stable_id`. Optional: `description` (1 to 300 plain characters), `title` (a template of `{property}` placeholders), `search`, `reference`, `pii`, `filterable`, `kinds`, `property_display`, `sortable`, `link`, `link_carries_value`, `display` (`name`, `icon`, `key_properties`, `state_property`), `degree`, `analysis_role` (`identifier` or `actor`), `identifier_value_property`, `intermediary`, `screening`. The fixed icon set (`ICON_KEYS`, `packages/contracts/src/mapping.ts`) is: generic, person, organization, terminal, network, document, money, storefront, telephone, house, car, wrench, shield, folder; the default is `generic`.

- `search` properties are matched by search. `test-source` and the start-up check verify that each has an online single-property RANGE or TEXT index. A source may name at most 100 search, 100 reference and 100 evidence properties in all.
- `pii` entries are a property name or `{ property, class }`. The classes are `name`, `email`, `phone`, `date` and `text`; a class picks the shape of the mask (see [The gate pipeline](#the-gate-pipeline), Redact). A class is never guessed from a value.
- A `stable_id` may itself be a `pii` property: the type is then *keyed*, and its identifiers travel as tokens rather than values.
- `link` is the "Open source record" target. It must be an absolute `https` address with a fixed host, exactly one `{placeholder}` that is the stable-id property (and not a `pii` property unless the type is keyed and `link_carries_value: true`), occupying a whole path segment or a whole query value, at most 2048 characters, no user-info. `evidence_link` on a relationship follows the same rules with an `evidence` property as placeholder and needs a non-empty `evidence` list. Both are checked when the mapping loads (`services/api/src/mapping/links.ts`).

**Relationship types.** Required: `type`, `from`, `to` (entity types of the source). Optional: `description`, `stable_id`, `observed_at`, `evidence`, `filterable`, `kinds`, `property_display`, `sortable`, `evidence_link`, `analysis` (`value_property`, `time_property`, `unit` or `unit_property`). Without a `stable_id` the type is an aggregate: it has no per-relationship identity and is shown as one edge with a member count. One type may map several (`from`, `to`) rows.

**Derived relationships.** `id`, `from`, `to`, `via`, `rule_version` (integer, at least 1) and optional `stop_list_property`. `via` has an odd number of entries, at least three, alternating relationship type, entity type, relationship type. Nodes whose `stop_list_property` is true on the chain are skipped and carry the quality flag `stop-listed`.

**Style rules.** `id`, `label` (at most 80 characters), `applies_to`, `when { property, op, value }` and `effect`. Details under [Defaults and the source profile](#defaults-and-the-source-profile).

**Patterns.** An entry is either a *preset* (`template`, `bind`, optional `labels`) or a *built-in definition* (`definition`, optional `description` up to 160 characters, `group` up to 40, `tag` up to 12), never both. A preset's `template` is `shared-attribute` or `linked-entities`. `bind` is `anchor`, `attribute`, `via` for `shared-attribute` and `anchor`, `target`, `via` for `linked-entities`. A definition is written in the source's own types as the pattern builder writes one (see [pattern definition](pattern-definition.md)) and is checked against the source when the mapping loads. A pattern id equal to a template id is refused.

### Budgets

Every key is optional; a value above its ceiling refuses the load. All values are per source (`services/api/src/mapping/budgets.ts`; the same table is in [mapping-guide.md](mapping-guide.md#the-budgets)).

| Key | Min | Ceiling | Default | Limits |
|---|---|---|---|---|
| `timeout_ms` | 1 | 10000 | 5000 | server-side transaction timeout of one read; also the connection wait |
| `max_page` | 1 | 50 | 50 | largest page of a read |
| `default_page` | 10 | 50, and not above `max_page` | 25, or `max_page` if lower | page size when none is asked |
| `max_hops` | 1 | 4 | 4 | most hops; the gate uses the lower of this and the template's own maximum |
| `path_results_cap` | 1 | 25 | 25 | most paths a shortest-paths read returns |
| `user_concurrency` | 1 | 8 | 2 | reads one person may have running on the source |
| `source_concurrency` | 1 | 256 | 32 | reads running on the source |
| `queue_wait_ms` | 1 | 5000 | 2000 | wait for a read slot before `SOURCE_BUSY` |
| `breaker_failures` | 1 | 100 | 5 | timeouts in the window that open the circuit breaker |
| `breaker_window_ms` | 1000 | 600000 | 60000 | window of those timeouts |
| `breaker_cooldown_ms` | 1000 | 600000 | 30000 | time the breaker stays open |
| `heavy_op_threshold` | 1 | none | 500 | the count cap: a count stops at cap + 1 and is a lower bound; also the page bound of file queries |
| `ranked_read_max_neighbors` | 1 | none | 100000 | most relationships a ranking may match before it is refused |
| `requests_per_minute` | 1 | none | 120 | requests per person on the source per 60 seconds |
| `max_value_bytes` | 18 | 16384 | 1024 | most UTF-8 bytes of one property value or title in a result (18 is the byte length of the full mask) |

Fixed, not configurable: the request deadline of 10 seconds for all the reads of one request (`SOURCE_REQUEST_DEADLINE_MS`, `packages/contracts/src/read-limits.ts`), the identifier cap of 400 bytes (`MAX_STABLE_ID_BYTES`), and at most 50 facet probes for one search. The one exception to the single deadline is the check of stored items made for a person from whom a type is hidden: it reads in several calls and has 30 seconds in all (`investigations/visible-items.ts`). See [query-timeout](query-timeout.md), [concurrency](concurrency.md) and [circuit-breaker](circuit-breaker.md).

### Accepted YAML

The mapping file is a strict subset of YAML 1.2: block or flow mappings, sequences and scalars; plain, single-quoted and double-quoted strings; and comments. The loader refuses, with the line and column and never the value: a `%YAML` directive other than 1.2, any `%TAG` directive, explicit tags of any kind (`!!str` included), anchors, aliases, merge keys, keys that are not plain text, block scalars (`|` and `>`), more than one document, duplicate keys, and any parser error or warning. The check is an allowlist of node types: a type it does not list fails and is never skipped. A parser failure on deep nesting is reported as "cannot be processed". At most ten problems are listed, then "and N more". A load failure message has the form `<path> (<context>) (line N, column M): <reason>`; it names the problem, its path in the file and the identifiers involved, and never repeats a `uri`, `auth` or `link` value. (`services/api/src/mapping/subset.ts`, `load.ts`, `diagnostics.ts`; [guide](mapping-guide.md#what-yaml-is-accepted).)

### Checking a mapping: `test-source`

`neburyx test-source --name <source> [--write-probe]` (the flag may come before or after the name) checks one source and prints a report that is also stored in `source_checks` (`services/api/migrations/0005-source-checks.sql`). It needs `DATABASE_URL` (run `neburyx migrate` and start the API once first) and `NEBURYX_CONFIG`. It runs as the local identity through the ordinary gate, so its reads are audited durably, and it stops with exit 1 if the audit store cannot take a write. `POST /v1/sources/{id}/test` runs the same check for a signed-in person and records the person in `source_checks.triggered_by`. The start-up check runs as the system principal and records no person.

Exit codes: 0 for outcome `pass` or `warn`; 1 for outcome `fail` or any configuration, database or audit-store error; 2 for a usage error or a source name that is not in the mapping (`services/api/src/source-test/command.ts`).

The report (`sourceTestReportSchema`, `packages/contracts/src/source-test.ts`):

| Field | Meaning |
|---|---|
| `schemaVersion`, `sourceId`, `checkedAt` | identity of the report |
| `outcome` | `pass`, `warn` or `fail` |
| `state` | `connected`, `degraded` or `unavailable` |
| `stateReason` | the reason for a state other than `connected` |
| `server { product, version, edition }`, `versionSupported` | what the server reported and whether it is on the support matrix |
| `operations[]` | `{ name, status }` of the executor's operations |
| `readOnlyCheck` | `privileges-inspected`, `write-probe` or `not-verified` |
| `loginCanWrite` | `true`, `false`, or `null` exactly when `readOnlyCheck` is `not-verified` |
| `mappingChecks { status, findings[] }` | status `pass`, `warn`, `fail`, `not-run` or `not-verified` |
| `degreeChecks { status, foundOn, types[], warnings[] }` | per type `cheap`, `not-cheap` or `could-not-tell` |
| `mappingSummary` | counts of entity types, relationship types, derived rules |

The command prints these as lines (`Source:`, `Outcome:`, `State:`, `Reason:`, `Server:`, `Version supported:`, `Operations:`, `Mapping:`, `Read-only:`, `Login can write:`, `Mapping checks:` with one indented line per finding, `Checked at:`, `Degree counts:`).

- **Supported servers.** Product `Neo4j Kernel`, version `5.26.x` or `2026.x.y` (`gate/templates/capabilities.ts`). Any other server gives outcome `warn`, state `degraded`, the reason "The server version is not on the support matrix.", and the mapping and degree checks and the write probe are not run.
- **Outcome.** `fail` (state `unavailable`) when the source did not answer or a mapping check has a `fail` finding. `warn` (state `degraded`) when the server version is unsupported, the login can write, privileges could not be read, or a mapping check warned. Otherwise `pass` (`connected`). A login that can write is `warn`, never `fail`.
- **Read-only** is checked by inspecting privileges (`SHOW USER PRIVILEGES`, template `privileges`), never by writing. If the server cannot list them (for example Neo4j Community Edition) the report says `Read-only: not verified`. "Can write" covers more than data writes: rights to change schema, names, databases, users, roles and privileges, and boosted execution count too. A privilege the check does not know, or a write right on a graph name that may be an alias of the database, gives `null` (not verified), never a guess.
- **Mapping checks** run one read each through the gate, one after another. Findings are `fail`: `label` (no node carries the label), `relationship-type`, `search-index`, `reference-index`, `evidence-index`, `index-failed`, `stable-id-unindexed`, `stable-id-unique`; `warn`: `sort-index` (the relationship `observed_at` index only; `sortable` lists are not index-checked), `index-building`, `stable-id-unenforced` (no constraint, no duplicate found), `rel-stable-id-unindexed`, `schema-refused`, `schema-unreadable`, `stable-id-unverified`; `info`: `rel-stable-id-unconstrained`. An index counts when it is a single-property RANGE or TEXT index and ONLINE; a composite index does not. An entity `stable_id` needs a uniqueness constraint, or an online RANGE index plus a streamed duplicate scan that finds none. The `link` and `evidence_link` templates are checked when the mapping loads, not here. A failing finding stops the start for a source the API can reach; a source that did not answer, a warning or an unverified item does not.
- **Degree stage.** After a mapping stage that did not fail (on a source with type rules: that did not fail for someone, see [restricted types](#restricted-types)), one `degree-probe` read per (entity type, relationship type) pair judges whether the server answers a relationship count from the node's stored degree (`cheap`). The result and the server version it was found on are in `degreeChecks`. It adds warnings and never changes the outcome or the state. The result chooses between the two degree-preview templates (see [Template catalog](#template-catalog)).
- **Deadlines.** A check takes at most seven gate deadlines: capabilities 1, privileges 1, mapping stage 3, degree stage 2; the write probe one more.
- **`--write-probe`** is for test environments only and is off by default. It opens one separate driver session in write mode, runs the fixed statement `CREATE () RETURN 1 AS probe` in an explicit transaction that is always rolled back, and only on a supported server version. It does not go through the gate, and no route or setting reaches it; an architecture check confines it ([architecture-checks](architecture-checks.md#the-write-probe)). A refusal proves "cannot write" only when privileges said so or the edition is Community (`services/api/src/sources/write-probe.ts`, `source-test/check.ts`). The event `source.write_probe` is stored before the write transaction opens; when it cannot be stored no write is tried and the command exits 1.

### Domain packs and the no-domain-words rule

- **No domain words in code.** A check (`tools/workspace-checks/src/domain-words/`) fails the build when a string literal in `services/api`, `apps/web`, `packages/contracts`, `ee/ask`, `ee/audit`, `ee/auth`, `ee/evidence` or `ee/policy` (tests included) has a whole value equal to an identifier named in a shipped pack's mapping: an entity type, label, relationship type, a property key from the mapping's property lists, or a title placeholder. A second scan covers the instruction text sent to a model (`ee/ask`, `ee/assistant-agent`, `ee/ai-runtime`, and the prompt files in `ee/ask/prompts`). Only whole-value literals match, so plain English such as "account settings" in UI copy is not flagged. JSX text and comments are not seen by the check; review covers them. Domain-specific copy belongs in a pack's vocabulary. See [architecture-checks](architecture-checks.md#no-domain-words-in-code).
- **A domain pack** is a directory of YAML and Markdown under `domain-packs/`, with no code: `neburyx.yaml` (the mapping, including display settings, pattern presets and built-in definitions, style rules and vocabulary), `README.md`, `demo.yaml` (the demo data definition that `tools/demo-graph` builds), `cases.yaml`, `questions.yaml`, `assistant-questions.yaml`, and an `ask/` folder (`classification.md`, `intents.json`, optionally `typologies.md`). See `domain-packs/README.md`.
- **Two packs ship.** `banking-fraud` (accounts, customers, devices, IP addresses, transactions, merchants) and a deliberately small `insurance-claims` (claims, policies, claimants, vehicles, repairers, addresses, phones). The demo environment (`deploy/demo`) loads one synthetic source for each.
- **Same image for every pack.** `pnpm check:release` (`tools/release-checks`) runs the fuzz suite, domain neutrality on every pack, the supernode suite, the fuzz suite against a real Neo4j test database, and the demo install timing. It is not part of CI.
- **Built-in templates are graph shapes, not domain concepts.** `shared-attribute` and `linked-entities` take mapped types as parameters. A pack's presets give them names and labels. In `banking-fraud`, Shared devices binds `shared-attribute` to `device` via `USES_DEVICE`, Shared addresses binds it to `ip_address` via `CONNECTS_FROM`, and Connected accounts binds `linked-entities` with target `account` via `TRANSFERRED_TO`. The pack also ships four built-in typology definitions: fan-out, fan-in, cycles and rapid pass-through.

### Defaults and the source profile

Only `type`, `label` and `stable_id` are required for an entity type. Everything else has a default: the `generic` icon, the stable ID as the title, key properties (the stable ID, then the `search` and `filterable` properties in listed order, without `pii` properties, at most three), and no style rules. A minimal mapping is therefore usable on day one. `default_page` is `min(25, max_page)` when omitted.

**Style rules.** A rule has an `id`, a `label` (the legend's text, at most 80 characters), `applies_to` (one entity type), `when` (one condition `{ property, op, value }`) and `effect` (exactly one of `badge`, `color`, `icon`, `size`). The condition is data, never an expression. `op` is `eq`, `in`, `gt`, `gte`, `lt`, `lte` or `between`; `in` takes 1 to 20 values and `between` two; the ordering operators need a filterable property with a declared kind (`number`, a date kind or a time kind). The effect is a closed set: a tone (`amber`, `red`, `green`, `blue`, `gray`) for `badge` and `color`, an icon key, or `larger` for `size`. The load refuses a rule on a `pii` property, on an unmapped property, on an unknown entity type, and a duplicate `id`. A rule never causes a read. It is evaluated in the gate's Redact stage, after masking, only on the properties the node already carries; a property that is missing or masked gives no match. For one kind of effect on one node the first matching rule in mapping order wins; the node lists every matched rule id in `display.styleRules`. See the [mapping guide](mapping-guide.md#style-rules).

**Projection.** The mapping is also the projection list: the Cypher a template renders returns only mapped properties, never whole nodes, which keeps responses small. A property that is not mapped is never shown.

**The profile.** `GET /v1/sources/{id}/profile` returns the validated display model for the UI (`sourceProfileSchema`, `packages/contracts/src/profile.ts`): `sourceId`, `synthetic`, `vocabulary { caseRef }`, `entityTypes[]`, `relationshipTypes[]`, `derivedRules[]`, `presets[]`, `styleRules[]` and a redacted `mappingExcerpt`. An entity type entry carries, among others, `keyed`, `stableIdProperty`, `displayName`, `icon`, `title`, `titleUsesPii`, `keyProperties`, `stateProperty`, `searchable`, `filterable`, `filterKinds`, `propertyDisplay`, `sortable`, `pii`, the `properties` list (every property the mapping names for the type, the same list a record is projected to, names only) and `recordLink`. A relationship type entry carries `aggregate`, `observedAt`, `stableIdProperty` (none for an aggregate), `filterable`, `evidence`, `properties` and `recordLink`. A style rule entry has its id, label, `appliesTo`, effect and a server-built condition text. The profile holds no `uri`, no database name, no credentials, no budgets and no link templates. The response's ETag is the source's configuration hash, so a client fetches it once per session and again only after a configuration change.

### Onboarding tools

- **`neburyx init --source <source> --uri <uri> [--database <name>] [--username-env <name>] [--password-env <name>] [--connect-wait-ms <ms>] [--out <file>]`** reads the schema of the source and writes a draft mapping with `TODO` markers: to standard output, or to the file `--out` names (it never overwrites an existing file). Defaults: database `neo4j`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`; `--connect-wait-ms` 1000 to 9000, default 8000. It reads labels, relationship types, property keys, indexes and constraints through the gate's system runner with three fixed templates (`schema-draft-tokens`, `schema-draft-indexes`, `schema-draft-constraints`), each list capped at 500 (`SCHEMA_DRAFT_CAP`; a cut list is noted in the draft). It never reads a property value. The draft has one entity type per label and one relationship type per type with `from` and `to` markers set to `TODO`, and comments listing the keyed and indexed properties of each label. The engineer fills in stable IDs, `pii` and search fields, then runs `neburyx test-source --name <source>`. Exit codes: 0 draft made; 1 source unreadable, no labels, or the output file exists; 2 usage error. It writes no audit event; this is the one named exception ([audit-events](audit-events.md)). Guide: [drafting a mapping](mapping-guide.md#drafting-a-mapping-with-neburyx-init).
- **`neburyx test-source`** validates the result (see above).
- **Dev mode** (`NEBURYX_DEV=1`; any other non-empty value refuses the start) watches the folder of the mapping file and reloads it on save, with a 300 ms debounce, so the engineer sees each change in the UI. The new file is read and checked as at start, the new gate is built, then swapped in. An invalid file leaves the served mapping unchanged and logs why. Refused until a restart: any change to the `ai`, `auth` or `server` section, and a source's `uri`, `database` or credential variable names; where the `ee/` extension is loaded (the default image) also adding or removing a source and any budget change. The server logs `mapping.dev_reload_on` as a warning; dev mode is not for production. In production a configuration change is a restart. Guide: [reloading the mapping](mapping-guide.md#reloading-the-mapping-while-you-edit-it); see also [configuration](configuration.md).
- **Saved investigations survive configuration changes.** A source ID re-pointed at a different database is detected, and a removed source is noticed; its investigations open read-only until an operator confirms with `neburyx source rebind <source> --confirm <source>` ([source-rebind](source-rebind.md)).

## Adapter contract and normalized model

**The seam.** The gate talks to a source through one seam, `ReadExecutor.execute()` (`services/api/src/gate/executor.ts`), implemented for Neo4j in `services/api/src/sources/executor.ts`. It takes a rendered statement and its parameters and returns plain rows. It is a seam for statements, not a query language, and it does not describe product operations: every product operation is a template in the gate's catalog (see [Template catalog](#template-catalog)).

```ts
execute(call: ExecuteCall): Promise<ExecuteOutcome>

ExecuteCall = { sourceId, templateId, templateVersion, cypher, parameters,
                accessMode: 'READ', timeoutMs, rowLimit, deadlineAt, traceId,
                signal?, profile?, partialOnTimeout?, withContext?, onClosed? }
ExecuteOutcome = rows | timeout (optionally with the rows streamed so far)
               | cancelled | unavailable { reason }
```

The Neo4j executor adds `operations`, `cancel()` and `close()`. The operations it declares (`services/api/src/sources/operations.ts`): `execute` is `supported`; `searchEntities`, `getEntity`, `getRelationship`, `previewExpansion`, `expandNeighbors`, `findBoundedPaths`, `runTemplate` and `capabilities` are `by-template` (served by gate templates); `cancel` is `unsupported`. `cancel(operationId)` always answers `{ status: 'unsupported' }`. Cancellation works by request abort: the executor closes the read's session at once and the read ends `cancelled`. The guaranteed stop is the server-side transaction timeout ([cancellation](cancellation.md), [query-timeout](query-timeout.md)). The `capabilities` read (a system template) reports the server product, version and this operation list.

The only driver code outside the executor is the write probe of `test-source --write-probe`. Driver values reach the gate as plain values (`services/api/src/sources/plain-values.ts`): a 64-bit integer beyond the safe range, a temporal value, a point, a node, a relationship and a path become tagged, JSON-safe objects (`{ $type: ... }`); an unknown value becomes `{ $type: 'unsupported' }`; nothing is rounded and no driver object reaches the gate.

**The normalized model.** The types are in `packages/contracts/src/graph.ts` (strict objects).

```ts
Node = {
  ref: { sourceId, entityType, stableId },
  display: { title, type, styleRules?: string[], truncated?: { limit }, masked?: true },
  properties: { key, value?, dataClass, masked, maskedBy?: 'request' | 'policy', truncated?: { limit } }[],
  qualityFlags: string[],        // known: missing-property, title-incomplete, stop-listed
  provenanceRefs: string[],
  authorization: { canInspect, canExport }   // always true
}
Edge = {
  ref: { sourceId, type, from, to, stableId }                    // a stored relationship with a stable_id: the relationship type and the entity-type names of its two ends, because a stable ID is unique per relationship type and per mapping row, not across types
     | { sourceId, aggregate: { type, from: ElementRef, to: ElementRef } }   // all of one type from → to, no stable_id
     | { sourceId, derived: { ruleId, from: ElementRef, to: ElementRef } },  // a derived edge
  memberCount?: Count,                                           // aggregates only
  from: ElementRef, to: ElementRef, type,
  direction: "from-to" | "out" | "in",
  semantics: "stored" | "derived" | "unknown",
  observedFirst?, observedLast?,                                 // aggregates: earliest and latest observed time of the members, each as the member's own value with no zone added
  derivation?: { ruleId, ruleVersion, supportingEdgeRefs },      // present exactly when semantics is "derived"
  properties, evidenceRefs: string[], observedAt?, validFrom?, validTo?, qualityFlags
}
Count = { value?: number, quality: "exact" | "estimated" | "lowerBound" | "unknown",
          scope: string, observedAt? }
```

- `dataClass` is one of `text number boolean date dateTime localDateTime time localTime duration point list other unknown name email phone`; the last three come from a `pii` class. `value` is absent when a value over `max_value_bytes` was left out. An element ID is never part of a reference. `maskedBy` is `'policy'` where the policy masks the person and they may not turn that off, and `'request'` otherwise ([masking](#masking)).
- `Count.scope` is required and non-empty. `value` is present exactly when `quality` is not `unknown`. `observedAt` appears only on `estimated` (the date a customer-maintained degree property was computed).
- `direction` is `from-to` except for expansions, which use `out` and `in`.

**Count rules.** The gate does no count arithmetic; each count comes from one read.
- `lowerBound` means "at least value", for example a capped probe that overflowed (`LIMIT cap + 1` returned cap + 1). It is never shown as an exact total.
- `estimated` comes only from a customer-maintained degree property declared in the mapping (`degree`).
- An aggregate's `memberCount` is `exact` for a whole answer, `lowerBound` when the page was cut, counted once by element ID (`services/api/src/gate/normalize/count.ts`, `edge.ts`).
- When there is no value, `quality` is `unknown` and `value` is omitted. Never invent a number.
- `matchingTotal` (expand pages and search groups) is meaningful only within the filter scope of its request.

**Pages.** The gate's internal page is `GatePage` (`services/api/src/gate/types.ts`): `items`, `hasMore`, an optional signed `nextCursor`, `partial` (a timed-out read that keeps its streamed rows), `cursorWithheld`, `held` and `pageIndex`. Each HTTP route returns its own shape. For example, expand returns `{ ref, pageSize, window?, nodes, edges, pages[], warnings }` with each page `{ neighborType, returned, hasMore, matchingTotal: Count, nextCursor?, nextPageWithheld?, endsOverBound?, unreferencedLinks?, window?, pageIndex? }` (`packages/contracts/src/expand.ts`); a template run returns `{ status: 'ok', templateId, templateVersion, presetId?, count, matchIds, links?, nodes, edges, notices, warnings }` or `{ status: 'heavy', estimate, threshold, continueLimit, notices, warnings }` (`template-run.ts`).

**Normalization.** The Normalization suite (`services/api/src/gate/normalize/normalization.test.ts`) runs the normalizer on records captured from demo graphs through the real executor, committed under `tools/demo-graph/fixtures/normalization/` (`banking-fraud.json`, `insurance-claims.json`). A second file, `normalization.neo4j.test.ts`, captures from a real Neo4j server and runs under `pnpm test:neo4j`, which is not part of CI. A `Node` property carries the kind of its value in `dataClass`; the Redact stage replaces it with the mapping class for `pii` fields. A tagged scalar is shown as its text.

## Query templates and the safety gate

All source reads are **templates**: versioned, parameterised Cypher with a strict Zod parameter schema (`services/api/src/gate/catalog.ts`, `Template` in `gate/types.ts`: `id`, `version`, `cypher`, `paramsSchema`, `scope`, `paged`, and others). A JSON Schema is produced only for the two public templates (`GET /v1/templates`). The catalog validates every template when the process starts and refuses to start on a defect: the parameter schema must be strict, a paged template must carry `LIMIT $limit + 1`, markers must be declared and used, and a stray `@` fails. Every template in the catalog is enabled for every source.

Query text has two origins, and no others:

1. **Built-in templates** (the table below).
2. **Parameterised, read-only queries in the operator's Ask folder**, run through the single template `file-query` (`services/api/src/gate/file-query.ts`, `gate/templates/file-query.ts`). A request holds the intent name and the values only. The query text comes from the folder, is re-checked against a clause allowlist (`checkIntentQuery`, `packages/contracts/src/query-check.ts`) and its SHA-256, values are the only parameters, and the row cap is the source's `max_page`. With no Ask folder loaded, every file query is refused. A file query that touches a `pii` property is refused while masking. The read transaction is the last defence against a write. See [the Ask folder](ai-preview.md#the-ask-folder).

The model never writes Cypher, and no request carries query text.

### Template catalog

The default catalog has 38 templates (`defaultCatalogTemplates()`, `services/api/src/gate/default-catalog.ts`): 28 with `scope: 'user'` and 10 with `scope: 'system'`. No template is edition-gated. Each template has a version, recorded in audit events and bound into cursors. Parameters below are the request side; the gate adds `limit`, `cursor` and the count cap. No route builds its own query: every user read below is one of these templates.

**User scope.**

| Template | What it does | Params | Reached by |
|---|---|---|---|
| `entity-load` | One entity by entity type and stable ID, mapped properties only; flags a duplicate ID | entityType, stableId | `GET /v1/entities/{sourceId}/{entityType}/{stableId}` |
| `entity-load-many` | Up to 100 entities of one type by reference in one read; no row is cut | entityType, refs[] | `POST /v1/graph/read-refs`; reopening a saved investigation |
| `edge-load` | One stored relationship by type, the entity types of its ends and its stable ID | type, from, to, stableId | `GET /v1/edges/{ref}` |
| `edge-load-many` | Up to 100 stored relationships of one type and row in one read | type, from, to, refs[] | `POST /v1/graph/read-refs` |
| `aggregate-sample` | Both ends of one aggregate relationship and a bounded sample of its members (observed time and mapped properties) | type, ends[2] | `GET /v1/edges/{ref}` (aggregate) |
| `aggregate-summary` | Member count and earliest and latest observed time of an aggregate, apart from the sample | type, ends[2] | same |
| `aggregate-presence` | Whether an aggregate still has a member, for a check of stored items: the same lookups and member rule as the sample, stopping at the first, with no property and no count | type, ends[2] | the check of stored items (`GET /v1/investigations/{id}`, a view restore, `PUT .../draft`) |
| `entity-search` | Exact match of the typed text (as text and, if it is a canonical 64-bit integer, as that integer) on the mapping's `search` properties; paged by element ID | text, targets[] | `POST /v1/search/entities` (exact group) |
| `entity-search-prefix` | Starts-with match on `search` properties; paged by matched value, then element ID, or first page only when no ordered index exists | text, targets[] | `POST /v1/search/entities` (type-ahead) |
| `entity-related` | Records that carry the typed value in a `reference` property, listed apart from exact hits | text, targets[] | search (related group) |
| `relationship-evidence` | Relationships whose `evidence` property holds the typed value | text, targets[] | search (evidence group) |
| `search-facets` | Counts for the search facets (by entity type and match mode), each probe cut at count cap + 1 | text, probes[] | search |
| `entity-related-context` | For up to 25 related hits and 25 exact hits, the first stored relationship between each pair; both ends read by their stable-ID index, no neighbourhood read | hits[], exact[] | search |
| `degree-preview-bounded` | Counts of a node's relationships per mapped relationship type and direction, each cut at `heavy_op_threshold` + 1 (a cut count is a `lowerBound`; a customer-maintained `degree` property gives an `estimated` count) | entityType, stableId | `POST /v1/graph/preview-expansion` (default) |
| `degree-preview-cheap` | The same, using the server's own relationship count (`COUNT { (n)-[:T]->() }`); exact counts; used only for an entity type whose `test-source` degree check found the server answers from the node's degree | entityType, stableId | same |
| `expand-neighbors` | One page of the relationships between an anchor and its neighbours of one entity type, newest first by observed time, undated last; filters on declared properties, a rank, a time window | entityType, stableId, neighborType, relTypes?, direction (`out`, `in`, `both`), sort, rank?, windowFrom and windowTo?, filters? (at most 6) | `POST /v1/graph/expand` (one read per neighbor type) |
| `expand-count` | The one number: how many relationships match the same expand request, cut at the count cap | as `expand-neighbors` | `POST /v1/graph/expand` |
| `derived-rule-run` | The other ends of one derived rule from an anchor, each with the first chain that supports it | entityType, stableId, ruleId | `POST /v1/graph/derived-neighbors` |
| `derived-edge-support` | The chains of one derived rule between the two ends of a derived edge, one per distinct tuple of middle entities | ruleId, ends[2] | `GET /v1/edges/{ref}` (derived) |
| `shared-attribute` | Other entities of the anchor's type that share an attribute node of one mapped type through one relationship type; stop-list property from the derived rules over the same types; evidence for a few shared nodes | entityType, stableId, attributeType, via, minShared (1 to 50, default 1), window? | public: `POST /v1/templates/{id}/run` |
| `shared-attribute-count` | The heavy-operation probe of that run: counts matches, cut at count cap + 1 | as `shared-attribute` | internal |
| `linked-entities` | Entities of one mapped type reached from the anchor over the listed relationship types in one or two hops, in the direction asked or stored; stop-list nodes skipped; supernodes skipped and reported | entityType, stableId, targetType, via[], direction?, maxHops (1 to 2, default 1), window? | public: same route |
| `linked-entities-count` | The heavy-operation probe of that run | as `linked-entities` | internal |
| `shortest-paths` | Shortest paths (all of minimal length) between two entities over the listed relationship types; bounded; a cut is a lower bound; keeps streamed rows on a timeout | ends[2], via[], direction?, maxHops (at most `min(max_hops, 4)`) | `POST /v1/graph/paths` |
| `shortest-paths-count` | The heavy-operation probe: relationships of the listed types at both ends, cut at count cap + 1 | as `shortest-paths` | internal |
| `pattern` | Follows the steps of a pattern definition from one anchor and finds the entities the last step reaches (fan, time order, cycle, windows, conditions; one to four steps) | anchorType, anchor, steps[] | `POST /v1/patterns/run`, `POST /v1/patterns/{id}/run`, built-in definitions |
| `pattern-count` | The heavy-operation probe of a pattern run: counts the entities it would return within the run's own bounds | as `pattern` | internal (preview and run estimate) |
| `file-query` | The parameterised, read-only query of one Ask-folder intent (see above) | intent, values{} | Ask and the assistant only |

Limits that the gate enforces on these: `limit` is at most `max_page`; hop parameters are at most `min(template maximum, max_hops)` and a request above the cap is refused with `QUERY_BUDGET_EXCEEDED`; `shortest-paths` also needs `limit` at most `path_results_cap`. `POST /v1/graph/expand` takes `neighborTypes[]` and a `cursors` map and runs one `expand-neighbors` read per type under one lease (`gate.runMany`). Only the two preset templates, `shared-attribute` and `linked-entities`, are public: `GET /v1/templates` lists them and `POST /v1/templates/{id}/run` runs them.

**System scope.** These run only for the system principal and return names, counts and flags, never a user value.

| Template | What it does | Used by |
|---|---|---|
| `connectivity` | Is the server answering (one `dbms.components` row); not audited, counted in metrics | the `/readyz` ping, every 30 seconds |
| `capabilities` | Product, version, edition, support-matrix verdict, operations | `test-source`, start-up check |
| `privileges` | `SHOW USER PRIVILEGES` rows except plain read rights | the read-only check |
| `schema-tokens` | Labels and relationship types that exist | mapping checks |
| `schema-indexes` | Indexes (type, state, entity, properties, constraint flag) | mapping checks; the index guard before data reads |
| `stable-id-duplicates` | Streamed duplicate scan of an entity `stable_id` (needs an online RANGE index) | mapping checks |
| `degree-probe` | The server's plan for counting one (entity type, relationship type) pair, to judge whether counting is cheap; it runs `PROFILE` over the relationships of one node (`LIMIT 1`) and keeps only the plan, never the count; where counting is not cheap this walks that node's relationships within the transaction timeout | the degree stage |
| `schema-draft-tokens`, `schema-draft-indexes`, `schema-draft-constraints` | Labels, relationship types and property keys; indexes; constraints; each capped at 500 | `neburyx init` |

### The gate pipeline

Every read, from a route, the assistant or a command, runs the same seven stages. They are the array `GATE_STAGES` in `services/api/src/gate/types.ts`, run in this order by `runStages` in `gate.ts`, and each is reported to an observer.

| # | Stage | What it does | Code |
|---|---|---|---|
| 1 | Resolve context | Principal, source, the source's budgets and mapping allowlists (without what the decision hides, see [restricted types](#restricted-types)), mask flag and whether the policy masks the person, policy version (`none` with no identity mode; with one, the role and the version of the person's grants, such as `investigator.g2`, and for a source also the grants that apply to it, such as `investigator.g2.s0.m1`, what is hidden there, if anything, and the source's personal marks, if any), request deadline (now + 10 s) | `gate/gate.ts` (`resolveContext`), `gate/allowlist.ts` |
| 2 | Validate | Template exists and is enabled; strict parameter schema; limit, hops and path caps against the budgets; masked requests may not search, filter or sort by `pii`; references name this source and mapped types; cursor verified | `gate/validate.ts`, `gate/catalog.ts`, `gate/cursor/` |
| 3 | Authorize | A system read may run only system templates; a user read may not carry the system principal; then the policy seam: with no identity mode it allows the one local person; with one, the role policy allows a source only with a grant for it | `gate/authorize.ts`, `seams/community-seams.ts`, `ee/policy/src/role-policy.ts` |
| 4 | Execute | Index guard, read slot, circuit breaker, deadline; read-only session and explicit transaction with the source's timeout; `LIMIT $limit + 1` | `gate/execute.ts`, `gate/index-guard.ts`, `sources/executor.ts`, `seams/read-slots.ts`, `seams/breaker.ts` |
| 5 | Normalize | Plain rows to nodes and edges by the mapping; unmapped, ambiguous or id-less rows left out and counted by reason; counts labelled | `gate/normalize/` |
| 6 | Redact | Drop derived edges whose parts are not all shown; mask `pii` when asked, or when the policy masks the person and this request does not reveal; style rules; value bound; sign the cursor | `gate/redact/`, `gate/style-rules.ts`, `gate/bound.ts`, `gate/gate.ts` (`finishPage`) |
| 7 | Audit | The event is stored durably before the answer is released; a read whose event cannot be stored is refused with `AUDIT_UNAVAILABLE` | `gate/gate.ts` (`recordAudit`), `audit/store-sink.ts` |

**1. Resolve context.** The context holds a trace ID, the principal (a signed-in person, or the local identity in a command run), a `system` flag, the source ID, the source's budgets, the allowlists built from the mapping as the person's decision leaves it ([restricted types](#restricted-types)), the policy version, the source identity hash, `mask` (never set for a system read), the normalize model and the request deadline. The policy version is `none` with no identity mode. With one it is the version of the person's decision on the source: the role, the counter of the person's grants, and whether the sensitive-properties grant and masking apply, such as `investigator.g2.s0.m1`. Where that decision hides something, the version ends with `.r` and 16 hex digits, such as `investigator.g2.s0.m1.r0123456789abcdef`: a hash, keyed with the deployment's reference key, of a revision number and of the hidden entity types, their labels and the hidden relationship types, sorted (`identity/source-decision.ts`, `mapping/type-rules.ts`). It is the same on every process of a deployment, another rule gives another one, and no one without the key can guess the hidden names from it. A release that changes what the same facts hide raises the revision. Exports, evidence packs, checked lists and agent runs rest on this: the version changes whenever what is hidden from a person on the source changes, since it names the restricted types the policy's decision answers, whatever the policy decided them from, and a policy hides nothing from a person whose version is `none`, which never changes. Where the source's mapping marks any property `pii`, the version of every signed-in person on it then ends with `.p` and 16 hex digits, such as `investigator.g2.s0.m1.pfedcba9876543210`, after the `.r` part where there is one: a hash under the same key, of a revision number of its own and of each marked entity type, its label, the property and the class of its mask, sorted (`identity/source-decision.ts`, `mapping/sensitivity.ts`). A property newly marked, a mark removed or of another class, or another label of a marked type gives another version, so what was made before it is refused as below; only the order of the file changes nothing. What keeps a result for later (a cursor, the degree preview cache, the schema read of a trace, saved counts, an export, an evidence pack, a replayed answer) keeps that version and is refused or recomputed under another one.

**2. Validate** (`validateRequest`). The template exists and is enabled for the source. Parameters pass the strict schema; an invalid shape is `INVALID_REQUEST` with no detail. `limit` is a positive integer at most `max_page` (`QUERY_BUDGET_EXCEEDED` otherwise). Hop parameters are at most the lower of the template's maximum and `max_hops`. While masking, a request that uses a `pii` property to search, filter or sort is `INVALID_REQUEST`. Every reference names this request's source (`SOURCE_MISMATCH` otherwise) and a mapped entity type; keyed-ID tokens are turned back into values. A cursor is verified (signature, source, person, policy version, filter hash, sort, template and version) or refused with `CURSOR_INVALIDATED`; a cursor on an unpaged template is `INVALID_REQUEST`. Label and type allowlists come from the mapping.

**3. Authorize** is a pass-through. A system read may run only a fixed system template, and a user read may not carry the system principal. Then the stage asks the policy seam whether the person may read the source, and with no identity mode the seam allows the one local person (`communityPolicy`, `() => ({ allowed: true })`). With an identity mode the role policy (`ee/policy`) allows a source only when the person holds a grant for it ([grants](grants.md)), an Administrator too, and refuses a person with no role. A source with no grant answers as a source that is not configured: a refusal from the policy reaches a caller of the run routes as `NOT_FOUND`. With no identity mode nothing is hidden. The role policy also gives the entity types and relationship types that the `hidden_types` rules of the mapping hide from the person's role on that source, and the later stages leave them out ([restricted types](#restricted-types)). The one policy on properties is the mask of `pii` values for every role, which a recorded reveal lifts for one request (stage 6). A decision about the person that is refused refuses the read too, so a refusal is never read as "not masked".

**4. Execute.** Before the read:
- The gate checks that the indexes the template needs are online, by reading the schema as the system principal (`index-guard.ts`; shared within a trace); if not, `SOURCE_UNAVAILABLE` names the gap.
- A read slot is taken (`acquireLease`): 2 per person and 32 per source by default, waiting up to `queue_wait_ms`, else `SOURCE_BUSY`. A circuit breaker per source and a limit of `requests_per_minute` per person also apply ([concurrency](concurrency.md), [circuit-breaker](circuit-breaker.md)).
- The request deadline is fixed at 10 seconds for all the reads of one request. The one exception is the check of stored items for a person from whom a type is hidden, which has 30 seconds in all.

The read runs on a session opened with `defaultAccessMode: 'READ'` and `fetchSize` equal to the row limit, in an explicit transaction, `session.beginTransaction({ timeout, metadata: { traceId, templateId, templateVersion } })`. It is not a managed `executeRead` function, which retries on transient errors and can double the cost of a timed-out budgeted query. Any other access mode throws `NOT_READ_ONLY`. The timeout is the lower of the source's `timeout_ms` and the time left to the request deadline. Paged templates carry `LIMIT $limit + 1` so overflow is detected; count probes use `LIMIT $countCap + 1`, where the count cap is `heavy_op_threshold`. The transaction is rolled back after a read (committed only when a template asks for the read context). The server-side transaction timeout is the guaranteed cancellation; a client abort closes the session at once.

**5. Normalize** (`gate/normalize/`). Rows are mapped to `Node` and `Edge` by the mapping: identity is the entity type of a label and the stable ID, under the request's `sourceId`. A record the mapping does not describe, or that has no usable stable ID, is left out and counted by reason: `not-mapped`, `ambiguous-type`, `no-stable-id`, and also `end-not-shown`, `end-missing`, `no-mapping-row` and `stable-id-over-bound`. Each reason gives one fixed sentence in the page's `warnings` ("N rows were left out because ..."), with no value or ID in it. A search lists a `no-stable-id` record as an unreferenced hit and resolves a record of several mapped labels as the type it asked for. Only mapped properties are shown. A stored relationship with a `stable_id` is an edge; the rest are aggregate edges with a member count. A derived edge is built only from a rule of the mapping and supports that follow it. Duplicates are removed here (`dedupe.ts`).

**6. Redact.** In order (`finishPage` in `gate.ts`):
1. Drop derived edges unless both ends, every supporting edge and the ends of those are in the result. Each one dropped is dropped without a word: no count, no warning, nothing a hidden element would reveal. When the request asks for masking (`mask: true` in the route body or query) or the policy masks the person and this request does not reveal (never for a system read), replace each `pii` property value with its class mask and set `{ masked: true, maskedBy, dataClass: <class> }` (`maskedBy` is `'policy'` for a person the policy masks who may not turn that off, else `'request'`), and rebuild a title that uses a `pii` field from the masks (`display.masked: true`). Mask shapes (`gate/redact/mask.ts`): `name` is an initial plus `•••` per word; `email` is an initial plus `•••@•••`; `phone` is `+<country code> ••••••<last 2 digits>`; `date`, `text`, no class, a class that does not fit, or a non-text value gets the full mask `••••••` (18 bytes). A masked value is never cut, and a mask longer than the bound becomes the full mask.
2. Style rules (`style-rules.ts`).
3. The value bound (`bound.ts`): a value or title over `max_value_bytes` is cut (text, at a code point boundary) or left out (any other value) and labelled `truncated: { limit }`. Not applied to system reads, which return no value. An identifier is never cut and does not follow `max_value_bytes`: an ID a read returns on its own is held to the fixed cap of 400 bytes. Normalize gives no reference to a record whose stable ID is over the cap (unless its type is keyed), takes a relationship stable ID over it as none, and leaves out an evidence reference over it ([the most one read returns](mapping-guide.md#the-most-one-read-returns)).
4. The cursor is signed, unless the position of the next page holds a value over the bound or a stable ID over 400 bytes; the page then has no cursor and says so (`readBounded` notice for a pattern run, `nextPageWithheld` for an expansion).

With no identity mode, masking is on request only. With one, the role policy masks every person, except in a request that asks to turn masking off, from a person who may, once that is on record ([masking](#masking)).

**7. Audit.** The event of every read, user or system, is recorded by `recordAudit` through the built-in durable store (table `audit_events`, `services/api/migrations/0023-audit-events.sql`). Audit is durable for reads: the event is awaited before the data leaves, and if it cannot be stored the read is refused with `AUDIT_UNAVAILABLE` (503, retryable) and returns no data. A read that already failed keeps its own error, `NOT_FOUND` excepted: that answer is given only once its event is stored, so that a refused type cannot be told from a record that is not there. An event holds the actor ID and role, the template's audit action, the result (`success`, `failed`, `partial`, and others), the source ID, the trace ID and a small detail (a `reason` of cancelled or timeout, cut counts, a file query's intent and query hash), never a value ([audit-events](audit-events.md)). The one exception is the reachability ping, a system run of `connectivity` (`auditSystemRuns: false`): it is not audited and only feeds the `sources` counts of `/readyz`. Audit is not edition-gated.

#### Restricted types

A policy decision may name entity types and relationship types of a source that the person may not see. The gate and the services then work from the source's mapping without them (`mapping/narrow.ts`, `gate/source-view.ts`):

- A label wins over a type: every entity type that has the label of a restricted one is hidden with it. Relationship rows that touch a hidden type, and the derived rules, presets, built-in pattern definitions and style rules that name one, are not in the view.
- A request that names a hidden type is answered as one that names a type the source does not declare, and a reference to a record of one as a record that is not there.
- A node's precomputed degree counts all of its relationships, the hidden ones too, so a person with a restriction is given no degree property, and since a generated investigation title may hold one from when it was made, they are not given the stored text: it is made again from the type's name and, for a type that is not keyed, the stable ID, and a keyed type's is made again from the display title they may see when the investigation is opened from its entity.
- A stored layout and query context are answered without what names a hidden type, and so that no text written into one says whether a name is hidden: a grouping by property or by component is labelled as the grouping itself, a stored time window that is not a window of days or dates is left out (and stays until they set one of their own), and so is a property filter that names no type. What is left out stays stored. One limit: whether a draft equals its named view reads no source, so a node of a visible type that the source gives a hidden label still counts, and a draft that differs from its view only in it reads `unsaved` with nothing on screen to show why, as one differing in a node since deleted from the source does.
- A statement refuses the hidden labels on every node it reads, before the node can affect a choice, an order, a count or a limit.
- A derived relationship rests on the chains the person can see: the two derived statements refuse the hidden labels on both ends and every middle node, so its ends, its supports, the cap, the count and its label are those of a graph without the hidden nodes. With no such chain there is none.
- A read that cannot be narrowed is refused: a file query (`file-query-restricted`) and the server's own count of a node's relationships, which the degree preview uses for a person nothing is hidden from.
- The index listing is read for the names of the view, and serves only reads under the same restriction. A degree preview's answer is not kept.
- A row that still holds a hidden node or relationship fails the whole read with `INTERNAL_ERROR`: nothing is made from its rows.

What the product says about a source is made from the same view, also where nothing is read from it:

- **Listings.** The mapping summary of `GET /v1/sources` counts what the person may see and a demo case of a hidden type is not named. The stored state comes from the whole mapping, so it is not the one shown: the state and its reason are worked out again from the newest check that reached the source, and are "not checked" where no check of this mapping reached it. A source that did not answer is shown with the sentence of the failure. The profile holds the view's types, rules, presets, definitions, style rules and mapping excerpt, and its `ETag` is that of the profile served. `GET /v1/templates` lists the view's presets and built-in definitions.
- **Source test.** The whole source is checked and the whole report is stored. The answer is worked out from the view: its findings, the outcome, state and reason they give, and the degree verdicts of its relationships. So that something hidden cannot change what is found about the rest, a type that some role does not see is read after the others, a refusal about it ends no stage and is reported under its name, and the degree probes run when the mapping fits for at least one of the roles or for the whole source.
- **Patterns and coverage.** A definition is validated and previewed against the view, and a coverage request that names a hidden type is answered as for a type the source does not declare. A saved pattern that names something hidden is withheld: see [saved patterns](api-conventions.md#saved-patterns).
- **Lookups.** `GET /v1/lookup/destinations` takes the `sourceId`, and lists only the fields of the types the person sees there; a destination with none left is not listed. Preparing a lookup for a hidden type is answered as for a type the source does not declare.

**Recorded rules.** `neburyx type-rules record` records what the file hides from each role, with an audit event in the same transaction. A process starts only with a file whose rules are the recorded ones, and a running process compares them again before it reads, sends or writes anything of a source: where they differ, it serves nothing of that source. The version of a person's decision on a source names the rules that apply to them and the source's personal marks, so what was made under other rules or marks is not handed out as it stands. The operator's steps are in [Hide types from a role](grants.md#hide-types-from-a-role).

**Interpolation.** Every value is a Cypher parameter. Labels, relationship types and property names are never taken from a request. A request names an entity type, relationship type or property of the mapping, and the gate writes the label or name from the validated mapping allowlist (`gate/render.ts`, `gate/allowlist.ts`), backtick-quoted, after checking that it can be quoted (non-empty; no backtick, backslash or control character; otherwise `SourceGateError` when the source gate is built). A name not in the allowlist is `INVALID_REQUEST`. A template's Cypher may hold only fixed markers that the gate fills this way: `@entity(param)`, `@relationship(param)`, `@stableId(param)`, statement markers such as `@searchBranches`, `@expandNeighbors`, `@sharedAttribute`, `@linkedEntities`, `@shortestPaths`, `@pattern`, and branch placeholders such as `@label` and `@property`. Any other `@` fails the catalog. Request text is never part of a statement. See [what a statement may contain](architecture-checks.md#what-a-statement-may-contain).

### System reads

System reads go through the gate too. A read that the product makes on its own, not for a person, is a fixed **system template** (see the system table above). It runs through the same stages, in the same read transaction with the same timeout, and returns names, counts and flags, never a user value.

- **The system principal** can run only system templates (`services/api/src/gate/system-principal.ts`, `authorize.ts`). It is created inside the server with a constant version-4 UUID, so a person's ID (a version-7 UUID) can never equal it, and it can't be named or minted from any request. Its reads are audited under the system actor, except `connectivity`.
- **`test-source`.** A check started by a person (`POST /v1/sources/{id}/test`) runs as that person, is audited, and is recorded in `source_checks.triggered_by`. The CLI runs as the local identity. The start-up check and the first-contact check of a source that was down run as the system principal. The index guard also reads the schema as the system principal.
- **`/readyz`** never waits on the gate's queue. It reports the cached result of a ping, the `connectivity` read, that a scheduled task runs every 30 seconds through the gate (`services/api/src/source-ping/schedule.ts`, `PING_INTERVAL_MS`). The pings are counted in metrics and not written to the audit log. The `/readyz` status depends on the database and migrations only; the source counts come from the ping cache and are shown beside it.
- **`neburyx init`** uses the three `schema-draft-*` templates through the system runner.
- **The one write path** is `--write-probe`. It is for test environments, runs in a write transaction that is always rolled back, and is never reachable from the API.

The architecture check ([architecture-checks](architecture-checks.md#no-way-around-the-gate)) has two exceptions, `source-test/command.ts` (it may import `sources/write-probe`) and the `testing/` folder: `neo4j-driver` is imported only under `services/api/src/sources/`, and those modules are imported only from `gate/` and `sources/`, so any call to the executor outside the gate fails the build.

### Saved patterns

A pattern is a way to start a read that a person wants to run again. A saved pattern is a row in `saved_patterns` (`services/api/migrations/0018-saved-patterns.sql`, with `0019` and `0020`; events in `pattern_events`, `0017`). It never holds query text. Its `kind` is:

- `preset-run`: a preset ID, the template ID and version, and parameters without the starting entity; or
- `definition`: a pattern built in the app, a structure validated by `patternDefinitionSchema`. Definitions have one to four steps and may use fan, time order and cycle ([pattern definition](pattern-definition.md)).

Either kind may hold a starting entity (`anchor`) or ask for one when run. A pattern also has `version` (optimistic concurrency through `expectedVersion`), `last_run_at` and a soft delete (`deletedAt`, `purgeAfter`).

- **Visibility** is `private` or `shared` (`SAVED_PATTERN_VISIBILITIES`). "Shared" means visible to everyone who can read the source: they can list and run it. Sharing is changed alone (`PUT /v1/patterns/{id}` with `visibility`), and a person takes a copy with `POST /v1/patterns/{id}/copy`. At most 200 patterns per person per source; a name is 1 to 100 code points (`PATTERN_LIMITS`).
- **Running** a saved pattern is `POST /v1/patterns/{id}/run`. It re-checks the pattern against the current mapping and the source's budgets, then runs through the gate. A saved preset answers what `POST /v1/templates/{id}/run` answers; a saved definition answers what `POST /v1/patterns/run` answers. Runs are idempotent by key.
- **Availability** is judged against the mapping without reading the source. A pattern is `available`, or `unavailable` with reasons from `PATTERN_UNAVAILABLE_CODES`: `unknown-entity-type`, `unknown-relationship-type`, `relationship-does-not-join`, `unknown-property`, `not-filterable`, `bad-definition`, `anchor-changed`, `preset-removed`, `template-changed`, `params-invalid`.
- **The pattern builder** is `POST /v1/patterns/validate`, `/preview` and `/run`. A definition has no field that accepts query text. The server renders Cypher from fixed fragments using the allowlist rules above (`gate/templates/pattern-statement.ts`), and the validator rejects a definition that is unbounded or names something the mapping does not have. Caps: 4 steps, 6 relationship types per step, 6 conditions per element, 24 per pattern, 20 values per condition (`services/api/src/patterns/validate.ts`). The cost of a run is estimated by a bounded count read (`pattern-count`, stopped at `heavy_op_threshold` + 1); a run above the threshold stops as `heavy` until the person continues ([api-conventions](api-conventions.md)).
- Built-in templates ship with the product, and a new one is a reviewed code change. There are no templates added by configuration.

## Supernodes, pagination and search

The product never reads a neighborhood to learn its size, never pages with `SKIP`, and never lets a read pass its bound silently. Every read below goes through the gate (resolve context, validate, authorize, execute, normalize, redact, audit) and is one of the built-in templates in `services/api/src/gate/templates/` or a parameterised file query from the operator's own mapping folder. Counts carry a quality label: `exact`, `estimated`, `lowerBound` or `unknown`.

A count includes every neighbor the mapping describes, as the reader may see it: what a `hidden_types` rule hides from their role is not counted ([restricted types](#restricted-types)).

### Degree probe and counts

A degree preview (`POST /v1/graph/preview-expansion`) counts each mapped (relationship type, direction) pair of a node. It is read one of two ways:

| Form | When | Count |
|---|---|---|
| Bounded (`degree-preview-bounded`) | Default. Each pair is read for at most `cap + 1` relationships, where `cap` is the source's `heavy_op_threshold` (500 by default). The read is bounded whatever the node and whatever plan the server picks. | `exact` when the read found no more than the cap, otherwise `lowerBound` with `value` equal to the cap |
| Plain (`degree-preview-cheap`) | An entity type whose latest check showed that the server answers the plain count from the node's stored degree. The statement is `COUNT { (n)-[:T]->() }` with no property predicate. | `exact` |

A count that needs a property predicate (a filter or a time window) is always bounded in the same way (`gate/templates/expand-count.ts`; windowed counts use the scope `expand:window`; see [filtered expansion](filtered-expansion.md)).

**The degree check.** `test-source` and the start-up check run the system template `degree-probe` (audit action `source.degree_probe`): `PROFILE MATCH (n:L) WITH n LIMIT 1 RETURN COUNT { (n)-[:T]->() } AS outgoing, COUNT { (n)<-[:T]-() } AS incoming`, with the label and relationship type written in by the gate from the mapping.

- The plan comes back through the executor. An operator whose name contains `Expand` gives `not-cheap`. Otherwise an operator whose details contain `getDegree(` gives `cheap`. Otherwise the verdict is `could-not-tell`.
- The plan words belong to the server and are not a stable interface, so a plan that is not recognised is not judged and the bounded form is used.
- The check stores one verdict for each entity type, never a count or a plan, in the stored report of the check (`degreeChecks`); on a source with type rules it stores one for each verdict a type got, with the relationship types that got it, and what is shown is put together from the relationship types the reader sees. A newer check replaces it.
- Supported Neo4j versions are the 5.26 LTS series and the 2026 releases ([mapping guide](mapping-guide.md)). Measured costs are in [benchmarks/supernode.md](benchmarks/supernode.md).
- Code: `gate/templates/degree-probe.ts`, `gate/templates/degree-preview.ts`, `source-test/degree-judge.ts`.

**Customer-maintained degree properties.** An entity type in the mapping may name a node property that holds the degree of one (relationship type, direction) pair (`degree:`, see [domain packs](../domain-packs/README.md#degree-counts-you-maintain-yourself)).

- It is read only for a pair whose live count stopped at the cap, and used only when it is a whole number above the cap.
- The count is then `estimated`, never `exact`, with `observedAt` only when the mapping also names a date property and it can be read.
- A count the source answered exactly is never replaced. An unusable value adds a `degree-property-ignored` warning.

**Rule-derived neighbors** (`POST /v1/graph/derived-neighbors`). The server runs each derived rule of the mapping whose `from` type is the entity's type, as one bounded read for each rule through the gate, under one read slot.

- A read returns at most 25 other ends (`DERIVED_NEIGHBOR_CAP`), or the source's `max_page` when that is lower. A larger `max_page` does not raise the cap. The read asks for one more end to learn that it was cut.
- The count is `exact` when no other end lay beyond the cap and `lowerBound` otherwise (shown as "≥ 25" by default).
- A cut read returns the ends the source finds first. The statement has no order, because an order would read every candidate.
- A derived relationship is returned only when both ends, every middle entity and every supporting relationship are in the result. If one was dropped after the cut, the count is a `lowerBound`, never `exact`.

**Not yet retrieved** (`POST /v1/graph/coverage`, at most 500 loaded entities per request). The response carries `notRetrieved`, the relationships of the loaded entities that are not loaded, and `uncounted`, the number of entities in the request that had no cached degree preview or a preview with no total.

- It counts relationships, not entities: the sum of (degree − loaded relationships) over the loaded entities.
- It uses only degree previews the server already holds and never runs a probe.
- Two loaded entities can share an unloaded neighbor, and a relationship between two loaded entities is in both previews. So the sum is `exact` only when one entity has anything left, and at best `estimated` otherwise.
- A `lowerBound` total makes the result a `lowerBound` whose value is the largest single exact or lower-bound remainder. An entity with no preview leaves the sum unknown, with the same floor; the result is `unknown` with no number when that floor is 0. The result is never better than the weakest quality of its parts.
- Code: `graph/coverage-sum.ts`, `packages/contracts/src/coverage.ts`.

**Degree preview cache.** In memory, per API process.

- Key: source, mapping hash, person, entity type, stable ID, masking setting and degree verdict revision. A masked answer is never served to an unmasked request.
- A preview request is served from the cache for five minutes after the read. Coverage counts a preview while it is used at least every five minutes and never more than an hour after it was read.
- The cache keeps the 5,000 most recently used previews. It holds counts, quality labels and warnings, never a property value.
- A served cache hit still writes its own audit event (`entity.degree_preview`).
- Code: `graph/degree-cache.ts`.

**Heavy operations.**

- An expansion does not estimate. The degree preview already carries `heavyOpThreshold`, and the client warns before it sends an expansion estimated above it. The warning never refuses.
- A template run (`POST /v1/templates/{id}/run`), a pattern run (`POST /v1/patterns/run`) and a path search (`POST /v1/graph/paths`) first read a bounded count in the same request, cut at `heavy_op_threshold` plus one.
- If that read found more, the run does not start. The answer is `status: "heavy"` with the estimate (a `lowerBound` at the threshold), the threshold and `continueLimit` (the smallest of 25, the limit asked for and `max_page`). The client offers "Refine filters" or "Continue with N". A request sent again with `continue: true` skips the estimate.
- A template with no estimate runs with no warning (the estimate is `unknown`). The page caps still apply.
- Code: `graph/template-run-service.ts`, `graph/paths-service.ts`; see [API conventions](api-conventions.md) (heavy pattern runs).

### Expansion and pagination

**Keyset pagination only.** `POST /v1/graph/expand` takes `neighborTypes[]` and returns one page and one signed cursor for each type.

- A page of one neighbor type is read in four phases, and the cursor holds the phase and the last row's keys: stored relationships with an observed time, aggregates with one, stored relationships without one, aggregates without one. Rows with no observed time come last.
- Within a phase, rows are ordered by the observed time, newest first (grouped by the time's kind), then by the relationship's stable ID as text, descending. Aggregates are ordered by their latest observed time, then the neighbor's stable ID, relationship type and direction, all descending (`gate/templates/expand-statement.ts`). That is the aggregate's full unique key, so none is skipped or repeated.
- With `rank` (a property the mapping declares `sortable`) the order is the rank, then the same keys ([filtered expansion](filtered-expansion.md)). `sort` accepts one value, `observed`.
- `cursors` in the request is a map from neighbor type to the `nextCursor` of its last page. A cursor binds its single neighbor type, the filters, the rank and the window. "Load more" continues one type without reloading the others.
- The per-type reads run one after another under one read slot (one lease), so a multi-type expand never competes with itself for `user_concurrency`. Each type is a separate bounded read, counted against the request timeout.
- A count read for filters or a window follows the pages, one after another. Its failure never fails a page; a warning says so.
- Page size is chosen per request. `default_page` is 25 (10 to 50) and `max_page` is 50 (1 to 50). A larger limit is `QUERY_BUDGET_EXCEEDED` with `details.maxPage`.
- Each page is its own read transaction, so the source can change between pages. The keyset order keeps duplicates out.

**Relationships with no `stable_id`.** The tie-breaker is the relationship's stable ID, because several relationships can lead to the same neighbor.

- A relationship type with no `stable_id` in the mapping is paged as aggregates: all relationships of one type between the same two entities become one aggregate edge `{type, from, to}` (direction is from → to) with a member count and first and last observed time. The stored profile shows the type as `aggregate: true`.
- A relationship of a type that has a `stable_id` but whose ID is missing, empty or unusable is also shown in the aggregate (flag `no-stable-id`, see [domain packs](../domain-packs/README.md)).
- `test-source` reports the opposite set: a mapped relationship `stable_id` with no index (`rel-stable-id-unindexed`, warn) or no uniqueness constraint (`rel-stable-id-unconstrained`, info). See the checks table in the [mapping guide](mapping-guide.md).
- An expansion does not page the members of an aggregate. `GET /v1/edges/{ref}` for an aggregate reference returns the two ends, `members` (a count with scope `aggregate:members`, `exact` unless the summary read times out or is busy, then `unknown` with a warning), `observedFirst`, `observedLast` and `sample` `{ order, rows, more }`.
  - `sample` holds at most the lower of 25 (`AGGREGATE_SAMPLE_SIZE`) and `max_page` members. `order` is `observed-newest` or `source-order`. It has no paging and no element ID or member reference.
  - Code: `edges/edge-reader.ts`.
- The evidence search is the one read that lists the members of an aggregate page by page, in the source's element ID order. The element ID travels only inside the signed cursor and is never a field of any response. A member is told by its records and observed time, or as "Member n" (see Evidence records under [Search](#search)).

**What keyset paging buys.**

- It avoids `SKIP` and avoids sending the whole neighborhood to the application.
- It does not avoid the scan. Neo4j has no per-node ordered relationship index, so each page expands and sorts every relationship of the asked type on the node. [benchmarks/supernode.md](benchmarks/supernode.md) has the measured cost of a page at 1,000, 10,000 and 100,000 relationships, and [filtered expansion](filtered-expansion.md) describes the cost.
- A ranked read is refused before the read with `QUERY_BUDGET_EXCEEDED` (`reason: ranked-read-too-costly`, with `details.offer`) when the node has more relationships of the types read than `ranked_read_max_neighbors` (100,000 by default).

**The cursor is signed, not encrypted.** It is the text `v1.<payload>.<mac>`.

- `payload` is the base64url of a JSON record: source, person, policy version, filter hash, sort, template, template version, expiry and the position of the next page (a flat record of text, numbers, booleans and nulls).
- `mac` is the base64url of HMAC-SHA-256 over `v1.<payload>` under the key `NEBURYX_CURSOR_KEY`. A cursor is valid for 30 minutes after it is given (`gate/cursor/codec.ts`).
- The gate verifies it in the validate stage. A template only says where the next page starts. The gate signs the next cursor after normalize, masking and style rules, in the redact step (`finishPage` in `gate/gate.ts`), so a cut or masked value feeds nothing into it.
- Any difference in source, person, policy version, filter hash, sort, template or its version, any change to the text and any expiry is `CURSOR_INVALIDATED` (409). There is one answer and no detail for every cause. The policy version of a data cursor is that of the person's decision on the source. A list over several sources binds a digest of the person's version and of each source they may read with its version, so a source gained or lost ends its pages too.
- Which refusal a request with a cursor gets: a request that is not well formed is `INVALID_REQUEST`; then a request the person may no longer make is refused as such (`ACCESS_DENIED`), whatever its cursor or its conditions; only a request they may make has its cursor judged. While masking, a use of a `pii` property is `INVALID_REQUEST` before the cursor is.
- The filter hash is HMAC-SHA-256 under its own key (derived from the deployment's reference key, see [Keyed references](#keyed-references)) over the canonical JSON of `{ params, mask }`: the validated parameters and the masking setting (`gate/cursor/binding.ts`). A cursor of a keyed type therefore holds nothing to confirm by hashing, and a cursor made for one masking setting is `CURSOR_INVALIDATED` under the other.
- A position that names a keyed entity holds its token (`gate/cursor/references.ts`).
- A position that would show a value over the source's `max_value_bytes`, or a stable ID over the 400-byte identifier cap, is withheld. The page says there is more (`hasMore`; for an expansion `nextPageWithheld`) and gives no cursor.
- `NEBURYX_CURSOR_KEY` is base64 of at least 32 bytes.
  - Unset, the API makes a random key for the process and logs one warning (`cursor.key_not_set`).
  - A value that is not base64 of at least 32 bytes stops the start.
  - The shipped compose files (`deploy/compose`, `deploy/demo`) refuse to start without it, and `pnpm dev` keeps a key in a file beside its settings ([run locally](run-locally.md)).
  - The same key signs Ask continue tokens. A restart, or a second API copy with another key, makes every open cursor `CURSOR_INVALIDATED`. The key is never logged.

**Unpaged templates declare how a cut is handled.** A template that is not paged declares exactly one of:

- `rows: 'one'`: one aggregate row (the schema, capability, probe and facet reads).
- `rows: 'bounded'`: an input bounds the rows (the relationship-context read and list reads).
- `cutMeans: 'duplicate'`: the entity read and the degree preview, where a second row means a second node with the stable ID.
- `cutMeans: 'lowerBound'`: capped reads such as pattern counts, shared-attribute, linked-entities and shortest-path reads.

A paged template declares none, and the catalog refuses any other declaration (`CatalogError`). A read of a template with none of them that returns more rows than its limit is refused in the execute stage: `INTERNAL_ERROR` with reason `read-cut`, a `gate.read_cut` log line, audited as failed, nothing normalized. A declared cut is answered with `hasMore` and no cursor.

### Search

**What is searchable.**

- Only configured, indexed properties are searchable. A property with no online index is left out and named with its entity type and the reason (`index-unavailable`, `index-building` or `index-failed`, in `disabledTypes[]` as `{ entityType, property, reason, typeSearched }`). The type's other properties are still searched. A property is never degraded to a scan.
- A mapping may list at most 100 `search` properties, 100 `reference` properties and 100 `evidence` properties on relationship rows (`MAX_SEARCH_PROPERTIES`, `MAX_REFERENCE_PROPERTIES`, `MAX_EVIDENCE_PROPERTIES`). The load refuses more with a message that names the key. A property name that cannot be written between backticks is refused at the start.
- Exact search is whole-value, case-sensitive equality with no function on the property. A RANGE index or constraint is read with `IN [$text, $textInteger]` (a canonical 64-bit integer text also matches the integer). A TEXT-only property is read with `= $text` (a TEXT index holds no integers).
- Type-ahead takes 2 to 200 characters (exact search takes 1 to 200) and returns at most 25 hits, or `max_page` when lower. The web client waits 250 ms after typing before it asks.
- A search by a `pii` property is refused as `INVALID_REQUEST` at the gate while the request asks for masking, and a `pii` property is left out of the related group ([Masking](#masking)).

**What the checks do and do not refuse.** `test-source` and the start-up check compare the mapping with the source's schema ([mapping guide](mapping-guide.md), "The mapping checks").

- A failed check shows the source as unavailable, with its reason, on the Sources page.
- The gate takes no verdict from a check. What refuses a read is the index guard below, which looks at the one read's own needs.
- A source never checked since the process started, or whose check could not reach the server, is `unchecked`. It is usable, and its reads are guarded the same way.
- A login that may not list indexes (no `SHOW INDEX` or `SHOW CONSTRAINT`) gets `schema-refused` ("index checks not verified"). Its reads run unguarded under the source's timeout and limits, so a search there may scan.

**Index guard.** The server's index hint does not stop a scan for a missing or building index, so the gate guards instead (`gate/index-guard.ts`). A template declares the indexes it needs. Before the data read of a user-scope run, the gate reads the schema and, when a needed index is not ONLINE, refuses the read, or for a search leaves out the property.

- The schema read is the system template `schema-indexes` (audit action `source.schema_indexes`). It is a system read, not charged as the group's read, and it is the one statement of a search that has no property left.
- It is made once per trace and source and reused by the later reads of the same trace for at most 60 seconds (256 entries; `gate/schema-read-reuse.ts`), so a request that makes several runs, and an agent run whose steps make many requests, read it once.
  - A schema read that failed, or that its caller cancelled, is never reused. A source's refusal to list is reused like an answer.
  - A read that reuses a schema read answers only once that schema read's event is stored, and is refused `AUDIT_UNAVAILABLE` when it could not be.
  - An index dropped or failed inside the 60-second window is not seen until the next schema read. A read made in it can be slow but stays bounded by the source's timeout and limits.
- A read that reaches the gate for a property whose index is not online (a request written by hand, or an index that went away) is refused as `SOURCE_UNAVAILABLE` before any data statement, audit result `refused`, with the reason of the property's index: `index-unavailable` (no online index of the kind needed), `index-building` (POPULATING) or `index-failed` (FAILED). Of several unmet needs the refusal names the worst, in the order failed, then unavailable, then building, so a refusal never says to retry what cannot change by itself.
- A RANGE need is met by a RANGE index or a constraint only. A TEXT index serves a need that accepts any form.
- Any other failure of the schema read is an error and no data read follows: a timeout or a busy source with its own error, and an answer that cannot be read or is truncated as `SOURCE_UNAVAILABLE` with the reason `index-list-unreadable`, not retryable.
- Each schema read is counted for its trace, and an agent run's closing event (`agent.run.closed`) names its schema reads (`schemaReads`).
- The entity read has the same guard on the stable-ID index. Every statement that finds an element by its stable ID also names the index in a `USING INDEX SEEK` hint, so that whether it seeks does not depend on index statistics (see [architecture checks](architecture-checks.md#what-a-statement-may-contain)).

**Result groups.** `POST /v1/search/entities` answers in groups. A group shows a page of 25 (or `max_page` when lower), costs one read against the limits for each page and is paged.

| Group | Searches | Template | Audit action |
|---|---|---|---|
| Exact ID match (`exact`) | `search` properties | `entity-search` | `entity.search` |
| Related records (`related`) | `reference` properties | `entity-related` | `entity.search_related` |
| Evidence records (`evidence`) | `evidence` properties of relationship rows | `relationship-evidence` | `entity.search_evidence` |
| Starts with (`startsWith`) | `search` properties, prefix | `entity-search-prefix` | `entity.search` |

- Related and evidence both need an index. `test-source` checks the `reference` (node) and `evidence` (relationship) indexes (`reference-index`, `evidence-index`; both fail). A group is disabled only when none of its properties is left.
- A group whose read found more than a page holds `nextCursor`, and its count is a `lowerBound` of the hits held. A group with no more has no cursor and an `exact` count.
- Search paging uses the sort `elementId` (`SEARCH_SORT`). Each branch adds `($cursor IS NULL OR elementId(n) > $cursor.after)` (`r` for evidence) and reads `ORDER BY elementId(…) LIMIT $limit + 1`, and the union does the same, because the element ID is the one order every branch of a union shares.
  - The cursor position holds `{ after: <element ID of the last row shown> }` as an opaque keyset value, never a reference.
  - The filter hash covers the validated text and targets, so another text, selection or masking, or a changed index plan, gives `CURSOR_INVALIDATED`, as do another source, person or group, a changed byte and expiry.
  - A page seeks the index and sorts the matches of the typed value only. A value so common that the sorted read passes the source's transaction timeout fails that page with `QUERY_TIMEOUT` (with `timeoutMs`), no row, and the previous cursor stays usable.
  - A node found through two properties is one row on one page.
- `startsWith` (`entity-search-prefix`, version 2):
  - In a type-ahead request (`typeahead: true`) the group is read once, cut at the page, and has no next page.
  - On a full request with `startsWith: true` (unmasked, text of 2 or more characters, not narrowed to one property) the group is paged in the order of the matched value, then element ID. A target served by a TEXT index alone has no order: it is read on the first page only and is named in `notPaged`.
  - Its count is a `lowerBound` while a cursor exists, and the count of a `/more` page is always a `lowerBound`. See "Type-ahead" and "Starts with, on the Search results page" in [API conventions](api-conventions.md).

**Show more** (`POST /v1/search/entities/more`). The body is `{ sourceId, text, group, cursor, mask?, entityTypes?, exactRefs? }`.

- `group` is `exact`, `related`, `evidence` or `startsWith`. `exactRefs` (at most 25) is accepted only with `related`.
- The read goes through the gate with a fresh schema read and the same masking, searched properties and index plan as the first page.
- The answer holds the page's hits, `count`, `nextCursor`, `dropped`, `warnings` and, when its read failed, `failure`.
- The count is carried as `held` in the signed cursor: a `lowerBound` while `nextCursor` is present, `exact` on the last page (`startsWith` is always `lowerBound`).
- A cursor of another group, text, selection, source or person is `CURSOR_INVALIDATED`.
- A page whose read fails with `QUERY_TIMEOUT` (with `timeoutMs`), `SOURCE_BUSY`, `RATE_LIMITED` or `INTERNAL_ERROR` answers 200 with that `failure`, no hit and count `unknown`. The cursor sent stays valid for a retry. Any other failure fails the request with its own code.
- `startsWith` on `/more` is `INVALID_REQUEST` for a masked request, a text under 2 characters, `exactRefs` or an unknown entity type.

**Order of reads and failures.** The exact group is read first, and an error that means the same for every group stops the search before another is read. Then the related and evidence groups are read together; a type-ahead request reads the `startsWith` group alone. They settle before the answer.

- A group whose read fails with `QUERY_TIMEOUT`, `SOURCE_BUSY`, `RATE_LIMITED` or `INTERNAL_ERROR` while another group answered is reported in `failures` (its hits empty, its count `unknown`). The groups that answered are returned with their true counts.
- A failure that means the same for every group (an unavailable or unreadable source, a bad request, the schema read) fails the whole search with that error. So does the failure of every group that was read.
- `failures` also carries the groups `facets` and `context`, which are not result groups.

**Related records.** The group is its own gate run of `entity-related`, with the statement of the exact search over the `reference` properties: one branch for each eligible property of a type, the `value` form for a RANGE index or a constraint and the `text` form for a TEXT index only.

- The request names no group, type or property. The targets come from the mapping on the server, and a `pii` property is left out while the request asks for masking.
- The answer carries `related: { hits, count, searchable, disabledTypes, nextCursor?, unreferenced?, context? }`. A hit is `{ node, matchedProperties }`: the node as the exact group shows it, and the `reference` properties of the record whose returned, unmasked value passes the same equality as the read.
- The related read adds nothing to `exact` or to its count. An entity is in `exact` only through its own exact match, and one that is both is listed in both groups.
- The group shares the request's one schema read with the exact group.

**Relationship context.** A related hit may hold `context: { relationshipType, direction, with }`: one stored relationship between the hit and one exact match of the same answer, read from the hit's side, with `with` the exact match's reference. No value of either record is returned.

- Template `entity-related-context` (audit action `entity.search_context`, `rows: 'bounded'`, not paged). It is read once per search after the exact and related groups have settled, for the first page of each (at most `min(25, max_page)` of each), only when both hold a hit and the request is not a type-ahead request.
- The gate writes the statement from the mapping rows that join a type of the hits to a type of the exact matches: one branch for each row and direction, `out` before `in`, each binding both ends by their `stable_id` index and testing the pair with `EXISTS`, which stops at the first relationship.
- The service checks the index snapshot it already holds before the read, leaves out the pairs of a type whose `stable_id` index is not online and names the type in `related.context.disabledTypes`. The gate's index guard stays as the backstop, where a refusal is a whole-search failure.
- A plan test checks that the profiled plan has an index seek for each end and an expansion between two bound nodes, with no scan and no expansion from an unbound node (`gate/related-context.neo4j.test.ts`; `gate/related-context.container.test.ts` with `NBX_PLAN_IMAGE` for another server series).
- It never returns a neighborhood: at most one row for each hit. The source's timeout bounds the read.
- A failure with a code of its own (`QUERY_TIMEOUT`, `SOURCE_BUSY`, `RATE_LIMITED`, `INTERNAL_ERROR`) is the failure group `context`: every hit stays and none holds a context. A failure that means the same for every read, and a cancel, fail the search.
- `/more` for `related` takes `exactRefs`, reads the page's contexts once against them (the server does not check that they are exact matches of the search) and names a failed context read in `contextFailure` beside the kept hits, count and cursor.

**Evidence records.** The group is its own gate run of `relationship-evidence`: one branch for each evidence property of each relationship mapping row (a row is its relationship type and the entity types of its two ends).

- A row with an evidence property is searched whether or not it has a `stable_id`.
- An evidence property with no online relationship index is left out and named in `evidence.disabledRelationshipTypes` as `{ relationshipType, from, to, property, reason }` with `index-unavailable`, `index-building` or `index-failed`. The row's other evidence properties are still searched.
- Each branch matches the relationship between the labels of the row's two entity types and carries an index hint (`USING RANGE INDEX SEEK` for the `value` form, `USING TEXT INDEX` for the `text` form), because the planner scans a whole relationship index when the ends are labelled and not hinted. The hint does not protect a read whose index is gone; that stays the guard's work.
- A hit on a row with a `stable_id` is one stored relationship that carries the typed text: `{ supports, records, rules }`.
  - `supports` is the stored edge reference `{ sourceId, type, from, to, stableId }` (the entity types of the ends).
  - `records` are the values of all the evidence properties of that relationship.
  - `rules` are the configured rules of the mapping that use its relationship type in a relationship place of their `via`. That is configured, not proof that the relationship supports a derived relationship.
- A hit on a row with no `stable_id` is the aggregate `{ aggregate: { type, from, to }, members, memberCount, rules }`. `members` are this page's members in element ID order, each `{ records, observedAt? }`. A member has no ID of its own; the source's element ID never leaves the server, and the next page continues from a position only the signed cursor holds.
  - `memberCount` is the members listed. It is `exact` only on a first page with no next page, otherwise a `lowerBound` (a `/more` page cannot know earlier members).
  - The web client adds the next page's members to the same aggregate when it is the same one.
- An evidence value that cannot be read is kept: a value that is neither text nor a number is a record `{ property, unreadable: true }`. The hit is never dropped for it and the count equals the hits shown. A relationship with no evidence value at all holds no record and is not listed.
- The count is of supporting relationships (a stored hit is one, an aggregate its members), paged and counted like the other groups.
- The group returns edges only and no property of an end. Masking of `pii` node fields does not apply to it, because evidence records are values of `evidence` properties.
- A failure of the evidence read is reported in `failures` with the group `evidence`.

**Facet counts.** Facets (per entity type and match mode) are bounded probes, never just the returned page.

- Each probe reads at most `cap + 1` rows with the cap `heavy_op_threshold`. A probe that returns exactly `cap` rows has seen every match, so it is `exact`. More than the cap is a `lowerBound`, shown as "≥ cap".
- All the facets of one search run in one read (one statement with a capped count for each facet), which counts once against the limits.
- Template `search-facets` (audit action `entity.search_facets`, `rows: 'one'`). The gate writes one statement and uses one read slot, from the plans of the groups: the same eligible targets after masking, the index guard on the request's one schema read, and the relationship rows without a `stable_id` probed like the others. The selection does not touch it.
- A probe is a list of targets of one kind: one for each entity type that has an eligible `search` or `reference` target (the entities of that type matched by either, each counted once), one for each match mode that has a target (`exact` and `related` count distinct entities, `evidence` supporting relationships) and one for the total of the entities matched by any entity target.
- The statement is a fixed chain, for each probe `CALL { CALL { <branches joined by UNION> } WITH n LIMIT $countCap + 1 RETURN count(*) AS c<i> }` and one `RETURN c0, c1, …`. The answer is one row of integers that the page limit cannot cut. `$countCap` is filled by the gate from `heavy_op_threshold`, and the catalog refuses a facet template that reads `$limit` instead. The gate refuses a count that is not a whole number from zero to the cap plus one.
- A mapping that needs more than 50 probes (entity types with a target, plus the modes, plus the total) is refused at start (`MAX_FACET_PROBES`).
- The output of a probe is bounded by the cap, but the work is not for a relationship branch whose value is carried by many relationships: it reads them through the index seek.
- A facet counts the matches of the source (distinct nodes or relationships, before the normalize stage). A group shows what normalization can name, so a facet can be higher than its group by the records it drops. A node with two mapped labels is counted in each of its types, so entity-type counts are never added together; the total is its own probe.
- An `exact` facet is never lower than the hits its group holds (a source that changed between reads raises it to a `lowerBound` of the hits held). A `lowerBound` facet below the hits held is shown as at least the hits held.
- The response holds `facets: { searchable: false }` when nothing has a target, and otherwise `{ searchable: true, total, entityType[], matchMode[] }`. Entries are `{ entityType, count }` and `{ mode, count }`. The scopes are `search:facet:total`, `search:facet:entityType` and `search:facet:matchMode`. `filters: { entityTypes, matchModes }` echoes the selection the answer was made for.
- The failure of the facet read is named in `failures` with the group `facets`. The answer then has `facets: { searchable: true, total: unknown, entityType: [], matchMode: [] }` and keeps every group. It is never counted among the groups that failed.

**The selection.** The request may carry `entityTypes` and `matchModes`. Each is a non-empty list of different names, absent for no narrowing, refused with type-ahead, and every name is checked against the mapping (`INVALID_REQUEST`).

- `matchModes` decides which groups are read. A group not chosen is not read, makes no audit event, and is `searchable: false` with a known empty count.
- `entityTypes` restricts the exact and related groups to those types and does not touch the evidence group.
- The facets and the total do not narrow with the selection.
- The first read is the exact group when chosen (it goes through the gate even with no target), otherwise the first chosen group with a target. The other chosen groups and the facet read are then read together.

**A node is resolved by the type asked for.**

- A node whose labels match several entity types is read as the type the read asks for. Each search branch returns its target's entity type (the gate writes `@entityType` as `$branchEntityTypes[<branch position>]`, a list it fills from the validated targets, which no request or template may set). The statement groups by node, so the keyset stays on the node's element ID. A node matched as two types is one hit of each type a target of that type matched, never split across pages and not counted as dropped.
- The entity read and the degree preview resolve the node as the entity type in their request, so a type whose label another type shares is read and previewed, never `NOT_FOUND` for that reason. A read that returned a row the normalizer left out is `INTERNAL_ERROR` tagged `unreadable-node`, and audited.
- A read that names no type leaves such a node out as `ambiguous-type`, counted in `dropped`. The facets count it once in each type that matched.

**Unreferenced hits.** A search hit whose stable ID property is missing, empty or not a usable ID (a fractional or non-finite float, an integer beyond the safe range, another type) is not dropped. Its group holds it as `{ entityType, title, properties, reason, masked }`.

- `reason` is `no-stable-id` or `stable-id-over-bound` (a stable ID over the fixed 400-byte cap, `MAX_STABLE_ID_BYTES`). `dropped` counts each by reason.
- The fields are `exactUnreferenced`, `related.unreferenced`, `startsWith.unreferenced` and `unreferenced` on a `/more` page; present only when there is one. It is masked as a node is, counted in the group's count and paged in element ID order with the other hits.
- It carries no reference, no cursor of its own and no element ID, and no reference is ever made from an element ID. It cannot be opened, added to the canvas, previewed or expanded. The web client lists it as a row that is not a button.

**Reasons of `SOURCE_UNAVAILABLE`.** The error is HTTP 503. `details.reason` is one of a closed set (`SOURCE_UNAVAILABLE_REASONS` in `packages/contracts/src/error-codes.ts`; sentences and flags in `SOURCE_UNAVAILABLE_ENTRIES`, `packages/contracts/src/error-table.ts`). The web client offers Retry only when `retryable` is true.

| `details.reason` | `message` | `retryable` |
|---|---|---|
| `unreachable` | The source did not answer. Try again shortly. | yes |
| `authentication` | The source refused the login. Ask an administrator. | no |
| `refused` | The source does not allow this read for the login. | no |
| `index-unavailable` | A needed index is not there, so the read was not run. | no |
| `index-building` | A needed index is still building, so the read is slow. Try again later. | yes |
| `index-failed` | A needed index failed, so the read was not run. | no |
| `index-list-unreadable` | The source's indexes could not be listed, so the read was not run. | no |
| `repeated-timeouts` | The source has timed out repeatedly and is being left to recover. Try again shortly. | yes |
| `run-source-unavailable` | The source cannot be read for this run. | no |

- `repeated-timeouts` is the circuit breaker (it carries `retryAfterMs`; see [circuit breaker](circuit-breaker.md)). `run-source-unavailable` belongs to an agent run.
- The adapter's `credentials` becomes `authentication`. The adapter's `database`, `pool-full`, `closed` and `unreachable`, and an answer with no reason, become `unreachable` (`errors.ts`).
- The four index reasons (`index-unavailable`, `index-building`, `index-failed`, `index-list-unreadable`) are audited as `refused`.

### Open source record links

The mapping may set a `link` template per entity type and an `evidence_link` per relationship type. Without a template the ID is shown as plain text; there is no built-in record viewer.

**Template rules.** They are checked when the mapping loads (`mapping/build.ts` calls `checkLink`). A template that breaks one is refused with a message that names the key and never prints the template.

- The scheme is `https` and the host is fixed in the template. Only `https` links are supported; there is no setting for plain `http`.
- There is exactly one placeholder: the type's `stable_id` (`link`) or one of its `evidence` properties (`evidence_link`). It is a whole path segment or a whole query value, never in the scheme, host, fragment or a query key.
- It is never a `pii` field. The one exception is the `stable_id` of a keyed type (see [Keyed references](#keyed-references)) when the entity type sets `link_carries_value: true`. Setting it on a type with no `link`, or whose `stable_id` is not `pii`, is a mapping error. Such a link carries the value itself and is built only for an unmasked request, from the value read from the token on the server.
- The value is percent-encoded (`encodeURIComponent`) as a single path segment or query value.
- A template has no user-info, no whitespace, control character or backslash outside its placeholder, and at most 2,048 characters (`LINK_TEMPLATE_MAX_LENGTH`).
- The built address is parsed again and must be `https` with the template's own host, no user-info and at most 4,096 characters (`SOURCE_LINK_MAX_LENGTH`). A value that is only dots or has an unpaired surrogate builds no address.

**Routes.** The client never builds the address and no response carries it.

- `GET /v1/source-links/{ref}` for an entity.
- `GET /v1/source-links/{edgeRef}?record={sourceRecordId}` for evidence.
- `{ref}` is the unpadded base64url of the JSON of the entity reference or the stored edge reference (as for `GET /v1/edges/{ref}`), at most 2,048 characters. An aggregate or derived reference, any other query key, a `record` on an entity or none on an edge is `INVALID_REQUEST`. `mask=true` is the only other query parameter.
- An evidence link is valid only for a stored edge and a record that edge carries. A record opens only if the evidence property the placeholder names holds it; the responses mark a record `linkable` to say exactly that. Aggregate edges have no stable reference, so their sampled members are never linked.
- The route re-checks the person's access to the element, then answers `302` with `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and an empty body. The address holds the ID, or for a keyed type that opted in, the value. It opens the owner's own record system.

**Refusals.** Every refusal after the reference parses is one `404 NOT_FOUND`, except that a request over the source's rate answers `RATE_LIMITED`.

- It is shown as one short HTML page (the same words for every reason, the trace ID, `Cache-Control: no-store`, and a Content-Security-Policy that allows no script), or as the JSON error for `Accept: application/json` without `text/html`.
- A request another site started (`Sec-Fetch-Site` neither `same-origin` nor `none`) or a prefetch is refused the same way.
- For a keyed type the link is built only for an unmasked request on a type that opted in with `link_carries_value`; any other case is the same `404`. It is also refused when the stable-ID property of the node read came back masked.

**Audit.** Audit action `source.link`, result `success`, `refused`, `denied` or `failed`, with `detail { target: 'entity' | 'evidence', type? }` (`type` only where the mapping declares it; never the ID, the record or the address). `denied` comes from the source-access check, from a type hidden from the person and from the navigation check of a sign-in.

- The success event is stored on the durable read sink before the redirect is sent (`recordDelivery`, `audit/delivery.ts`). If it cannot be stored, no redirect is sent and the answer is `AUDIT_UNAVAILABLE` (503, retryable).
- Refusal and failure events are best effort. A lost one is logged (`source_link.audit_failed`) and the refusal answer stands, `NOT_FOUND` excepted: when that event cannot be stored the answer is `AUDIT_UNAVAILABLE` (503), as it is for a record that is not there. A request the client cancels writes no event. A navigation that the sign-in does not accept as the application's own is refused before anything is looked up and queued as `denied`.
- Code: `services/api/src/source-links/source-link-service.ts`. See also [audit events](audit-events.md).

**Profile.** The source profile reports `recordLink` and never the template. For an entity type it is `none`, `always` or `unmasked` (`unmasked` is a keyed type with the opt-in); for a relationship type it is a boolean. The client shows an entry only for a type that has a link.

## Masking

Masking replaces the value of a `pii` property with its class mask. It is on when a request sends `mask: true`, or when the policy masks the person: the role policy does so for every role (`maskSensitive`, `ee/policy/src/role-policy.ts`), and with no `auth.mode` only the request decides. A person the policy masks sees values only where they may reveal and ask for them: an Administrator on a source they are granted, or an Investigator on a source granted with `--sensitive` ([grants](grants.md#the-sensitive-properties-grant)). A request reveals only when it says `mask: false` and the policy's decision says `mayReveal`, and the `sensitive.access` event is stored first ([what it lists](audit-events.md)). For everyone else the policy masks, and for a request of theirs that asks for no values:

- every route that takes `mask` reads its request as one with it on (`services/api/src/masking/floor.ts`), and the gate masks on its own as well;
- what was made without the mask is not shown or used: an agent run with its result and checked list, a saved checked list, an evidence pack, an export file, an assistant turn and a case summary drafted without it;
- `GET /v1/me` reports `maskedByPolicy: true` for each source and `canReveal` for those the person may reveal on; the client holds its mask switch on where `canReveal` is false.

Masking hides values, not access: which sources a person reads is decided by their grants ([grants](grants.md)), and which types a role sees by the `hidden_types` rules of the mapping ([restricted types](#restricted-types)).

### Marking critical fields

`pii:` in the mapping names the critical fields of an entity type. Each is a bare property name or `{ property, class }`, where `class` is `name`, `email`, `phone`, `date` or `text` (`PII_CLASSES`, `packages/contracts/src/mapping.ts`).

- Whether a field is masked depends only on its being in `pii`. The class only picks the mask shape. A field with no class, or a class that does not fit the value, gets the full mask. A class is never guessed from the value.
- A `stable_id` may be a `pii` field (see [Keyed references](#keyed-references)).
- A `pii` field may also be in `search`. While masked it is not an oracle (see "Masked fields are not oracles" below).

### Keyed references

An entity type whose `stable_id` is also a `pii` property is keyed. This is derived from the mapping and never stored. The API never carries the value of a keyed type in a reference.

**The token.** The reference is the text `p1.` followed by the base64url of (IV ‖ AES-256-CTR ciphertext) of the value (`reference/token.ts`).

- The IV is the first 16 bytes of an HMAC-SHA-256 over the length-prefixed version tag, source ID, entity type and value (4-byte big-endian length prefixes; the value as UTF-16LE). So the token is deterministic, bound to its source and type, and authenticated.
- Reading a token decrypts it, recomputes the IV and compares in constant time. A changed, truncated, extended, re-spelled (non-canonical base64url) or foreign token is `INVALID_REQUEST` with no detail.
- Entity types and source IDs in a mapping must be well-formed Unicode, so the token's binding is injective.

**The keys.** Three keys are derived with HKDF-SHA-256 from one 32-byte reference key, with separate labels for the token MAC, the token encryption and the cursor filter hash (`reference/keys.ts`).

- The reference key is a column of the `deployment` row (`reference_key`), made by the first copy to ask at first start and never rotated. A database trigger forbids changing it (`services/api/migrations/0009-reference-key.sql`). It is not written to a log, a response or an error.
- A database dump therefore holds the tokens and the key together: it is as sensitive as the values.

**Where tokens are made and read.** The gate mints tokens when it normalizes and reads them in the validate stage, before any parameter reaches a query. Templates declare which parameters are references (`referenceParams`).

**Limits.** Lengths are counted in UTF-16 code units, one unit for the contract and the codec.

- A path segment carries at most 400 units and no control character or unpaired surrogate (`MAX_PATH_REFERENCE_LENGTH`). A reference that cannot travel in a path goes in a body, where a value may have any characters.
- A value is at most 100,000 units (`MAX_REFERENCE_VALUE_CHARACTERS`). A reference text, which may be the token of such a value, is at most 266,691 units (`MAX_REFERENCE_TEXT_CHARACTERS`).
- A stable ID that is not keyed is at most 400 UTF-8 bytes (`MAX_STABLE_ID_BYTES`), whatever `max_value_bytes` is. A record with a longer ID gets no reference ([mapping guide](mapping-guide.md), "Identifiers have a fixed cap").

**Looking a keyed entity up.**

- `POST /v1/entities/lookup` takes `{ sourceId, ref: { entityType, stableId } }` or `{ sourceId, value: { entityType, value } }`, plus `mask?`. Opening an investigation (`POST /v1/investigations`) takes `entity.value` the same way.
- A raw value of a keyed type is accepted only unmasked and only in a body, so a masked view cannot be used to confirm that a value exists. A masked request with a raw keyed value is `INVALID_REQUEST` (`reference/resolve.ts`).

**Stored data.**

- PostgreSQL cannot hold a NUL or an unpaired surrogate in a text column or a JSON document. An ID of any type that has one, or that starts with the marker `~e1:`, is stored as the marker and the base64url of its UTF-16LE code units, and decoded when read (`reference/stored-text.ts`). A keyed type stores its token. Every stored location of an ID goes through that encoding.
- Adding `pii` to the identifier of a type that investigations already use is allowed: stored investigations of the type are shown with tokens, and a generated title that held the value is shown as the type's display name ([domain packs](../domain-packs/README.md)).
- Removing `pii` from the `stable_id` of such a type keeps stored tokens readable: the key stays, so a stored token is read back to the ID it stands for.

### Masking on request

A read or export request may carry `mask: true`: the body field `mask`, or `?mask=true` in a query. Search, search more, entity read and lookup, edge read, source link, expand, preview-expansion, derived-neighbors, paths, read-refs, coverage, template and pattern runs, exports, investigation open, evidence capture, the case summary, Ask and assistant requests all accept it (`packages/contracts/src`).

- The gate masks the `pii` fields, in properties and in titles built from them, in its redact stage (`gate/redact/index.ts`): after normalize, before the page bound and before the cursor is signed.
- The setting also enters the cursor filter hash and the degree-preview cache key, and it refuses `pii` fields in search, filter and sort at validate (`gate/validate.ts`).
- The web client has a switch, "Mask sensitive values" (per session, off by default, not saved with a view). The export dialog has "Mask critical fields" (off by default). Turning the switch on re-reads the loaded view with `mask: true` and drops results read without it. For a person the policy masks, both are on. Where `canReveal` is false both are locked; where it is true the switch can be turned off for that source, and the export follows it. The client learns the rule from `GET /v1/me`, and also from the `x-neburyx-mask-floor: policy` header that every answer of a route taking `mask` carries for a person the policy masks who may not turn that off on the source; it reads nothing of an answer's content to decide it.
- Masking on request is a convenience for screen sharing and file hygiene. It is not access control: with no identity mode a client can always send `mask: false`. Of the persons the policy masks, only one who may reveal can turn it off.

### Mask shapes

Masks are fixed-width by data class, so a mask never shows how long a value is (`gate/redact/mask.ts`). A name mask shows how many words the name has.

| Class | Mask | Example |
|---|---|---|
| `name` | initial and three bullets for each word | `Ivo Lowe` is `I••• L•••` |
| `email` | initial, three bullets, `@`, three bullets | `jane@example.test` is `j•••@•••` |
| `phone` | `+`, the country code, a space, six bullets, the last two digits | `+1-555-8945` is `+1 ••••••45` |
| `date`, `text`, no class, a class that does not fit, a value that is not text | the full mask, six bullets | `••••••` |

- The country code is the one to three digits after the `+` and before the first non-digit. A phone with fewer digits than the country code plus two gets the full mask.
- A title the mask built that is longer than `max_value_bytes` becomes the full mask. It is never cut and labelled.

### Masked fields are not oracles

While a field is masked, it cannot be used to confirm a hidden value.

- It is not searchable, filterable or sortable. Search leaves a masked `pii` property out, and the gate refuses a `pii` field in a filter, sort or search at validate (`INVALID_REQUEST`). An expansion filter or rank on a `pii` property is refused while masked ([filtered expansion](filtered-expansion.md), Masking). File queries are refused the same way ([AI preview](ai-preview.md)).
- Style rules run inside the Redact stage, after masking, so they see masked values (`gate/style-rules.ts`).
- Counts and facets over a masked field are not shown.
- The cursor filter hash includes the masking setting, so a cursor made for one setting is `CURSOR_INVALIDATED` under the other.

### What honors it

- Every read route above. The inspector, the table, "Copy properties", CSV, JSON and PNG exports, saved-view reopen and the case summary all use the masked values.
- Exports take `mask` on every format. A PNG is drawn from the masked read, and the server returns its header. The export header records the outcome as `masking: off`, `masking: on · 0 fields masked` (asked for, nothing needed it) or `masking: N critical fields masked`, where N counts the `pii` keys of the entity types in the view, a type once (`exports/header.ts`). An evidence pack's manifest records whether the data was masked ([evidence packs](evidence-packs.md)).
- A masked result is never served to an unmasked request: the degree-preview cache and the cursor hash include the setting, and an export replayed with the same `Idempotency-Key` but another `mask` is `CONFLICT`.
- Ask results mask their nodes only. The model and the source receive the same either way ([AI preview](ai-preview.md)).

## Patterns and saved patterns

Purpose: find a named shape in the graph around one start entity, as a bounded, paged read through the gate. A pattern is data, not query text.

### Definition

`patternDefinitionSchema` (`packages/contracts/src/pattern.ts`) is a strict schema: an unknown key is a problem (`unknown-key`). A definition holds 1 to 4 steps. Each step has:

| Field | Meaning |
|---|---|
| `relationshipTypes` | 1 to 6 distinct mapped relationship types |
| `direction` | `out`, `in` or `both` |
| `arrivesAt` | the mapped entity type the step reaches |
| `conditions` | optional, on mapped filterable properties of the relationship or the entity reached |
| `window` | optional: `days`, or `from` and `to` |
| `after: "previous"` | optional: this step happens after the step before. Not on the first step. Needs `observed_at` mapped on both relationship types, else `time-not-mapped` |
| `within` | optional, needs `after`: `{minutes\|hours\|days: n}`, n a whole number of 1 or more, at most 8,760 hours (`bad-value` otherwise) |
| `fan: {atLeast: n}` | optional: the node the step starts from has at least n distinct qualifying neighbours. n is a whole number of 2 or more; above `heavy_op_threshold` it is `over-ceiling` |
| `closesAtAnchor: true` | optional, last step only, at least 2 steps; the last step must arrive at the anchor's type; a path longer than the source's `max_hops` is `cycle-too-long`. A match is the start entity itself (count 1 or 0) |

A supernode reached as the origin of a fan is skipped, reported as notice `supernodesSkipped`, and the count becomes a lower bound.

Limits (`PATTERN_LIMITS`): 4 steps, 6 relationship types per step, 24 conditions per pattern, 200 saved patterns per person per source, name 1 to 100 code points. `validatePattern` (`services/api/src/patterns/validate.ts`) reads only the mapping and returns up to 100 problems (`MAX_PATTERN_PROBLEMS`). Problem codes: `unknown-key`, `wrong-type`, `missing`, `too-many`, `too-few`, `bad-value`, `bad-shape`, `unknown-entity-type`, `unknown-relationship-type`, `relationship-does-not-join`, `unknown-property`, `not-filterable`, `personal-data-masked`, `too-many-hops`, `time-not-mapped`, `over-ceiling`, `cycle-too-long`. A `personal-data-masked` problem also has `property`, the masked property as `<EntityType>.<property>`; no problem holds a value. Forms and examples are in [pattern-definition.md](pattern-definition.md).

A saved definition is stored as JSON and re-read with the current schema on every use. There is no migration; a definition that no longer validates is listed as unavailable.

### How a run reads the source

The gate writes the statement from the mapping (`services/api/src/gate/templates/pattern-statement.ts`); the request carries values only as parameters.

| Gate template | Version | Audit action | Use |
|---|---|---|---|
| `pattern` | 4 | `pattern.run` | The run. Paged. |
| `pattern-count` | 3 | `pattern.count` | The heavy-operation probe. Not runnable by a person. |

Each step reads at most `countCap + 1` rows. A node with more relationships over the step's types than the cap is a supernode and is not traversed. A cursor binds the template version and the definition, so a cursor from before an upgrade is refused.

Run order (`services/api/src/patterns/run-service.ts`): access, anchor type check, validation, parameters, the estimate probe, then the gate call. The probe is skipped for `continue`, for a request with a cursor and for a `limit` above `max_page`. Only the problems `too-many-hops` and `cycle-too-long` answer `QUERY_BUDGET_EXCEEDED` (with `maxHops`); every other problem answers `INVALID_REQUEST`.

Budgets (`services/api/src/mapping/budgets.ts`, per source in the mapping): `heavy_op_threshold` 500, `max_hops` 4 (ceiling 4), `max_page` 50, `default_page` 25.

Estimate and `heavy`: the probe counts matches up to the threshold plus one. Above the threshold the answer is `heavy` with an estimate labelled `lowerBound` equal to the threshold, the threshold, `continueLimit` (the smallest of 25, the limit asked for and `max_page`) and no rows. The client repeats the request with `continue: true`; that page is at most the smaller of 25, the requested limit and `max_page`, and no estimate is read. The count of a page with a cursor is `lowerBound`. A count is `exact` only when nothing was cut or skipped.

An `ok` run returns `templateVersion`, `count` (value and quality), `matches` (each with its path), `nextCursor`, `nodes`, `edges`, `notices` and `warnings`. Notice codes: `stopListSkipped`, `noStopList`, `undatedExcluded`, `readBounded`, `evidenceCut`, `windowNotApplied`, `supernodesSkipped`.

### Presets

Two preset templates exist (`PRESET_TEMPLATES`, `packages/contracts/src/mapping.ts`), both run through `POST /v1/templates/:id/run`:

| Preset | Parameters | Gate template |
|---|---|---|
| `shared-attribute` | `ref`, `attributeType?`, `via?`, `window?` (at most 3,650 days), `minShared` 1 to 50, `limit` | `shared-attribute` v1, audit `entity.shared_attribute_run` |
| `linked-entities` | `ref`, `targetType?`, `via[]?`, `direction?`, `maxHops` 1 to 2 (the contract accepts up to 4; the gate refuses more than `min(2, max_hops)` with `QUERY_BUDGET_EXCEEDED`), `window?`, `limit` | `linked-entities` v1, audit `entity.linked_entities_run` |

Both have a count probe (`entity.shared_attribute_count`, `entity.linked_entities_count`) and use the same heavy answer and `continue` as a pattern run.

### Built-in patterns

A domain pack lists patterns under `patterns` in its mapping: presets (`template`, `bind`, `labels`) or definitions (`definition`, `description` up to 160 characters, `group` up to 40, `tag` up to 12). They are checked when the mapping loads; a definition that fails stops the load. The pack's order is kept and hashed as `patterns:<hash>`. The banking pack ships four definitions in the group "AML typologies" (fan-out, fan-in, cycles, rapid pass-through) and three presets; the insurance pack ships presets only. A source with `max_hops` below 3 does not load the cycle definition; one with `heavy_op_threshold` below 10 does not load the fans. See [aml-typologies.md](aml-typologies.md) and [mapping-guide.md](mapping-guide.md).

### Saved patterns

A saved pattern belongs to one person and one source. Kinds: `preset-run` (a preset with its parameters) and `definition`. Visibility: `private` (default) or `shared`.

Table `saved_patterns` (`services/api/migrations/0018` to `0020`): `id`, `owner_id`, `source_id`, `name`, `kind`, `preset_id`, `template_id`, `template_version`, `params` (jsonb), `definition` (jsonb), `ask_for_starting_entity`, `anchor_entity_type`, `anchor_stable_id`, `visibility`, `last_run_at`, `created_at`, `updated_at`, `deleted_at`, `purge_after`, `version`. A CHECK constraint ties each kind to its own columns. A unique index on `(owner_id, source_id, lower(normalize(btrim(name), NFC)))` where `deleted_at IS NULL` keeps names unique per person and source, case-insensitively.

Table `pattern_events` (`0017`): append-only (UPDATE, DELETE and TRUNCATE revoked and refused by triggers) until a row passes the audit retention, when the daily task `purge-pattern-history` removes it through `audit_purge_pattern_events`; no foreign key on `pattern_id`. It holds ids, action and version, never a name or definition. No route reads it.

Routes, all `permission: principal`:

| Route | Does |
|---|---|
| `POST /v1/patterns/validate` | Validates a definition against the mapping; reads nothing from the source |
| `POST /v1/patterns/preview` | The bounds and plain sentences for a definition (`hopLimit`, `pageLimit`, `countCap`); reads nothing |
| `POST /v1/patterns/run` | Runs a definition. Needs `Idempotency-Key` |
| `POST /v1/patterns/:id/run` | Runs a saved pattern. Needs `Idempotency-Key` |
| `GET /v1/patterns?sourceId&limit&cursor` | The caller's patterns and other people's shared ones, newest update first. Default 25, at most 100 |
| `POST /v1/patterns` | Saves (201) |
| `PUT /v1/patterns/:id` | Renames, changes content, shares or unshares; ETag and `expectedVersion` |
| `DELETE /v1/patterns/:id` | Soft delete; `If-Match` |
| `POST /v1/patterns/:id/copy` | Copies into the caller's own private patterns (201) |
| `GET /v1/templates` | The presets |
| `POST /v1/templates/:id/run` | Runs a preset |

Rules (`services/api/src/patterns/saved-pattern-service.ts`, `saved-run-service.ts`):

- Only the owner changes or deletes. Another person's shared pattern answers `ACCESS_DENIED`. A stale version answers `CONFLICT`.
- A duplicate name answers `CONFLICT` with `pattern-name-taken`; a person's 201st pattern on a source is refused with `pattern-limit`.
- A definition with a condition on a personal-data (`pii`) property cannot be saved, shared or copied (`pattern-personal-condition`, with the property in `details.property` and never a value). A shared pattern that holds one is left out of other people's lists.
- A pattern saved before the mapping marked its property personal stays its owner's. For a person the policy masks, the list and a change answer it with the mask in place of each value typed into that condition, and a run refuses it while masking is on.
- A run of a definition whose only problems are conditions on masked properties is refused (`pattern-masked-condition`, with the property and never a value) before any estimate or read. It is the same for a saved pattern, shared or not, and for a built-in definition. The stored pattern is not changed.
- A copy is named "name (copy)", then "(copy 2)", and so on.
- Delete sets `deleted_at` and `purge_after` to the deleted-investigations retention (`retention.deleted_investigations_days`: the mapping file, else the value saved in the console, else 30). The maintenance task `purge-deleted-patterns` removes rows past `purge_after` and records `pattern.purge` (system actor, source only).
- A saved run checks access, then availability, then the anchor, then runs. An unavailable pattern answers without a read. Unavailable codes: `unknown-entity-type`, `unknown-relationship-type`, `relationship-does-not-join`, `unknown-property`, `not-filterable`, `bad-definition`, `anchor-changed`, `preset-removed`, `template-changed`, `params-invalid`.
- `last_run_at` is set for the owner after an `ok` answer without a cursor. A `preset-run` pattern takes no cursor.
- Run replays under the same `Idempotency-Key` are audited as `request.replay`.

Audit actions: `pattern.run`, `pattern.count`, `pattern.list`, `pattern.preview`, `pattern.validate`, `pattern.save`, `pattern.change`, `pattern.share`, `pattern.unshare`, `pattern.copy`, `pattern.delete`, `pattern.purge` (see [audit-events.md](audit-events.md)). The lifecycle events are written after commit through the queued writer, to `pattern_events` and the audit sink.

A pattern run hides from a role only what a `hidden_types` rule names for it ([restricted types](#restricted-types)), and `pii` values are masked as in any read; access is the source and investigation access of [identity.md](identity.md). Changing a saved pattern does depend on the role: it needs the capability `save`, which a Viewer does not have, so a Viewer lists and runs patterns and cannot save, rename, change, share, unshare, delete or copy one, their own from an earlier role included. Ask can run a person's own saved pattern by id (never a shared one of someone else); see [ai-preview.md](ai-preview.md).

## Agent runs

Purpose: a fixed, repeatable pass over a selection in an open investigation that reads more of the source through the gate, runs the pack's patterns and four analysis tools, and returns a short ranked list of leads, each with references. The plan makes no model call: nothing is sent to a model, `usage.modelCalls` is always 0, and no provider key is needed. The model-driven Assistant is a separate feature ([ai-preview.md](ai-preview.md)); both share the host dispatch and the analysis tools in `ee/assistant-agent`.

### Switch and limits

`NEBURYX_AGENT_ENABLED` is `on`, `off` or unset (the default: on where the code is in the image and the agent can be configured). `on` stops the start if the agent cannot be configured; any other value stops the start. `migrate` and `api` must see the same value (`deploy/compose/README.md`). `GET /v1/ai/status` reports the agent as available or not, with the reason `switched off`, `not in this build` or `not configured`. Agent availability does not depend on the `edition` that `GET /v1/me` reports. With no provider key the agent still runs; Ask, the summary and the Assistant are off: the three assistant routes answer `403 ACCESS_DENIED` with reason `ai-off`, and the other routes of those features are not mounted. A person whose role may not use AI features is refused for the role first (`role-not-allowed`), there and on every mounted route of a feature.

| Setting | Default | Range |
|---|---|---|
| `NEBURYX_AGENT_RUN_READS` | 40 | up to 100 |
| `NEBURYX_AGENT_RUN_TIME_MS` | 60000 | 1000 to 300000 |
| `NEBURYX_AGENT_RUN_STEPS` | 20 | up to 100 |
| `NEBURYX_AGENT_RUN_ROWS` | 2000 | up to 20000 |
| `NEBURYX_AGENT_RUN_REFERENCES` | 2000 | up to 20000 |
| `NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS` | 600000 | 1000 to 1800000 |
| `NEBURYX_AGENT_HEAVY_STEP_PERCENT` | 25 | 1 to 100 |

A value out of range stops the start: `invalid configuration: <variable> must be a whole number from X to Y`. `NEBURYX_AI_MAX_SLOT_SHARE` (default 0.5) caps the share of read slots that AI reads, the agent's included, may hold ([concurrency.md](concurrency.md)).

### The plan

`GET /v1/agent/plan` returns the version `look-for-me:<hash>` (a hash over steps, constants and ranking version `rank.4`), the steps and the limits. It reads no source. Steps in order: `read-selection`, `widen`, `run-patterns`, `find-cycles`, `rank-and-group` (produces the leads), `flow-summary`, `shared-identifiers`.

| Constant | Value |
|---|---|
| selection | 1 to 25 view keys |
| patterns run | up to 8 of the pack's patterns, in the pack's order, each from up to 3 start entities of its anchor type already read |
| widen | 2 hops, page 25, up to 12 reads, over the mapping's relationship types |
| reads kept in reserve | 10 |
| pattern page | 25 |
| cycle length | 4 |
| leads kept | top 10 ranked, 10 shown; at most 50 in a result, 20 references per lead |
| flow | all dates, at least 3 links, delay at most 86,400 seconds |

The agent's reads are tool calls through the gate: `get_elements`, `expand` (operation `expand_neighbours`), `pack_pattern_<n>`, and the four analysis tools `find_cycles`, `rank_and_group`, `flow_summary`, `shared_identifiers` (installed only where the source's mapped roles allow; otherwise the step reports `not-mapped`; `find_cycles` and `rank_and_group` need no mapped role). The analysis tools come from `@neburyx-kit/graph-analysis` (see the kit section below).

A call whose declared reads exceed `NEBURYX_AGENT_HEAVY_STEP_PERCENT` of the run's remaining reads, or that answers heavy after its probe, waits for the investigator. The wait expires after `NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS`; the step is then dropped as `confirmation-expired` and the run goes on.

Run states: `running`, `waiting`, `finished`, `found-nothing`, `cancelled`, `failed`, `limit-reached`. Step states: `not run`, `waiting`, `running`, `done`, `partial`, `refused`, `failed`, `stopped`. Causes: `cancelled-by-user`, `access-lost`, `access-unchecked`, `plan-error`, `dispatch-error`, `audit`, `store`, `restart`, `reads`, `time`, `steps`, `rows`, `record-size`. Finding kinds: `pattern-match`, `cycle`, `group`, `flow`, `shared-identifier`. Lead reasons: `repeated-structure`, `shared-connection`, `cycle`, `connecting-path`, `self-loop`, `partly-read`.

### Routes

All `permission: principal`. The agent routes are mounted only where the agent is available; the checked-list read is mounted wherever the extension code is loaded and the save only where the agent is available.

| Route | Does |
|---|---|
| `GET /v1/agent/plan` | The plan, as above |
| `POST /v1/agent/investigations/{id}/runs` | Starts a run. Needs `Idempotency-Key`. Body `{sourceId, selection, mask?}`; the selection is 1 to 25 view keys of entities or stored or aggregated relationships, each once, none derived. Answers `{runId}` |
| `GET .../runs/{runId}` | Status: state, cause, `partial`, `elapsedMs`, usage (reads, timeMs, steps, rows, each used and limit; `refusedSteps`; `modelCalls`), `notRead`, steps. What the run used is left out once the access it was made under no longer holds; the limits stay |
| `GET .../runs/{runId}/result` | Leads (every reference re-authorized through the gate, in chunks of at most 100), steps, patterns, bounds |
| `GET .../runs/{runId}/checked-list` | The list of what was checked, built on display, not stored |
| `POST .../runs/{runId}/cancel` | Outcomes `cancelled`, `cancelling`, `already-ended` |
| `GET .../runs/{runId}/continuation` | The waiting step: `waitId`, `stepKey`, position, label, maximum reads, reads left, time left to run and to decide. Reads from the row; no gate call. `CONTINUATION_UNAVAILABLE` when nothing is waiting |
| `POST .../runs/{runId}/continuation` | `{waitId, decision: confirm\|decline}`; 202 `{accepted: true}` |
| `POST /v1/investigations/{id}/checked-lists` | Saves a run's checked list from the server's own run record; 201 `{listId, savedAt, runShortId}` |
| `GET /v1/investigations/{id}/checked-list?mask=` | The caller's saved list, else the investigation's newest |

Refusals: one run in progress per person (unique index `agent_runs_one_in_progress_per_person`; a second start is `CONFLICT` `run-in-progress` with the `runId`); an investigation that is not open is `investigation-read-only`; a source or investigation not available is `SOURCE_UNAVAILABLE`; a `sourceId` that differs from the investigation's is `INVALID_REQUEST` `agent-source-mismatch`. A run belongs to its starter: anyone else, an unknown run, and a starter who no longer holds the grant of the source, get one identical `NOT_FOUND`.

A run is bound to the policy version, mapping version, mask, source and the pack's pattern-list version. If any changed, reads of the record answer `CONFLICT` `record-no-longer-valid`, step counts are withheld, and a decision is refused as `access-lost`.

A run reads through the application with the person's role and grants as the store holds them at that read, not as they were when the run was started: a background run is not a session, and ending a session does not stop it. The binding is checked before each step, again before the step's result is stored, and before the run's result is kept; when the person can no longer read the source, their role or grants changed or they were disabled, no further read is made, nothing more is stored and the run ends `cancelled` with cause `access-lost`. When the check itself cannot be made (the person or the source policy cannot be read), the same stops apply and the run ends `failed` with cause `access-unchecked`: nothing has said that the access is gone. A run that is waiting releases nothing, so it is not ended for a check that cannot be made: it waits on. The person is also asked for again before every statement that reads for the run, the schema read among them, and once refused the run stays refused, even when their access is put back.

### Lifecycle and where state lives

Run state is in Postgres; the run outlives the request. One process owns a run and renews a lease (`HEARTBEAT_MS` 5,000, `LEASE_MS` 15,000, by the database clock). When a lease lapses, any API process takes the run over with one compare-and-set: it ends `failed` with cause `restart`, or `cancelled` with `cancelled-by-user` if a cancel was requested, and writes `agent.run.closed` from the durable step events. An end with a result is claimed on the row as `failed`/`store` and takes its real state only once the person has been asked about again after `agent.run.closed` is written: a run whose owner stops before that ends `failed`/`store` with no result, even where that event says it finished. A graceful shutdown ends owned runs `failed`/`restart`. The reaper runs when a person starts a run, when a status, cancel or checked-list read finds a lapsed run, in every expiry pass (on a start, on status, result and checked-list reads, and after a run ends); there is no timer and no pass at process start-up. A cancel on the owning process ends the run at once; on another it sets `cancel_requested`, which the owner reads at its next heartbeat and before its next step.

Where `auth.mode` is set the application is run as one API process; without sign-in several copies may run, each with its own read limits ([identity.md](identity.md), [concurrency.md](concurrency.md)). The run store is written so that any process can answer status, continuation and decisions.

Retention: the record of a run with a result is kept 24 hours (`RETENTION_MS`); the shell of a run that ended without a result 10 minutes. Records past their time are removed when a run is started or read, and at start and every hour whether or not the agent is on. A trigger deletes a run's rows when its investigation is closed, archived or deleted.

### Tables (`ee/migrations`)

`agent_runs` (`0016` to `0020`, `0048`): identity (`id`, `user_id`, `investigation_id` with cascade, `source_id`); bindings (`mask`, `policy_version`, `mapping_version`, `plan_version`, `pattern_list_version`); `state`, `cause`, `closing_state`, `closing_cause`; limits (`limit_reads`, `limit_time_ms`, `limit_steps`, `limit_rows`, `limit_references`) and usage (`usage_reads`, `usage_steps`, `usage_rows`, `usage_refused_steps`, `usage_model_calls`, `completed_calls`); ownership (`released`, `owner_id`, `lease_until`); timing (`started_at`, `deadline_at`, `ended_at`, `expires_at`); control (`cancel_requested`, the `wait_*` columns, `waited_ms`, `wait_decision`); record (`step_summary`, `steps`, `leads`, `patterns_considered`); audit marks (`close_logged`, `expiry_logged`, `expiry_claim_until`). `agent_run_tombstones` keeps `run_id`, `last_held_at`, `removed_at` for 30 days, written by a before-delete trigger.

`checked_lists` (`0021`): `id`, `investigation_id` (cascade), `source_id`, `saved_by`, `run_id`, `policy_version`, `mask`, `mapping_version`, `plan_version`, `source_identity_hash`, `document` (jsonb), `content_hash`, `version`, `created_at`. One row per `(investigation_id, saved_by)`; a trigger refuses UPDATE, so a new save replaces the row by delete and insert.

### Checked list

A checked list records what a run covered: per pattern and tool a state (`completed`, `partial`, `failed`, `not-run`), the limit that stopped it (`reads`, `time`, `steps`, `rows`, `record-size`) and, for `not-run`, one of 12 reasons (`not-mapped`, `not-offered`, `no-anchor-parameter`, `invalid-definition`, `not-recorded`, `no-anchor-found`, `refused`, `over-limit`, `stopped`, `declined`, `confirmation-expired`, `not-reached`). It holds the run id and element keys, no values. Up to 100 items; up to 20,000 references.

Saving needs a run that ended with a result (`finished`, `found-nothing` or `limit-reached`) with valid bindings, an open investigation, and every reference still readable by the saver. A second save of the same run is `CONFLICT` `already-saved`; a save of another run replaces the first. Only the owner of the investigation can read it; the Administrator's view does not include it. A reader who did not save the list is answered as `audience: other`: they see plan facts and the limits, not the not-run reasons; references are re-read through the gate for that reader; a list is `stale` when the policy, mapping or source changed.

Reading a run's list or a saved one, and saving one, need the grant of the source, one since removed included. Where a type of the source is hidden from the reader, the references are checked as one request and no `source`, `finding` or `work` figure is shown; and unless their pattern list holds a pattern, is the very one the run had and the source's mapping is unchanged since, no check of a pattern and no number of patterns is listed, and the run's status lists no pattern step, since a label, a position, a state or a total could tell of a hidden one. A saved list whose reader has patterns of their own that differ from the run's, under an unchanged mapping, lists the checks of their own patterns instead, matched to the saved ones by name, so that a missing check of theirs does not tell of a hidden one either. Each of the three requests reads under one access: a change between two of its reads is `CONFLICT` `read-access-changed`, and nothing is sent or saved. A list of a removed or re-pointed source shows the plan's fixed figures, and nothing is read from a replacement; with no sign-in a run's list of such a source is `NOT_FOUND`.

### Audit

Every event of a run carries the trace `run-<runId>`.

| Action | Writer |
|---|---|
| `agent.run.started` | durable, before the first step; if it cannot be stored the start is refused with `AUDIT_UNAVAILABLE` |
| `assistant.turn.step` | durable, one per step, plus the gate's own read events |
| `agent.run.closed` | durable, written in the transaction that sets `close_logged`; cost holds reads, rows, timeMs, modelCalls, `schemaReads` |
| `agent.run.refused`, `agent.run.unconfirmed`, `agent.run.removal-failed` | queued (`agent.run.unconfirmed` is stored durably when the pass that clears or removes a run that ended `failed`/`audit` writes it, before that run's expiry event) |
| `agent.run.answer-not-kept`, `agent.run.expired` | durable |
| `agent.run.decision` | durable, in the same transaction as the decision; if the event cannot be written the answer is `AUDIT_UNAVAILABLE` and nothing is decided |
| `agent.run.decision-refused` | durable; causes `access`, `binding`, `unavailable` |
| `checked-list.save` | durable (the built-in store), in the save transaction |
| `checked-list.save.refused` | queued |
| `agent.run.result.read` | durable, before a stored result is released; a refusal or a fault is queued |
| `checked-list.read` | durable, before a list is released; a refusal or a fault is queued |

A run with no closing event reads as unconfirmed. See [audit-events.md](audit-events.md).

## External lookup

Purpose: send a few values of one entity to an outside service the operator named, only after the analyst has seen the exact payload and destination and confirmed. This is egress. Nothing leaves until the operator names a destination in a file and the analyst confirms. No vendor is built in: a vendor is a thin adapter that speaks the wire format below. Full detail: [external-lookup.md](external-lookup.md).

### Configuration

`NEBURYX_LOOKUP_CONFIG` is an absolute path to a YAML file. Unset means no destination. A bad file stops the start with exit code 1. The file is read once at start; a change needs a restart. Aliases are refused.

Limits (`services/api/src/lookup/limits.ts`): file at most 64 KiB; at most 8 destinations; at most 12 fields each; label at most 80 characters; URL at most 2,048.

| Key | Meaning |
|---|---|
| `id`, `label`, `kind` | Names the destination |
| `url` | `https` only; no credentials, query or fragment |
| `fields` | `[{entityType, property, parameter}]`: which mapped property goes in which named parameter |
| `timeoutMs` | 1,000 to 30,000, default 10,000 |
| `maxResultBytes` | 256 to 65,536, default 16,384 |
| `credentialEnv` | The name of an environment variable that holds a bearer token, never the token |
| `allowPrivateAddress` | Allows private ranges; logs a warning at start |

Address policy: the name is resolved at send time and the connection goes to the checked address, with SNI and `Host` set to the name. Redirects are not followed. No proxy is taken from the environment. Nothing is retried. Loopback, link-local, metadata, multicast, reserved, documentation, carrier-grade and IPv4-embedding IPv6 ranges are never allowed, even with `allowPrivateAddress`.

### Routes

All `permission: principal`.

| Route | Does |
|---|---|
| `GET /v1/lookup/destinations?sourceId` | `{configured, destinations[]}` for the types the caller sees on that source: label, host, kind, whether the address is internal, entity types, parameter names. Never a URL path, credential or value |
| `POST /v1/lookup/prepare` | Body: investigation, destination, entity `ref`, `mask`. Reads the entity through the gate as the caller may see it and answers the destination, the entity label, the parameter names and values, the fields not sent, `approvalToken`, `approvalId`, `approvalMinutes` (15). Nothing leaves. A Viewer is refused (`ACCESS_DENIED`, `lookup-not-allowed`) |
| `POST /v1/lookup/send` | Body: `approvalToken`, `mask`. Sends. A Viewer is refused, as for prepare |
| `POST /v1/lookup/deny` | Uses the approval up; `{denied: true}`; nothing leaves |

Prepare refusals: a field that is masked, partly masked, unreadable or empty is not sent, under one identical reason (`not-available`); nothing to send is `lookup-nothing-to-send`; an entity type no field of the destination takes is `lookup-entity-not-taken`. An entity the caller may not read, one that does not exist and an investigation that is not theirs give one identical `NOT_FOUND`. A closed or archived investigation, or a changed source, is `CONFLICT`. One lookup at a time per person per process (`lookup-running`).

### Approval

The approval token is signed under its own label, so it is not valid as any other token. It holds the entity ref, destination, mask, the SHA-256 of the payload bytes and the SHA-256 of the destination entry. It is single-use, lasts 15 minutes, works on any API process and after a restart, and at most 5 are outstanding per person (a sixth uses up the oldest).

Send reads the entity again and rebuilds the payload. If the destination entry, the mask, the investigation, the source or the payload hash differs, nothing is sent and the answer is `CONFLICT` `lookup-changed`. Other errors: a forged, altered or another person's token is `INVALID_REQUEST` `lookup-approval-invalid`; expired is `CONFLICT` `lookup-approval-expired` with `approvalMinutes`; used or declined is `CONFLICT` `lookup-approval-used`. The approval also names the version of the person's access on the source and which source its id named: one made under other access, or for a source since removed or re-pointed, is answered as expired, with nothing read or sent.

Table `lookup_approvals` (`services/api/migrations/0024`): `id`, `actor_id`, `investigation_id` (cascade), `source_id`, `status` (`waiting` or `used`), `created_at`, `expires_at`; indexes by actor and by investigation. It holds no values. Used and expired rows are deleted when that person prepares another.

### What is sent and what comes back

One HTTPS POST. The body is the JSON object of the confirmed parameters. Headers: `Content-Type`, `Content-Length`, `Host`, `Accept-Encoding: identity`, `Connection: close`, `User-Agent: neburyx-lookup`, and `Authorization: Bearer <value>` when `credentialEnv` is set (read at send; without the variable the request is not sent). No cookie, no `Referer`.

The answer must be JSON (`application/json` or `+json`), at most `maxResultBytes`, and either `{"status":"found","items":[{"data":{...}}]}` or `{"status":"not-found"}`. Neburyx adds `origin` and `provenance`. Anything else is `unavailable` with a code: `credential-missing`, `address-refused`, `resolve-failed`, `connect-failed`, `not-json`, `invalid-answer`, `bad-status`, `destination-unavailable`. A wait that runs out before the request is sent is `unavailable` with `connect-failed`; one that runs out after it left is the outcome `timed-out`, and an answer over `maxResultBytes` is the outcome `too-large`; neither carries a code. Outcomes: `found`, `not-found`, `unavailable`, `timed-out`, `cancelled`, `too-large`; every answer states `dispatched` as `no`, `unknown` or `yes`. A result is shown as outside material, never as an instruction: nested to 6 levels, each value cut at 2,000 characters.

### Audit

| Action | Writer |
|---|---|
| `lookup.send` | durable, first record, stored before the request leaves; if it cannot be stored nothing is sent and the answer is `AUDIT_UNAVAILABLE` with `sent: false` |
| `lookup.outcome` | durable, second record; if it cannot be stored the result is withheld: `AUDIT_UNAVAILABLE` with `sent: true`. A send refused before it left, for a change of access, keeps the answer of its refusal |
| `lookup.unconfirmed` | queued at once when the `lookup.outcome` record cannot be stored; a `lookup.send` with neither record after 90 seconds reads as unconfirmed |
| `lookup.approval` | queued, for a refused approval: declined, expired or used up |
| `lookup.prepare` | queued, for a preparation refused before anything is read; durable, for one that names a type the person may not see |

Records hold metadata only: destination id, parameter names, payload hash, sizes, outcome. See [audit-events.md](audit-events.md).

## Watchlists and screening

Purpose: compare names and identifiers of entities in an investigation against lists the operator approved, and say what matched, what could not be compared and why. A match is a possible match, never a verdict, and a skipped element is never reported as "no match". Details: [watchlists.md](watchlists.md).

### Lists

`NEBURYX_WATCHLISTS_FOLDER` is an absolute path to an existing readable folder. Unset means no list. A bad value stops the start (`invalid configuration: NEBURYX_WATCHLISTS_FOLDER ...`, exit 1). Lists are read once at start and held frozen in memory; a change needs a restart. There is no network fetch.

The folder holds list files and `approved-lists.yaml` with `lists: [{file, sha256}]`. Only a file named there with a matching checksum loads; other files are ignored and counted in the start log. Files and the approval file must be regular files (links refused).

Limits: list file 64 MiB, approval file 64 KiB, 16 lists; per list 100,000 entries, 20 names and 20 identifiers per entry, each value at most 256 characters; measured: about 340 MB resident for 100,000 entries. A start refuses with `invalid watchlists: ` and a sentence naming the file and the problem. Faults in a list's contents carry one of `invalid-shape`, `too-many-entries`, `too-many-values`, `value-too-long`, `duplicate-entry`, `empty-normalized-value`; faults of files and approvals (`checksum-mismatch`, `file-missing`, `file-unreadable`, `file-too-large`, `duplicate-list-id`, `invalid-approval`, `invalid-file-name`, `duplicate-approval`, `too-many-lists`) are plain sentences.

`GET /v1/watchlists` (`permission: principal`) returns, per list, `listId`, `version`, `provenance` (`source`, `publishedAt?`), `sha256` and `entryCount` (exact). It never returns an entry, name or identifier.

Matching uses `screen()` from `@neburyx-kit/screening` (the only code that imports it is `services/api`), bounded by `maxComparisons` and `limit`. A match carries list id and version, provenance, entry id, the kind of term that matched (`name` or `identifier`, with the identifier kind), matcher, score, reasons and an explanation, never a value. The outcome counts matches (`exact` or `lowerBound`), comparisons scanned, whether the scan completed and, if not, the list it stopped in.

### Mapping roles

An entity type says which of its properties carry a name and which an identifier with the kind the lists use (`screening: {names: [...], identifiers: [{property, kind}]}`), checked when the mapping loads: at least one property, only properties the type already reads, each named once ([mapping-guide.md](mapping-guide.md#screening-roles)). A type with no block is reported as not screened.

### Screening

Screening runs inside an Assistant turn, as the tool `screen_list` (`ee/ask/src/assistant/screen-list.ts`). The model names elements by their keys and receives one fixed sentence and an opaque id; it never sees a match, count, list name or value. The tool is offered only when the turn is in an investigation, at least one list is loaded, the mapping declares screening roles for the source, the durable audit writer is present and the ceilings pass the policy check.

Per element: the mapped properties the gate returned unmasked are compared with every approved list, at most 10 terms of a kind, none longer than 256 characters, and no identifier of a kind no list carries. Element states: `screened`, `partly-screened`, `skipped`, `not-reached`. Skip reasons: `unavailable` (gone, denied or unreadable, deliberately not told apart), `masked`, `no-roles`, `nothing-to-compare`, `no-list-for-kind`. Not-compared reasons: `masked`, `empty-or-too-long`, `past-the-first-ten`, `no-list-for-kind`, `budget-spent`, `names-not-mapped`, `identifiers-not-mapped`. A screening takes at most 100 elements (`MAX_READ_REFS`).

| Setting | Default | Range |
|---|---|---|
| `NEBURYX_ASSISTANT_SCREENING_COMPARISONS` (matcher calls per screening across its elements) | 1,000,000 | 1 to 50,000,000 |
| `NEBURYX_ASSISTANT_SCREENING_MATCHES` (matches kept per screening) | 10 | 1 to 100 |

Elements the comparison budget does not reach are `not-reached` (that count is exact); after a stop, the figures of matched elements, matches and matches not shown are labelled `lowerBound`.

`GET /v1/investigations/{id}/screenings/{screeningId}?mask=` (`readScreening`, `permission: principal`) returns one screening to the person who ran it: the lists used (id, version, provenance, SHA-256, load time, entry count), each element with its state, reasons, matches, `matchedCount`, and coverage with count labels (`screened`, `partlyScreened`, `matched`, `skipped`, `notReached`, `matches`, `matchesNotShown`, comparisons spent and budget, `complete`, `stoppedIn`). Every element is read again through the gate for the caller with the mask of the request; one that no longer resolves or whose properties are masked is shown as skipped. A screening of another person or investigation, an expired one and one that never existed all answer `NOT_FOUND`, and so does one made under another policy version, one made with the mask off and asked masked, or one of a removed or re-pointed source, with no source read; without the grant on the source the answer is `NOT_FOUND` with a `denied` event. Where the decision restricts a type, every key the screening holds is first read again by reference, what does not resolve is left out, coverage holds `complete` only, and a check that cannot finish is refused.

A screening is held in the API process's memory only: up to 500 at once across all users (the oldest goes first), kept one hour, gone after a restart. The store keeps element keys, reasons and matches by entry id, no value. A screening becomes readable only after the audit event of its step is stored; if it cannot be, the result is dropped. The step is audited as `assistant.turn.step` with counts and count labels only.

## Graph-analysis kit use

Purpose: the four analysis tools of the agent run and the Assistant come from the vendored `@neburyx-kit/graph-analysis` 0.2.0 tarball in `vendor/neburyx-kit/`. Nothing in the product imports it directly at run time; it is reached through `@neburyx-kit/agent-kit`, whose `createStarterAnalysisRunner` is called by `ee/assistant-agent/src/starter-analysis.ts`. The factories are `createFindCyclesTool`, `createRankAndGroupTool`, `createFlowSummaryTool` and `createSharedIdentifiersTool`.

`installAnalysisTools` (`ee/assistant-agent/src/analysis-installer.ts`) registers a tool only where the source's mapped roles allow it. The agent run installs them in `createRunDispatch` (`ee/ask/src/compose-agent.ts`) with findings enabled; the Assistant installs them for a turn. The tools analyse only what the run or turn has already read, never more, and every count is a count within that input, labelled exact or lowerBound. Details of the vendored artifacts: [kit-artifacts.md](kit-artifacts.md).

## AI features: Ask, case summary and the assistant

Three features call a language model: **Ask** (one question becomes one of the operator's questions, run through the gate), the **case summary** (a cited draft about the elements of a view) and the **assistant** (a chat panel per investigation that routes a message to Ask, to the view, or to a refusal, and can read in several steps). The code is in `ee/` (`ee/ask`, `ee/ai-runtime`, `ee/assistant-agent`; see [`ee/README.md`](../ee/README.md)). It is Apache-2.0 and ships in the one image. No edition gates it; what `edition` means is explained under [The seams](#the-seams-and-how-ee-plugs-in).

Every source read these features make goes through the same gate as a manual read (resolve context, validate, authorize, execute, normalize, redact, audit) with the person's mask. The model never writes Cypher. What it is sent is listed below, per feature.

The `hidden_types` rules of the mapping decide which types a role sees ([restricted types](#restricted-types)), and the case summary and the assistant send the model the values the gate returned, masked for a person the policy masks unless they turned masking off ([masking](#masking)). Roles do decide who may use these features: every route of Ask, the case summary, the assistant and the agent needs the capability `ai`, which a Viewer does not have. Such a person is refused before the request is judged against its schema and before anything of the feature runs, whether or not the feature is on (`ACCESS_DENIED`, reason `role-not-allowed`), nothing is sent to the provider or read from the source, and the refusal is recorded (`ai.route_refused`, result `denied`). The web client draws the AI controls dimmed with the reason, and the Assistant's page says why.

### Loading and switches

The `ee/` code loads when a provider key is set and at least one of Ask, the summary or the assistant is on; when `NEBURYX_AGENT_ENABLED` is not `off` (the image default, no key needed); when an evidence setting is given; or when the older switch pair is on (`services/api/src/profile/ai-enablement.ts`, `start.ts`). The conditions are listed once, under [The seams](#the-seams-and-how-ee-plugs-in).

| Setting | Effect |
|---|---|
| `NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE` (one of the two) | Names the provider key. Without either, Ask, the summary and the assistant do not start; the agent can. |
| `NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED`, `NEBURYX_ASSISTANT_ENABLED` | `on`, `off` or empty (empty is on). Read only when a provider key is set. `off` pins the feature off; where one is left on and people sign in, the console can turn it off without a restart, and the saved choice is read on each request. Any other value stops the start (`<NAME> must be on or off`, never repeating the value). With no provider key the three are ignored, even a bad value. |
| `NEBURYX_ASK_MAPPING_FOLDER` | Absolute path of the operator's Ask folder. Required when Ask is on. |
| `NEBURYX_SUMMARY_TOKEN_KEY_FILE` | Needed for the summary to be available (see "Case summary"). A missing key does not stop the start. |
| `NEBURYX_AI_MAX_SLOT_SHARE` | Share of read slots AI reads may hold, above 0 and up to 1, default 0.5. |
| `NEBURYX_ASSISTANT_TRACING` | Off by default; see "Tracing export". |

A provider key with no AI code in the build stops the start. The older way to switch the AI routes on is `NEBURYX_PROFILE=enterprise` together with `ai.preview: true` in the mapping file; having only one of the two is refused at start (`services/api/src/profile/switch.ts`).

At start `ee/ask/src/index.ts` (`configure`) reads each enabled feature's settings and opens its own Postgres pools for the run records. A bad setting names the variable and never the value. The Ask folder is read once; a folder problem stops the start when Ask is on. With Ask off and the assistant on, the assistant runs without a folder and logs `assistant.ask_folder_unavailable`.

**`GET /v1/ai/status`** (any signed-in person, always registered) answers what is available now: `ask.available`, `summary.available`, `assistant` (`available`, and when true `messageWords` and `model`) and, for the agent feature, `agent` (`available`, or `available: false` with reason `switched off`, `not in this build` or `not configured`). Summary is available only when the feature is on, the provider is configured, the settings read and the token key is set. Ask is available when its classifier exists.

**What answers when a feature is off**

| State | Routes of the off feature |
|---|---|
| No provider key, or the code loaded for the agent alone (the default image with no key) | `POST /v1/assistant/turns`, `GET /v1/assistant/investigations/{id}/thread` and `POST /v1/assistant/investigations/{id}/thread/clear` answer `403 ACCESS_DENIED` with reason `ai-off`. `POST /v1/ask`, `POST /v1/ask/continue`, `POST /v1/summary`, both `/v1/investigations/{id}/draft/ai-notes` routes, `GET /v1/assistant/threads`, `POST /v1/assistant/threads/lookup` and the screening route are not mounted and answer `404`. A person whose role may not use AI features gets `role-not-allowed` from the three registered routes instead of `ai-off`. |
| Code loaded, one feature off | A person whose role may not use AI features is refused for the role first (`role-not-allowed`). For everyone else, every route of that feature answers `403 ACCESS_DENIED` with reason `ai-off`, before the body is judged, and queues the event `ai.route_refused` (reason `ai-off` or `no-provider`; `ee/ask/src/route-guard.ts`). |
| Code loaded for evidence only (agent `off`, no key) | No Ask, summary or assistant route is mounted, and the three assistant routes of the first row are not registered either: every one answers `404`. |

The refusal text is "This AI feature is not available in this release yet: it is switched off, or no AI provider is configured." The rows follow `services/api/src/app.ts` and [`docs/api-conventions.md`](api-conventions.md#a-call-to-an-ai-route-of-a-feature-that-is-off); no test runs every route in each of these states.

### The provider seam

**Providers and endpoint.** One provider can be selected: `NEBURYX_ASK_PROVIDER=anthropic`. The address is fixed (`https://api.anthropic.com`); there is no setting for the endpoint. An OpenAI-compatible adapter and a loopback-only local text model exist in `ee/ai-runtime` and `ee/assistant-agent`, but no application setting selects them. Only the evaluation commands build the local provider (`NEBURYX_EVAL_LOCAL_URL`, `NEBURYX_EVAL_LOCAL_GRAMMAR`).

**Where the client comes from.** `ee/ai-runtime/src/text-model.ts` builds each call with `createAnthropicModel` from `@neburyx-kit/llm-providers`. The libraries are pinned tarballs under `vendor/neburyx-kit/` (`llm-runtime`, `llm-providers`, `grounded-answers`, `agent-kit`, `evals`, `graph-analysis`, `screening`, `contracts`), checked by `pnpm check:kit-artifacts` and `pnpm check:kit-licences` ([`docs/kit-artifacts.md`](kit-artifacts.md)). The assistant's agent loop also uses `deepagents`, `langchain` and `@langchain/anthropic` through `ee/assistant-agent`.

What the direct client sends (Ask, the summary, the router and the view answer; `createAnthropicModel`), from the library's code: the Messages API with no tools, no sampling parameters, no prefill and no thinking, and `output_config.effort` always named. With caching on (the default) the instructions are the one `system` block marked as cacheable and the values are the user message; with caching off both are one user message. A redirect is refused (`redirect-refused`) and the client logs nothing. It reads no environment variable except `ANTHROPIC_CUSTOM_HEADERS`, which the SDK always reads; that variable, set even to an empty value, stops the start. The agent turn uses LangChain's Anthropic client (`createAnthropicChatModel`) with the same fixed address, no retries and the same fetch that refuses redirects; it sends the tools, passes earlier thinking blocks back and sets no sampling parameter.

| Setting | Values | Default |
|---|---|---|
| `NEBURYX_ASK_CLASSIFICATION_MODEL` | model name | `claude-haiku-5-5` |
| `NEBURYX_ASK_EFFORT` | low, medium, high, xhigh, max | medium |
| `NEBURYX_ASK_TIMEOUT_MS` | 1000 to 600000 | 60000 |
| `NEBURYX_ASK_MAX_RETRIES` | 0 to 5 (Ask only; summary and assistant use 0) | 0 |
| `NEBURYX_ASK_MAX_TOKENS` | 1 to 32768 | 8192 |
| `NEBURYX_AI_CACHE`, `NEBURYX_AI_CACHE_TTL` | on/off; 5m or 1h | on, 5m |
| `NEBURYX_SUMMARY_MODEL`, `NEBURYX_ASSISTANT_MODEL` | model name | `claude-sonnet-5-5` |

**The key.** A key file must be an absolute path, a regular file, non-empty, with no group or other permission bits, and hold a bare key or one `NAME=value` line. It is validated at start and read again at each call (once per turn for the agent); an unreadable key refuses the call with no request sent.

**Per-call audit** (`ee/ai-runtime/src/audited-text-model.ts`, `audit-adapter.ts`). Each model call writes one audit event on the durable writer when the call ends, before its answer is released. The call is refused before the provider is reached when no durable writer is attached or its action, actor or trace ID cannot be recorded; if the event cannot be stored, the answer is discarded (`AUDIT_UNAVAILABLE`). The detail holds `modelRef`, `promptId`, `promptVersion`, `promptSha256`, an optional `runId`, token counts (`tokensIn`, `tokensOut`, cache read and write; a number or `unknown`) and, for a failure, the error class, code and type. It holds no prompt, value or reply. A provider failure logs `ai.provider_failure` with code, reason, status and error type, never text. Actions: `ask.classify`, `ai.case-summary`, `assistant.route`, `assistant.view`, `assistant.overview`, `assistant.agent`. Others are in [`docs/audit-events.md`](audit-events.md).

**Read slots.** AI reads share the read slots of the gate (2 per person, 32 per source). An AI read holds at most `max(1, floor(share × limit))` slots in each pool, waits when over that; with a share below 1 and a pool of at least 2 slots, manual reads always keep part of each pool (`services/api/src/seams/ai-share.ts`, `read-slots.ts`).

### Ask

`POST /v1/ask` takes `{sourceId, question, mask?}`. The question is at most 1000 code points and not blank. `POST /v1/ask/continue` takes `{sourceId, intent, entities, continueToken, mask?}`.

**The operator's folder.** `<NEBURYX_ASK_MAPPING_FOLDER>/<sourceId>/` holds, per source:

- `classification.md` (required, at most 64 KiB): the instructions the classifier model gets, sent verbatim.
- `intents.json` (required, at most 1 MiB, at most 200 intents, at most 20 parameters each): each intent is a template (`template` and `settings` with `"$name"` placeholders) or a read-only `query` (at most 8 KiB). Names match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`; `saved-pattern` is reserved.
- `typologies.md` (optional, at most 64 KiB).

Files are opened without following links and must be regular UTF-8 files. A subfolder that is not a configured source, a link or any other file name stops the start; dotfiles are ignored. A problem names the setting path and file, never the text. The start also refuses a path-search intent above the source's `max_hops`, `path_results_cap` or `max_page`. Each file query is checked at start (`packages/contracts/src/query-check.ts`): the `$` names must be exactly the intent's parameters, only read clauses are allowed (`MATCH`, `OPTIONAL MATCH`, `WHERE`, `WITH`, `RETURN`, `ORDER BY`, `SKIP`, `LIMIT`, `UNWIND`), and a write clause, `LOAD CSV`, `USE`, `CALL`, `FOREACH`, `UNION`, a second statement or a namespaced function is refused. The gate checks the text again at each run and that its hash is the folder's (`services/api/src/gate/file-query.ts`), and runs it in an explicit read transaction. Details: [`docs/ai-preview.md`](ai-preview.md#the-ask-folder).

**From question to answer**

1. The source must be readable by the person (`NOT_FOUND` otherwise, before any model call). A source with no subfolder is refused (`no-ask-for-source`).
2. The person's saved patterns are listed and built into a catalog.
3. One model call classifies the question (action `ask.classify`, prompt `ask.classify` version 1). A call the provider did not take (not reached, rate limited or failed) is made again only as often as `NEBURYX_ASK_MAX_RETRIES` says (default 0): the classifier makes each try itself, within the call's time limit, with the person of the request read again before it, and each try is audited.
4. The reply is read strictly (`ee/ask/src/classify/classifier.ts`): at most 100000 characters; exactly one JSON object with no repeated key and exactly the keys `intent` and `entities`; at most 20 entities, each key a parameter name, each value a non-empty text of at most 256 code points with no control character. `intent: null` needs no entities (`no-intent`). A name not in the folder is `unknown-intent`; any other departure is `bad-reply`. A refused or failed model call is `model-declined` or `model-failed`.
5. The entities are bound to the intent's parameters; missing, extra and invalid inputs are refused. Written values are looked up by type through the gate (`value-not-fit` when a value is an element of another type, or of none).
6. The template or file query runs through the gate with the person's mask, bounded, values only as parameters. A file query with no nodes and no edges, or a path search with no path, is `nothing-found`. A heavy result stops with outcome `partial` and a `continueToken`, with no summary.
7. The server builds the cited summary of the result. The model writes none of it.

Answers are `{answered: {intent, entities, outcome, result, summary?, continueToken?, ...}}` or `{refused: {cause, sentence, ...}}`. The twelve refusal causes are `no-intent`, `unknown-intent`, `bad-reply`, `model-declined`, `model-failed`, `no-ask-for-source`, `unavailable`, `missing-inputs`, `extra-inputs`, `invalid-inputs`, `nothing-found` and `value-not-fit`, each with a fixed sentence. `unavailable` is answered as `ASK_UNSUPPORTED` (422). A value the template accepts but the source's checks refuse is `ASK_INTENT_INVALID` (422). Gate refusals keep their codes: `INVALID_REQUEST` with a `file-query-*` reason (`file-query-text`, `-intent`, `-values`, `-result`, `-masked`, `-restricted`).

**Continue.** The token is `<expiry ms>.<64 hex>`: an HMAC (the application's `signText`) over the person, source, intent, a fingerprint of the intent's definition, the entities, the mask, the investigation and the expiry. It lasts 15 minutes, can be used again within that time, and is compared in constant time. An invalid or expired token, another person, source, intent, entities or mask, or a changed definition, is `INVALID_REQUEST` with reason `continue-invalid`. A continue makes no model call.

**Restricted types and file queries.** For a person the access policy hides an entity type or a relationship type of a source from, no file query of that source is rendered or sent (`file-query-restricted`): the gate writes no part of a file query, so it cannot keep hidden types out of one.

**Restricted types and what a model is told.** The catalogs a question, the assistant and an agent run work from are made from the person's view: the type names and descriptions, the roles, the pack patterns and the version of their list, the relationship ends, the searchable properties, the screening offers and the tools with their labels and parameters. An intent, a rule or a pattern that needs something hidden is answered as one the source does not declare, and a run works over the visible types only.

**Restricted types and the operator's text.** For a person from whom something of a source is hidden, no text of the operator's that names it is sent to a model. A name is that of a hidden type, label or display name, or the name or label of a property that no type the person sees has; it is matched as a whole word or phrase, singular or plural, whatever its case or word separators. The text is left out whole, never a part of it:

- a prompt file (the four `NEBURYX_*_PROMPT_FILE` settings): the shipped prompt is used in its place;
- the typology (the source's `typologies.md`, or the file that replaces it): there is none;
- the source's `classification.md`: the model is given the list of the questions the person may ask;
- a template question whose name, label or inputs hold it: the question is not offered;
- a description in the mapping file: it is left out; a type whose display name holds it is called by its identifier.

The start warns of each such text (`ai.hidden_name_left_out`) with the roles and the names, so that it can be reworded. A hidden name therefore reaches a model only in the person's own words or in data they may see, and what a model drafts is not searched for names: an answer does not differ between a name that is hidden and one that nothing declares. A model can still write such a name from its own general knowledge. A rewording of a name is not matched, and what the operator wrote for what the person sees on screen (the descriptions of visible types and watchlist metadata) is served as written, so restricted details do not belong in that text.

**Masking and file queries.** With masking on and any property of the source marked `pii`, a file query whose text uses such a property, or might, is refused before the source is read (`file-query-masked`); the check reads the query text only and refuses when it cannot tell (`packages/contracts/src/masked-query.ts`).

**Audit.** One durable event per question, `ask.question` (`ask.continue` for a continue), resource type `ask-intent`. Detail: intent, kind (template or query), outcome (complete, partial, refused, failed), cause, template id, `paramsHash` (a keyed hash of the intent and entities), row count, the SHA-256 of a file query's text, the saved pattern's id and version, and the value kind for `value-not-fit`. It holds no question, value, query text or row. The answer is released only after the event is stored (`AUDIT_UNAVAILABLE` otherwise); refusals that carry no source data are released with only cause and sentence when the writer is down, while `nothing-found` and `value-not-fit` are withheld. A file query's gate read writes `ask.file_query`.

### Case summary

`POST /v1/summary` (administrator or investigator) takes references to elements of a view, never their content: `{investigationId, sourceId, mask?, entities[], edges[], aggregates[], derived[]}`. The route is idempotent. More than `NEBURYX_SUMMARY_MAX_ELEMENTS` (300) references answers `{status: 'tooLarge', limit: 'elements'}` before any read. Otherwise the references are read again through the gate with the person's mask, and the draft is made from those elements.

Statuses: `ok`, `partial`, `unsupported`, `tooLarge` (elements or text), `timeLimit`, `failed` (kind `format`, `timeout`, `unreachable`, `rate-limited`, `refused`, `truncated`, `rejected`, `provider-error` or `bad-reply`).

**Instructions and reply format.** The prompt is `ee/ask/prompts/summary-prompt.md` (or the file `NEBURYX_SUMMARY_PROMPT_FILE` names; absolute, at most 64 KiB, not empty), then the source's `typologies.md` (or `NEBURYX_SUMMARY_TYPOLOGY_FILE`) when it has text, then a fixed reply format: a JSON object `{"sentences":[{"text","cites":[...]}]}` with at most 12 sentences. Prompt id `case-summary`, version `1`.

**The drafting loop** (`ee/ask/src/case-summary/draft.ts`). A reply that is not that exact shape, a reply with a verdict word, and a reply with no sentence left each get one more call with a fixed note, up to `NEBURYX_SUMMARY_MAX_CALLS` (5) and `NEBURYX_SUMMARY_TOTAL_TIMEOUT_MS` (180000). A provider failure ends the click at once. The text is checked against `NEBURYX_SUMMARY_MAX_INPUT_TOKENS` (25000, estimated at 1.8 bytes per token) before every call.

**Checks on the draft.** `judgeSentences` from `@neburyx-kit/grounded-answers`, run in a worker once a check measures over 50 ms. A check that cannot run refuses the answer; it never passes it unchecked. A sentence is removed, with a reason, when:

| Reason | Rule |
|---|---|
| (length) | Over 4000 characters, removed unread and recorded as `citation`. |
| `verdict` | It contains a word of the fixed verdict list (guilt, fraud, launder, crime, offence, suspect, suspicious, intent, deliberate, illegal, unlawful, convict, culprit, perpetrator, prove, proof, "responsible for", and their forms). A verdict word inside the title or id of a cited element is ignored. |
| `key` | It writes an element key in its text. |
| `citation` | It cites no element, or a key that does not exist. A sentence that states a cut text must say it was cut, or it is removed as `citation`. |
| `number`, `count` | It states a number or a count that no cited line holds. |
| `comparison` | It ranks or compares (largest, latest, range, gap) over elements it did not cite. |
| `name` | It names something no cited line holds. |
| `label`, `cell`, `row` | Used for table answers of the assistant. |
| (dependency) | It rests on a removed sentence. |

The ten reasons are the `REMOVAL_REASONS` of the library and the `CHECK` constraint of `summary_run_removals`. The summary and Ask do not apply the rules of scope and comparison the assistant applies; see [`docs/ai-preview.md`](ai-preview.md).

**The sealed `summaryToken`.** The draft carries `summaryToken`, AES-256-GCM sealed (`v1.<kid>.<iv>.<sealed>.<tag>`, the header as associated data). It holds the sentences, the references they cite, the model and prompt, the mask, the run id and, for each sentence, whether and how it can be stored as AI notes. It is valid for 30 minutes. Opening it needs the same investigation, the same person and the same policy version.

Keys: `NEBURYX_SUMMARY_TOKEN_KEY_FILE` (current) and `NEBURYX_SUMMARY_TOKEN_KEY_PREVIOUS_FILE` (kept for tokens made under the key before a rotation). Each is an absolute path to a regular file with mode 0600, at most 65 bytes: 64 lowercase hex characters and an optional newline. The key id is the first 8 hex characters of its SHA-256. A previous key with no current key, or equal to it, stops the start. With no current key the summary is unavailable.

**Copy to notes.** `POST /v1/investigations/{id}/draft/ai-notes` takes `{summaryToken, version}`. It stores the sentences the token marks as storable into the caller's own draft, once for each token (a token already copied answers `alreadyCopied`), and answers `{copied, notCopied, alreadyCopied, version, save}`. A sentence is storable only when every word is on a fixed list of ordinary words (`ee/ask/src/case-summary/notes-words.ts`, version 2) or is a placeholder made by the server. A sentence with a digit or a date word (`number-or-date`), a capitalised word inside it (`name`), an unlisted word, a value of a property that was sent, or the title or id of an element it did not cite is not stored. Placeholders (`‹kind#n›`) stand for an entity (its title and id), the type name of a cited element, a count of the members of one relationship, one of its time fields (`observedAt`, `observedFirst`, `observedLast`, `validFrom`, `validTo`), the value of one property of cited elements that all hold it, or a tally of cited entities of one type. The stored note keeps the descriptor, never the value; it is resolved again for each viewer at read time through the gate. The note carries the label `AI-drafted`, the model, prompt and word-list version. At most 20 entries per draft and 12 sentences per entry (`ai-notes-full`, `ai-notes-entry-too-large` as `INVALID_REQUEST` reasons); a stale version is `CONFLICTED_VIEW_VERSION`. `GET` on the same path rebuilds the notes for the reader. Audit: `ai.case-summary.copy_attempted` (durable, before the append, no detail), `ai.case-summary.copied` (queued, counts only), `ai.notes.read` (durable).

**Export.** An export that asks for the summary renders it from a token; a token that does not open fails the export with `summary-refused`.

**Audit.** `ai.case-summary` (each model call, durable); `ai.case-summary.closed` (queued): element count and its SHA-256, calls, model, prompt, instructions SHA-256, run id, outcome, sentences kept and removed. No sentence.

### The assistant

Routes (all `permission: principal`; the person's own thread only):

| Route | Purpose |
|---|---|
| `POST /v1/assistant/turns` | One turn. JSON, or streamed with `Accept: application/x-ndjson`. |
| `GET /v1/assistant/investigations/{id}/thread` | The caller's thread: at most 100 turns by default (`NEBURYX_ASSISTANT_THREAD_READ_TURNS`, ceiling 500) and how many older ones there are. |
| `POST /v1/assistant/investigations/{id}/thread/clear` | Body `{}`; answers `{cleared}`. |
| `GET /v1/assistant/threads` | The caller's chats, newest first; `limit` (default 25, at most 100), `q`, a cursor. |
| `POST /v1/assistant/threads/lookup` | `{investigationIds}` (1 to 100) answers `{withChat}`. |
| `GET /v1/investigations/{id}/screenings/{screeningId}` | A screening result kept in memory for 1 hour; gone on restart. |

**Request forms of a turn.** One of four:

- message: `{sourceId, investigationId, message, viewElementKeys (at most 300), mask?, summaryToken?, selectionKeys?}`;
- continue: `{continue: {intent, entities, continueToken}}`;
- choice: `{choice: {intent, roles, entities, choiceToken}}`;
- confirmation: `{message, viewElementKeys, confirmation: {pendingId, plan, decision}}`.

Only a message may carry `summaryToken` or `selectionKeys`. A message of more than `NEBURYX_ASSISTANT_MAX_MESSAGE_WORDS` words (default 1000, at most 3000) answers `too-long` before any model call; an empty one is `INVALID_REQUEST` (`empty-message`).

**Routing.** A turn first checks that the source and the investigation are readable. The router (one model call, action `assistant.route`, prompt version 12) answers with one route: `ask` (an intent of the source's folder with its text inputs), `view` (a question about the elements in view, optionally as a table), `meaning` (what a type means; the server writes the answer from the operator's type descriptions), `clarify` (up to 5 candidates the person chooses between) or `refuse` with a cause. A reply that is not a route is asked again once with a fixed note, when the call limit leaves room for the answer; a second failure is `unplaced`. A message the router cannot place goes to the agent turn.

- Refusal causes: `verdict`, `raw-query`, `other-source`, `unplaced`. A verdict refusal may carry an overview that shows only the connections between elements (action `assistant.overview`). Fixed sentences; the model writes none.
- `ask` route: run as Ask runs (steps 5 to 7 above) and answered as an Ask answer, with up to 3 `followUps`.
- `view` route: the answer is written from the elements in view (prompt `assistant.view`, version 8) and checked as the summary is, with table rows judged one by one.

Other statuses: `cancelled`, `no-description`, `meaning`, `clarification`, `not-answered`, `choice-invalid`, `continue-invalid`, `summary-invalid`, `confirmation`, `confirmation-invalid`, `unavailable`, `too-large`, `limit`.

**The agent turn** (`ee/ask/src/assistant/agent-turn.ts`, `ee/assistant-agent`). When the router cannot place a message, and for a `view` route when the agent is configured, an agent loop runs on `deepagents`. It may call only the tools of the turn's registry (`tool-registry.ts`, `tool-templates.ts`), each run by the same gated step as the Ask route, and it ends by calling `answer`, which is checked like the view answer:

- each intent of the source's folder, by name;
- the built-in templates by id: `entity`, `degree-preview`, `expand`, `shared-attribute`, `linked-entities`, `derived-rule-run`, `derived-edge-support`, `search`, `shortest-paths` (the hops and result size of a path search are fixed by the server);
- the person's saved patterns;
- `view` (the elements in view, read again);
- `ai-summary` (drafts the case summary of the view; counts as a model call), `ai-notes` (the person's own copied notes), `typology` (the lines of the typology file);
- the analysis tools of `@neburyx-kit/graph-analysis` (cycles, ranking and grouping, flow summary, shared identifiers) and the screening offer, as listed in [`docs/ai-preview.md`](ai-preview.md).

No tool writes. Limits: `NEBURYX_ASSISTANT_MAX_CALLS` (default 7, at most 10 model calls), `NEBURYX_ASSISTANT_MAX_STEPS` (default 4, at most 8 reads), `NEBURYX_ASSISTANT_MAX_INPUT_TOKENS` (45000), `NEBURYX_ASSISTANT_MAX_OUTPUT_TOKENS` (4000), `NEBURYX_ASSISTANT_TIMEOUT_MS` (60000) and `NEBURYX_ASSISTANT_TOTAL_TIMEOUT_MS` (180000). A result that would exceed the input limit is not sent and the read is taken back. A heavy step stops and waits for the person's decision (the confirmation form); the wait does not count against the turn's time. The full list of settings is the table in [`docs/ai-preview.md`](ai-preview.md#the-assistant).

**Streaming.** `Accept: application/x-ndjson` returns events `step` (phases `routing`, `reading-view`, `reading`, `read-done`, `answering`), then one `answer` (the same as the JSON answer) or `error`. The stream is never compressed (`Cache-Control: no-store`, `X-Accel-Buffering: no`); closing the connection cancels the turn. A part that carries data is stored as the durable event `assistant.turn.part` before it is sent.

**Checks on replies.** The same grounded-answer checks as the summary (citation, number and count, verdict, key, name), plus the rules of scope and comparison the summary does not apply, and the table checks (`label`, `cell`, `row`). The assistant's tests that these checks fail when removed are in `tools/summary-suite` and `tools/ask-safety-suite`.

**Thread and retention.** A thread is one per person per investigation. It is cleared when the investigation is deleted, when the person calls clear, and when the investigation is closed or archived unless the rule keeps chats (a trigger in the same transaction, `ee/migrations/0054-assistant-thread-retention.sql`). `NEBURYX_ASSISTANT_THREAD_RETENTION` accepts `close` or `keep`, and unset leaves the choice to the console ([AI preview](ai-preview.md)). Run records are removed after `NEBURYX_ASSISTANT_RUN_RETENTION_DAYS` (default 30); the same applies to summary run records with `NEBURYX_SUMMARY_RUN_RETENTION_DAYS`. Removal runs at start and hourly, whatever the AI settings and with or without a provider key ([Maintenance tasks](#maintenance-tasks)).

### What a model call carries

All text below is the text of the request body. Nothing else is sent: no Cypher, no query text, no result row; in the agent call the tools' names, descriptions and parameter schemas are sent as tools, and the turn's earlier messages are sent again with the last reply's thinking blocks.

| Feature | Instructions (system) | Values (what varies) | Not sent |
|---|---|---|---|
| **Ask** (`ask.classify`) | The source's `classification.md`, verbatim. | The question exactly as typed; and, only if the person has saved patterns, a fixed note plus the catalog text of those patterns. | Any result, property value, element, title or id from the source; the query text of any intent; the folder's other files. No property value of a result reaches the provider (a test in `tools/ask-safety-suite/src/provider-input.test.ts`). |
| **Case summary** (`ai.case-summary`) | The summary prompt, the typology text if any, the fixed reply format (and a note on cut or left-out values). | Entity lines `n1 \| "<type name>" \| title: "<title>" \| id: "<stable id>" \| <mapped property>: <value> ...`; relationship lines `e1 \| "<type>" \| n1 -> n2 \| <semantics> \| observed and valid times \| <count with its quality> \| <properties>`; `Entities:` and `Relationships:` headers; a final "N references could not be read". Titles and values are what the gate returned for the person under the request's `mask`: a masked value carries the mask form, an unreadable one `(not shown)`, an oversize one `(cut at N bytes)` or `(left out: longer than N bytes)`. A repeat call adds one fixed note. | Cypher; any element not in the request; aggregate or derived content beyond the line the gate normalizes; relationship ends that were not read beyond their type and stable id (written as `an end that was not read ("<type>" "<stable id>")` and not citable). |
| **Assistant, router** (`assistant.route`) | The assistant router prompt, then "This source's questions" and the source's `classification.md`, then a fixed reply-format section. | `Message:` as typed; lines about earlier turns (route, intent, `ran for <role> = <key>`, cited keys; elements by key with title and type as masked now, read again through the gate); `In view:` one line per element (or `Keys of the elements in view:` when the client sent no view text), `cN \| "<type>" \| "<stable id>"` and relationship lines, as the client sent them (no read of the source, no titles); selected and anchor marks; saved-pattern note and catalog; relationship lines of earlier turns; a line saying that an AI case summary is attached. | Property values; results. |
| **Assistant, view answer** (`assistant.view`) | The view prompt (or `NEBURYX_ASSISTANT_VIEW_PROMPT_FILE`), typology, fixed format. | `Question:` as typed, `Elements in view:` the same assembled lines as the summary (titles, ids, mapped property values as masked for the person), type descriptions from the operator's mapping, selected elements, the sentences of an attached summary (keyed `s1...`), earlier-turn context, a table note. | Cypher; results other than these lines. |
| **Assistant, agent** (`assistant.agent`) | A fixed rules block, the source's `classification.md`, and the agent's working instructions; the tools' names, descriptions and parameter schemas are offered as tools. | `Question:` as typed, preceded by the earlier-turn context and, when `NEBURYX_ASSISTANT_CONTEXT_TEXT` is on (default on), by stored text of the person's earlier answers in this thread (limited to `NEBURYX_ASSISTANT_CONTEXT_TURNS`, default 3, and a token share; sent with no fresh gate read, after the durable event `assistant.thread.context`). Then each tool result as keyed lines (a read's elements and relationships with titles, ids and mapped property values as masked for the person, a count with its quality, an analysis finding with the elements it names). | Cypher; the rows as the source returned them; any element the steps did not read. |

**Cypher.** No model writes Cypher, and none receives it. In Ask the model returns an intent name and text values; the statement is the template's or the operator's file query, run by the gate with values as parameters. The summary and the view answer are sent element lines, not result sets. The agent is sent keyed result lines of reads that went through the gate; a file query's text never appears in them. `classification.md`, `typologies.md` and the prompt files are the operator's text and are sent as written, except to a person from whom something they name is hidden ([restricted types](#restricted-types)).

### What is stored

Run records hold what a call sent and received so that an operator can investigate a bad answer. They are read by no route, hold real names and values, and are removed after the retention period. They are the most sensitive tables of these features. Only the tables below hold the data of Ask, the summary and the assistant; the agent's records are described under [Agent runs](#agent-runs).

| Feature | Table (migration) | Holds |
|---|---|---|
| Ask | `ask_runs` (`0002`, `0004`, `0005`) | `id`, `actor_id`, `intent`, `outcome` (`complete`, `partial`, `failed`), `row_count`, `elapsed_ms`, `created_at`. No question, no value. A refused question, `nothing-found` and a heavy `partial` stop write no row. The row is written through the run-records queue; a failed or dropped write is counted in the `audit` counters of `/readyz` and logged `audit.event_failed` (or `audit.write_timeout`, `audit.event_dropped`) with `sink: run-records`. It never changes the answer. |
| Case summary | `summary_runs` (`0006`) | `id`, `actor_id`, `investigation_id`, `source_id`, `trace_id`, `started_at`, `finished_at`, `outcome`, `calls`, `settings` (model, timeouts, limits). |
| | `summary_run_calls` (`0006`) | Per call: `instructions_sha256`, **`instructions_text`**, **`values_text`** (the text sent: titles, ids, values), **`reply_text`**, `status`, `failure_kind`, tokens, duration. |
| | `summary_run_removals` (`0011`) | The model's text of each removed sentence, with its reason and position. |
| | AI notes in the investigation's draft | The converted sentences (listed words and placeholder descriptors, citations as references, label, model, prompt, word-list version); no value. |
| Assistant | `assistant_runs` (`0007`, `0014`) | As `summary_runs`, plus `thread_epoch`. |
| | `assistant_run_calls` (`0007`, `0010`, `0012`) | As `summary_run_calls`, plus `error_class`, `error_code`, `error_type` and `tools_offered` (tool names). |
| | `assistant_threads` (`0008`, `0015`) | One row per person per investigation: `id`, `investigation_id`, `user_id`, `created_at`, `last_turn_at`. |
| | `assistant_turns` (`0008`, `0009`, `0013`) | Per turn: `route` (`ask`, `view`, `refuse`), `outcome` (`answered`, `refused`, `waiting`), `cause`, `question_hash`, `intent`, `template_id`, `entities`, `citation_refs`, `steps`, model, prompt version, tokens, `run_id`, and, from `0013`, **`question_text`** (as typed, at most 4000 characters), `mask_on`, **`answer`** (the answer blocks as shown, each item flagged by how it may be returned, with the server's coverage lines) and `sensitivity_version`. Read only by the thread route, by the same person. |
| | `assistant_pending_confirmations` (`0009`) | A waiting heavy step: `user_id`, `investigation_id`, `source_id`, `mask`, `status` (`waiting`, `used`, `dropped`), `created_at`, `expires_at`. No value, plan or question. One waiting row per person; expired rows are deleted when the person adds or decides one. |
| | `assistant_investigation_epochs`, `assistant_thread_person_epochs`, `assistant_thread_clears` (`0008`, `0014`) | Counters and the time a person's thread was cleared, so a turn that began before a clear cannot write after it. |
| Screenings | in memory | A screening result is kept for 1 hour and lost on restart. |

Audit events carry no question, value, sentence or reply for any of the three features (see each section, and [`docs/audit-events.md`](audit-events.md)).

### Tracing export

By default no trace leaves the process. At load and again at each turn, `ee/ai-runtime/src/tracing-guard.ts` removes every `LANGSMITH_*` and `LANGCHAIN_*` variable from the process environment before LangChain loads, so a variable in the container's environment cannot switch tracing on.

`NEBURYX_ASSISTANT_TRACING=on` is the one opt-in. It is read at start (a restart changes it); empty means off; any value other than `on` or `off` stops the start. When on, only `LANGSMITH_TRACING` (exactly `true`), `LANGSMITH_API_KEY`, `LANGSMITH_ENDPOINT` and an optional `LANGSMITH_PROJECT` are passed through; with any of the first three missing, nothing is sent. The start logs `assistant.tracing_variables` as a warning, naming the variables and no values. In Compose these variables go in `source.env`, not `.env`; `pnpm dev` does not pass them.

What it exposes: the trace goes to the service `LANGSMITH_ENDPOINT` names and carries the questions, the case data the agent reads and the model's replies. [`docs/ai-preview.md`](ai-preview.md) says: "That export happens outside the gate, the masking and the audit of this product: a source read still passes through the gate, but the trace that carries its result is not an audited event." That is accurate for what the trace carries: the agent loop's model calls and tool results are sent as the library sees them, after the gate's masking of the values the agent read but outside the product's audit and without a record of what was exported. Only the assistant's agent turn uses LangChain. The router, the view answer, Ask and the summary use the direct text client and are not traced.

### Evaluation tooling

All three commands run the product's own classifier, checks and summarizer, over recorded or scripted replies unless a budget and a key file are given.

| Command | What it does | Files |
|---|---|---|
| `pnpm ask-eval` (`tools/ask-eval/entry/ask-eval-entry.mjs`) | Scores how well Ask classifies the questions of the domain packs' `questions.yaml` on recorded replies of the model: no model call. Targets: every refusal case refused and at least 92% of plans right. `record` makes one call per question within a budget (the key only from `NEBURYX_ASK_API_KEY_FILE`; the log holds no question, value or reply). A baseline made for another model or other questions is refused. Subcommands: `assistant`, `assistant record`, `assistant loop-cost`, `assistant defaults`, `thread run|records|blind|score|calibrate|report|facts`. | `tools/ask-eval/data/replay.json`, `baseline.json`, `data/assistant/scripted/replay.json`, `data/assistant/claude-sonnet-5-5/{replay,baseline}.json`, `data/assistant/claude-haiku-5-5/`, `data/count-questions/`, `data/thread/manifest.example.json` |
| `pnpm summary-eval` (`tools/summary-suite/entry/summary-eval-entry.mjs`) | Scores real summaries against 17 labelled synthetic views, within a call budget, and measures the size of what the model is sent. `--stub` makes no call and needs no key; `--dry-run --measure` sizes the text; a live run needs `--budget <n>`, `--out <folder outside every git working tree>` and `--folder <an Ask folder>`. | `tools/summary-suite/cases/cases.yaml` |
| `pnpm check:ask-preview --record-dir <folder> [--dry-run] [--cut summary\|assistant]` (`tools/release-checks`) | The release gate of the AI features, no model call: accuracy against the committed baselines, the safety suite, the cited summary, the summary and assistant reply suites, the assistant's route accuracy, and the any-source, data-rules and audit criteria (C1 to C6, [`tools/release-checks/README.md`](../tools/release-checks/README.md)). Writes a record outside the repository. | |

`tools/ask-safety-suite` (a part of `pnpm test`; `pnpm test:neo4j` adds the case that needs a real read transaction) proves, one hostile case at a time: an instruction in a question runs nothing; a value reaches the source only as a parameter; a file query that writes is refused at start and by the gate; what the provider receives (the instructions as the one cached block, the question as typed, no property value of a result); that no event, record or log line holds a value; and, through the assistant, hostile messages, tables, lists, removal reasons and per-turn limits. Every check has a canary that proves it can fail, and `src/named-tests.test.ts` fails when a listed guarantee has no test ([README](../tools/ask-safety-suite/README.md)). `tools/summary-suite` tests the same for the summary, including that removing a check makes its test fail ([README](../tools/summary-suite/README.md)).

## Identity, roles and access

Identity answers one question for every request: who is this person, and what role do they hold. Everything else in this section follows from that. The code is in three places:

| Path | What it holds |
|---|---|
| `services/api/src/identity/` | What the application does with every request where a sign-in mode is set: the check of connection, origin and proof (`request-checks.ts`), the address of the client (`transport.ts`), the `server` settings (`server-settings.ts`), the resolution of the person of a request (`request-principal.ts`) |
| `ee/auth/` | The sign-in code (`createIdentityExtension`): sessions, local sign-in, invites, recovery links, lockout, limits, the break-glass account, single sign-on, the host commands. The application loads it wherever `auth.mode` is set in the mapping file, whatever the AI and evidence settings are |
| `apps/web/src/sign-in/`, `session/`, `account/`, `invite/`, `recovery/` | The pages: `/signin`, `/signin/local`, `/invite`, `/recover`, the **Account** dialog |

Everything is Apache-2.0 and in one image. `GET /v1/me` has an `edition` field ([The seams](#the-seams-and-how-ee-plugs-in)); no behaviour described here depends on it.

Setup steps, the Compose and proxy arrangements and the provider walkthrough are in [Set up sign-in](identity.md); the keys are in [the mapping guide](mapping-guide.md#the-auth-section) and [configuration](configuration.md#sign-in).

### The three modes

`auth.mode` is `user_based`, `sso`, or absent. The mode is fixed at the first start: it is stored in `deployment.identity_mode` (`none`, `sso` or `user_based`), and a server whose mapping names another mode does not start (`IdentityModeMismatchError`). Turning sign-in on needs a fresh application database.

| `auth.mode` | Who the person is | Role | Needs |
|---|---|---|---|
| absent (`none`) | One local person, the same for every request: the `users` row with issuer and subject `local` and display name "Local workspace", created at the first start | Administrator, always | Nothing. No session, no cookie, no proof header; `ee/auth` is not loaded. Anyone who can reach the port acts as this person |
| `user_based` | A local account that Neburyx keeps: sign-in name, password, authenticator | Set by the invite (`--role`) | `server.public_url`, `auth.totp_key_env` |
| `sso` | An OpenID Connect identity: `(issuer, subject)` of the ID token | Set from the provider's groups at every sign-in; none if no group matches | `server.public_url`, `auth.sso.*`; `auth.totp_key_env` only for the break-glass account |

`GET /v1/auth/sign-in` answers without a session with the mode, the organization name and whether every source is marked synthetic (`identityMode`, `organization`, `syntheticData`), nothing more. `GET /v1/me` returns the person (`id`, `displayName`, `role` or null, `localAccount` where the person has a password here), `edition`, `identityMode` and the sources the person may use. A person with no role gets an empty source list.

With a mode set, `server.public_url` is required and the application accepts a request for sign-in, or from a person, only when its connection is acceptable: `https` through a reverse proxy listed in `server.trusted_proxies` that sends `X-Forwarded-Proto: https` (the application does not serve TLS itself), or `http` on `localhost`, `127.0.0.1` or `[::1]` with that `Host`. Any other request is refused with `403 ACCESS_DENIED` and queues an `access.denied` event. The client address is the socket's address, or, where the socket is a trusted proxy, the address that `X-Forwarded-For` names after stepping back over every trusted hop from the right; a hop that is not an IP address leaves the address untold (`services/api/src/identity/transport.ts`). A set sign-in mode also adds `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `Cache-Control: no-store` on `/v1` answers and, over `https`, `Strict-Transport-Security: max-age=31536000`.

### Sessions

| Property | Value |
|---|---|
| Token | 32 random bytes, base64url (43 characters), made at sign-in |
| Storage | Table `sessions` (`id` = SHA-256 of the token, `user_id`, `created_at`, `last_seen_at`, `idle_expires_at`, `expires_at`, `revoked_at`). The token itself is only in the browser, so a copy of the table signs nobody in |
| Cookie | `nbx_session`; `__Host-nbx_session` where `public_url` is `https`. `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` over `https`; no `Domain`, no `Max-Age`, so the browser drops it when it closes |
| Idle limit | `auth.session.idle_minutes`: 30 by default, 5 to 720 |
| Absolute limit | `auth.session.absolute_hours`: 12 by default, at most 168, never shorter than the idle limit |
| Renewal | A request that passes every check and shows the application at work (its `Origin` is `public_url`, or `Sec-Fetch-Site` is `same-origin`, or it carries the proof) moves the idle deadline forward, never past the absolute one. The write is made at most once a minute for a session |
| Live | Not revoked, not past either deadline, and the person's `users.status` is `active`. A disabled person is refused on the next request |
| Ended by | Sign out (`POST /v1/auth/logout`), `disable`, an issued or used recovery link, a password change (all other sessions), `break-glass create --replace`, expiry |
| Clean-up | A daily maintenance task (`delete-dead-sessions`) deletes revoked and expired rows |

A change of the mapping applies after a restart. A session that exists keeps the absolute deadline it was made with; a changed idle time applies to it the next time its use renews it.

**Request proof (CSRF).** A cookie is never enough on its own. `ee/auth/src/request-proof/check.ts` decides, for a request that carries a session cookie:

1. `Origin`, where sent, must equal the origin of `server.public_url`, and `Sec-Fetch-Site`, where sent, must be `same-origin` or `none`. A request failing this is refused for every method.
2. For a method other than `GET`, `HEAD` or `OPTIONS`, `Origin` must be present and equal, and the header `X-Neburyx-Proof` must equal `HMAC-SHA256(key = session token, "neburyx.session.v1")` in base64url. The page reads the proof from the `X-Neburyx-Proof` header of the `GET /v1/me` answer. A `GET` that can change data (`changesOnRead`) needs the proof too.
3. A route that opens in a tab (`navigation`) asks for no proof; its handler refuses a navigation another site started.

The cookie is also `SameSite=Strict`. A request with no session cookie has nothing to misuse; it is answered as signed out (`401 UNAUTHENTICATED`, one `access.denied` event naming nobody, except from `GET /v1/me`: see [audit events](audit-events.md)).

Requests that start a sign-in (the password step, an invite or recovery link, the start of a single sign-on) carry a second cookie, `nbx_pre` (`__Host-nbx_pre` over `https`), made by `GET /v1/auth/sign-in` for the application's own page. Its value is an HMAC-signed nonce with a key held in process memory, valid for one hour; the same proof rule applies to it. A script or `curl` call to a sign-in route is therefore refused with 403 by design.

### Local sign-in

Used by `user_based` accounts and by the break-glass account. Two steps, two requests.

1. **Password step**, `POST /v1/auth/local/login` with the sign-in name and password.
   - Limits first, before anything depends on the name: 5 per name, 5 per client address and 300 in all, each in any 60 seconds (`auth.sign_in_limits`: `per_name` 1 to 100, `per_address` 1 to 1000, `total` 10 to 10000). An IPv6 client is counted by its /64 network. A refusal is `429 RATE_LIMITED`.
   - One Argon2id verification always runs, against a dummy hash for an unknown, disabled or locked name, so the answer and its time do not tell them apart. Verifications go through a queue: 4 at once, 16 waiting, a wait of at most 5 seconds, then `429` with reason `busy`.
   - The outcome is stored as a **challenge** in the memory of the API process: a random token, kept under its SHA-256, valid for 5 minutes, used once, tied to the browser's `nbx_pre` value, up to 10,000 held (the oldest is dropped). It holds the account's ID, credential version and a keyed digest of the password hash, never the password or the name. A restart drops every challenge, so run one API process.
   - The step always answers with a challenge, wrong password or not.
2. **Code step**, `POST /v1/auth/local/mfa` with the challenge and a six-digit code.
   - The challenge is taken once, whatever happens next. The code is checked against the account's authenticator (RFC 6238: HMAC-SHA1, 6 digits, 30-second steps, the current step and one either side). Every step is compared, so the time does not tell which matched.
   - **Replay**: `local_credentials.totp_last_step` is updated only when the matched step is greater than the stored one, and only if the credentials are unchanged since the password step. A code works once.
   - Under the person's row lock the account is read again (active, enrolled, credentials unchanged), failures are cleared and the session is inserted together with its `auth.signin` event in one transaction. If the event cannot be stored there is no session (`503 AUDIT_UNAVAILABLE`).
   - Success sets the session cookie and clears `nbx_pre`. Every failure answers the same generic way.

**Storage.** `local_credentials` (one row per local account, apart from `users`): `password_hash`, `totp_secret`, `totp_enrolled_at`, `totp_last_step`, `failed_attempts`, `locked_until`, `password_changed_at`, `credential_version`, `throttle_cleared_at`.

- **Password**: 12 to 128 characters (NFC-normalised), not in the common-password list that ships with the image (compared case-insensitively). Hashed with Argon2id, 19 MiB of memory, 2 passes, 1 lane, a 16-byte salt and a 32-byte hash, stored as one PHC string that carries its own parameters (`ee/auth/src/password/password-hash.ts`).
- **Authenticator**: a 20-byte secret per account, sealed with AES-256-GCM under the key that `auth.totp_key_env` names (32 bytes, base64), with the account's ID as associated data, so a copy moved to another account does not open. There is no key rotation: with another key no stored authenticator opens, and `identity.authenticator_key_mismatch` is logged with the account's ID.
- **Lockout**: `auth.lockout.attempts` failed passwords or codes (10 by default, 3 to 100) lock the account for `auth.lockout.minutes` (15, 1 to 1440). The lock is stored and survives a restart, ends by itself, is logged as `identity.account_locked` and recorded as `auth.lockout`. A locked account answers like any wrong sign-in. A recovery link lifts a lock. The break-glass account is never locked.
- **Password change**: `POST /v1/me/password` (the **Account** dialog) takes the current password, an unused code and the new password. It ends every other session of the person and keeps the one used. A wrong current password or code counts toward the lockout. Single sign-on accounts have no password and no such item.

### Invites and recovery links

Both are rows of `user_invites` with `purpose` `invite`, `password_reset` or `mfa_reset`. The link holds a 32-byte token in its fragment (`/invite#t=<token>`, `/recover#t=<token>`), so it is not sent to the server by the browser's navigation; only its SHA-256 is stored. A link works once, for whoever holds it, and is redeemed through `POST /v1/auth/local/links/redeem`.

| | Invite | Recovery link |
|---|---|---|
| Lifetime | 24 hours | 72 hours |
| Made by | `neburyx admin invite`, or an Administrator on the Users page | `neburyx admin recovery-link --reset password` or `--reset authenticator`, or an Administrator on the Users page for another account |
| For | A new account (sign-in name, display name, role) | An active account that lost one factor |
| Redeemed with | A new password and the code of the authenticator the page set up | Password reset: a code of the existing authenticator and the new password. Authenticator reset: the current password and a code of the new authenticator |
| Open at once | One per sign-in name | One per account; issuing a second ends the first |
| Side effects | The account exists once the link is finished | Issuing signs the person out everywhere, lifts a lockout and ends an earlier link, even if the link is never used. Using it ends every session and signs nobody in |

Invites and recovery links are for `user_based` only; both commands are refused in `sso`. A recovery link does not apply to the break-glass account.

### Break-glass account

With `auth.mode: sso`, one local Administrator account can be kept for when the provider is down. `users.break_glass` is true for at most one row (a unique partial index). It is the only account that signs in with a password in `sso` mode, and any other password sign-in is refused as if no such account existed.

| Aspect | Behaviour |
|---|---|
| Made by | `neburyx admin break-glass create`, in an interactive terminal; it prints the authenticator key once and saves nothing until a current code is right. `--replace` sets a new password and authenticator and ends its sessions; `unlock` needs no terminal and no key |
| Page | `/signin/local` after `server.public_url`. Nothing in the application links to it. It uses the routes `POST /v1/auth/local/login` and `/mfa`; where `auth.mode` is not `sso` the browser is sent on to `/signin` |
| Address allowlist | `auth.break_glass.allowed_cidrs`: IPv4 and IPv6 addresses and ranges. A request from another address, or whose address cannot be told, is refused before any name, limit or password is looked at, and queues `access.denied` with no name. Left out, every address the server can tell is admitted. An empty list or a bad entry stops the start |
| Client address | The socket's address, or with a trusted proxy the address `X-Forwarded-For` gives, as above. Set `server.trusted_proxies` (addresses or CIDR ranges, a range of length 0 is refused) and have the proxy overwrite the header |
| Throttle | Never locked. One password attempt per 10 seconds per client address (an IPv4 address or IPv6 /64), whatever name is given, plus the shared `total` limit of 300 per 60 seconds. One password change per 10 seconds. These counts are in process memory; `unlock` makes the running server forget them |
| Alert | Five failures within 15 minutes write one `identity.break_glass_alert` warning to the log and one `auth.break_glass.alert` audit event (queued, no address or name), and no second one for 15 minutes |
| Key | The server needs `auth.totp_key_env` at every start once the account exists, and refuses to start when the key is unset, does not hold 32 bytes, or does not open the account's authenticator |
| Role | Administrator, display name "Emergency administrator". It counts toward the rule that the last active Administrator cannot be disabled; `disable` and `enable` do not act on it |

### Single sign-on

`auth.mode: sso` uses OpenID Connect with the authorization code flow (`ee/auth/src/sso/`). Settings under `auth.sso`: `issuer`, `client_id`, `client_secret_env` (the name of the variable that holds the secret), `scopes` (up to 20 more; `openid profile email` are always asked), `groups_claim` (default `groups`), `roles`.

- Routes: `POST /v1/auth/oidc/login` starts a sign-in and returns the provider's address; `GET /v1/auth/oidc/callback` receives the return; `GET /v1/auth/oidc/logout` returns from the provider's sign-out. The redirect address to register is the origin of `server.public_url` followed by `/v1/auth/oidc/callback`; the sign-out return address is the origin followed by `/signin`.
- Every start carries a fresh `state`, `nonce` and a PKCE challenge (`S256`). The pending sign-in is kept in process memory for 10 minutes. The client secret goes to the token endpoint as `client_secret_basic`, or `client_secret_post` where that is the only method of the two the provider lists. The server does not call the provider at start; it keeps the provider's discovery answer once it has one.
- The person is the pair `(issuer, subject)` of the validated ID token. The row of `users` is made at the first sign-in and its name and email are refreshed at each one.
- **Roles**: the groups claim of the ID token, and nowhere else, is read at every sign-in. A name in `auth.sso.roles` (`administrator`, `investigator`, `viewer`, each up to 100 names) matches a group exactly, case and spaces included. A person in groups of several roles gets the highest. A person in none has no role: they can sign in and sign out, see a page marked "Signed in · no role", and nothing else. A change at the provider applies at the person's next sign-in, and from then on to all of their sessions (the role is read at every request). A claim that the provider left out or cut, or that is not a list of names within bounds (1,000 entries, names of 1 to 255 characters), gives no role and logs `identity.groups_unreadable`. A role change is recorded as `user.role.changed` in the transaction of the sign-in.
- **Teams**: each group the token names makes a row in `teams` and `team_members`, and a person leaves the teams of groups no longer named. A team gives no access: the console's list of teams reads them, and nothing that resolves a person or authorizes a read does (an architecture check keeps it so).
- Local accounts in `sso` mode: only the break-glass account. `disable` and `enable` apply to a person, by `--id` or by `--email`; `invite` and `recovery-link` are refused.
- Sign-out ends the session here first, then sends the browser to the provider's end-session address where it names one. A session that ends by itself leaves the person signed in at the provider.

### Host commands

Accounts are managed from the host, with the stack up. In the container the commands run as `docker compose run --rm --no-deps api admin <subcommand>`, or `neburyx admin <subcommand>` where the CLI is on the path. They use the settings the application starts with (`NEBURYX_CONFIG`, `DATABASE_URL` and the key variable). Each exits 0 when done, 1 when refused and 2 for wrong arguments. Each write of one is audited in the same transaction, with the system as actor.

| Command | Does |
|---|---|
| `invite --role <administrator\|investigator\|viewer> [--name <name>] [--email <address>] <sign-in name>` | Issues an invite and prints its link. The sign-in name is 3 to 64 of `a` to `z`, digits and `. _ @ -`, stored in lower case; `--name` is 1 to 200 characters |
| `recovery-link --reset <password\|authenticator> <sign-in name>` | Issues a recovery link, signs the person out, lifts a lockout |
| `disable <sign-in name> \| --id <account id> \| --email <address>` | Disables an account, ends its sessions and recovery links, and revokes an open invite of the name and the invites and recovery links the account issued. Refused for the last active Administrator, the break-glass account and the local user of the no-sign-in mode |
| `enable <sign-in name> \| --id <account id> \| --email <address>` | Brings back a disabled account with the same password and authenticator. Refused while another active account or an open invite holds the name |
| `break-glass create [--replace]` | Makes or replaces the break-glass account |
| `break-glass unlock` | Clears the running server's break-glass limits and alert counts |

There is no command that changes a role. In user-based mode an Administrator changes it on the Users page, which ends the person's sessions and keeps the account; with single sign-on, change the person's groups at the provider.

In user-based mode an Administrator invites an account, revokes an open invite, changes a role, disables or enables an account and issues another account's recovery link on the Users page, and taking away the Administrator role or disabling also revokes the open invites and recovery links that person issued; with single sign-on no page or request does. A person changes only their own password and recovers their own account through a link.

### What each role may do

The three roles are `administrator`, `investigator` and `viewer` (`packages/contracts/src/me.ts`), shown as Administrator, Investigator and Viewer. A person with no role (`sso` only) is `null`.

**Which data a person can read** is decided by the policy seam, which the gate (`gate.ts`), the source access check and the exports call:

- With no `auth.mode`, `communityPolicy` (`services/api/src/seams/community-seams.ts`) allows the one local person every configured source and masks nothing.
- With one, the role policy (`ee/policy`) allows a source only with a grant for it ([grants](grants.md)) and masks the `pii` values of it for every role ([masking](#masking)). Roles limit no other data, apart from the types that the `hidden_types` rules of the mapping hide from a role ([restricted types](#restricted-types)).
- For each source, `GET /v1/me` reports `viewSensitive`: whether the person holds the sensitive-properties grant on it. With an identity mode, an Administrator with a grant for the source does, an Investigator does where the grant was given with `--sensitive`, and a Viewer never does; it is `false` where no decision was made. With no mode it is `true`. It reveals nothing by itself: `maskedByPolicy` says whether the person's values are masked, and `canReveal` whether they may turn that off: `true` for an Administrator on a source they are granted and for an Investigator whose grant on it has `--sensitive`.
- For a signed-in person, each source of `GET /v1/me` and each answer the page keeps carry `allowanceTag` (what the source allows them; a grant on another source leaves it as it was), `sourceTag` (which source it is) and `reusable` (false where a type is hidden from them or no decision was made). Both texts are keyed hashes and hold no name, id or role. A source whose decision cannot be made is still listed for a person who holds a grant for it, with no text and nothing offered on it. A source whose recorded type rules are others than this process holds, or cannot be read, is listed on `GET /v1/me` with no `access`, `allowanceTag` or `sourceTag` and with `reusable: false`.
- Grants are given by the host command: there is no admin console and no per-team grant.

Where a role matters, it is a check in code, and these are all of them:

| Check | Administrator | Investigator | Viewer | No role |
|---|---|---|---|---|
| Any route except `GET /v1/me` and `POST /v1/auth/logout` (`request-principal.ts`) | yes | yes | yes | `403 ACCESS_DENIED`, `access.denied` queued |
| Changing an investigation or its views: create, draft, rename, status, delete, restore and every view change (the `save` capability, declared on the routes in `app.ts`) | yes | yes | refused (`ACCESS_DENIED`, `access.denied` queued) | no |
| Changing a saved pattern: save, rename, change, share, unshare, delete and copy (the `save` capability, declared on the routes in `app.ts`) | yes | yes | refused (`ACCESS_DENIED`, reason `pattern-not-allowed`, before anything of the request is done; recorded as `pattern.save`, `pattern.change`, `pattern.delete` or `pattern.copy` denied) | no |
| Export of a view or a table (the `export` capability): create, and download of one already made | yes | yes | refused (`ACCESS_DENIED`, reason `export-not-allowed`; recorded as `export.create` or `export.download` denied; the file made for them is deleted) | no |
| Outside lookup: prepare and send (the `export` capability, declared in `services/api/src/lookup/capability.ts`); declining an approval is open to every role | yes | yes | refused (`ACCESS_DENIED`, reason `lookup-not-allowed`; recorded as `lookup.prepare` or `lookup.send` denied) | no |
| Evidence pack: capture (`ee/evidence/src/capture-route.ts`), read and download (`pack-routes.ts`, cause `role`) | yes | yes | refused | no |
| Evidence pack list (`list-route.ts`) | yes | yes | an empty page | no |
| Every route of Ask, the AI case summary, the assistant and the agent: the route declares the capability `ai` (`services/api/src/identity/route-capabilities.ts`) | yes | yes | refused (`ACCESS_DENIED`, `role-not-allowed`) | no |
| Turning masking off on a source (`mask: false`; `ee/policy/src/role-policy.ts`, `services/api/src/masking/floor.ts`) | yes, on a source they are granted | yes, where the grant has `--sensitive` | no: answered masked, `sensitive.access` denied | no |
| [The Administrator's view](#the-administrators-view): the list of everyone's investigations and the read-only open of another's (`services/api/src/investigations/oversight-list.ts`) | yes | refused (`ACCESS_DENIED`; recorded as `investigation.list.oversight` or `investigation.open.oversight` denied) | refused, the same | no |

Everything else is open to all three roles, a Viewer included, under the same source and investigation grants: reading sources, search, expansion, reading their own investigations and views, and listing and running saved patterns. The role is read from the person's row at every request. A change of groups at the provider takes effect at the person's next sign-in and then applies to their other sessions too.

The sidebar shows the role under the person's name. For a Viewer the web client opens an entity without making an investigation, in a workspace that is held in the browser and never saved, and locks Save, Views, Export and the changes of an investigation, and offers no way to save or change a saved pattern; the checks above are the server's.

### Investigations belong to one person

An investigation has one `owner_id` (`investigations`, `services/api/migrations/0008-investigations.sql`) and every change, status change, delete, restore, export and draft query filters on `owner_id = the person`, as every read does except [the Administrator's view](#the-administrators-view). Elsewhere an investigation of another person answers `NOT_FOUND`, as an unknown one does. Saved views and drafts carry `created_by`. The AI records of a person (assistant threads, agent runs, checked lists) are the person's own.

Evidence packs, exports and AI notes check the owner again at every read.

The only sharing is a saved pattern's `visibility`, `private` or `shared` (`saved_patterns`): a shared pattern is listed beside their own to every person who can read its source, and saving or sharing writes `pattern.*` events. There is no sharing of an investigation, a view, an export or a pack, and no team-based sharing; an Administrator's read-only open shares nothing with anyone else. A person's work stays with their account: a disabled account keeps it, and a replacement account does not see it.

A deep link is an address of the application, `/<sourceId>/entity/<entityType>/<stableId>` with an optional `?caseRef=`. Where a sign-in mode and a `links` block are set, another system may add an expiry and a signature to it ([signed deep links](signed-links.md)), which the server checks before anything is read; `neburyx link` prints a signed one from the host. A link holds no token. After a single sign-on the address of a link is restored by the tab that kept it, from the start page with a `referral` value the server only passes back. Opening one needs a sign-in like any page and then every read is checked as usual, so a link grants nothing. Invite and recovery links are the only links that carry a secret, and they carry it in the fragment.

### The principal resolver

The person of a request comes from one seam. `resolvePrincipals` (`services/api/src/identity/request-principal.ts`) runs as the first hook of every route that declares `permission: 'principal'`; a route declares `public` or `principal`, and a test fails the build when one declares neither. The resolver is chosen in this order: `seams.principals`, the `principalResolver` of the loaded identity extension, then the local resolver of the no-sign-in mode.

```ts
interface PrincipalResolver {
  resolve(request: { method; cookie; origin; clientAddress? }): Promise<Principal | undefined>;
  current?(principalId: string): Promise<Principal | undefined>;
  again?(request: { method; cookie; origin; clientAddress? }): Promise<Principal | undefined>;
}
```

`current` reads a person again by ID, with their role and grants as stored then; it answers nothing for one who is disabled or gone, and rejects when the store cannot be read. Work that outlives its request, such as an agent run, asks it before each thing it does through the application; the local resolver has neither it nor `again`, because that person cannot change.

`again` reads the person of a request already let in, from what the request arrived with. Where people sign in, it is asked before anything is released, before each call to a model, before an outside lookup is sent and before each part of a streamed answer (`identity/release-check.ts`). Where the person changed in the meantime, what had not yet been released is withheld: a person signed out or disabled is answered `UNAUTHENTICATED`; a source the person lost is `NOT_FOUND` (`ACCESS_DENIED` on a route that answers lost access that way); any other change of role or grants is `CONFLICT`, reason `read-access-changed`, unless the route has an answer of its own for it (a capture, an outside lookup, an export download). [Audit events](audit-events.md#a-person-read-again-while-a-request-runs) says what each records.

It returns `{ id, displayName, role, localAccount? }` or nothing. Nothing answers `401 UNAUTHENTICATED` with an `access.denied` event under the anonymous actor (none for `GET /v1/me` asked with no credential, see [audit events](audit-events.md)); a person with no role answers `403 ACCESS_DENIED` on every route that does not set `withoutRole`. The resolver writes nothing: a session is renewed only after the request has passed every check. The resolved person is held for the request (`principalOf(request)`), and the gate, the export service, the investigation service and the audit all take the person from it.

## Audit

Every read of a source (except the reachability ping), every privileged action and every refusal of a request leaves an event in `audit_events`, in the application's own Postgres database. The central rule is that a read is answered only after its event is stored: the audit fails closed. The full list of events, the path each takes and the file that writes it is [Audit events](audit-events.md); this section is how the mechanism works.

### Event model

Table `audit_events` (`services/api/migrations/0023-audit-events.sql`, with `0029-audit-role-optional.sql`; partitioned by month, `0035-audit-partitions.sql`):

| Column | Type | Holds |
|---|---|---|
| `id` | uuid | Event ID (UUIDv7) |
| `at` | timestamptz | Server time of the insert (`clock_timestamp()`); with `id` the primary key |
| `actor_id` | uuid | The person's ID; the system actor `00000000-0000-4000-8000-000000000000`; or the anonymous actor `…0001` for a request that names nobody |
| `actor_role` | text, null | `administrator`, `investigator`, `viewer`, `system`, or null where the actor has no role. Rows written before the column became optional say `system` where a null is now written |
| `action` | text | The event name, such as `entity.load` or `auth.signin` |
| `result` | text | One of `success`, `denied`, `partial`, `refused`, `failed` (a check constraint) |
| `source_id` | text, null | The source, where there is one |
| `investigation_id` | uuid, null | The investigation, where there is one |
| `resource_type`, `resource_ref` | text, null | A kind and an ID, such as `user_invite` and the invite's ID, or `ask-intent` and the intent's name. IDs and names from the mapping only |
| `trace_id` | text | The request's ID, `run-<run ID>` for every event of an agent run, or a fresh ID for a host command |
| `detail` | jsonb, null | One of the known shapes, below |

Indexes: `(actor_id, at DESC)`, `(action, at DESC)`, `(investigation_id, at DESC)`, `(source_id, at DESC)` and `(trace_id)`.

`detail` is checked on every write against a closed set of strict shapes (`auditDetailSchema` in `packages/contracts/src/audit.ts`). A detail outside them is refused with the fixed code `AUDIT_DETAIL_REFUSED`, and the event with it. The shapes hold identifiers, versions, counts, closed lists of reasons and outcomes, and keyed or plain SHA-256 hashes: for a model call the model reference, prompt ID and version, a hash of the fixed instructions and token counts; for an Ask question the intent, outcome or cause and a keyed hash of the parameters; for a step of the assistant the tool, the registered operation, names from the mapping and counts; for an export the format and counts.

**What is never stored.** No entity or property value, no question, no answer or sentence, no prompt, no query text (a file query leaves the intent's name and a hash), no sign-in name, password, code or token, no group name (a role change holds the role before and after; a team change holds counts), no export file name or content. A hash of parameters is an HMAC made with the application's own key, so a short value cannot be confirmed by guessing it. A model call is refused before it is made, with `AUDIT_UNAVAILABLE`, when its action, actor or trace ID does not fit `^[A-Za-z0-9._:/-]{1,200}$`.

The audit holds no raw PII but the client address of break-glass sign-ins. The one shape that may carry an address, `{ clientAddress }`, is accepted for the action `auth.break_glass.signin` alone (`isAuditDetailOf`), and a write of the address under any other action is refused. A sign-in with the break-glass account is audited with the client address it came from, the one raw piece of personal data the audit log holds. It is kept as long as the audit log is. A refused break-glass attempt (a wrong code) records the same address; a request refused by the allowlist records `access.denied` with no address.

### Three paths

Each event takes one of three paths (`services/api/src/audit/wiring.ts`).

| Path | Written | Where it is used | If it cannot be stored |
|---|---|---|---|
| **Durable** | Awaited, on the built-in store, with `synchronous_commit = on` | Every read of a source through the gate (`gate.read` and the template events), `request.replay`, every model call, every delivery of stored or source-derived AI content, the closing events of AI turns and agent runs, `investigation.open` and the reads of the Administrator's view, `checked-list.save`, the first and second record of an outside lookup, the write probe of `test-source` before it writes | The read or delivery is refused with `AUDIT_UNAVAILABLE` (`503`, retryable), and nothing of it is returned. A read that fails keeps its own error, `NOT_FOUND` excepted |
| **Privileged** | Awaited; for an action that changes stored data, inserted through the transaction of the change | Sign-in, role change, invites, recovery links, disable and enable, password change, break-glass events, investigation status, delete, restore and purge, the restore of a named view, a source rebind, exports and their downloads, evidence pack capture and purge | The action does not happen. There is no session without its `auth.signin`, no invite without its `user.invite` |
| **Queued** | Handed to a bounded in-process queue and written after the request has gone on, with retries | Refusals, outcomes that carry no data and changes that read nothing of a source: `access.denied`, refused sign-ins, `auth.lockout`, `auth.signout`, saved-pattern changes, saving, renaming and deleting a named view, closing records of AI clicks, `lookup.approval` for an approval never used, `link.verify` | The request is not delayed or failed. The loss is counted in `GET /readyz` and logged by its ID fields |

A durable event for a data read is stored while the read runs, and the answer is released only when the commit that holds its row has been acknowledged. Events of concurrent reads arriving within `NEBURYX_AUDIT_BATCH_WAIT_MS` share one statement and one commit. A read first reads the source's indexes as the system principal; that read is audited under `source.schema_indexes`, and the data read's answer waits for both events. A stored answer handed out again to a repeated request (an idempotency replay) records `request.replay` first, on the same terms.

An event that is queued may be lost: when the process stops with events waiting, when its queue is full, or when its writes keep failing. A write that is retried can repeat an event, so queued delivery is best effort. A graceful stop gives the queues a few seconds to empty (1.5 seconds after the grace period of the stop). A durable event is lost only if the store committed it and the connection failed before the acknowledgement; the read is then refused and a retry records a second event, never none.

The store refuses at start a database whose `synchronous_commit` is `off`, and the process does not start when the store cannot take a write (the table is missing or the login has no insert right). `neburyx init` is the one named exception: it reads a source's schema before any store is set up, so it keeps no event. `neburyx test-source` opens the store and exits 1 when it takes no write.

The mapping of every event to its path is held by `docs/audit-events.md` and enforced by the architecture check `audit-routing` (`tools/workspace-checks/src/architecture/audit-routing.ts`, run by `pnpm test`): an event written anywhere without a row fails it, a row for an event no longer written fails it, and the gate and the wiring must keep every read on the durable member ([architecture checks](architecture-checks.md)). The inventory lists these groups:

| Group | Events |
|---|---|
| Source reads (durable) | `gate.read`, `entity.*` (load, search and its facets, context, evidence, related, degree preview, linked and shared-attribute runs and counts, derived rule run), `edge.*`, `graph.*` (expand, read refs, shortest paths run and count), `pattern.run`, `pattern.count`, `pattern.list`, `source.*` (capabilities, connectivity, privileges, schema reads, degree probe, stable-id duplicates, link, test), `request.replay` |
| Sign-in and accounts | `auth.signin`, `auth.signout`, `auth.lockout`, `auth.break_glass.signin`, `auth.break_glass.alert`, `user.invite`, `user.invite.redeem`, `user.invite.revoke`, `user.recovery_link.revoke`, `user.password_reset` and `.redeem`, `user.authenticator_reset` and `.redeem`, `user.password.change`, `user.disable`, `user.enable`, `user.role.changed`, `user.break_glass.create`, `.replace`, `.unlock`, `team.membership.changed`, `access.denied` |
| Investigations and exports | `investigation.open`, `investigation.archive`, `.close`, `.reopen`, `.delete`, `.restore`, `.purge`, `export.create`, `export.download`, `evidence.pack.create`, `.read`, `.download`, `.purge`, `pattern.save`, `.change`, `.copy`, `.delete`, `.share`, `.unshare`, `.validate`, `.purge`, `lookup.send`, `.outcome`, `.unconfirmed`, `.approval`, `investigation.list.oversight`, `investigation.open.oversight`, `investigation.view.*` |
| AI | `ask.*` (classify, question, continue, file query), `assistant.*` (route, view, overview, agent, ask, continue, turn steps, parts and closing, thread, confirmation), `ai.*` (case summary, notes, route refused), `agent.run.*`, `checked-list.save` |
| Stored results | `checked-list.read`, `screening.read`, `agent.run.result.read` |
| Access and administration | `admin.grants.update`, `source.type_rules.record`, `source.rebind`, `source.write_probe`, `sensitive.access`, `request.withheld`, `link.verify` |
| Audit retention | `audit.partition.drop`, `audit.pattern_events.purge` |

`GET /v1/sources`, and a pattern preview or validation that is answered, write no event of their own (a preview or validation that asks for unmasked values still records `sensitive.access`).

### Settings

| Variable | Default | Range | Does |
|---|---|---|---|
| `NEBURYX_AUDIT_SINKS` | `postgres` | `postgres`, `stdout`, or both comma-separated | Where ordinary events go. `postgres` is the built-in store; `stdout` writes one line of JSON per event (the event's fields and the time written) for a log shipper. `stdout` alone is refused at start. Reads and privileged actions always go to the built-in store; their stdout line is written after the store has acknowledged the event, and for an event in a transaction, after the commit. The stored run records never go to stdout |
| `NEBURYX_AUDIT_QUEUE_SIZE` | 1000 | 1 to 100000 | Events one queue holds before it drops new ones |
| `NEBURYX_AUDIT_RETRY_LIMIT` | 3 | 0 to 10 | Retries of a failed write |
| `NEBURYX_AUDIT_RETRY_WAIT_MS` | 500 | 10 to 60000 | Wait before the first retry, doubled for each further one |
| `NEBURYX_AUDIT_BATCH_WAIT_MS` | 2 | 0 to 100 | How long the store holds a read's event for others to group with |
| `NEBURYX_AUDIT_BATCH_ROWS` | 64 | 1 to 500 | Most events in one group |
| `NEBURYX_AUDIT_WRITE_TIMEOUT_MS` | 5000 | 100 to 60000 | The longest one write may take, a wait for a connection included; for a read, the longest its answer can wait |
| `NEBURYX_AUDIT_RETENTION_DAYS` | 365 | 90 to 2147483647 | How long the audit trail and the pattern history are kept; set, it replaces the value saved in the console ([retention](audit-storage.md#retention)) |
| `NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES` | unset | up to 15 absolute paths | Public keys that signed audit seals before the current key, so their months can be removed |
| `NEBURYX_AUDIT_SIGNED_FROM` | unset | `YYYY-MM-DD`, not after today | The first day on which every seal was signed; older seals need no signature |

A setting outside its range stops the API at start and names the setting, not the value. The four queue settings are defaults not derived from a measured burst.

`GET /readyz` carries an `audit` block of counters of this process: `written`, `failed` (after retries), `dropped` and `queued`. They never change the status of the probe, which stays 200 when only the audit store is down. Two log warnings say why a write failed, and hold no value: `audit.write_refused` (action, result, trace, actor, source and investigation when set, and a fixed code `AUDIT_DETAIL_REFUSED` or `AUDIT_WRITE_FAILED`) and `ai.audit_refused`.

The cost of storing before answering, measured in one run of 32 concurrent reads over a scripted source on a networked Postgres ([the record](benchmarks/audit-durable-read.md)): with a source answering in 0 ms, the median of a read was 1.28 ms with the event queued, 207.01 ms with one commit per event and 18.46 ms with grouped commits (1,720 requests per second grouped, against 19,831 queued). With a source answering in 5 ms the medians were 22.62, 206.88 and 24.21 ms. One server, one run; the commit round trip dominates.

### Append-only

The application's database login can read `audit_events` and add an event only through the function `audit_append`, which sets the time. It cannot insert into the table directly, and it cannot update, delete or truncate it. The migration (`0023-audit-events.sql`, and the first migration of the extension that adopts the same table) revokes `UPDATE`, `DELETE` and `TRUNCATE` on `audit_events` from every role that holds them except the table's owner. The owner is the migration login, which the API never holds. The integration test `services/api/src/audit/audit-store.integration.test.ts` runs `UPDATE`, `DELETE` and `TRUNCATE` as the application login and expects `permission denied` for each, on a fresh database and after an upgrade. No code of the product changes or deletes a single event. Where a sign-in mode is set, a daily task removes whole months that are past the retention and whose seals verify, through one database function that records the removal ([retention](audit-storage.md#retention)).

This protects the log from the application and from anyone holding only its login. It does not protect it from the table owner, a database superuser or whoever holds the migration credential. With a sign-in mode set, five-minute windows of events are sealed into a chain, and `neburyx verify-audit` compares the events with the seals and, when given them, checks the signatures and the sealing job's log lines ([audit storage](audit-storage.md#checking-the-trail), which also says what a pass does not prove). Where one login is used for both migrations and the application, the table owner is the application and the revoke has no effect; keep the two logins apart, as the Compose file does.

### The package `ee/audit`

`ee/audit` (`@neburyx/ee-audit`) holds what protects the trail where a sign-in mode is set: the job that seals the events in five-minute windows, the daily task that removes verified months past the retention, and the command `neburyx verify-audit`. It also holds a small Postgres sink, `createAuditSink`, which only tests use: the writer the server runs is `services/api/src/audit/store-sink.ts`, which adds the durable path, the grouping and the start probe. The package holds no sink for any other store.

## Saved views, exports and evidence packs

Three things keep a person's work or hand it on, and they differ in what they promise.

- **Saved work** (the investigation, its draft and its named views) lets a person resume. It holds references and layout, never property values, and it reloads current data when it is opened.
- **A plain export** is a file of what the person is showing, built by the server from a fresh read through the gate. It is a partial view with a header that says so.
- **An evidence pack** is a signed zip of a capture, with the history of the reads that made it. It is a record of a capture, not a snapshot and not a legal archive.

All three act on the caller's own investigation. What a role is not shown of a source is set by `hidden_types` ([restricted types](#restricted-types)); the few role checks below are stated where they exist.

### Investigations

An investigation belongs to one source and one owner. Only its owner can change, export or capture it. Another person's investigation answers `NOT_FOUND`, except on the two routes of [the Administrator's view](#the-administrators-view).

| Field | Value |
|---|---|
| Source | One source, bound at creation together with the source's identity hash (`investigations.source_identity_hash`). A source that was removed from the mapping, or re-pointed at another database, makes the investigation read-only: `CONFLICT`, reason `source-changed`, `details.sourceState` `removed` or `repointed`. Opening, a status change and a delete still work, and nothing is read from the source; a signed-in person who opens it is answered none of its stored items. See [source-rebind.md](source-rebind.md). |
| Title, case reference | Title 1 to 200 characters (not only whitespace); case reference 1 to 100 characters, optional. Counted as code points; no NUL, no unpaired surrogate. |
| Status | `open`, `closed` or `archived`. |
| Version | An integer `version` from 1. Every response for it carries `ETag: "<version>"`. |
| Times | `created_at`, `last_edited_at`, `closed_at`, `archived_at`, `deleted_at`, `purge_after`. |

**Status changes** (`POST /v1/investigations/{id}/status`, body `{ status, expectedVersion }`): open to closed, open to archived, closed to open, closed to archived, archived to open. Archived to closed is `CONFLICT`, reason `status-change-not-allowed`. A request for the status the investigation already has answers 200 and writes nothing. A closed or archived investigation refuses a draft write, a rename, a view save, a view rename, a view restore and a view delete with `CONFLICT`, reason `investigation-read-only`; listing views, exporting and reading still work. Audit actions: `investigation.close`, `investigation.archive`, `investigation.reopen` (privileged, committed with the change).

**Soft delete and purge.**

- `DELETE /v1/investigations/{id}` (no body; `If-Match` carries the version) marks the investigation deleted: `deleted_at = now()`, `purge_after = now() +` the days in force (`retention.deleted_investigations_days` of the mapping file, else the saved console value, else 30), `deleted_by`, `version + 1`. Status, draft, named views and `last_edited_at` are untouched. From then on every route that takes its id answers `NOT_FOUND`, except `POST /v1/investigations/{id}/restore` (body `{ expectedVersion }`). It leaves the ordinary list and counts; `GET /v1/investigations?deleted=true` lists the caller's restorable deletions.
- `retention.deleted_investigations_days` comes from the mapping file, else the value saved in the console, else 30 (range 1 to 365, [configuration.md](configuration.md#retention)). At or after `purge_after` a restore is `NOT_FOUND`, whether or not the clean-up has run.
- The task `purge-deleted-investigations` runs daily at 03:17. For each investigation past its purge date it deletes the row, its draft and its named views (`ON DELETE CASCADE`) and its export rows, in one transaction with the audit event `investigation.purge` (actor `system`). The same transaction writes the storage keys of its export files to the table `file_cleanup`; the task `remove-purged-files` (every 10 minutes) removes the files and each key only once its file is gone. Audit actions `investigation.delete`, `investigation.restore` and `investigation.purge` are privileged.
- Evidence packs are not removed with their investigation. `evidence_packs` has no foreign key to `investigations`: a pack is kept on purpose and has its own retention ([Evidence packs](#evidence-packs)).
- The other maintenance tasks of the application (the full list is the Maintenance tasks table under [Configuration and operations](#configuration-and-operations)): `purge-deleted-patterns` (03:29), `expire-exports` (03:41), `delete-dead-sessions` (03:23), the hourly removal of old run records of the case summary, the assistant and the agent, and, when evidence packs are on and a period is set, `purge-expired-evidence-packs` (03:53) (`services/api/src/jobs/maintenance.ts`, `ee/evidence/src/extension.ts`).

**Versioning.** Investigations use `expectedVersion` in the body (a mismatch is `CONFLICT`). Drafts and named views use `If-Match: "<version>"` (a mismatch is `CONFLICTED_VIEW_VERSION`, 409). A delete has no body, so its guard is `If-Match`. A missing guard is `INVALID_REQUEST`. See [api-conventions.md](api-conventions.md).

### Drafts and named views

A draft is the working state of an investigation for one person. A named view is a copy of a draft that does not change.

**What a draft document holds.** One row of `saved_views` of kind `draft` for each person and investigation (a unique index enforces it). It holds:

| Part | Content |
|---|---|
| `layout` (document, `schemaVersion` 1) | The layout name, an optional viewport (zoom, x, y, canvas size), the nodes by reference with position, `pinned`, `hidden` and group, the relationships by reference with `hidden`, and the groups (id, label, how grouped, collapsed, member references). |
| `queryContext` (document, `schemaVersion` 1) | The loaded nodes and relationships by reference, the expansions made (origin, relationship types, neighbor types, window, sort, pages), and the filters (entity types, relationship types, time, property filters). |
| `notes` | Text of at most 10,000 characters, or `null`. |
| AI notes | Sentences copied from an AI case summary, appended only through `POST /v1/investigations/{id}/draft/ai-notes` ([ai-preview.md](ai-preview.md)); not part of a draft write. |
| Bookkeeping | `mapping_hash` (the source's configuration hash when the draft was written), `content_hash`, `node_count`, `edge_count`, `counts_policy_version`, `based_on_view_id`, `version`. |

A draft holds references and layout, never property values. An entity of a keyed type is stored by the token the API returned, never by its raw value; a stored property filter is refused when it names a personal-data property (`services/api/src/investigations/stored-references.ts`). What the person sees on reopening is read again through the gate.

**Writing.** `PUT /v1/investigations/{id}/draft`, body `{ layout, queryContext, notes }` (these three required; `notes` may be `null`), `If-Match` carrying `draft.version` (the draft's version from `POST` or `GET` of the investigation, not the investigation's `ETag`). A write whose content equals the stored draft, made under the same mapping, answers 200 with the same version and changes nothing. A signed-in person also sends `basis`, from the answer the draft was made from: without it the request is `INVALID_REQUEST`, and where the draft would now be read as something else it is `CONFLICT`, reason `read-access-changed`, or `CONFLICTED_VIEW_VERSION`, reason `read-showed-nothing`, where the draft was made from a read that showed nothing of the source and something shows now. A different write raises the version by one and answers `{ version, save, notes }`, with the next `basis` for a signed-in person, and the new `ETag`. A write under another mapping stores the draft under the current one.

**Size limit.** Each of the two documents is at most 1 MiB (1,048,576 bytes of its JSON text after the references are normalized); a larger one is `INVALID_REQUEST`. For a person something is hidden from, the limit is on what they send, as sent and after normalization; only what a read would show them of it is stored, and a save of exactly what they were shown, under the same mapping, stores nothing new and keeps the version. What they were not shown goes back where it was stored, by the order of the named view the draft is based on for what the view holds. Every save state answered to them (on opening, in the lists, after a save, with AI notes and after a view is deleted) compares the draft and its named view with what is withheld by type taken out of both, and a save or a restore moves the investigation's last edit only where that comparison finds a change, so neither `saved` nor the last edit turns on anything hidden by its type. A source removed from the configuration leaves nothing to take out by, and the stored state is answered. A node they take out and put back, or move into a group of their own and out again, returns to the group they are not shown that the view has it in. What is kept of the stored draft beside what they send has room of its own, 1 MiB of its items for each document: past that, what does not fit is dropped, and their answer is the same either way. This is a known limit: kept items are lost only where more than 1 MiB of one document is hidden from its owner, which takes their access narrowing more than once. A record the source cannot read counts, on opening an investigation or a named view and on saving, as one that did not come back: the read that holds it is halved until the record is asked alone, so the rest of the work is shown, and what is stored of it is kept. A person nothing is hidden from, whose stored document is already past 1 MiB (kept items beside what was sent), may send up to 2 MiB of that document, so that they can save back all they are shown. This is the one route whose body limit is above the default: 4 MiB and 4 KiB, so that two such documents and their envelope fit. A body whose declared length is over the limit is refused before it is read.

**Opening.** `GET /v1/investigations/{id}` answers the investigation, the caller's draft and `save` (`saved` with the time of the named view the draft equals, or `unsaved`). It also answers `unmapped` (saved nodes and relationships the current mapping no longer covers; they stay in the draft) and, when the mapping changed since the draft was written, `mappingChange.droppedFilters` (each filter the mapping no longer supports, with a reason: `property-removed`, `now-personal`, `not-filterable` or `kind-changed`). For a person nothing is hidden from, it reads nothing from the source. Where a type is hidden from the person, the stored items are first read again through the gate (`graph.read_refs`), and only what they may see is answered. Where the source was removed or re-pointed, a signed-in person is answered none of the stored items. The client then reads the referenced items again with `POST /v1/graph/read-refs` (at most 100 of each kind per call); `missing` lists what no longer resolves, once and without a reason.

**Named views.**

| Call | Effect |
|---|---|
| `POST /v1/investigations/{id}/views` | Saves the caller's draft as a named view. Body `{ name, notes, title?, expectedInvestigationVersion? }`; the name is 1 to 120 characters; `If-Match` carries the draft's version; `201`. The title and the investigation version come together or not at all. |
| `GET /v1/investigations/{id}/views`, `GET /v1/views` | Lists named views, newest first, `limit` default 25 and at most 100, a signed cursor, an exact `count`. `GET /v1/views` spans the caller's investigations of every status on every source the caller may read. Deleted views are left out. |
| `PUT /v1/investigations/{id}/views/{viewId}` | Renames. Only the name changes (`If-Match` carries the view's version). |
| `POST /v1/investigations/{id}/views/{viewId}/restore` | Copies the view over the caller's draft (`If-Match` carries the draft's version), checks the mapping hash as opening does and answers `{ draft, save, mappingChange? }`. |
| `POST /v1/investigations/{id}/views/{viewId}/delete` | Marks the view deleted (`deleted_at`, `deleted_by`, optional `deletion_note` of at most 10,000 characters). It is a `POST` because it carries a body. A deleted view is returned by no read and cannot be restored; it is removed with its investigation. |

A named view is a copy: layout, query context, notes, AI notes, the mapping hash and the counts. It does not change after it is saved. [audit-events.md](audit-events.md) lists an event for saving, renaming and deleting a named view (queued) and for restoring one (in the restore's transaction, so a restore that cannot be recorded changes nothing and answers `AUDIT_UNAVAILABLE`), each with IDs only, and none for an autosave of the draft; for this area it also lists the investigation status, delete, restore and purge events.

Saved work is not shared: no route grants anyone access to another person's investigation, and none lists or serves their drafts or named views as theirs to use.

### The Administrator's view

With an identity mode, an Administrator can read other people's investigations on the sources the Administrator holds a grant for. Nothing stored changes, and each read is recorded before it is answered, so a read that cannot be recorded is refused ([audit events](audit-events.md)).

- `GET /v1/investigations?oversight=true` lists the investigations of every person on those sources, with each owner's name. Deleted investigations are not listed.
- `GET /v1/investigations/{id}/oversight` opens one, read-only: the investigation, its owner's name, the layout and the loaded references and filters of the owner's draft. The owner's notes are not sent, and a filter on personal data is left out. What the Administrator may not see of the source is withheld as it is in their own work.

Anyone else who asks for either is answered `ACCESS_DENIED`. The second route answers `NOT_FOUND` for an investigation on a source the Administrator holds no grant for, a deleted one, one that does not exist and the Administrator's own.

### Plain exports

`POST /v1/investigations/{id}/exports` builds one file from references the browser sends. The server reads every reference again through the gate for the caller and never uses the browser's copy. The request needs an `Idempotency-Key` header (16 to 64 characters from `A-Za-z0-9_-`); the first answer is kept 24 hours for each person and key, so a retry returns it and never builds a second file. A body of at most 1 MiB.

| Kind and format | Body | Result |
|---|---|---|
| `view`, `json` | `{ kind, format, entities, edges, aggregates, derived, mask?, summaryToken? }` | One file `neburyx-export-<UTC time>.json`, `application/json`: the header, then the entities and the relationships in a fixed order, so one read gives the same bytes. |
| `view`, `csv` | as above | One zip `neburyx-export-<UTC time>.zip`, `application/zip`, holding `entities.csv` and `relationships.csv` (and `summary.csv` when a summary is included). |
| `view`, `png` | as above, no `summaryToken` | No file and no `exports` row. The server reads, checks and audits; the browser draws the picture. The answer is `201 { format: "png", filename, header }` (the file name `neburyx-export-<UTC time>.png` and the header lines the picture carries). There is no download and no later policy re-check. |
| `table-csv`, `csv` | `{ kind, format, tab, columns, rows, supporting?, ends?, mask? }` | One file `neburyx-table-<UTC time>.csv`, `text/csv; charset=utf-8`: the table as listed (columns and row order of the request), with the header lines and one more line `table: <tab> · <n> rows`. |

**Caps.** A view holding more than 300 entities, 300 stored relationships or 100 aggregated and derived relationships together is refused as a whole, never cut: `INVALID_REQUEST`, `details.reason` `export-too-large`, `details.maxEntities`, `maxRelationships`, `maxAggregates` and `exceeded` (`entities`, `relationships` or `aggregates`). Aggregates and derived relationships share the lowest cap because each is read on its own. The constants are in `services/api/src/exports/limits.ts`, with the measurements behind them. The server reads in calls of up to 100 references under one rate unit and the 10-second request deadline. A table export applies the same caps (the ends count against entities, supporting stored relationships against relationships, supporting aggregated or derived ones against aggregates). An item that no longer resolves, is left out of a JSON or CSV file with no count, and the file says "Some items may be hidden by your access."; in a picture or a table it refuses the request as `INVALID_REQUEST`, reason `export-view-changed`.

**Header.** Every file begins with the source, the time (`exported time: 30 Oct 2026, 10:18:24 UTC`), the scope `current view (partial)`, the number of entities shown (`unknown`, for a person a type is hidden from, in a table of relationships whose shown columns do not name every entity at the ends of its rows) and the not-yet-retrieved count with its quality label (no number when `unknown`), and the masking state (`off`, or how many fields are masked). A CSV cell that could run as a formula starts with an apostrophe. `mask: true` masks the fields marked `pii` while the file is built, so the stored file is the masked one. No other masking applies.

**Storage and retention.** Files are written to `NEBURYX_EXPORT_DIR` (`/data/exports` in the image), mode 0600, named by the export's UUID, and are never served by a path from a request. The row in `exports` has the status `pending`, `ready`, `failed` or `expired`, the policy version, the identity hash of the source, the SHA-256 of the file and `expires_at`. A file is kept `retention.exports_days` (the mapping file, else the value saved in the console, else 7; range 1 to 365). The daily task `expire-exports` (03:41) marks past-expiry exports `expired` and removes their files; fails rows still `pending` after 15 minutes; removes leftover temporary files; removes files that no export keeps once they are a day old (so the directory must belong to one installation and its database alone); and removes idempotency keys older than 24 hours.

**Download.** `GET /v1/exports/{id}` answers the record (never its key or hash). A record that is not ready (pending, failed or expired) has no name and no size. A ready one is answered only to a person the download would serve without `mask=false`: otherwise it answers the download's refusal and records it, with no name, no size and nothing deleted or expired. That includes the download's check of what the file names for a person a type is hidden from, which also has to pass before a repeat of the request that made the file is answered again (`CONFLICT` otherwise). `GET /v1/exports/{id}/download` answers the file as an attachment with `Cache-Control: no-store`, only to the person who asked. Each download checks again, in order: the export and its investigation exist and the investigation is not deleted (else `NOT_FOUND`); the export has not expired (else it is expired and `NOT_FOUND`); the source is still configured with the identity it had (else `ACCESS_DENIED`, reason `export-source-changed`, also for an export made before the identity was recorded); the requester still owns the investigation and may still use the source (else `ACCESS_DENIED`, reason `access-changed`), may still export (else reason `export-not-allowed`), and is allowed on the source what they were when the file was made, a grant on another source changing nothing (else reason `access-changed`), where a decision on the source or the person that the policy cannot make is `INTERNAL_ERROR`, keeps the file and records `export.download` `refused`; for a person a type is hidden from, everything the row's `held_references` name still comes back through the gate (else reason `access-changed`; a row with no references, references that cannot be read or name another source, or more than one check reads are refused with the same reason, and a source that gives no answer is the read's own retryable error: in all of these the file is kept until it expires and `export.download` is recorded `refused`). A download refused because the access changed while it was being answered keeps the file too. Every other refused download deletes the file, marks the export `expired` and records `export.download` with the result `denied`. A process whose file does not hold a source that has recorded type rules refuses before all of this and changes nothing, as another process may still serve it (`SOURCE_UNAVAILABLE`, reason `unreachable`; `INTERNAL_ERROR` where the record cannot be read). The file's SHA-256 is compared with the stored one last; a mismatch is `INTERNAL_ERROR`, and the file is removed and the export failed. A served download is recorded as `export.download` (format only).

**Audit.** `export.create` (format, counts, masked-field count) is written in the same transaction that completes the export, so the file and its event stand or fall together; when the event cannot be written, nothing is kept and the answer is `AUDIT_UNAVAILABLE`. A refusal is queued as an event with the result `refused`.

**Roles.** Every export, of a view or a table, is refused to a Viewer (`ACCESS_DENIED`, reason `export-not-allowed`) before anything is read. A closed or archived investigation can be exported.

**A summary in an export.** A JSON or CSV view export may carry `summaryToken`, the sealed token of the person's AI case summary ([ai-preview.md](ai-preview.md)). The token is opened for the person, the investigation and the policy version in force, and the summary is rendered from the export's own read, not from the browser. Where the AI code is loaded and the summary is available, JSON gets a `summary` section and CSV gets a `summary.csv`: the label `AI-drafted`, the model, the time drafted, the coverage of the retrieval and of the summary (left out, with any sentence that states a number, for a person to whom a type is hidden), and at most 12 sentences, each citing at least one element of the same file; sentences that no longer hold are dropped and counted in the audit detail (`summary`: `runId`, `kept`, `dropped`). A picture and a table take no token. Every way the summary cannot be given (the summary is not available, or the token does not open for this person, investigation and policy version) is one answer, `ACCESS_DENIED` with reason `summary-refused`, recorded as a refused `export.create`, and it says nothing of which check failed. Without a token no export carries any summary. An evidence pack holds no summary.

### What each one is

| | Saved view (named view) | Plain export | Evidence pack |
|---|---|---|---|
| Purpose | Resume work | Hand on the current view as a file or a picture | A signed record of a capture, with the reads that made it |
| Made by | `POST /v1/investigations/{id}/views` from the caller's draft | `POST /v1/investigations/{id}/exports` | `POST /v1/investigations/{id}/evidence-packs`, with the browser's picture of the view when it drew one |
| Contents | Layout, query context and notes, by reference; no property values | JSON, a CSV zip, a table CSV, or only the header of a picture; every file has the "partial view" header | The elements after redaction, the evidence references, the query history, a manifest, checksums and an Ed25519 signature; optionally `view.png` |
| Read from the source | At open, by reference | At export | At capture |
| Mutability | The draft is autosaved; a named view never changes (rename and delete only) | A written file is not changed | Written once; a new capture is a new pack |
| Freshness | Reloads current data and says what is missing or no longer mapped | As captured, in the header's time | As captured, with the capture window; not a snapshot |
| Integrity | Version and `ETag`; a content hash | SHA-256 of the file, checked on every download | Checksum list, signature, pack hash kept outside the pack, hash of the whole stored file |
| Policy re-check | On open and restore | On every download | On every read and download |
| Where kept | `saved_views` (Postgres) | A file in `NEBURYX_EXPORT_DIR`, a row in `exports` (none for a picture) | A file in `NEBURYX_EVIDENCE_STORE_DIR`, a row in `evidence_packs` |
| Kept for | While its investigation exists; a deleted investigation is purged after `retention.deleted_investigations_days` | `retention.exports_days` | Always, unless `retention.evidence_packs_days` is set |
| Needs | Nothing beyond sign-in | Nothing beyond sign-in | The two evidence settings ([Evidence packs](#evidence-packs)) |
| Audit | `investigation.open` on opening; `investigation.view.save`, `.rename`, `.delete` (queued) and `.restore` (in the restore's transaction). None for an autosave of the draft | `export.create`, `export.download` | `evidence.pack.create`, `.read`, `.download`, `.purge` |

## Evidence packs

An evidence pack is a signed zip of the evidence behind a view: a manifest, the nodes and relationships after redaction, the evidence references of each relationship, the history of the reads that made them, and a checksum list with a signature. A pack proves that its files are as the application signed them. It does not prove that the data is true, and it is not a legal archive; the manifest says so. This section states what the code does. The operator's page is [evidence-packs.md](evidence-packs.md); the end-to-end tests are in `tools/evidence-suite`.

### What turns packs on

Packs are on when both settings are given and good. They belong to the environment, not to the mapping file, and they do not depend on the older AI-preview switch: packs work whatever `GET /v1/me` reports as `edition`. The code is in the one image (`ee/evidence`); giving either setting loads it.

| Setting | Meaning |
|---|---|
| `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` | Absolute path of a file with an Ed25519 private key, PKCS#8 PEM. |
| `NEBURYX_EVIDENCE_STORE_DIR` | Absolute path of an existing folder the application can write. |
| `retention.evidence_packs_days` (mapping file, `retention` block) | Optional, 1 to 36,500, no default. Unset, packs are kept for ever. |

- Neither setting: the application starts and packs are unavailable. `GET /v1/evidence-packs/status` answers `{ available: false, reason: "not-configured" }`. Only the folder: `key-not-configured`. Only the key: `store-not-configured`. In a build with no evidence code the reason is `not-in-this-edition`. Packs available: `{ available: true, keyId }`, where `keyId` is the signing key's public fingerprint.
- A setting that is set and refused stops the start: exit status 1 and one `invalid configuration: …` sentence for each problem on standard error. A sentence names the variable and never any text of the key or the path. Refused: a relative path; a missing file or folder; a key file that is not a regular file, is empty, is readable by group or others (a file mounted as a secret needs mode 0400 or 0600), cannot be read, is not a PEM private key, or is not an Ed25519 key; a folder that is not writable and searchable by the process. A bad key stops the start whatever the other setting says.
- Either setting in a build with no evidence code stops the start with `invalid configuration: evidence packs are configured but this build has no evidence code`.
- Either setting also makes `neburyx migrate` apply the extension migrations in `ee/migrations` (the evidence tables are 0022 to 0025).
- The key is read once, at start. Its text appears in no log, message or record. The application creates no folder and writes nothing at start.

To make a key and its public half with `openssl`:

```text
openssl genpkey -algorithm ed25519 -out evidence-key.pem && chmod 600 evidence-key.pem
openssl pkey -in evidence-key.pem -pubout -out evidence-key.pub.pem
```

The application never serves the public key. Give a reviewer the public file; `signingKeyId` in a manifest (and `keyId` in the status answer) says which key a pack was signed with. After a key change, new packs are signed with the new key; an older pack is still served when it is otherwise whole, and `verify-pack` with the old public key proves its signature.

Where a sign-in mode is set, the same key also signs the [audit seals](audit-storage.md#checking-the-trail), whether or not packs are on. With no key the seals are written unsigned. After a key change, list the old public key in `NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES`.

### Routes

| Route | Purpose | Who |
|---|---|---|
| `GET /v1/evidence-packs/status` | Whether packs are available and why not. | Any signed-in person. |
| `POST /v1/investigations/{id}/evidence-packs` | Capture a pack of the view. `Idempotency-Key` required. `201 { packId, sha256, sizeBytes, createdAtUtc }`. | Administrator or Investigator who owns the investigation. A Viewer is `ACCESS_DENIED`. |
| `GET /v1/evidence-packs`, `GET /v1/investigations/{id}/evidence-packs` | The caller's own packs, newest first. `limit` default 25 and at most 100 (more is `QUERY_BUDGET_EXCEEDED`), a signed cursor, a `count` on the first page (`exact`, or `lowerBound` when a page filled before the end). Each item: pack id, investigation id and title, case reference, source id, creation time, creator's name, size, `retentionUntilUtc` when a period is set, and `signature` (`signed`, or `stored-copy-changed` when a read or download found the stored file changed). A person who is no longer an Administrator or Investigator gets an empty list. | The person who made the packs. |
| `GET /v1/evidence-packs/{id}` | What the pack is: status `stored`, ids, time, size, pack hash, a `detail` of what it captured and lacks, and part of its verified manifest. | The Administrator or Investigator who owns the investigation, with a grant for its source. |
| `GET /v1/evidence-packs/{id}/download` | The stored zip as an attachment `evidence-pack-{id}.zip`, `application/zip`. | The Administrator or Investigator who owns the investigation, with a grant for its source. |

The two routes that read a pack take only the optional query `mask`. They read no source, except for a person from whom a type is hidden: what the pack names is then read again through the gate. Both answers carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. `status` is not a pack id. A pack id is 1 to 100 letters, digits, dots, hyphens and underscores, starting with a letter or digit. The application's pack ids are UUIDs.

### The capture flow

`ee/evidence/src/capture-route.ts` runs the capture. Each step refuses before the next.

1. **Request checks.** The investigation resolves for the caller (else `NOT_FOUND`); the `Idempotency-Key` is valid (the same key and body answers the first answer, and a replay re-checks that the caller may still capture and read the investigation); the body is at most 12 MiB (12,582,912 bytes); the body is `{ mask?, viewImage?, entities, edges, aggregates, derived }`, references only.
2. **Role.** Not an Administrator or Investigator: `ACCESS_DENIED`. Packs not on: `EVIDENCE_UNAVAILABLE`, `details.reason` as the status route says.
3. **Picture.** When `viewImage` is given it is checked before any read (see below); a refusal is `INVALID_REQUEST`, reason `view-image-refused`.
4. **Read through the gate** (`services/api/src/graph/capture-reader.ts`). The investigation must be the caller's and its source as it was left (`source-changed` otherwise). The caller needs access to the source, and the capture counts as one request on the rate limit. The view is refused before any read when it holds more than 300 entities, 300 stored relationships or 100 aggregates (derived relationships count with the aggregates): `INVALID_REQUEST`, reason `pack-too-large`, with the three limits and `exceeded`. Every element is then read again through the gate, for the caller, with the same read path as an export; each read leaves an entry in a read log of at most 1,000 entries (a view that needs more is refused the same way). The audit events of those reads are the gate's own. An item that no longer resolves refuses the capture (`export-view-changed`): a pack never holds less than the view it was asked for. The policy version and the source's identity hash are taken before the reads and after, and every read must have run under the same; if either changed, even if it changed back, the capture ends as `CONFLICT`, reason `pack-binding-changed`, and no pack, file or event is kept.
5. **Build and sign.** The pack is assembled from that read alone (`assemble-pack.ts`, `build-pack.ts`), `SHA256SUMS` is made over every file, and the signer signs it.
6. **Store with the event.** In one database transaction the store inserts the row, then the audit event `evidence.pack.create` (privileged, with the pack id, hash, node and edge counts and size) is written through the same transaction, then it commits. The pack file was already written to a temporary name in the store folder, flushed, and linked to its final name (a link fails when the name exists, so a file is never replaced). If the event cannot be written, the transaction rolls back and the file is removed: `AUDIT_UNAVAILABLE`. If the connection is lost while the commit is in flight, the outcome is not known: the file is left in place (a record with no file would be worse than a file no record names) and the answer is `INTERNAL_ERROR`. A pack id already taken is `CONFLICT`, reason `pack-id-taken`.

Other answers: `NOT_FOUND` (not the caller's investigation), `RATE_LIMITED`, `QUERY_TIMEOUT` and `SOURCE_UNAVAILABLE` (nothing stored), `INTERNAL_ERROR` (the pack could not be built or stored; the answer says nothing of why).

A capture is not a snapshot. The reads run one after another; their bookmarks are causal lower bounds, so a later read of the same source with any of them sees at least what the capture saw. They do not freeze the graph.

### The pack

A pack is a zip of stored (uncompressed) entries with a fixed timestamp, so the same entries give the same bytes. Every JSON line is written with sorted keys.

| File | Content |
|---|---|
| `manifest.json` | The manifest below. |
| `elements.jsonl` | One line for each node and each relationship, `{ kind: "node" \| "edge", element }`, after redaction: the nodes first, then the relationships. |
| `evidence.jsonl` | One line for each relationship, in the order of the edge lines: `{ edgeRef, evidenceRefs, unavailable?, unreadableProperties?, derivation? }`. |
| `queries.jsonl` | One line for each read, in the order the reads returned: `{ templateId, templateVersion, templateSha256, params, completedAt, partial }`. The template is named by id, version and the SHA-256 of its text; never the text. Parameters are the values as the read took them (a stable id, or the token made for a keyed type), with every string over the source's value limit and every value a read filtered by written as `[redacted]`. |
| `view.png` | Optional: the browser's picture of the view. |
| `SHA256SUMS` | `<64 hex>  <name>` for every file above, `manifest.json` included. |
| `SHA256SUMS.sig` | A detached Ed25519 signature (64 bytes) over `SHA256SUMS`. |

**A real manifest** (every field of `packManifestSchema`, which is strict: an unknown key is refused; synthetic values; the file itself is one line of sorted-key JSON):

```json
{
  "notice": "Not a legal archive. Immutability does not make a pack legal evidence. Chain of custody and retention follow customer policy.",
  "formatVersion": 1,
  "signingKeyId": "3a7f1c9d5e2b8046a1d3f7e9c5b20846d1a9e7f3c5b2084a6d1f9e7c3b5a2084",
  "packId": "6f1d2c9e-3b84-4a57-9c0e-7d5a2b8e4f13",
  "investigationId": "0b7e5a14-92c3-4d68-a1f0-3c8d6e2b9a57",
  "sourceId": "demo-bank",
  "capturedAtUtc": "2026-12-01T14:03:27.481Z",
  "captureWindow": { "from": "2026-12-01T14:03:26.902Z", "to": "2026-12-01T14:03:27.455Z" },
  "sourceReadContext": { "database": "neo4j", "serverVersion": "Neo4j/5.26.0", "bookmarks": ["FB:kcwQ0a3x8mT2Q4yJ2mV0aW5v"] },
  "policy": { "version": 0, "principalRef": "09e055c1997c3e46ec36190dcaa7c66346af7b449592974224962a338eeb55e5", "redactionProfile": "investigator" },
  "counts": { "nodes": 42, "edges": 57, "evidenceRefs": 31 },
  "completeness": {
    "partial": true,
    "unavailableEvidenceRefs": ["eyJzb3VyY2VJZCI6ImRlbW8tYmFuayIsInR5cGUiOiJUUkFOU0ZFUiIsImZyb20iOiJBY2NvdW50IiwidG8iOiJBY2NvdW50Iiwic3RhYmxlSWQiOiJ0LTAwOTkifQ"],
    "partialQueryLines": [7],
    "notRetrieved": { "value": 112, "quality": "lowerBound", "scope": "not yet retrieved" }
  },
  "objects": [
    { "path": "elements.jsonl", "mediaType": "application/x-ndjson" },
    { "path": "evidence.jsonl", "mediaType": "application/x-ndjson" },
    { "path": "queries.jsonl", "mediaType": "application/x-ndjson" },
    { "path": "view.png", "mediaType": "image/png" }
  ],
  "retention": { "class": "customer-default", "legalHold": false },
  "generator": { "neburyxVersion": "unversioned" }
}
```

| Field | Meaning |
|---|---|
| `notice` | The fixed not-a-legal-archive sentence; any other text is refused. |
| `formatVersion` | `1` or `2`, which differ only in `policy.version`. A verifier that does not know the version reports `format-version-unsupported`, which is what a release before format 2 says of one. |
| `signingKeyId` | SHA-256, in hex, of the DER form of the public key that signed `SHA256SUMS`. |
| `packId`, `investigationId`, `sourceId` | What the pack is of. The store checks that they match its own record. |
| `capturedAtUtc`, `captureWindow` | When the pack was made; when its first read began and its last ended. |
| `sourceReadContext` | The database the reads ran in (the adapter's, else the source's configured one), the server's own version text (`unknown` when no read gave one), and the distinct bookmarks the reads returned. |
| `policy` | The policy version: in format 1 a whole number (`0` with no identity mode); in format 2, written for a pack captured with an identity mode, the text of the version of the person's decision on the source, such as `investigator.g2.s0.m1`, which ends with a `.r` part where types were hidden from the person and a `.p` part where the source marked properties `pii` (neither names any). A keyed reference to the person (HMAC-SHA256 of the person's id with the application's key, never the id; the same for one person only while that key stays the same); the redaction profile, `investigator`, or `investigator-masked` when `mask` was true. |
| `counts` | The lines of `elements.jsonl` by kind, and the number of references in the `evidenceRefs` lists of `evidence.jsonl` (a repeated text counts each time). |
| `completeness` | `partial` is true when any read was cut short at its limit in a way that may leave out something; `partialQueryLines` lists those lines of `queries.jsonl` (counted from 1; absent when none); `unavailableEvidenceRefs` lists the stored relationships whose evidence should exist and could not be had, each as the unpadded base64url of the JSON of its reference, which decodes to the `edgeRef` of exactly one line of `evidence.jsonl`; `notRetrieved` is the count of what the capture could not retrieve around the elements, with its quality (`exact`, `estimated`, `lowerBound`, `unknown`) and scope, taken from previews the application already had. |
| `objects` | The files besides the manifest and the checksums, with media types; nothing else (no encryption key reference). |
| `absent` | Only when the pack holds no picture (none was drawn, or it was not kept): `[{ "path": "view.png", "reason": "not-drawn" }]`. It is derived from the files, so a pack cannot both hold the picture and call it absent. |
| `retention` | Always class `customer-default` and `legalHold: false`. The application sets no hold and no other class. |
| `generator` | `neburyxVersion` is the text `unversioned`; the build carries no version of its own to write. |

**Evidence lines.** A stored relationship lists its references, in the order of the mapping's evidence properties. When the source returned no evidence record for it, the line has `evidenceRefs: []` and `unavailable: { code: "EVIDENCE_NOT_AVAILABLE" }`, and the manifest lists it. When some of its evidence values cannot be shown as text (a list, a boolean, a point, or text over the identifier limit), the line names those mapping properties in `unreadableProperties`; a relationship whose only evidence values are unreadable is not called absent. An aggregate relationship lists none by its nature: `evidenceRefs: []`, `unavailable: { code: "no-stable-id" }`, and it is not in `unavailableEvidenceRefs`, so a pack of only aggregates looks complete; find them by the code of their line. A derived relationship has `evidenceRefs: []` and a `derivation` (rule id, rule version, supporting relationship references); a supporting relationship that is not itself in the pack keeps its reference and has no evidence line.

**The picture.** The request's optional `viewImage` is the base64 text of a PNG (standard alphabet, `=` padding, no line breaks, no `data:` prefix, at most 11,184,812 characters). The server checks its structure and bounds only and never decodes the image data: at most 8 MiB (8,388,608 bytes); width and height at most 8,192 pixels each and 16,777,216 pixels in all; 8-bit RGB or RGBA, not interlaced; only the chunks `IHDR`, `PLTE`, `IDAT`, `IEND` and, before the image data, `sRGB`, `gAMA`, `cHRM` and `pHYs`, each of the right length and order, every CRC right, nothing after `IEND`. Any other chunk is refused, among them every chunk that can carry text or other data (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `iCCP`, `tIME`). The check does not look at what the picture shows, so the server cannot tell from the pixels that it matches the elements. It is signed as sent. When the capture is read masked and its request did not send `mask: true`, the picture is dropped, as it was drawn without the mask.

**Size.** The capture is bounded by the three view limits, 1,000 reads, a picture of at most 8 MiB and a 12 MiB body. There is no other byte cap on a pack. `tools/evidence-suite` measures a capture at the three limits.

### The pack hash, the checksum list and the signature

- `SHA256SUMS` lists the SHA-256 of every file of the pack, `manifest.json` included. The pack hash is the SHA-256 of `SHA256SUMS`. It is not in the manifest (no circular dependency); the application keeps it outside the pack, in `evidence_packs.sha256` and in the answer to a capture. A pack rebuilt with consistent checksums therefore does not have the stored hash.
- The record also keeps `zip_sha256`, the SHA-256 of the whole stored file (signature and zip container included), the identity hash of the source and the policy version text the pack was captured under (`0024-evidence-packs-binding.sql`).
- The signature is a detached Ed25519 signature over the bytes of `SHA256SUMS` (`SHA256SUMS.sig`, 64 bytes), made by a key read from the owner-only file. The signer holds the key in the process; no key leaves it. There is no key management service, hardware module or remote signer. A pack that is signed does not say who held the key.
- A pack signed by a key the application no longer holds is still served when its other checks pass (its signature is then judged without the old key; the whole-file hash and the checksums stand for it).

### The store and its tables

The store (`createLocalEvidencePackStore`, behind the seam `EvidencePackStore` in `packages/contracts/src/evidence-store.ts`) keeps each pack as one file `<packId>.zip` in the store folder and its record in Postgres. The seam has no member that changes or removes a pack and none that returns a path; the one removal is the retention purge. A pack is written to a temporary name (`.incoming-<uuid>.tmp`, mode 0400), flushed, read back and checked, linked to its final name and the folder is flushed; the file is read-only for its owner.

| Table | Migration | Holds |
|---|---|---|
| `evidence_packs` | `0022`, `0023`, `0024`, `0025` | `pack_id` (primary key), `investigation_id`, `source_id`, `created_by`, `created_at`, `size_bytes`, `sha256` (pack hash), `storage_key`, `source_identity_hash`, `policy_version`, `zip_sha256` (the last three are `NULL` only for a row made before they were recorded; such a row is never served). Indexes by investigation, by time, by person. No foreign key: a pack outlives its investigation. |
| `evidence_pack_findings` | `0025` | `pack_id`, `kind` (`damaged` only), `found_at`. A row says a read or download found the stored file changed; the list shows `stored-copy-changed` from it. No foreign key to `evidence_packs`. |

Both tables are insert-only. A trigger refuses `UPDATE` and `DELETE` for every role, the owner included; `TRUNCATE` on `evidence_packs` is refused by a trigger; the migration takes `UPDATE`, `DELETE` and `TRUNCATE` from every role but the owner. The one exception is the retention purge below. A login that owns the database can still drop a trigger or the table.

### Retention and purge

With `retention.evidence_packs_days` unset, nothing is ever removed. Set, the daily task `purge-expired-evidence-packs` (03:53) removes each pack created longer ago than that. For each pack, in one transaction: the row is locked (`evidence_packs_claim`), the file must exist as a regular file of the recorded size (else the pack is left and counted as unmatched), the audit event `evidence.pack.purge` (actor `system`) is written, and the row is deleted through `evidence_packs_purge`. The trigger lets a `DELETE` through only when it runs as the table owner through that function, for a login that is neither the owner nor a member of the owner role, and an `evidence.pack.purge` success event for that pack was written in the same transaction. The file is removed after the commit. A failed audit write fails the run before any later pack is touched. The purge needs an application login that is not the owner of `evidence_packs` (the usual split between the migration login and the application login). With one login for both, no pack is removed and, when a period is set, the start logs one warning (`evidence_pack.purge_unavailable`).

### Reading and downloading a stored pack

Each call is checked again, whatever happened before. A saved link grants nothing. In order, before any byte of the file is read: packs are on; the application can check access at all; the pack record exists; the investigation is the caller's and belongs to the pack's source; the caller still has access to the source and is an Administrator or Investigator; the source still has the identity it had at capture and the policy version is still the one stored (a pack made before these were kept is not served); the record has its whole-file hash. Then the file is read once: its size must be the recorded size (a file of another size is never read, and the read stops one byte past it), its whole-file hash, checksum list, files, manifest and signature (judged against the key the application holds now, when the manifest names that key) must all hold, and the manifest must name the same pack, investigation and source as the record. Two checks then follow on the proved file: a pack captured without the mask is refused to a person the policy masks, unless the request says `mask=false` and the person may turn masking off, which is recorded each time; and for a person from whom a type is hidden, so is a pack that names something they no longer see, or that states a count of what it does not list or holds a picture of the view. Only then is the event `evidence.pack.read` or `evidence.pack.download` stored (durable: when it cannot be stored, nothing is returned, `AUDIT_UNAVAILABLE`) and the answer sent. A refusal is recorded with its cause only, queued, and never in the answer.

| Answer | When |
|---|---|
| `200` | The pack is whole and the access holds. |
| `400 INVALID_REQUEST` | Not a pack id, or a query other than `mask=true` or `mask=false` was sent. |
| `403 ACCESS_DENIED`, reason `pack-access-changed` | The source access check, the role, the policy version or the ability to check changed, or the record predates the policy version or the whole-file hash, or one of the two checks on the proved file refused it; the answer never says which. |
| `403 ACCESS_DENIED`, reason `pack-source-changed` | The source is not the one the pack was captured from, was removed, or the pack predates its identity record. |
| `404 NOT_FOUND` | Unknown id, another person's investigation, a deleted investigation: one answer. |
| `500 EVIDENCE_PACK_DAMAGED` | The stored file no longer matches what was stored. No details, not retryable, nothing of the file is sent, the file is left as it is, and a row in `evidence_pack_findings` marks the pack as changed (not when the file is whole but holds a line this version cannot describe). |
| `503 EVIDENCE_UNAVAILABLE` | Packs are not on (`details.reason` as in the status route; not retryable). |
| `503 AUDIT_UNAVAILABLE` | The event could not be stored, so nothing was returned. |

`GET /v1/evidence-packs/{id}` answers, besides the record fields, `detail` (what the pack captured: entities, relationships, aggregate relationships, evidence records, reads (`queries`), masked fields, whether the picture is included; the mapping properties whose evidence values are not shown; the server's version text; and the absent items by kind, `not-retrieved`, `evidence-unavailable`, `partial-read` and `view-image`, each with a count and its quality) and the part of the manifest that describes the capture (format version, signing key id, times, counts, completeness, redaction profile, retention). It never says who made the pack, the policy version, the database, the bookmarks or the list of files.

### Checking a pack offline

```text
neburyx verify-pack <pack-file> --public-key <key-file>
```

The flag may come before or after the file. The key file holds an Ed25519 public key in PEM form (SPKI, `BEGIN PUBLIC KEY`). The command reads those two files and writes nothing; it needs no configuration, no database and no network, and it reads no environment variable. It is a command of the evidence code (`ee/evidence`), which the image carries, run through the same `neburyx` entry as `migrate`.

| Exit | Meaning |
|---|---|
| `0` | The pack passes. Output starts with `PASS`, then the pack hash, the pack id, when it was captured, the signing key id, whether the capture is complete or partial with the number of unavailable evidence references, whether the picture is present, and the not-a-legal-archive statement. |
| `1` | The pack is damaged. Output starts with `FAIL` and has one line `  <code>: <sentence>` for each finding, ordered by the code list below. |
| `2` | The pack file or the key file cannot be read (missing, not a regular file), the pack is not a pack zip, the key is not an Ed25519 public key in PEM form (a private key is refused too), or the command line is wrong. One sentence goes to standard error and it holds no path. |

A name taken from an untrusted pack is quoted, cut to 100 characters and escaped before it is printed.

**Finding codes** (`FINDING_CODES` in `ee/evidence/src/verify-pack.ts`):

| Code | Says |
|---|---|
| `entry-damaged` | A zip entry does not match its own header. |
| `file-duplicate` | A name appears more than once in the zip. |
| `file-extra` | The zip holds a file that is not a file of a pack. |
| `file-missing` | A required file (the manifest, the three `.jsonl` files, `SHA256SUMS`) or a file that `SHA256SUMS` names is not in the zip. |
| `file-unlisted` | A pack file is not listed in `SHA256SUMS`. |
| `file-changed` | A file does not match its checksum. |
| `checksums-invalid` | `SHA256SUMS` is not a list of checksums of pack files. |
| `format-version-unsupported` | The manifest states a format version the command does not know. |
| `manifest-invalid` | The manifest does not fit the manifest schema. |
| `manifest-objects-mismatch` | The manifest's `objects` differ from the files of the pack. |
| `manifest-absent-but-present` | The manifest says the picture is absent and the pack holds it. |
| `signature-missing` | `SHA256SUMS.sig` is not in the zip. |
| `signature-invalid` | The signature is not a signature of `SHA256SUMS` by the given key. |
| `wrong-key` | The manifest names another signing key than the one given. |

**What a pass proves and what it does not.** A pass means the key given signed `SHA256SUMS`, every file listed is present with its listed hash, there is no extra file, and the manifest is well formed and agrees with the files. So no file has changed since signing. It does not prove that the data is true, that the source was unchanged when the pack was made or is unchanged now, or who held the key (the command checks against the key it is given and cannot say whose it is). It does not show when the pack was made beyond what the manifest says. It does not prove the picture matches the elements. And it does not prove the pack is the one the application stored: that is the pack hash kept outside the pack, which `verify-pack` prints so it can be compared with the hash in the capture answer, the record and the `GET /v1/evidence-packs/{id}` answer.

### Tamper protections

| Protection | What it does | What it does not do |
|---|---|---|
| `SHA256SUMS` plus a manifest hash | Every file, the manifest included, has its SHA-256 in `SHA256SUMS`, which is signed. The pack hash, the SHA-256 of `SHA256SUMS`, is kept outside the pack. | A pack rebuilt with consistent checksums passes the checksums; only the signature and the stored pack hash catch it. There is no field in the manifest for the pack hash and no separate hash of the manifest beyond its line in `SHA256SUMS`. |
| `verify-pack` | Anyone with the pack and the public key can check the signature, every checksum and the manifest, offline. | It cannot say whose key it is, or that the data is true. |
| append-only storage | The record tables are insert-only for every role (triggers, revoked rights), the application has no member that changes or removes a stored pack, a file is linked once and never replaced and is read-only, and the one removal is the retention purge with its own audit event in the same transaction. Every read and download checks the size, the pack hash, the whole-file hash and the signature, so a changed stored file is refused and never served. | It is enforced by the application and the database, not by the storage: someone with write access to the store folder can still delete or replace a file (it is detected on the next read, not prevented), and a database owner can drop a trigger. The purge removes records and files when a period is set. |

## API

The API is one Fastify application (`services/api/src/app.ts`, `buildApp`) that serves JSON under `/v1`, the two health probes, and the built web client. Its contract is `packages/contracts/openapi.json`, generated from the Zod schemas in `packages/contracts/src` (`pnpm --filter @neburyx/contracts generate`; the contract test `packages/contracts/src/openapi.contract.test.ts` compares the committed file with a freshly built document). Every route and every request and response body is validated against those schemas; request objects are strict, so an unknown field is `INVALID_REQUEST`. Operational detail lives in [docs/api-conventions.md](api-conventions.md), [docs/concurrency.md](concurrency.md), [docs/identity.md](identity.md) and [docs/evidence-packs.md](evidence-packs.md).

How the routes are put together:

| Part | Where | What it does |
|---|---|---|
| Core routes | `services/api/src/app.ts` | Registers the health, session, source, search, graph, template, pattern, investigation, view, export, source-link, lookup and watchlist routes. The gate-backed routes (all that read a source) are registered only when a gate is passed; `start.ts` always passes one. The export routes need the export file store. |
| Extension route groups | `services/api/src/profile/mount.ts`, `profile/extension.ts`, `packages/contracts/src/extension.ts` | The AI code (`ee/ask`), evidence packs (`ee/evidence`) and sign-in (`ee/auth`) hand the application route definitions. The application mounts them with the same checks as its own routes. An extension route must be GET or POST, sit under `/v1/` and declare `principal` (checked when the extension is loaded, `profile/extension.ts`, and again in `mount.ts`, which throws at start otherwise). A route that streams cannot also be idempotent (start refuses). |
| Sign-in routes | `services/api/src/profile/sign-in-routes.ts` | Besides `GET /v1/auth/sign-in` (which sets the `nbx_pre` cookie, in `app.ts`) and `GET /v1/source-links/:ref` (a `302`), the only routes that set cookies or redirect. Fixed paths `^/v1/auth(/[a-z0-9][a-z0-9-]*)+$`, plus `POST /v1/me/password`. The answer is validated whole before it is sent, and a sign-in answer carries `Cache-Control: no-store`. |
| Stubs | `services/api/src/app.ts` | Where an extension is not loaded or not configured, the application registers the same path itself and answers one fixed refusal: evidence routes answer `503 EVIDENCE_UNAVAILABLE` with a reason; `POST /v1/assistant/turns`, `GET /v1/assistant/investigations/:id/thread` and `POST .../thread/clear` answer `403 ACCESS_DENIED` with reason `ai-off` (`role-not-allowed` for a person whose role may not use AI features). |
| Web files and fallback | `services/api/src/app.ts` | `@fastify/static` always serves the build (the root is `NEBURYX_WEB_ROOT`; the start refuses a root with no readable `index.html`); any other GET or HEAD outside `/v1` answers `index.html` (or the sign-in entry page of the sign-in mode) with 200. An unknown path under `/v1` answers `404 NOT_FOUND` as JSON. |

There are 98 operations. `GET /healthz`, `GET /readyz`, `GET /v1/auth/sign-in`, the three `/v1/auth/oidc/*` routes and the three `/v1/auth/local/*` sign-in routes are `public`; every other route is `principal`.

### Route table

The tables match `packages/contracts/openapi.json` and the route registrations in `services/api/src/app.ts` and `ee/*/src`: 98 operations, none registered and missing from `openapi.json`, none in `openapi.json` and not registered. The purpose phrases are written from the route code.

Columns. **Caller**: the `config: { permission }` the route declares in code. `public` means no signed-in person is needed; `principal` means the request resolves to a person first (see Permissions below). **Guards and notes**: what the code enforces beyond that. `If-Match` and `Idempotency-Key` are required where stated (missing or malformed: `INVALID_REQUEST`). `expectedVersion` is a body field. "Mounted when" says what turns a route on. Where people sign in, a source is read only with a grant for it ([grants](grants.md)), its `pii` values are masked unless a permitted person turns masking off ([masking](#masking)), and a role hides the types a `hidden_types` rule names for it ([restricted types](#restricted-types)). The role checks are the table under [What each role may do](#what-each-role-may-do).

#### Health and session

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/healthz` | Liveness: always `{ status: "ok" }` while the process runs | `public` |  |
| GET | `/readyz` | Readiness: 200 `ready` when the database answers and migrations are current, 503 `not_ready` otherwise; adds source reachability and audit-writer counts | `public` |  |
| GET | `/v1/ai/status` | Which AI features (Ask, summary, assistant, agent) can be used now | `principal` |  |
| GET | `/v1/me` | The caller, the edition, the identity mode and the sources the caller may use | `principal` | callable with no role |
| GET | `/v1/me/preferences` | The caller's stored preferences | `principal` |  |
| PUT | `/v1/me/preferences` | Replace the caller's stored preferences | `principal` |  |

#### Administration console

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/admin/sources` | The sources the Administrator may read, at most 25 a page | `principal` | Administrators only (`ACCESS_DENIED`); paged by a continuation bound to the person and their source access |
| GET | `/v1/admin/teams` | The teams of this deployment, each with its number of members | `principal` | Administrators only; paged; the list is audited before it is answered (`team.list`) |
| GET | `/v1/admin/teams/{id}/members` | The people in one team: name, sign-in name or email, role and status | `principal` | Administrators only; paged; audited before it is answered (`team.members.read`) |
| POST | `/v1/admin/teams` | Make a team | `principal` | Administrators only, user-based mode; `CONFLICT` `team-name-in-use`; audited in the transaction of the change (`team.create`) |
| PUT, DELETE | `/v1/admin/teams/{id}` | Rename or delete a team | `principal` | Administrators only, user-based mode; made from the team’s version (`expectedVersion`, or `If-Match` on a delete); audited in the transaction of the change (`team.rename`, `team.delete`) |
| POST | `/v1/admin/teams/{id}/members` | Add a person to a team | `principal` | Administrators only, user-based mode; `CONFLICT` `person-not-eligible`; audited in the transaction of the change (`team.member.add`) |
| DELETE | `/v1/admin/teams/{id}/members/{userId}` | Take a person out of a team | `principal` | Administrators only, user-based mode; `If-Match` holds the team’s version; audited in the transaction of the change (`team.member.remove`) |
| GET | `/v1/admin/users` | The accounts of this deployment, with their exact number | `principal` | Administrators only; paged; the list is audited before it is answered (`user.list`) |
| POST | `/v1/admin/users` | Invite a person, and the one-time link | `principal` | Administrators only, in user-based mode; the invite and its event (`user.invite`) are stored together; the link is answered once and never stored |
| GET | `/v1/admin/invites` | The invites of the last 30 days, with the exact number still open | `principal` | Administrators only, in user-based mode; paged; audited before it is answered (`user.invite.list`); no link, token or hash |
| DELETE | `/v1/admin/invites/{id}` | Take back an open invite | `principal` | Administrators only, in user-based mode; the revocation and its event (`user.invite.revoke`) are stored together; a used or closed invite answers `409` |
| GET | `/v1/admin/audit` | The audit events the Administrator may see, newest first | `principal` | Administrators only; at most 31 whole UTC days in one request; events of a source or investigation they cannot see are left out without a count |
| GET | `/v1/admin/policies/limits` | The limits in force for one source, their origins, ceilings and saved versions | `principal` | Administrators only, for a source they may read; audited before it is answered (`admin.limits.read`) |
| PUT | `/v1/admin/policies/limits` | Save the limits of one source as its next version | `principal` | Administrators only, for a source they may read; `expectedVersion` (0 while nothing is saved); `CONFLICT` for a stale version; recorded in the save’s transaction (`admin.limits.update`) |
| GET | `/v1/admin/ai-data` | The model provider and host, the model and state of each AI feature, whether the assistant's tracing is on, the assistant's context settings (`assistantContext`) and example requests of made-up data (`examples`) | `principal` | Administrators only (`ACCESS_DENIED`); mounted where people sign in |
| GET | `/v1/admin/settings` | The switches of the AI features, why each stands as it does, the audit retention and the latest changes | `principal` | Administrators only (`ACCESS_DENIED`); mounted where people sign in |
| PUT | `/v1/admin/settings/{key}` | Turn one AI feature on or off | `principal` | Administrators only; `expectedVersion`; `CONFLICT` for a stale version or a switch the console cannot change |
| PUT | `/v1/admin/settings/retention.audit_days` | Save the audit retention in days | `principal` | Same route and rules; a whole number from 90; `CONFLICT` `setting-pinned` while the environment sets it |

#### Sign-in and accounts

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| POST | `/v1/auth/local/links/redeem` | Open or finish an invite or recovery link (sets the first password and authenticator) | `public` | body limit 8 KiB; answer never stored (`Cache-Control: no-store`); Mounted when: any sign-in mode is mounted; works with user-based accounts only (otherwise 404) |
| POST | `/v1/auth/local/login` | Password step of a local sign-in; answers an authenticator challenge | `public` | body limit 8 KiB; answer never stored (`Cache-Control: no-store`); Mounted when: a sign-in mode is set |
| POST | `/v1/auth/local/mfa` | Authenticator-code step of a local sign-in; sets the session cookie | `public` | body limit 8 KiB; answer never stored (`Cache-Control: no-store`); Mounted when: a sign-in mode is set |
| POST | `/v1/auth/logout` | End the session of the request and clear the sign-in cookies | `principal` | answer never stored (`Cache-Control: no-store`); callable with no role; Mounted when: a sign-in mode is set |
| GET | `/v1/auth/oidc/callback` | Return from the identity provider; finishes the sign-in and redirects | `public` | answer never stored (`Cache-Control: no-store`); Mounted when: `auth.mode: sso` only |
| POST | `/v1/auth/oidc/login` | Start single sign-on: returns the identity provider address to go to | `public` | answer never stored (`Cache-Control: no-store`); Mounted when: `auth.mode: sso` only |
| GET | `/v1/auth/oidc/logout` | Second step of sign-out at the identity provider (redirect) | `public` | answer never stored (`Cache-Control: no-store`); Mounted when: `auth.mode: sso` only |
| GET | `/v1/auth/sign-in` | Sign-in facts for a browser with no session (mode, sign-in options); sets the pre-session cookie and proof header | `public` | answer never stored (`Cache-Control: no-store`) |
| POST | `/v1/auth/links/verify` | Whether a deep link may be opened: its signature and expiry | `principal` | body limit 8 KiB; answer never stored (`Cache-Control: no-store`); records `link.verify`; Mounted when: a sign-in mode is set |
| POST | `/v1/me/password` | A person with a local account changes their own password | `principal` | body limit 8 KiB; answer never stored (`Cache-Control: no-store`); Mounted when: a sign-in mode is set |

#### Sources

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/sources` | The configured sources the caller may read, with state and a mapping summary of the types they see (not paged) | `principal` | a source whose recorded type rules differ is listed as unavailable, with no summary |
| GET | `/v1/sources/:id/profile` | The display model of one source, built from its mapping | `principal` | `If-None-Match` honoured (304); answers `ETag` |
| POST | `/v1/sources/:id/test` | Test one source through the gate and return the report | `principal` |  |

#### Search and entities

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/entities/:sourceId/:entityType/:stableId` | Load one entity, without neighbors | `principal` |  |
| POST | `/v1/entities/lookup` | Load one entity by reference in the body | `principal` |  |
| POST | `/v1/search/entities` | Search a source by text: exact, related and evidence groups with facet counts | `principal` |  |
| POST | `/v1/search/entities/more` | Next page of one search group | `principal` |  |

#### Graph reads

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/edges/:ref` | One stored, aggregate or derived relationship with its evidence | `principal` |  |
| POST | `/v1/graph/coverage` | Relationships of the loaded entities not yet retrieved, from earlier degree previews | `principal` |  |
| POST | `/v1/graph/derived-neighbors` | Neighbors found by the mapping's derived rules, one bounded read per rule | `principal` |  |
| POST | `/v1/graph/expand` | One bounded page of neighbors for each asked neighbor type | `principal` |  |
| POST | `/v1/graph/paths` | Shortest paths between two entities of one source | `principal` |  |
| POST | `/v1/graph/preview-expansion` | Degree of a node by relationship type and direction, before anything loads | `principal` |  |
| POST | `/v1/graph/read-refs` | Read entities and relationships again by reference (what a stored draft names) | `principal` |  |

#### Source links

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/source-links/:ref` | Redirect to the source record in the organization's own system (302) | `principal` | navigation route: refuses a request another site started |

#### Templates and patterns

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/patterns` | Saved patterns on a source: the caller's own and other people's shared ones | `principal` |  |
| POST | `/v1/patterns` | Save a pattern | `principal` | Viewer refused (`ACCESS_DENIED`, `pattern-not-allowed`) |
| DELETE | `/v1/patterns/:id` | Delete a saved pattern (soft delete; the row is purged after the retention period) | `principal` | `If-Match` required; stale version: `CONFLICT`; no body allowed; Viewer refused (`ACCESS_DENIED`, `pattern-not-allowed`) |
| PUT | `/v1/patterns/:id` | Rename, change or share/unshare a saved pattern | `principal` | `expectedVersion` in the body; stale version: `CONFLICT`; Viewer refused (`ACCESS_DENIED`, `pattern-not-allowed`) |
| POST | `/v1/patterns/:id/copy` | Copy a saved pattern into the caller's own | `principal` | Viewer refused (`ACCESS_DENIED`, `pattern-not-allowed`) |
| POST | `/v1/patterns/:id/run` | Run a saved pattern | `principal` | `Idempotency-Key` required |
| POST | `/v1/patterns/preview` | What a pattern would read, in plain words | `principal` |  |
| POST | `/v1/patterns/run` | Run a pattern definition from one entity; estimates first and may answer `heavy` | `principal` | `Idempotency-Key` required |
| POST | `/v1/patterns/validate` | Check a pattern definition against a source | `principal` |  |
| GET | `/v1/templates` | Built-in templates, presets and built-in pattern definitions of a source | `principal` |  |
| POST | `/v1/templates/:id/run` | Run a template or preset from one entity; estimates first and may answer `heavy` | `principal` | `Idempotency-Key` required |

#### Investigations, drafts and views

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/investigations` | The caller's investigations (paged), or the deleted ones with `deleted=true`; with `oversight=true`, everyone's, for an Administrator | `principal` | `oversight=true`: anyone but an Administrator is refused (`ACCESS_DENIED`); only sources the Administrator holds a grant for; with no sign-in mode, or with `deleted=true`, `INVALID_REQUEST` |
| POST | `/v1/investigations` | Open an entity as an investigation | `principal` | answers `ETag`; Viewer refused (`ACCESS_DENIED`) |
| DELETE | `/v1/investigations/:id` | Delete an investigation (restorable until its purge date) | `principal` | `If-Match` required; answers `ETag`; stale version: `CONFLICT`; no body allowed; Viewer refused (`ACCESS_DENIED`) |
| GET | `/v1/investigations/:id` | One investigation with the caller's draft | `principal` | answers `ETag` |
| GET | `/v1/investigations/:id/oversight` | Another person's investigation, read-only, for [the Administrator's view](#the-administrators-view) | `principal` | the request takes no query; recorded before it is answered; anyone but an Administrator is refused (`ACCESS_DENIED`); only sources the Administrator holds a grant for |
| PUT | `/v1/investigations/:id` | Rename an investigation | `principal` | `expectedVersion` in the body; answers `ETag`; stale version: `CONFLICT`; Viewer refused (`ACCESS_DENIED`) |
| PUT | `/v1/investigations/:id/draft` | Replace the caller's draft (layout, query context, notes) | `principal` | `If-Match` required; answers `ETag`; body limit 4 MiB + 4 KiB; stale version: `CONFLICTED_VIEW_VERSION`; `If-Match` is the draft's version (`draft.version`), not the investigation's `ETag`; Viewer refused (`ACCESS_DENIED`) |
| POST | `/v1/investigations/:id/restore` | Restore a deleted investigation | `principal` | `expectedVersion` in the body; answers `ETag`; stale version: `CONFLICT`; Viewer refused (`ACCESS_DENIED`) |
| POST | `/v1/investigations/:id/status` | Close, archive or reopen | `principal` | `expectedVersion` in the body; answers `ETag`; stale version: `CONFLICT`; the status the investigation already has answers 200 with no write; Viewer refused (`ACCESS_DENIED`) |
| GET | `/v1/investigations/:id/views` | Named views of one investigation (paged) | `principal` |  |
| POST | `/v1/investigations/:id/views` | Save the draft as a named view | `principal` | `If-Match` required; `expectedInvestigationVersion` in the body; answers `ETag`; `If-Match` is the draft's version; stale: `CONFLICTED_VIEW_VERSION`; Viewer refused (`ACCESS_DENIED`) |
| PUT | `/v1/investigations/:id/views/:viewId` | Rename a view | `principal` | `If-Match` required; answers `ETag`; `If-Match` is the view's version; stale: `CONFLICTED_VIEW_VERSION`; Viewer refused (`ACCESS_DENIED`) |
| POST | `/v1/investigations/:id/views/:viewId/delete` | Delete a view, with an optional note (a POST because it carries a body) | `principal` | `If-Match` required; answers `ETag`; `If-Match` is the view's version; stale: `CONFLICTED_VIEW_VERSION`; Viewer refused (`ACCESS_DENIED`) |
| POST | `/v1/investigations/:id/views/:viewId/restore` | Copy a view over the draft | `principal` | `If-Match` required; answers `ETag`; `If-Match` is the draft's version; stale: `CONFLICTED_VIEW_VERSION`; no body; Viewer refused (`ACCESS_DENIED`) |
| GET | `/v1/views` | Named views of all the caller's investigations (paged) | `principal` |  |

#### Exports

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/exports/:id` | State of one export of the caller | `principal` |  |
| GET | `/v1/exports/:id/download` | Download the export file (attachment), after access is checked again | `principal` | a GET that can change stored data or files: with a sign-in mode it needs the session proof header, as a POST does; A file is refused to a requester who may no longer export (`export-not-allowed`) |
| POST | `/v1/investigations/:id/exports` | Build a JSON, CSV or table-CSV file, or check a PNG export, from references the server reads again | `principal` | `Idempotency-Key` required; body limit 1 MiB; Viewer refused (`ACCESS_DENIED`, `export-not-allowed`) before anything is read |

#### Evidence packs

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/evidence-packs` | The caller's packs, newest first (paged) | `principal` | A Viewer gets an empty list (`ee/evidence/src/list-route.ts`); also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: evidence settings given; otherwise 503 `EVIDENCE_UNAVAILABLE` with a reason |
| GET | `/v1/evidence-packs/:id` | Summary of one stored pack | `principal` | a GET that can change stored data or files: with a sign-in mode it needs the session proof header, as a POST does; Viewer refused (`ACCESS_DENIED`, `pack-access-changed`) in `ee/evidence/src/pack-routes.ts`; also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: evidence settings given; otherwise 503 `EVIDENCE_UNAVAILABLE` with a reason |
| GET | `/v1/evidence-packs/:id/download` | Download the pack zip (attachment) | `principal` | file download; a GET that can change stored data or files: with a sign-in mode it needs the session proof header, as a POST does; Viewer refused (`ACCESS_DENIED`, `pack-access-changed`) in `ee/evidence/src/pack-routes.ts`; also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: evidence settings given; otherwise 503 `EVIDENCE_UNAVAILABLE` with a reason |
| GET | `/v1/evidence-packs/status` | Whether evidence packs are set up | `principal` |  |
| GET | `/v1/investigations/:id/evidence-packs` | The caller's packs of one investigation (paged) | `principal` | A Viewer gets an empty list (`ee/evidence/src/list-route.ts`); also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: evidence settings given; otherwise 503 `EVIDENCE_UNAVAILABLE` with a reason |
| POST | `/v1/investigations/:id/evidence-packs` | Capture the view as one signed pack | `principal` | `Idempotency-Key` required; body limit 12 MiB (12,582,912 bytes); Viewer refused (`ACCESS_DENIED`) in `ee/evidence/src/capture-route.ts`; also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: evidence settings given; otherwise 503 `EVIDENCE_UNAVAILABLE` with a reason |

#### AI: Ask, summary and notes

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| POST | `/v1/ask` | Classify a question to an intent of the source's Ask folder, run it through the gate, answer with a cited summary | `principal` | Mounted when: Ask on (provider key set, `NEBURYX_ASK_ENABLED` not `off`); Ask off: 403 `ai-off`; no provider: 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/ask/continue` | Run a heavy intent for one more bounded page, with no model call | `principal` | Mounted when: Ask on (provider key set, `NEBURYX_ASK_ENABLED` not `off`); Ask off: 403 `ai-off`; no provider: 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/investigations/:id/draft/ai-notes` | The AI notes of a view, rebuilt for the reader | `principal` | Mounted when: summary on (provider key set, `NEBURYX_SUMMARY_ENABLED` not `off`); summary off: 403 `ai-off`; no provider: 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/investigations/:id/draft/ai-notes` | Copy the storable sentences of a summary into the view's AI notes | `principal` | the draft's version goes in the body as `version`; stale: `CONFLICTED_VIEW_VERSION`; Mounted when: summary on (provider key set, `NEBURYX_SUMMARY_ENABLED` not `off`); summary off: 403 `ai-off`; no provider: 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/summary` | Draft a cited summary of the view | `principal` | `Idempotency-Key` required; Mounted when: summary on (provider key set, `NEBURYX_SUMMARY_ENABLED` not `off`); summary off: 403 `ai-off`; no provider: 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |

#### AI: assistant and screenings

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| GET | `/v1/assistant/investigations/:id/thread` | The caller's thread of one investigation | `principal` | also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: assistant on (provider key set, `NEBURYX_ASSISTANT_ENABLED` not `off`); assistant off: 403 `ai-off`; no provider: 403 `ai-off` for turns, thread and thread/clear, 404 for the others; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/assistant/investigations/:id/thread/clear` | Clear the caller's thread of one investigation | `principal` | also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: assistant on (provider key set, `NEBURYX_ASSISTANT_ENABLED` not `off`); assistant off: 403 `ai-off`; no provider: 403 `ai-off` for turns, thread and thread/clear, 404 for the others; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/assistant/threads` | The caller's chats, newest first | `principal` | Mounted when: assistant on (provider key set, `NEBURYX_ASSISTANT_ENABLED` not `off`); assistant off: 403 `ai-off`; no provider: 403 `ai-off` for turns, thread and thread/clear, 404 for the others; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/assistant/threads/lookup` | Which of the named investigations the caller has a chat for | `principal` | Mounted when: assistant on (provider key set, `NEBURYX_ASSISTANT_ENABLED` not `off`); assistant off: 403 `ai-off`; no provider: 403 `ai-off` for turns, thread and thread/clear, 404 for the others; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/assistant/turns` | One assistant turn; streams as NDJSON when asked | `principal` | NDJSON stream with `Accept: application/x-ndjson`; also registered in `services/api/src/app.ts` as a stub that answers the refusal when no extension supplies the route; Mounted when: assistant on (provider key set, `NEBURYX_ASSISTANT_ENABLED` not `off`); assistant off: 403 `ai-off`; no provider: 403 `ai-off` for turns, thread and thread/clear, 404 for the others; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/investigations/:id/screenings/:screeningId` | One screening against the approved watchlists, read again for the caller | `principal` | Mounted when: assistant on (provider key set, `NEBURYX_ASSISTANT_ENABLED` not `off`); assistant off: 403 `ai-off`; no provider: 403 `ai-off` for turns, thread and thread/clear, 404 for the others; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |

#### AI: agent runs and checked lists

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| POST | `/v1/agent/investigations/:id/runs` | Start an agent run on a selection of view keys | `principal` | `Idempotency-Key` required; Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/agent/investigations/:id/runs/:runId` | Status of a run | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/agent/investigations/:id/runs/:runId/cancel` | Cancel a run | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/agent/investigations/:id/runs/:runId/checked-list` | The checked list of a run that ended | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/agent/investigations/:id/runs/:runId/continuation` | The step a waiting run waits on | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/agent/investigations/:id/runs/:runId/continuation` | Confirm or decline the waiting step | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/agent/investigations/:id/runs/:runId/result` | Result of a run that ended with one | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/agent/plan` | The agent's fixed plan and run limits | `principal` | Mounted when: agent available (`agent.available` in `GET /v1/ai/status`); otherwise 404; Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| GET | `/v1/investigations/:id/checked-list` | The saved checked list of an investigation | `principal` | Mounted when: wherever the AI code is loaded (a saved list stays readable with the agent off); Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |
| POST | `/v1/investigations/:id/checked-lists` | Save a run's checked list to the investigation | `principal` | Mounted when: only where the agent is available (the read of a saved list, `GET /v1/investigations/:id/checked-list`, follows the extension code and stays readable with the agent off); Viewer refused (`ACCESS_DENIED`, `role-not-allowed`) |

#### Outside lookup and watchlists

| Method | Path | Purpose | Caller | Guards and notes |
|---|---|---|---|---|
| POST | `/v1/lookup/deny` | Decline a prepared lookup | `principal` |  |
| GET | `/v1/lookup/destinations` | The outside lookup destinations the operator configured, for the types the caller sees on a source | `principal` | `sourceId` required |
| POST | `/v1/lookup/prepare` | Prepare an outside lookup; returns exactly what would be sent, with an approval token | `principal` | Viewer refused (`ACCESS_DENIED`, `lookup-not-allowed`) before anything is read |
| POST | `/v1/lookup/send` | Send a prepared lookup after the person confirmed | `principal` | Viewer refused (`ACCESS_DENIED`, `lookup-not-allowed`) before anything is read or sent |
| GET | `/v1/watchlists` | The approved watchlists (summaries only, never entries) | `principal` |  |

### Routes outside the table

The table covers every operation of the contract. These are served by the same process and are not API operations:

| What | Where in code | Note |
|---|---|---|
| `GET /*` and `HEAD /*` web build files | `services/api/src/app.ts` (`@fastify/static`) | Public by construction. Not in `openapi.json`. The permission test skips them (it asserts that no registered route url contains `*`). |
| Single-page fallback | not-found handler in `services/api/src/app.ts` | GET or HEAD outside `/v1` answers `index.html`, or the entry page of the sign-in mode, with 200. Not in `openapi.json`. |
| `HEAD /healthz`, `HEAD /readyz`, `HEAD /v1/investigations`, `HEAD /v1/patterns` | Fastify | Fastify adds a HEAD route for a GET route unless the route sets `exposeHeadRoute: false`; these four do not set it. Not in `openapi.json`. |
| `/v1/test/*` | `services/api/src/testing/error-routes.ts` (`registerErrorRoutes`) | Registered only by `errors.test.ts` and `contract.contract.test.ts`. Never registered by the application. |

Assistant streaming is not a separate route: it is `POST /v1/assistant/turns` with `Accept: application/x-ndjson` (see Streaming below), and it is in `openapi.json`. `GET /healthz`, `GET /readyz`, `/v1/source-links/{ref}` and `/v1/auth/oidc/*` are all in `openapi.json`.

### Error model

#### Envelope

Every error answer is JSON in one shape (`packages/contracts/src/error-response.ts`, built by `services/api/src/errors.ts`):

```json
{ "error": { "code": "CONFLICT", "message": "This item was changed elsewhere. Reload to continue.", "retryable": false, "traceId": "…", "details": { "reason": "pack-id-taken" } } }
```

| Field | Rule |
|---|---|
| `code` | One of the 24 codes below. |
| `message` | A fixed sentence from `ERROR_TABLE` in `packages/contracts/src/error-table.ts`, or, for a code with reasons, from that code's `*_ENTRIES` table. It is never taken from a thrown error. |
| `retryable` | From the same table. `AUDIT_UNAVAILABLE` is `true` unless `details.sent` is present. |
| `traceId` | The request's trace id; also sent as the `x-trace-id` response header on every answer. |
| `details` | Optional. Only the keys listed for the code in `ERROR_DETAIL_KEYS` (`packages/contracts/src/error-details.ts`) are kept, each parsed against its schema; a `reason` that does not belong to the code is dropped. |

`Retry-After` (whole seconds, rounded up) is set on `RATE_LIMITED` and `SOURCE_UNAVAILABLE` answers that carry `details.retryAfterMs` (`services/api/src/app.ts`).

Framework failures are mapped in `services/api/src/errors.ts`: any other 4xx (malformed JSON, a body over its limit, a bad URL, a failed schema) answers `400 INVALID_REQUEST`; 415 answers `UNSUPPORTED_MEDIA_TYPE`; 404 answers `NOT_FOUND`; any unexpected failure answers `500 INTERNAL_ERROR`. A parser failure answers 400 with the same JSON body.

#### Messages never carry Cypher or identifiers

The message is chosen from the fixed tables by code and reason; nothing a source, a driver or a thrown error says reaches a response. Three tests hold this:

- `packages/contracts/src/error-table.test.ts` runs `/MATCH|RETURN|WHERE|[A-Z]{2,}-\d+/` over the message of every code and every reason sentence (`ERROR_TABLE`, `SOURCE_UNAVAILABLE_ENTRIES` and `CONFLICT_ENTRIES`; the other reason lists are not covered by it).
- `services/api/src/errors.test.ts` ("sensitive text in a thrown error") mounts test routes that throw Cypher text and identifiers and checks the answer carries only the fixed message.
- `services/api/src/response-sweep.test.ts` checks that no response holds a Neo4j element id.

#### Codes

| Code | HTTP | Retryable | Message |
|---|---|---|---|
| `QUERY_BUDGET_EXCEEDED` | 422 | yes | Refine your filters to continue. |
| `QUERY_TIMEOUT` | 504 | yes | The source did not answer in time. Try again or refine your filters. |
| `SOURCE_UNAVAILABLE` | 503 | per reason (below) | per reason (below) |
| `SOURCE_BUSY` | 503 | yes | The data source is busy. Try again shortly. |
| `RATE_LIMITED` | 429 | yes | Too many requests. Try again shortly. |
| `UNAUTHENTICATED` | 401 | no | Sign in to continue. |
| `ACCESS_DENIED` | 403 | no | You do not have access to this. (a reason may add its own sentence) |
| `CURSOR_INVALIDATED` | 409 | no | This page of results is no longer valid. Start again. |
| `PARTIAL_RESULT` | 206 | yes | Some results could not be loaded. |
| `EVIDENCE_NOT_AVAILABLE` | 404 | no | The evidence for this item is not available. |
| `CONFLICTED_VIEW_VERSION` | 409 | no | This view was changed elsewhere. Reload to continue. |
| `CONFLICT` | 409 | per reason | This item was changed elsewhere. Reload to continue. |
| `EXPORT_FAILED` | 500 | yes | The export could not be created. |
| `ASK_UNSUPPORTED` | 422 | no | This question is not supported. |
| `ASK_INTENT_INVALID` | 422 | no | The values of the question do not fit what Ask can run. |
| `EVIDENCE_UNAVAILABLE` | 503 | no | Evidence packs are not available. |
| `INVALID_REQUEST` | 400 | no | The request is not valid. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | no | The request content type is not supported. |
| `NOT_FOUND` | 404 | no | Not found. |
| `INTERNAL_ERROR` | 500 | no | Something went wrong. Quote the trace ID if you contact support. |
| `SOURCE_MISMATCH` | 400 | no | The request mixes more than one source. |
| `AUDIT_UNAVAILABLE` | 503 | yes (no when `details.sent` is present) | The action could not be recorded, so nothing was returned. |
| `EVIDENCE_PACK_DAMAGED` | 500 | no | This evidence pack no longer matches what was stored, so it was not returned. |
| `CONTINUATION_UNAVAILABLE` | 409 | no | This step is no longer waiting for your decision. |

A code with a reason table answers the code's HTTP status and the sentence of that reason in place of the generic message.

#### `SOURCE_UNAVAILABLE` reasons

All are 503 with `details.reason`, and `details.retryAfterMs` when the wait is known.

| Reason | Retryable | Message |
|---|---|---|
| `unreachable` | yes | The source did not answer. Try again shortly. |
| `authentication` | no | The source refused the login. Ask an administrator. |
| `refused` | no | The source does not allow this read for the login. |
| `index-unavailable` | no | A needed index is not there, so the read was not run. |
| `index-building` | yes | A needed index is still building, so the read is slow. Try again later. |
| `index-failed` | no | A needed index failed, so the read was not run. |
| `index-list-unreadable` | no | The source's indexes could not be listed, so the read was not run. |
| `repeated-timeouts` | yes | The source has timed out repeatedly and is being left to recover. Try again shortly. |
| `run-source-unavailable` | no | The source cannot be read for this run. |

#### Other reasons

| Code | Reasons (each has its own fixed sentence in `error-table.ts`, except `RATE_LIMITED` `busy`, `locked` and `throttled`, which answer the generic sentence) |
|---|---|
| `CONFLICT` (22) | `status-change-not-allowed`, `investigation-read-only` (adds `details.status`), `source-changed` (adds `details.sourceState`: `repointed` or `removed`), `pattern-name-taken`, `pattern-changed`, `pattern-unavailable`, `lookup-running` (retryable), `lookup-approval-expired` (adds `approvalMinutes`), `lookup-approval-used`, `lookup-changed`, `run-in-progress` (adds `runId`), `record-no-longer-valid`, `run-not-ended` (retryable), `already-saved` (adds `savedListId`, `savedAt`), `pack-id-taken` (retryable), `pack-binding-changed`, `read-access-changed` (retryable), `setting-pinned`, `setting-no-provider`, `setting-not-configured`, `connection-test-running` (retryable), `connection-test-too-soon` (retryable, adds `retryAfterMs`) |
| `ACCESS_DENIED` (11) | `access-changed`, `export-source-changed`, `ai-off`, `role-not-allowed`, `summary-refused`, `export-not-allowed`, `lookup-not-allowed`, `pack-access-changed`, `pack-source-changed`, `lookup-result-withheld`, `pattern-not-allowed` |
| `CONFLICTED_VIEW_VERSION` (1) | `read-showed-nothing`: the draft being saved was made from a read that showed nothing of the source, which shows something now |
| `QUERY_BUDGET_EXCEEDED` (1) | `ranked-read-too-costly`, with `details.offer`: `narrow-relationship-types` or `unranked-expand`. A page size above a maximum answers this code with `details.maxPage` and no reason. Path reads add `maxHops` and `pathResultsCap`. |
| `ASK_UNSUPPORTED` (1) | `not-in-this-edition` (the name is historical: it means the extension code is not loaded in this process) |
| `EVIDENCE_UNAVAILABLE` (4) | `not-in-this-edition`, `not-configured`, `key-not-configured`, `store-not-configured` |
| `RATE_LIMITED` (3) | `busy`, `locked`, `throttled` (the sign-in routes); the per-source request limit answers with `details.retryAfterMs` and no reason |
| `INVALID_REQUEST` (28) | `export-too-large`, `export-view-changed`, `pack-too-large`, `pattern-limit`, `pattern-personal-condition` and `pattern-masked-condition` (both add `details.property`), `file-query-text`, `file-query-intent`, `file-query-values`, `file-query-result`, `file-query-masked`, `file-query-restricted`, `continue-invalid`, `ai-notes-full`, `ai-notes-entry-too-large`, `draft-over-read-limit`, `lookup-entity-not-taken`, `lookup-nothing-to-send`, `lookup-approval-invalid`, `agent-source-mismatch`, `view-image-refused`, `password-too-short`, `password-too-long`, `password-too-common`, `code-not-correct`, `password-not-correct`, `enrolment-expired`, `sign-in-failed`. A plain validation failure carries no reason. |

#### `details` fields

Allowed keys per code (`ERROR_DETAIL_KEYS`):

| Code | Keys |
|---|---|
| `QUERY_BUDGET_EXCEEDED` | `maxPage`, `maxHops`, `pathResultsCap`, `reason`, `offer` |
| `QUERY_TIMEOUT` | `timeoutMs` |
| `SOURCE_UNAVAILABLE`, `RATE_LIMITED` | `reason`, `retryAfterMs` |
| `PARTIAL_RESULT` | `retained`, `requested` |
| `CONFLICT` | `reason`, `status` (`closed` or `archived`), `sourceState`, `approvalMinutes`, `runId`, `savedListId`, `savedAt`; each extra key is kept only for its own reason |
| `INVALID_REQUEST` | `reason`; `maxEntities`, `maxRelationships`, `maxAggregates`, `exceeded` (`entities`, `relationships` or `aggregates`) only for `export-too-large` and `pack-too-large`; `property` only for `pattern-masked-condition`, which always names it, and `pattern-personal-condition`, which has none when the stored definition no longer reads |
| `ACCESS_DENIED` | `reason`; `dispatched` for `lookup-result-withheld` only |
| `CONFLICTED_VIEW_VERSION`, `ASK_UNSUPPORTED`, `EVIDENCE_UNAVAILABLE` | `reason` |
| `AUDIT_UNAVAILABLE` | `sent`, and `dispatched` (`no`, `unknown` or `yes`) only when `sent` is true |
| every other code | none |

#### When a read's audit record cannot be stored

A source read is refused, and its result not returned, when its audit event cannot be durably written: `503 AUDIT_UNAVAILABLE`. An outside lookup that has already been sent answers with `details.sent` (and `dispatched`) so the client can tell. See [docs/audit-events.md](audit-events.md).

### Conventions

#### Authentication outcomes

| Situation | Answer | Code that does it |
|---|---|---|
| No person on a `principal` route | `401 UNAUTHENTICATED` | `services/api/src/identity/request-principal.ts`, before the body is read |
| A person with no role on a route that does not declare `withoutRole` | `403 ACCESS_DENIED` | same file; only `GET /v1/me` and `POST /v1/auth/logout` declare `withoutRole` |
| A request refused by the origin, proof or transport checks | `403 ACCESS_DENIED` | `identity/request-checks.ts`; see "Request checks" |

Each refusal queues an `access.denied` audit event, except a `GET /v1/me` that carries no credential ([audit events](audit-events.md)). With no `auth.mode` in the settings, the resolver returns the one local person, who has a role (administrator); there is no sign-in and the request checks below are off. Where a mode is set, a person reads a source only with a grant for it ([docs/grants.md](grants.md)); a role limits what a source holds only through the `hidden_types` rules of the mapping ([docs/identity.md](identity.md), [restricted types](#restricted-types)). With single sign-on, a person with no mapped role has no role and reads nothing.

#### Permission declarations

Every route declares `config: { permission: 'public' | 'principal' }`, with optional flags `withoutRole`, `changesOnRead`, `refuseFirst`, `navigation` and `signIn`, and an optional `capability`, what the person's role must hold (`save`, `export` or `ai`): a person without it is refused before the handler runs (`services/api/src/permissions.ts`, `identity/route-capabilities.ts`). `services/api/src/permissions.test.ts` reads the registered routes of a built application and fails on a route with no declaration or an unknown value. It also asserts that `/healthz`, `/readyz` and `/v1/auth/sign-in` are public, that `/v1/me`, `/v1/watchlists`, `/v1/lookup/destinations` and `POST /v1/sources/:id/test` are principal, and that no route url contains `*`.

#### Request checks (sign-in modes only)

When `auth.mode` is `user_based` or `sso`, `services/api/src/identity/request-checks.ts` and `ee/auth/src/request-proof/check.ts` run on every request before the route:

- Connection: the request must arrive over loopback http at the configured host, or over TLS, or through a trusted proxy that sends `x-forwarded-proto: https`. Otherwise `ACCESS_DENIED`.
- Principal routes with a session cookie: `Origin`, when present, must equal the public origin, and `Sec-Fetch-Site`, when present, must be `same-origin` or `none`.
- Non-safe methods (POST, PUT, DELETE) need `Origin` equal to the public origin and an `X-Neburyx-Proof` header equal to the session's proof. `GET /v1/me` returns the proof in its own `x-neburyx-proof` response header.
- A safe method needs the proof only on a `changesOnRead` route (`GET /v1/exports/:id/download`, `GET /v1/evidence-packs/:id`, `GET /v1/evidence-packs/:id/download`).
- `navigation` routes (`GET /v1/source-links/:ref`) skip the proof, because a link is followed by the browser; a request another site started is answered `404` (an HTML refusal page for a browser, JSON when only JSON is accepted).
- Public sign-in POST routes need the pre-session cookie, `Origin` and `x-neburyx-proof`; the pre-session facts come from `GET /v1/auth/sign-in` sent with `x-neburyx-proof-request: 1`.

Every refusal is `ACCESS_DENIED` with an `access.denied` event for an anonymous actor. No CORS plugin is registered: a page from another origin cannot read an answer, and the checks above refuse its writes.

#### Response headers

| Header | When |
|---|---|
| `x-trace-id` | Every answer. |
| `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'` (appended to any CSP already set), `Cache-Control: no-store` on every `/v1` answer | Only when a sign-in mode is on (`setHeaders` at `onRequest` and `onSend`). |
| `Strict-Transport-Security: max-age=31536000` | A sign-in mode is on, the public address is https and the transport is acceptable. |
| `Cache-Control: no-store` | Always on export file downloads and on sign-in answers. |
| `Retry-After` | `RATE_LIMITED` and `SOURCE_UNAVAILABLE` with a known wait. |
| `Idempotent-Replay: true` | A replayed idempotent answer. |
| `ETag` | Where the route table says "answers `ETag`". |

No compression plugin is registered.

#### Pagination and cursors

| Rule | Value | Code |
|---|---|---|
| Default `limit` | 25 | `DEFAULT_INVESTIGATION_LIST_LIMIT`, `DEFAULT_PATTERN_LIST_LIMIT`, `DEFAULT_VIEW_PAGE`, `EVIDENCE_PACK_LIST_DEFAULT_LIMIT`; chat list uses the investigation constants |
| Maximum `limit` | 100 | the matching `MAX_*` constants |
| `limit` syntax | digits only, at least 1 | a value that is not a whole number or is below 1 answers `INVALID_REQUEST` |
| `limit` above the maximum | `422 QUERY_BUDGET_EXCEEDED` with `details.maxPage` | never clamped |
| `cursor` | at most 2,048 characters | |
| Paged routes | `GET /v1/investigations`, `/v1/views`, `/v1/investigations/:id/views`, `/v1/patterns`, `/v1/evidence-packs`, `/v1/investigations/:id/evidence-packs`, `/v1/assistant/threads` | `GET /v1/sources` and `GET /v1/watchlists` are not paged and refuse query parameters |

A page cursor (`services/api/src/gate/cursor/codec.ts`) is `v1.<base64url payload>.<base64url HMAC-SHA256>`. The payload is signed, not encrypted, and holds: source (or null), person, policy version, filter hash, sort, target, target version, expiry and position. A cursor expires 30 minutes after it is made (`CURSOR_TTL_MS`). Verification checks the base64url form, the MAC (timing-safe), the schema, the expiry, and that every binding field equals the current request's. `limit` is not bound. Any failure answers `409 CURSOR_INVALIDATED` with no detail. A cursor is therefore valid only for the same person, source, filters, sort and policy version.

`NEBURYX_CURSOR_KEY` is a base64 value of at least 32 bytes (`services/api/src/config.ts`; an invalid value is a configuration error and the start fails). It is optional. When it is unset, `services/api/src/start.ts` logs the warning `cursor.key_not_set` and uses 32 random bytes: cursors and Ask continue tokens then do not survive a restart and are not valid across two copies of the API. The same material derives the signing key for Ask continue tokens and summary tokens, and the key of the hashes the audit keeps of an outside lookup's payload and of the identities `source rebind` moved (`services/api/src/ask/signing-key.ts`); those hashes stop comparing with earlier ones when the key changes. [docs/install.md](install.md) shows how to make one; [docs/run-locally.md](run-locally.md) covers the development file.

#### Field limits

Lengths count Unicode code points.

| Field | Limit | Where |
|---|---|---|
| Investigation title | 200 | `MAX_TITLE_LENGTH`, `packages/contracts/src/investigations.ts` |
| Case reference | 100 | `MAX_CASE_REF_LENGTH` |
| Notes (investigation draft and view) | 10,000 | `MAX_NOTES_LENGTH` |
| Named view name | 120 | `MAX_VIEW_NAME_LENGTH`, `views.ts` |
| Saved pattern name | 1 to 100 after trimming; 200 patterns per source | `PATTERN_LIMITS`, `pattern.ts` |
| Investigation list text filter `q` | 2 to 200 | `MIN/MAX_LIST_TEXT_LENGTH` |
| Search text | 1 to 200; type-ahead text from 2 | `MIN/MAX_SEARCH_TEXT_LENGTH`, `MIN_TYPEAHEAD_TEXT_LENGTH`, `search.ts` |
| Ask question | at most 1,000, not blank | `ASK_QUESTION_MAX_CODE_POINTS` |
| Filter values per condition | 20; each at most 256 | `MAX_FILTER_VALUES`, `MAX_FILTER_TEXT` |
| Draft document | 1,048,576 bytes | `MAX_DRAFT_DOCUMENT_BYTES` |
| Export | 300 entities, 300 stored relationships, 100 aggregates (derived relationships count with aggregates); over it: `INVALID_REQUEST` `export-too-large` with the limits in `details` | `services/api/src/exports/limits.ts` |
| Idempotency key | 16 to 64 of `A-Z a-z 0-9 _ -` | `IDEMPOTENCY_KEY_PATTERN` |
| `If-Match` | a quoted whole number, `"1"` to `"9999999999"` | `ifMatchSchema` |

#### Request body limits

| Route | Limit |
|---|---|
| Every route by default | 1,048,576 bytes (the Fastify default; the application does not override it). A larger body answers `400 INVALID_REQUEST`. |
| `PUT /v1/investigations/:id/draft` | 4,198,400 bytes (`4 x MAX_DRAFT_DOCUMENT_BYTES + 4096`) |
| `POST /v1/investigations/:id/exports` | 1,048,576 bytes |
| `POST /v1/investigations/:id/evidence-packs` | 12,582,912 bytes (12 MiB), for the view picture |
| `POST /v1/auth/local/login`, `/v1/auth/local/mfa`, `/v1/auth/local/links/redeem`, `/v1/auth/links/verify`, `POST /v1/me/password` | 8,192 bytes each |

#### Idempotency

Seven routes require an `Idempotency-Key` header, checked in code (`idempotencyKeyOf` in `app.ts`, and `idempotent:` in the extension routes):

`POST /v1/templates/:id/run`, `POST /v1/patterns/run`, `POST /v1/patterns/:id/run`, `POST /v1/investigations/:id/exports`, `POST /v1/summary`, `POST /v1/agent/investigations/:id/runs`, `POST /v1/investigations/:id/evidence-packs`.

A missing or malformed key answers `INVALID_REQUEST`. An extension idempotent route also refuses any query string. The rules (`services/api/src/exports/idempotency.ts`, `db/exports-repository.ts`, migrations `0014-export-idempotency.sql` and `0043-replayed-refusals.sql`):

| Rule | Behaviour |
|---|---|
| Scope | One row per (person, key). |
| Fingerprint | SHA-256 of method, path, query, the canonical JSON of the body and the identity hash of the source's configuration (address and database). |
| Retention | 24 hours (`interval '24 hours'`); older rows are deleted at start and by `deleteStaleIdempotent`. |
| Same key, same fingerprint, finished | The stored status and body are replayed with `Idempotent-Replay: true`. First the caller's access is checked again and the policy version must match (`CONFLICT` otherwise). Once the source is lost or gone the answer is `NOT_FOUND`, whatever was stored (a call refused the source from the start stays as answered, its `NOT_FOUND` made anew with no `Idempotent-Replay` header); once something else a stored success needs is lost it is `ACCESS_DENIED`; a loss of access is recorded `denied`. A replay of a stored success records a `request.replay` audit event before it is sent. A stored refusal is sent again while the policy version matches, and one of access records its `denied` event again. |
| Same key, different fingerprint | `CONFLICT`; `NOT_FOUND`, recorded, where the source is not readable or not configured. |
| Hidden types | Where the decision restricts a type, a stored success is replayed only where its route says it holds IDs and facts (pack capture, agent start, a case summary refused for the number of references alone, which read nothing), or where everything it was made from reads again through the gate: a run answer that states no figure over elements it does not list (a count of the matches it lists is not one), an export's file record (the file's references) and a case summary (the references of the request). Otherwise `CONFLICT`, recorded. A check the source gives no answer to is that read's error, and the key is kept. |
| Same key while the first call is running | `CONFLICT`. A running row older than 15 minutes counts as abandoned and is taken over. |
| What is stored | Success answers and 4xx application errors. Answers with status 500 or above, and `RATE_LIMITED`, are forgotten, so a retry runs again; the one exception is `POST /v1/investigations/:id/exports`, where a `RATE_LIMITED` answer is stored and replayed (`services/api/src/app.ts`). |
| Not kept by route | `POST /v1/summary` does not keep a `failed` or `timeLimit` answer; `POST /v1/agent/investigations/:id/runs` forgets the key when its answer could not be stored. |

#### Concurrency

| Mechanism | Routes | Failed check answers |
|---|---|---|
| `If-Match: "<n>"` | the draft save, the four view writes, `DELETE /v1/investigations/:id`, `DELETE /v1/patterns/:id` (see the table) | draft and view writes: `409 CONFLICTED_VIEW_VERSION`; investigation and pattern delete: `409 CONFLICT` |
| `expectedVersion` in the body | `PUT /v1/investigations/:id`, `POST .../status`, `POST .../restore`, `PUT /v1/patterns/:id` | `409 CONFLICT` |
| `expectedInvestigationVersion` in the body | `POST /v1/investigations/:id/views`, required together with `title` | `409 CONFLICT` |
| `version` in the body | `POST /v1/investigations/:id/draft/ai-notes` | `409 CONFLICTED_VIEW_VERSION` |
| `ETag: "<version>"` | the routes marked "answers `ETag`" | n/a |
| `ETag: "<config hash>"` and `If-None-Match` | `GET /v1/sources/:id/profile` | 304 when equal |

Read limits (two reads per person, 32 per source, the wait for a slot) and the request rate (`requests_per_minute`, default 120 over a sliding 60 seconds, per person per source; `services/api/src/rate/request-limiter.ts`, `mapping/budgets.ts`) are described in [docs/concurrency.md](concurrency.md). Over the rate: `429 RATE_LIMITED` with `details.retryAfterMs` and `Retry-After`.

#### Role limits in code

The role checks are the table under [What each role may do](#what-each-role-may-do). Nothing else in a route depends on the role; beyond the mask of `pii` values ([masking](#masking)) and the types a `hidden_types` rule hides ([restricted types](#restricted-types)), roles do not limit which data a person reads.

#### Streaming

Only `POST /v1/assistant/turns` streams (`services/api/src/profile/stream.ts`, `ee/ask/src/assistant/turn-route.ts`, `packages/contracts/src/assistant-turn.ts`). A request with `Accept` containing `application/x-ndjson` gets status 200, `content-type: application/x-ndjson`, `cache-control: no-store` and `x-accel-buffering: no`, and one JSON object per line:

| Line | Shape |
|---|---|
| progress | `{ "event": "step", "n": 1..60, "phase": "routing" \| "reading-view" \| "reading" \| "read-done" \| "answering", "tool"?, "label"?, "subject"?, "kind"?, "read"? }` |
| last, success | `{ "event": "answer", "answer": … }` |
| last, failure | `{ "event": "error", "code", "message", "retryable", "traceId", "details"? }` (the same envelope fields as an error body) |

The route declares the `step` event and a time limit of 660,000 ms (`ASSISTANT_STREAM_MAX_MS`); after it an `error` line with `QUERY_TIMEOUT` is written and the stream ends. A failure before the first line is a normal HTTP error. An event the route did not declare, or one of the reserved names `answer` and `error`, ends the stream with an `INTERNAL_ERROR` line. Closing the connection cancels the turn. Without that `Accept` header the same route answers one JSON body.

#### Edition and availability

The value of `edition` in `GET /v1/me` gates no route ([The seams](#the-seams-and-how-ee-plugs-in), [docs/ai-preview.md](ai-preview.md)). The Ask, summary and assistant routes are present where `NEBURYX_ASK_API_KEY` (or `NEBURYX_ASK_API_KEY_FILE`) is set; `NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED` and `NEBURYX_ASSISTANT_ENABLED` (`on` or `off`, default `on`) switch each feature, and `NEBURYX_AGENT_ENABLED` the agent. A switched-off feature answers `403 ACCESS_DENIED` with reason `ai-off`. Evidence packs need `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` and `NEBURYX_EVIDENCE_STORE_DIR`; without them their routes answer `503 EVIDENCE_UNAVAILABLE` with a reason. `GET /v1/ai/status` reports what is available now.

## Cancellation and long-running work

Every call that reads a source runs inside its request: there is no job table of the application and no server-sent progress stream; the assistant's turn streams its steps as NDJSON over the one request. A read is bounded by the source's transaction timeout (5 seconds by default, 10 at most; [query timeout](query-timeout.md)), by one request deadline of 10 seconds shared by all the reads of a request (the check of stored items for a person from whom a type is hidden has 30 seconds in all), and by the read slots described under [Configuration and operations](#configuration-and-operations).

- **Cancel.** The browser aborts the request; the API sees the connection close before an answer was written. A read waiting for a slot leaves the queue; a running read has its session closed at once, with no rollback first, and ends as cancelled; the pages of a multi-type expansion not yet read are not read. The audit records the read as failed with the reason `cancelled`. The server-side transaction timeout is the guaranteed stop; no time is promised for the source to stop sooner ([Cancelling a request](cancellation.md), which lists what was tested and what was not).
- **The driver does not retry.** A read runs in an explicit read transaction (`session.beginTransaction({ timeout })` on a session opened with `defaultAccessMode: READ`), not a managed `executeRead` function, because managed functions retry on transient errors and could double the cost of a timed-out query.
- **Client state survives.** A cancelled or failed read leaves the loaded graph, filters and paging progress as they were; the cancellation suite checks the whole client state before and after ([`tools/cancellation-suite`](../tools/cancellation-suite/README.md)).
- **Work that outlives a request** is of three kinds: the in-process maintenance tasks (see [Configuration and operations](#configuration-and-operations)), agent runs, which are server-side runs with their own record that the client polls (see [Agent runs](#agent-runs)), and the assistant's streamed turn (NDJSON over the one request). No other work outlives its request.

## Configuration and operations

Settings are environment variables, plus one mapping file named by `NEBURYX_CONFIG`. A bad value stops the start. The error names the key, never the value (`ConfigError`, exit 1). [configuration](configuration.md) is the reference for the mapping file; the tables here list what the code reads.

### Core settings

| Setting | Meaning | Default | Read in |
|---|---|---|---|
| `DATABASE_URL` | app role connection string, `postgres://` or `postgresql://` | required | `config.ts` |
| `NEBURYX_HOST` | listen address | `127.0.0.1` (the image sets `0.0.0.0` and `NEBURYX_CONTAINER=true`) | `config.ts` |
| `NEBURYX_PORT` | listen port, 1 to 65535 | `8080` | `config.ts` |
| `NEBURYX_WEB_ROOT` | folder with the built web app; must hold a readable `index.html` | `apps/web/dist` (the image sets `/app/web`) | `config.ts`, `start.ts` |
| `NEBURYX_CONFIG` | the mapping file; unset means no sources | unset | `config.ts` |
| `NEBURYX_CURSOR_KEY` | base64 of at least 32 bytes, for cursors, tokens and the audit's keyed hashes | a random key per start | `config.ts`, `start.ts` |
| `NEBURYX_EXPORT_DIR` | absolute folder for export files (made with mode 0700, files 0600) | `/data/exports` | `config.ts` |
| `NEBURYX_WATCHLISTS_FOLDER` | folder of watchlists, read once at start | unset | `config.ts` |
| `NEBURYX_LOOKUP_CONFIG` | file for external lookups | unset | `config.ts` |
| `NEBURYX_DATABASE_CONNECT_TIMEOUT_MS` | database connect time, 1,000 to 120,000 | `10000` | `db/connect-timeout.ts` |
| `NEBURYX_READINESS_LIMIT_MS` | time `/readyz` may take to ask Postgres, 500 to 60,000 | `2000` | `health/readiness.ts` |
| `NEBURYX_CONTAINER` | `true` marks a container for the exposure warning | unset (set in the image); `/.dockerenv` also counts as a container | `exposure.ts` |
| `NEBURYX_PROFILE` | `community` or `enterprise`; any other value is refused. `enterprise` needs `ai.preview: true` in the mapping, and the reverse, or the start is refused. | `community` | `profile/switch.ts`, `start.ts` |
| `NEBURYX_DEV` | `1` turns on dev reload; any other non-empty value is refused | unset | `config.ts` |
| `DATABASE_MIGRATION_URL`, `DATABASE_APP_ROLE` | migration login and the app role to grant; read by `neburyx migrate` only | required there | `migrate/config.ts` |
| Per-source login variables | the names come from `auth.username_env` and `auth.password_env` of each source in the mapping | none | `sources/credentials.ts` |
| Lookup login variable | named by `destination.credentialEnv` | none | lookup config |
| Authenticator key | the variable named by `auth.totp_key_env` | none | identity extension |

### Audit settings

[audit-events](audit-events.md) describes the pipeline. Every source read waits for its audit row to be stored, and a read whose row cannot be stored answers `AUDIT_UNAVAILABLE` (503). The start-up probe `auditStore.probe()` stops the start if the store cannot take a write. The store refuses a database whose `synchronous_commit` is `off` and sets it on for its own connections.

| Setting | Meaning | Default | Range |
|---|---|---|---|
| `NEBURYX_AUDIT_QUEUE_SIZE` | events held for the queued path | `1000` | 1 to 100,000 |
| `NEBURYX_AUDIT_RETRY_LIMIT` | retries of a failed write | `3` | 0 to 10 |
| `NEBURYX_AUDIT_RETRY_WAIT_MS` | wait between retries | `500` | 10 to 60,000 |
| `NEBURYX_AUDIT_WRITE_TIMEOUT_MS` | one write's time limit | `5000` | 100 to 60,000 |
| `NEBURYX_AUDIT_RETENTION_DAYS` | days the audit trail and the pattern history are kept; set, the console cannot change it | `365` | 90 to 2,147,483,647 |
| `NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES` | earlier seal signing keys, comma-separated | unset | at most 15 |
| `NEBURYX_AUDIT_SIGNED_FROM` | first day on which every seal was signed | unset | `YYYY-MM-DD`, not after today |
| `NEBURYX_AUDIT_BATCH_WAIT_MS` | time a read's event waits to be grouped with others | `2` | 0 to 100 |
| `NEBURYX_AUDIT_BATCH_ROWS` | rows in one grouped write | `64` | 1 to 500 |
| `NEBURYX_AUDIT_SINKS` | list of `postgres`, `stdout`; must include `postgres` | `postgres` | |

Read in `services/api/src/audit/settings.ts`. On shutdown the audit queue gets 1,500 ms to drain (`AUDIT_STOP_LIMIT_MS`).

### AI and evidence settings

Ask, the summary and the assistant start where a provider key is set; the agent needs no key. Evidence packs start with their own two settings. None depends on `NEBURYX_PROFILE`.

| Setting | Meaning | Default |
|---|---|---|
| `NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE` | provider key; with none, Ask, the summary and the assistant do not start and a bad on/off value is ignored | unset |
| `NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED`, `NEBURYX_ASSISTANT_ENABLED` | `on` or `off`, read only when a key is set | `on` |
| `NEBURYX_AGENT_ENABLED` | `on`, `off`, or unset; unset loads the extension but leaves the agent to its own checks | unset |
| `NEBURYX_ASK_PROVIDER` | only `anthropic` | `anthropic` |
| `NEBURYX_ASK_CLASSIFICATION_MODEL` | model Ask's classifier calls | `claude-haiku-5-5` |
| `NEBURYX_ASK_MAPPING_FOLDER` | absolute path of the operator's Ask folder; required when Ask is on | unset |
| `NEBURYX_ASK_TIMEOUT_MS` | 1,000 to 600,000 | `60000` |
| `NEBURYX_ASK_MAX_RETRIES` | 0 to 5 | `0` |
| `NEBURYX_ASK_MAX_TOKENS` | 1 to 32,768 | `8192` |
| `NEBURYX_ASK_EFFORT` | | `medium` |
| `NEBURYX_AI_CACHE`, `NEBURYX_AI_CACHE_TTL` | prompt cache switch and lifetime | `on`, `5m` |
| `NEBURYX_AI_MAX_SLOT_SHARE` | share of a source's read slots AI reads may hold, above 0 and up to 1 | `0.5` |
| `NEBURYX_SUMMARY_*`, `NEBURYX_ASSISTANT_*`, `NEBURYX_AGENT_*` | model, timeouts, call and step limits, token limits, retention days | see [ai-preview](ai-preview.md) |
| `NEBURYX_SUMMARY_TOKEN_KEY_FILE`, `NEBURYX_SUMMARY_TOKEN_KEY_PREVIOUS_FILE` | 64 hex characters, mode 0600; the summary is unavailable without the first | unset |
| `NEBURYX_ASSISTANT_TRACING` | `on` or `off`; see "Logging, tracing and metrics" | `off` |
| `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` | Ed25519 PKCS#8 PEM, readable by the owner only; signs evidence packs and, where sign-in is on, audit seals (unsigned without it) | unset |
| `NEBURYX_EVIDENCE_STORE_DIR` | existing writable folder for packs; both evidence settings are required together | unset |

Verified defaults in code: summary model and assistant model `claude-sonnet-5-5`; summary total timeout 180,000 ms, 5 calls, 300 elements, 4,000 output tokens, 25,000 input tokens, 30 days of run retention; assistant timeout 60,000 ms, 7 calls, 4 steps, 5 pages, 1,000,000 screening comparisons, 3 context turns, 30 days of run retention; agent run limits 40 reads, 60,000 ms, 20 steps, 2,000 rows, 2,000 references, wait expiry 600,000 ms, heavy step percent 25. Ceilings and the full list are in [ai-preview](ai-preview.md).

### Settings in the mapping file

These live in the mapping, not in the environment (details in [configuration](configuration.md) and [mapping-guide](mapping-guide.md)):

| Key | Default |
|---|---|
| `retention.deleted_investigations_days` | 30 (1 to 365); unset here, the console value |
| `retention.exports_days` | 7 (1 to 365); unset here, the console value |
| `retention.evidence_packs_days` | none (1 to 36,500) |
| `budgets.*` per source | the next section |
| `auth.mode`, `auth.session`, `auth.lockout`, `auth.sign_in_limits`, `auth.break_glass.allowed_cidrs`, `server.public_url`, `server.trusted_proxies` | see [identity](identity.md) |
| `ai.preview` | with `NEBURYX_PROFILE=enterprise` only |

The evidence purge needs an app login that is neither the table owner nor a member of its owner role.

### Health

| Route | Answer |
|---|---|
| `GET /healthz` | `200 {"status":"ok"}`. Nothing is checked. |
| `GET /readyz` | `200` when ready, `503` when not ready |

`/readyz` returns a strict object (`packages/contracts/src/ready.ts`):

```json
{
  "status": "ready",
  "checks": { "database": "ok", "migrations": "ok", "auditAppend": "ok" },
  "sources": { "reachable": 0, "unreachable": 0, "unknown": 0 },
  "audit": { "written": 0, "failed": 0, "dropped": 0, "queued": 0 },
  "auditPartitions": { "usable": 3, "status": "ok" },
  "auditRetention": { "status": "off", "blockedMonths": null }
}
```

- `status` is `ready` or `not_ready` and depends on `checks` only. `database` is `ok` or `unreachable`. `migrations` is `ok`, `pending` or `unknown`.
- The route asks Postgres on each call, within `NEBURYX_READINESS_LIMIT_MS`. With the extension loaded, `migrations` stays `pending` until every extension file is applied.
- `sources` holds counts only, from the cached ping. No source ID appears, and the probe never reads a source.
- `audit` counts are per process and never decide readiness.
- `auditRetention` says what the last removal of old audit months did ([retention](audit-storage.md#retention)). It never decides readiness.
- Both routes are public and are not counted by the request limiter. The compose `api` health check calls `/readyz` every 5 s.

A cached source ping runs every 30 s (`PING_INTERVAL_MS`), never two at once, with an unreferenced timer. It stores no check row. The state of a source comes from the newest stored `source_checks` row that reached the source and matches this copy's identity and mapping hash ([source-state](source-state.md)). Log events: `source.ping_outcome`, `source.sign_in_refused`, `source.first_contact_check`, `source.ping_overlap`.

### Limits

All limits are per API process. A restart clears them. Defaults and ceilings are per source in the mapping's `budgets` (`mapping/budgets.ts`):

| Limit | Default | Ceiling or range |
|---|---|---|
| Read slots per person (`user_concurrency`) | 2 | 8 |
| Read slots per source (`source_concurrency`) | 32 | 256 |
| Wait for a slot (`queue_wait_ms`) | 2,000 ms | 5,000 |
| Source query time (`timeout_ms`) | 5,000 ms | 10,000 |
| Page size (`default_page`, `max_page`) | 25, 50 | `max_page` 50; `default_page` at least 10 |
| `max_hops` | 4 | |
| `path_results_cap` | 25 | |
| `heavy_op_threshold` | 500 | |
| `max_value_bytes` | 1,024 | 16,384 |
| Requests per minute per person and source (`requests_per_minute`) | 120 | at least 1; sliding 60 s window; a refused request is not counted |
| Breaker trip (`breaker_failures` in `breaker_window_ms`) | 5 in 60,000 ms | 1 to 100; 1,000 to 600,000 ms |
| Breaker cool-down (`breaker_cooldown_ms`) | 30,000 ms | 1,000 to 600,000 |

- A lease on a slot frees itself at the time left to the request deadline (at most 10,000 ms) plus the source's `timeout_ms`.
- `NEBURYX_AI_MAX_SLOT_SHARE` is applied when the extension is loaded. An AI read over its share waits. A pool always lets one AI read hold a slot (`max(1, floor(share * limit))`).
- The breaker opens after the failures, holds for the cool-down, then lets one trial through. See [concurrency](concurrency.md), [circuit-breaker](circuit-breaker.md), [cancellation](cancellation.md) and [query-timeout](query-timeout.md).

**Number of API copies.** The slots, request counts, breaker, sign-in state, the cursor key (unless `NEBURYX_CURSOR_KEY` is set) and the degree cache are held in one process. Where `auth.mode` is set, run one API process: sign-ins in progress and the request counts would otherwise be counted by each copy separately ([identity](identity.md)). Without sign-in, nothing forbids several copies, and migration and first start are written to cope with them. Each copy then has its own slots, counts and breaker, so a limit applies per copy. Nothing shares them between copies.

### Maintenance tasks

Tasks run in the API process through `graphile-worker` (concurrency 1, a pool of 4). With no task registered there is no queue connection. A duplicate task name or a bad cron expression stops the start.

| Task | Schedule | What it does | Source |
|---|---|---|---|
| `purge-deleted-investigations` | `17 3 * * *` | removes investigations past `purge_after` and the files they left | `jobs/maintenance.ts` |
| `remove-purged-files` | `*/10 * * * *` | removes files named in `file_cleanup` | `jobs/maintenance.ts` |
| `purge-deleted-patterns` | `29 3 * * *` | removes patterns past `purge_after` | `jobs/maintenance.ts` |
| `expire-exports` | `41 3 * * *` | expires old exports, fails stale pending ones, sweeps temporary and orphaned files, deletes old idempotency keys | `jobs/maintenance.ts` |
| `delete-dead-sessions` | `23 3 * * *` | deletes ended sessions | `ee/auth/src/sessions/cleanup-task.ts` |
| `purge-expired-evidence-packs` | `53 3 * * *` | removes packs past `retention.evidence_packs_days` | `ee/evidence/src/extension.ts` |
| `purge-pattern-history` | `53 3 * * *` | removes pattern history past the audit retention | `jobs/pattern-history.ts` |
| `audit-retention` | `47 2 * * *` | where sign-in is on, removes verified audit months past the retention | `ee/audit/src/retention-task.ts` |
| `audit-partitions` | `23 2 * * *`, and at start | makes the audit partitions of the current month and the next two (UTC); an event of a month with no partition cannot be stored | `jobs/audit-partitions.ts` |
| `audit-seals` | `* * * * *`, and at start | where sign-in is on, seals the finished five-minute windows of the audit trail | `ee/audit/src/seal-extension.ts` |

Times are the server's cron time. Other cleanup runs outside the queue:

- An hourly timer in `ee/ask` (also once at start) deletes `summary_runs` and `assistant_runs` older than their retention, and expired `agent_runs`. The application registers it apart from the extension (`loadRunRecordRemoval`), so it runs in every install that has those tables, whatever the AI and evidence settings and with no provider key, under the application login. A failure is logged and never stops the start. Where a retention setting of a feature that is off cannot be read, none of that kind are removed.
- `lookup_approvals` and `assistant_pending_confirmations` rows that are used or expired are deleted when the same person next prepares or decides one.
- Expired agent runs are also removed by the agent's own lifecycle when a run is started or read; tombstones go after 30 days.
- `source_checks` is cut to the newest 50 per source when a check is stored.

### Shutdown

On `SIGTERM` or `SIGINT` (`serve.ts`): the server stops accepting and closes (`app.close()`). After 2,000 ms it closes admission and all connections. At 4,000 ms the process exits 1. The close hooks stop the ping, first-contact checks and the job runner (2,000 ms limit; a cut purge is one rolled-back transaction), wait for jobs, then stop runs, close the gate, stop queues, close the extension stores and the audit store, and close the pool.

### Logging, tracing and metrics

- Logs are structured JSON (pino, level `info`). Request logging is off. The fields `req`, `res`, `err`, `error`, `body`, `query`, `params`, `headers`, `authorization` and `cookie` (and nested forms) are redacted to `[redacted]`. Logs hold no query string, body, header, path value or error text. A failed job logs `{event:'job.failed', task}` only.
- Every response carries `X-Trace-Id`, and the log label for the request ID is `traceId`.
- There is no metrics endpoint, no Prometheus exporter and no OpenTelemetry export in the API or the extension. `ee/ai-runtime/src/tracing-guard.ts` keeps OpenTelemetry export out. The audit log and `/readyz` are the signals.
- Assistant tracing is off. `NEBURYX_ASSISTANT_TRACING=on` passes only `LANGSMITH_TRACING`, `LANGSMITH_API_KEY`, `LANGSMITH_ENDPOINT` and `LANGSMITH_PROJECT` on, and needs tracing `true`, a key and an endpoint. Every other `LANGSMITH_*` and `LANGCHAIN_*` variable is removed from the environment. When it is on, questions, case data and model replies go to that endpoint. A workspace check (`tools/workspace-checks/src/tracing-egress-ci.ts`) guards the default.

### Start-up checks

The API validates in this order and stops at the first failure, with a message that names the problem:

1. environment settings;
2. the web root has a readable `index.html`;
3. the export folder;
4. the watchlists folder (an invalid approved list stops the start);
5. the mapping file (errors carry line and column);
6. identity mode against the build;
7. the lookup file;
8. the profile switch (`NEBURYX_PROFILE` and `ai.preview` together);
9. agent and AI settings, and loading the extension with its slot share;
10. identity configuration;
11. the database: "the database could not be reached" or "the database has not been migrated". The recorded type rules are read here, before anything is written: where the rules the file has for one of its sources differ from the recorded ones, the start stops and names the source (`neburyx type-rules` compares, `neburyx type-rules record` records). Where the database has no table of the record yet, a file with a rule stops the start until `neburyx migrate` has run, and a file without one goes on. A record that is there and cannot be read stops every start. The comparison is made again inside each write of the start and once more before listening, so that rules recorded while the start runs stop it too. A dev reload makes the same comparison before it applies a file. The work the process does on its own for a source (the start-up check, the first check, the ping) makes it before every statement and inside each write of the source's state, where it holds the record until the write is over: a process whose rules are no longer the recorded ones writes nothing of the source and counts no failure for it. Where people sign in, a running process makes it again each time, before it reads, sends or writes anything of a source for a person, and keeps no earlier answer: where the record holds other rules for that source, the request is answered as for a source that cannot be reached, and nothing stored is changed, until the record matches again. Where the record cannot be read, the request fails with `INTERNAL_ERROR` and nothing stored is changed; where only the row of one source cannot be read, the lists over several sources keep that source’s rows, as for one whose rules differ, and answer. Work that is running when the record changes stops at its next check: an agent run ends `failed` (cause `dispatch-error`), never for lost access, and keeps no result; a turn of the assistant sends no further part that holds data and no answer; a case summary being drafted is not given; and an export or evidence pack being made is not kept. `GET /v1/sources` then lists the source as `unavailable` with no mapping summary, test summary or demo case, and with a reason that says the rules differ to an Administrator only; the ping and the first check skip the source and store nothing of it, and the log names it once ([source-state](source-state.md)). `GET /v1/me` still lists the source for a person who may read it, where the record holds other rules or cannot be read, with no `access`, `allowanceTag` or `sourceTag` and with `reusable: false`; the other sources keep theirs, the record is read once for all the sources listed, and the answer is `Cache-Control: no-store`;
12. syncing sources into `sources` (logs `source.identity_changed` when a connection changed);
13. the cursor key warning, the reference key, and the audit probe;
14. extension stores;
15. the gate, then one start-up check per source: a mapping failure stops the start; an unreachable source does not; a check event that cannot be stored stops it;
16. task list;
17. the job runner, the exposure warning (a non-loopback address outside a container), and listening.

A source whose address, database, login names or mapping changed is marked `unknown` until checked. Investigations of a source whose identity changed open read-only, and a write is refused with `CONFLICT` (reason `source-changed`). `neburyx source rebind <source> --confirm <source>` sets the new identity on its investigations in one transaction. No route does this ([source-rebind](source-rebind.md)).

### Neo4j versions

The gate accepts server product `Neo4j Kernel`, versions `5.26.x` and `2026.x.y` (`gate/templates/capabilities.ts`). Any other version makes the source check report `warn` and the source `degraded`, with the reason "The server version is not on the support matrix."; the mapping, degree and write-probe checks are then skipped. Reads are not refused by version. The mapping guide names Neo4j 5.26 LTS and 2026 releases.

Tested by hand and in the benchmarks: Neo4j Enterprise 5.26.32 and 5.26.33 with `neo4j-driver` 6.3.0. On Neo4j Enterprise 2026.11.0 the read-only check and the degree check of the source check were run by hand (`pnpm check:enterprise`, see [release checks](../tools/release-checks/README.md)): the privilege rows of the captured logins equal those of 5.26.32, and the degree probe reads the stored degree with the same db hits for the admin login at 30,000 relationships as at 10; a login that can only read got the same plan on the large node. The Neo4j suites, the supernode suite and the benchmarks have not been run on 2026. The Neo4j suites need an Enterprise server you own and are not in CI: CI runs no Neo4j Enterprise server, because one needs a licence, and reads the captured privilege rows as fixtures. [query-timeout](query-timeout.md) lists what was not verified: a proxy or load balancer, AuraDB, a cluster, timeouts and cancellation on 2026.x through the product, Community through the product, and load beyond the read limit.

### Measured performance

Only these runs exist ([docs/benchmarks](benchmarks/README.md)). Each is one run on one server.

- **Supernode paging** ([supernode](benchmarks/supernode.md)): Neo4j 5.26.32 Enterprise, page size 25, measured without read slots (an earlier build). Worst p95 is 1,480 ms at 100,000 relationships, and the stated target (p95 under 3,000 ms) is met. The first dated page at 100,000 relationships: p50 891 ms, p95 1,096 ms; at 10,000: p50 106 ms, p95 126 ms; at 1,000: p50 44.6 ms, p95 343 ms. The degree preview (labelled `lowerBound`): p50 33.8, 34.5 and 45.1 ms at 1,000, 10,000 and 100,000. A cancel aborted 20 of 20 running reads at each size. Each page matches every relationship of its type before it cuts, so cost grows with size. The cold first request took 1,530 ms.
- **Filtered, ranked and counted reads** (same file, Neo4j 5.26.33), at 100,000 relationships: baseline p50 434 ms, p95 473 ms; ranked by a neighbor property, highest first, p50 560 ms, p95 821 ms; a selective filter p50 196 ms, p95 214 ms; an exact count p50 59 to 67 ms. `ranked_read_max_neighbors` defaults to 100,000 and a ranked read above it is refused before it reads ([ranked-read](benchmarks/ranked-read.md)).
- **Durable audit on reads** ([audit-durable-read](benchmarks/audit-durable-read.md)): 32 reads at once and no source delay. Grouped durable writes (defaults 2 ms and 64 rows) p50 18.46 ms, p95 22.45 ms, 1,720 requests a second; queued writes p50 1.28 ms, p95 2.62 ms, 19,831 requests a second. With a 5 ms source delay: grouped p50 24.21 ms, p95 63.98 ms, 1,112 requests a second; queued p50 22.62 ms, p95 25.01 ms, 1,404 requests a second.
- **AI reads next to manual reads** ([ai-runtime](benchmarks/ai-runtime.md)): a manual expand alone has a median of 60 ms and p95 of 100 ms. With 48 AI requests and `NEBURYX_AI_MAX_SLOT_SHARE` at 0.5 it is the same; without the share it is 780 ms and 1,300 ms.

Not measured: Neo4j 2026.x, other editions, concurrent readers beyond these runs, a cold server, and the supernode suite in CI.

## Security properties and where they are enforced

| Threat | Mitigation | Enforced by, and proved by |
|---|---|---|
| Cypher injection | Built-in templates, or the parameterised read-only queries of the operator's Ask folder, whose text is checked at start (read clauses only) and again by the gate; values only as parameters; every read runs in an explicit read transaction; labels and relationship types are written only from the validated mapping, backtick-quoted | `services/api/src/gate/`; the [fuzz suite](fuzz-suite.md) (no hostile input reaches a statement's text), the [architecture checks](architecture-checks.md) (what a statement may contain) and `tools/ask-safety-suite` (a file query that writes is refused at start, by the gate and, against Neo4j, by the read transaction) |
| Writing to the customer graph | Sessions open with access mode `READ`; the only write is the opt-in write probe, which always rolls back and has no route | `services/api/src/sources/` is the only code that imports the driver; the architecture check on the write probe |
| A read around the gate | One adapter seam, called only by the gate | Architecture check "No way around the gate" |
| Prompt injection through a question or graph data | Ask reads the model's reply as one JSON object with an intent of the operator's folder and text entities, refuses anything else with a fixed sentence, and passes the entities to the source only as parameters; the answer is built by the server from the result; no tool executes code | `ee/ask`; `tools/ask-safety-suite` (an instruction typed into a question runs nothing; a reply that does not fit is refused) |
| Restricted data sent to a model | What each AI feature sends is fixed by its code and listed under [AI features](#ai-features-ask-case-summary-and-the-assistant); property values reach the provider only for the summary and the assistant, masked when the person asked for it, and for a signed-in person unless they had turned masking off, and no setting withholds them; every call is audited before its answer is released, and an answer whose record cannot be stored is discarded | `ee/ai-runtime`; the safety and summary suites pin the exact input the provider receives |
| Cursor tampering or replay | Cursors are HMAC-SHA256 signed, expire after 30 minutes and bind source, person, sort, filters and template version; any mismatch is `CURSOR_INVALIDATED` | `services/api/src/gate/` (cursor codec) |
| Source overload by supernodes | Degree probes before any expansion, page and hop ceilings, transaction timeouts, per-person and per-source read slots, a request rate limit and a circuit breaker; all per process | `services/api/src/seams/`, `services/api/src/rate/`; `tools/concurrency-suite`, the supernode suite |
| Personal data in a view or export | `mask: true` masks the mapping's `pii` fields in the gate's redact stage, in properties and titles; a keyed reference never carries its value | `services/api/src/gate/redact/`; masking on request is the person's choice, and a signed-in person is masked unless they may turn that off and ask for values ([Masking](#masking)) |
| Evidence-pack tampering | `SHA256SUMS` plus a manifest hash; `verify-pack`; append-only storage | `ee/evidence`; `tools/evidence-suite` maps each of the three to named tests. What each does and does not do is under [Tamper protections](#tamper-protections) |
| Audit-log tampering | The application's database login reads `audit_events` and adds events only through `audit_append`, which sets the time; it can read and insert `audit_seals` but not update, delete or truncate it, so a seal it adds is told from a genuine one by the signatures and the log lines that `neburyx verify-audit` checks | The migrations revoke the other rights; chained seals, written when a sign-in mode is set; tests that alter, delete and insert events and expect a mismatch. The table owner can still change the table: a check with the public key or the log lines finds it, within the limits in [Checking the trail](audit-storage.md#checking-the-trail) |
| A read answered without its audit record | A read is answered only after its event is stored; otherwise `AUDIT_UNAVAILABLE` and no data | `services/api/src/audit/`; the `audit-routing` architecture check |
| Request forgery against a signed-in browser | `HttpOnly`, `SameSite=Strict` session cookie; every change needs `Origin` equal to the public origin and an `X-Neburyx-Proof` header derived from the session | `ee/auth/src/request-proof/check.ts` |
| Password guessing | Argon2id; a mandatory authenticator code checked in a second step; one Argon2id check even for an unknown name; lockout; per-name, per-address and total limits; recovery links need the other factor | `ee/auth`; `pnpm test:identity` |
| The break-glass account | Never locked; one password attempt per 10 seconds per client address; optional address allowlist; every sign-in audited with the client address | `ee/auth` |
| Source-record links: injection, open redirect, identifiers to third parties | `https` only, host fixed in the template, one placeholder (the stable ID or an evidence property; never a `pii` field except the stable ID of a keyed type with `link_carries_value: true`, built only for an unmasked request), percent-encoded; served through the audited redirect `GET /v1/source-links/{ref}` | `services/api/src/source-links/`, `services/api/src/mapping/` |
| Data sent to an outside destination | Only destinations in the operator's file, only after the analyst confirms the exact payload and destination (a signed, single-use approval valid 15 minutes); `https`, checked addresses, no redirects | `services/api/src/lookup/`, [External lookup](external-lookup.md) |
| Open on a network | The compose files publish only on `127.0.0.1`; with no sign-in mode every request acts as one local person, so the docs and the compose file keep the port on loopback; the API warns when it detects a non-loopback bind outside a container | `deploy/compose`, `services/api/src/exposure.ts` |
| Credential leak | Secrets are named, never stored: the mapping names the environment variables that hold a Neo4j login or a client secret, and keys are read from owner-only files; no endpoint returns one | `services/api/src/mapping/`, `docs/configuration.md` |

## Testing

Tests sit beside the code they test. The layers, from cheapest to dearest:

| Layer | What it proves | Command |
|---|---|---|
| Unit tests, in three groups as CI runs them | Each package. They include the [architecture checks](architecture-checks.md) (the gate is the only caller of the adapter; no domain words in code; `ee/` is not imported by core code; audit routing), the [input fuzz suite](fuzz-suite.md), the check that every route declares a permission, and checks that read the documentation | `pnpm test`, or `pnpm test:unit:web`, `pnpm test:unit:api`, `pnpm test:unit:rest` |
| Lint and unused code | eslint with no warnings, then knip ([unused code](unused-code.md)); the vendored libraries' checksums and licences | `pnpm lint`, `pnpm check:kit-artifacts`, `pnpm check:kit-licences` |
| Contract test | The generated `packages/contracts/openapi.json` matches the running API | `pnpm test:contract` |
| Suites over scripted sources (in `pnpm test`) | Cancellation, the read slots and the circuit breaker, saved investigations, evidence packs, the safety rules of Ask and the assistant, and the case summary, each with canaries that prove the checks can fail | `tools/cancellation-suite`, `tools/concurrency-suite`, `tools/save-suite`, `tools/evidence-suite` (`pnpm test:evidence`), `tools/ask-safety-suite`, `tools/summary-suite` |
| Integration tests on a real Postgres | Migrations, roles and grants, the insert-only tables, races, purge, the real `rebind` command; needs Docker. The identity tests and the tests of the audit trail have commands of their own | `pnpm test:integration` |
| Audit trail tests | Every route and command writing the events its rule says, an action whose event the database refuses changing nothing, no stored event holding a marked value, tampering reported by `verify-audit`, a read the database will not record releasing nothing, the sealing, the rights on the trail and its retention; needs Docker | `pnpm test:audit` |
| Authorization tests | Who may read what, by read path: a register names the test of each promise and the ones still missing, and a command takes one policy check out of the product in memory and expects its test to fail; needs Docker. A third command runs the cases of a restricted person against a Neo4j Enterprise 5.26 server the tester owns; not run in CI | `pnpm test:authorization`, `pnpm test:authorization:mutants`, `pnpm test:authorization:neo4j` |
| Identity tests | The accounts package, the application and the browser specs of sign-in; a real identity provider (Keycloak) and sign-in in a real browser are separate, by-hand commands | `pnpm test:identity`, `pnpm test:identity:keycloak`, `pnpm test:identity:paths` |
| Neo4j tests, against a Neo4j Enterprise 5.26 server the tester owns | The adapter, counts and cursors, the supernode suite at 1,000, 10,000 and 100,000 relationships, cancellation and slots against a real server; not run in CI | `pnpm test:neo4j`, `pnpm test:supernodes` |
| Image and compose tests | The image builds and runs, a fresh install, an upgrade, a rollback by one tag, the demo stack, a change of a source's login; need Docker | `pnpm test:image`, `pnpm test:compose` |
| Browser tests | Shells, keyboard paths and canvas behaviour at two laptop widths on the built web app over a small synthetic API, and a benchmark guard | `pnpm test:ux` |
| Evaluation and release checks | How well Ask classifies a question on recorded replies (no model call), the case summary's labelled set, the Ask-preview criteria, and the release checks in one command (fuzz, domain neutrality on every pack, supernode suite, demo install timed against 15 minutes) | `pnpm ask-eval`, `pnpm summary-eval`, `pnpm check:ask-preview`, `pnpm check:release` |
| Measurements | The supernode benchmark, the ranked-read benchmark and the driver timeout check; not run in CI | `pnpm bench:supernode`, `pnpm bench:refined`, `pnpm check:driver` |

CI (`.github/workflows/ci.yml`) runs on pushes to branches and on pull requests, not on tags: lint, unused code, type-check, the vendored kit checks (checksums, licences, contracts), the three unit groups, the contract test, the integration tests, the audit trail's Postgres tests, the mutants of the authorization suite (in six shards), the identity tests, the build, the image test (the arm64 build only when the lockfile, a root `package.json`, `.nvmrc`, `deploy/` or `.github/workflows/` changed, decided by `tools/ci/changed-paths.mjs`), the compose tests (`compose-images` once, then parallel `compose` jobs; the README quickstart test only when its files changed), the browser tests (`ux` in three shards and `ux-benchmark`) and, on pull requests, a sign-off check; a release refuses a commit that has no green CI run from a push to `main` ([release README](../deploy/release/README.md)). `tools/workspace-checks` fails the build on a package list kept by hand, an undeclared workspace import, or a package with tests that is in no unit group. The demo graph (`tools/demo-graph`) is deterministic and synthetic, driven by each domain pack's data: it holds supernodes of about 1,000, 10,000 and 100,000 relationships, shared-attribute rings, noisy data (duplicate addresses, shared devices on a stop list, missing timestamps) and scripted demo cases with known answers that the integration tests and the Ask evaluation also use.

## Design decisions

The choices below explain the shipped design.

| Decision | Why |
|---|---|
| **A modular monolith**: one server process in one image; modules split only for different scaling, isolation or release cadence | Minimal operational surface: one artifact, one process role, one CI |
| **TypeScript on Node 24 everywhere**: Fastify, Zod schemas (which generate the OpenAPI document), Kysely with plain SQL migrations, the official `neo4j-driver`, graphile-worker for maintenance tasks | One language across the web app, the API, the contracts and the tools. The framework stays thin because the gate is the architecture |
| **React, TypeScript and Vite for the client; Cytoscape.js for the canvas**, behind the `GraphCanvas` component | Compound nodes, grouping and edge styling are built in, and the renderer stays replaceable |
| **Graph databases that speak Bolt and Cypher**, Neo4j among them, behind one narrow read seam (`ReadExecutor`), with the product's operations as templates rather than a query language | No premature multi-engine work; unsupported operations are refused, not faked |
| **PostgreSQL for the application database**, plain SQL migrations, one migration login and one application login | One dialect to build and support; the application never holds the right to change its schema |
| **Read-only, allowlisted, parameterised templates** | Protects the source's availability, permissions and correctness |
| **Synchronous REST with a server timeout and client abort** | Simple and auditable; agent runs are the one server-side run with a record |
| **Ask is intent-bound**: the model classifies a question into an intent of the operator's folder and names its entities | Safety, auditability and citations by construction |
| **AI output is a reviewable draft**: summaries and assistant replies are checked for citations and numbers, never saved or exported without the analyst's action | Value without a black box |
| **Everything is open source in one image**; AI features start where a provider key is set; evidence packs start with their own settings | One repository and one CI; the switches are safety rails against reaching a source by accident, not a lock |
| **Schema mapping is declarative YAML**, a strict YAML 1.2 subset, validated at start and by `test-source` | Onboarding without code; security-relevant configuration (`pii`, `search`, derived edges) stays under the operator's change control |
| **A domain-neutral engine in three layers**: product (code), source (YAML, per source) and user (display preferences). Domain content ships as domain packs | No customer-specific code; a minimal mapping works with defaults and `neburyx init` drafts one |
| **Single tenant** | The product runs next to the customer's graph database; no tenancy isolation to build or test |
| **Two identity modes, one per deployment**: single sign-on (OpenID Connect) or user-based local accounts with a mandatory authenticator code | Avoids reconciling two sources of roles; a single sign-on deployment keeps one audited break-glass account |
| **The audit fails closed**: a read is answered only after its event is stored | An answer with no record is worse than no answer |

## What is not built

The list below is the whole of it. None of these exists in the code, the migrations or the OpenAPI document; each was looked for. Nothing elsewhere on this page depends on one of them.

**Deployment and operation**

- A worker, scheduler or Ask process role: the one server process also runs the job queue, the source checks and Ask.
- Valkey, Redis or any shared cache or coordination store: read slots, the circuit breaker, request limits, the result caches and sign-ins in progress are per process, in memory. Several API copies do not share them, and one API process is required where sign-in is on.
- A load balancer, a Helm chart or Kubernetes manifests: the install shapes are Docker Compose files.
- An object store: exports and evidence packs are files in a local folder.
- TLS in the API, and TLS settings for Postgres.
- A metrics endpoint, Prometheus export, OpenTelemetry traces or metrics, or a diagnostics bundle.
- An application job table, a server-sent-events progress stream or a schema-drift banner.
- An editor for the mapping in the browser: the mapping is a file the operator changes.

**Identity and access**

- SAML, bearer tokens, API keys and service accounts: single sign-on is OpenID Connect only, and every API call is made under a browser session.
- Per-team access to a source, and shares of investigations, views, exports or packs. An Administrator can open another person's investigation [read-only](#the-administrators-view); only its owner can change, export or capture it.
- Alert rules and alert routes, and a command that changes a role.
- Rules that hide single records or single properties from a person: a `hidden_types` rule hides whole entity and relationship types from a role ([restricted types](#restricted-types)), and `pii` values are masked for every signed-in person who has not turned masking off, which only a person whose grant allows it can do.

**Audit**

- A viewer of the audit through the product; an audit export; streaming to a SIEM beyond the standard-output sink; removing anything of the audit trail other than whole expired months.

**Data and API**

- An application table for shares, operator settings, jobs or alerts (the job queue keeps its own tables in the `graphile_worker` schema).
- Admin-approved, signed or config-added query templates; any field that accepts query text; natural-language-to-Cypher.
- A pagination of `GET /v1/sources` and `GET /v1/watchlists`; CORS headers.

**AI**

- A choice of model provider or endpoint: one provider at its fixed address. No setting limits which entity types or relationships reach a model beyond what the person who asks may see (a type hidden from them is left out of what is read for them), and none withholds unmarked property values from it.
- A tool that writes: the assistant cannot change a note, a view, a source or a setting.

**Evidence and exports**

- Signing keys in a key management service or hardware security module, encrypted pack objects, a legal hold or retention class beyond the default, sharing a pack, an AI summary of a pack.
- Delivery of exports to a bucket or a share.
