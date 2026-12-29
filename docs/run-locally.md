# Run it locally

One command runs the app on your machine in watch mode, against a graph database and a Postgres that you run yourself. It starts no container and never calls Docker.

For a trial that needs no setup of your own, use the demo environment instead: [`deploy/demo`](../deploy/demo/README.md) brings up the product and two synthetic demo graphs.

## What you need

- Node 24 (`.nvmrc`; with nvm, `nvm use`) and pnpm through Corepack (`corepack enable`).
- A [supported graph database](install.md#supported-graph-databases) you can reach, a mapping file for it, and a login for it. Use a read-only login.
- A Postgres 16 with the `pg_trgm` extension available, with the database and two logins set up as described below.
- Nothing listening on fixed ports: the tool chooses free ports for the API and the web app, unless `NEBURYX_DEV_WEB_PORT` [fixes the web app's](#single-sign-on-against-the-test-provider). Both listen on `127.0.0.1` only.

## The settings file

`pnpm dev` reads its settings from a file outside the repository: `~/.config/neburyx/dev.env`, or the file that `NEBURYX_DEV_CONFIG` names (an absolute path). Make it readable by you only:

```bash
mkdir -p ~/.config/neburyx
touch ~/.config/neburyx/dev.env
chmod 600 ~/.config/neburyx/dev.env
```

It holds `KEY=value` lines; a line that starts with `#` is a comment. All five keys are required:

```
# The mapping file of the source you want to explore.
NEBURYX_DEV_MAPPING=<absolute path of the mapping file>
# An env file holding the logins the mapping names with username_env and password_env.
NEBURYX_DEV_MAPPING_ENV=<absolute path of that env file>
# The app login's connection string, which the API uses.
NEBURYX_DEV_DATABASE_URL=<connection string>
# The migration login's connection string.
NEBURYX_DEV_DATABASE_MIGRATION_URL=<connection string>
# The app login's role name.
NEBURYX_DEV_DATABASE_APP_ROLE=<role name>
```

- A non-empty value in the environment wins over the file's: `NEBURYX_DEV_DATABASE_APP_ROLE=other pnpm dev` uses `other`.
- The file is required. If it is missing, if a key is in neither the file nor the environment, if the file holds a key the tool does not know, or if its mode is wider than `0600`, `pnpm dev` stops before it builds or starts anything and says which. It never falls back to anything else, and it never prints a value from the file.
- The env file in `NEBURYX_DEV_MAPPING_ENV` has the same mode rule. What it may hold, and what the tool refuses, is in [`tools/dev/README.md`](../tools/dev/README.md).

### The cursor key

The API signs page cursors with a key, so that a page you have open still works after you stop `pnpm dev` and start it again. The first run makes the key and keeps it beside your settings file, as `<settings file>.cursor-key` (by default `~/.config/neburyx/dev.env.cursor-key`), readable by you only. Delete that file to replace the key: the next run makes a new one, and pages opened before then need to be reloaded. The key is never printed. The file is never written inside the repository and must never be committed; a run stops if your settings file would put it there. If `NEBURYX_CURSOR_KEY` is set in your shell (base64 of at least 32 random bytes), that value is used and no file is written.

## Set up the Postgres once

The database and the two logins must exist first. [`tools/dev/external-postgres.sql`](../tools/dev/external-postgres.sql) creates a database `neburyx_dev`, a migration login that owns it and an app login, with the passwords as `psql` variables:

```bash
psql -v ON_ERROR_STOP=1 -v migration_password=… -v app_password=… -f tools/dev/external-postgres.sql
```

It needs a login to run it that is a superuser or has the `CREATEROLE` and `CREATEDB` attributes (the file grants that login the right to set the role of the new migration login, which Postgres 16 requires to give it the database); the product itself needs no superuser. The data on your Postgres is never removed by this tool.

The connection strings may name a host that takes seconds to resolve (a `.local` name takes about 5 seconds on macOS): the migrate step and the API look the name up once and keep the address, wait up to `NEBURYX_DATABASE_CONNECT_TIMEOUT_MS` (default 10000, from 1000 to 120000) to open a connection, and `/readyz` allows `NEBURYX_READINESS_LIMIT_MS` (default 2000, from 500 to 60000). `pnpm dev` hands both settings to the migrate step and the API when they are set in its environment. It also hands the API the two prompt-cache settings of the AI preview, `NEBURYX_AI_CACHE` and `NEBURYX_AI_CACHE_TTL` ([prompt caching](ai-preview.md#prompt-caching)), and `NEBURYX_AI_MAX_SLOT_SHARE`, the share of the read slots that AI reads may hold when the agent or a provider is enabled. A step that runs out of the connect limit says the name lookup or the connection took too long and names the setting. Give the mapping's `uri` (the Neo4j source) an address rather than such a name: a read waits at most 2 seconds for a connection to a source.

## Single sign-on against the test provider

`pnpm dev:idp` runs an OpenID Connect provider with synthetic people on your machine ([its README](../packages/test-idp/README.md)). The provider has to know the app's address before the app starts, so give the app a fixed port:

1. Add `NEBURYX_DEV_WEB_PORT=5173` to the settings file (any port from 1024 to 65535 that is free).
2. In your mapping file, set the sign-in mode and the address people open:

   ```yaml
   auth:
     mode: sso
     sso:
       issuer: http://127.0.0.1:9400
       client_id: neburyx-test       # the client ID the provider prints
       client_secret_env: OIDC_CLIENT_SECRET
       roles:
         administrator: [neburyx-administrators]
         investigator: [neburyx-investigators]
         viewer: [neburyx-viewers]
   server:
     public_url: http://localhost:5173
   ```

3. Put `OIDC_CLIENT_SECRET=<the client secret the provider prints>` in the env file that `NEBURYX_DEV_MAPPING_ENV` names. Only the API is given it. Do not use a name that starts with `NEBURYX_`, which that file refuses.
4. Start the provider with `pnpm dev:idp --public-url http://localhost:5173`, then, in another terminal, `pnpm dev`, with a fresh application database.
5. Open `http://localhost:5173`, the address in `server.public_url`, and not the `127.0.0.1` one `pnpm dev` prints: the API refuses a sign-in from another name. **Continue with single sign-on** takes you to the provider's list of people; `nora.nogroup` is in no group and reaches the page that says they have no role. A new database holds no grants, so a person with a role sees **Signed in · no source access** until you give them a source ([grants](grants.md)). Here, after `pnpm dev` has started once, run `DATABASE_URL=<the app login> NEBURYX_CONFIG=<your mapping file> node tools/dev/entry/enterprise-entry.mjs services/api/dist/cli.js grant <person> <source>`; `grants` in place of the last three words lists the people and their ids.

## Start

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev`:

1. reads and checks the settings file;
2. builds the contracts, the enterprise packages, the API and the web app;
3. migrates the database with the migration login;
4. runs the API with the app login and the logins of your mapping, and the web dev server, with their compilers in watch mode.

To run the AI features, set a provider key in your shell (`NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE`; [Switch the AI features on](ai-preview.md)): the command then loads the enterprise code (built in step 2) and applies its migrations. The older switch (`NEBURYX_PROFILE=enterprise` in your shell and `ai: preview: true` in your mapping file) also loads it. Set none and Ask, the assistant and the case summary are off. The agent's plan run needs no key, so the enterprise code is still loaded and its migrations are applied, unless you set `NEBURYX_AGENT_ENABLED=off`.

To see a change of the mapping file in the running app without restarting `pnpm dev`, set `NEBURYX_DEV=1` in your shell before it: the API reads the mapping file again when it is saved (`NEBURYX_DEV_MAPPING` is the file it watches). An invalid file keeps the mapping that works and the API writes why in its output; a change to the address, database or login names of a source, to the `ai` section or to `NEBURYX_PROFILE` is refused with that message and applies after a restart. It is for development and is not set by anything else.

The settings of Ask are not in the mapping file: set the `NEBURYX_ASK_*` variables in your shell before `pnpm dev`, with `NEBURYX_ASK_MAPPING_FOLDER` pointing to a local folder of intents (the folder is described in [Switch the AI features on](ai-preview.md#the-ask-folder)) and the key in `NEBURYX_ASK_API_KEY` or in a file named by `NEBURYX_ASK_API_KEY_FILE`. The command passes them, the `NEBURYX_SUMMARY_*` settings of the case summary (the token key in a file named by `NEBURYX_SUMMARY_TOKEN_KEY_FILE`, the model, the limits) the `NEBURYX_ASSISTANT_*` settings of the assistant, the `NEBURYX_AGENT_*` settings of the agent, `NEBURYX_WATCHLISTS_FOLDER` (the lists approved for screening, see [Watchlists](watchlists.md)) and `NEBURYX_AI_CACHE` and `NEBURYX_AI_CACHE_TTL`, and, when it is set, `NEBURYX_LOOKUP_CONFIG` (the file of the destinations of the [external lookup](external-lookup.md)), to the API. The key or its file and the on/off settings (`NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED`, `NEBURYX_ASSISTANT_ENABLED`, `NEBURYX_AGENT_ENABLED`) also go to the migrate step, so that both load the same code; the web dev server gets none of them. They cannot come from the env file in `NEBURYX_DEV_MAPPING_ENV`, which refuses `NEBURYX_*` names. Other secrets of your shell are not passed. For a local run of the case summary, the size guard (`NEBURYX_SUMMARY_MAX_INPUT_TOKENS`) and the output limit (`NEBURYX_SUMMARY_MAX_OUTPUT_TOKENS`) have defaults; raise the guard if your elements carry long text properties.

### The AI settings in a file: `pnpm dev:enterprise`

`pnpm dev:enterprise` is `pnpm dev` with these AI settings read from a file instead of your shell: `~/.config/neburyx/dev-ai.env`, or the file that `NEBURYX_DEV_AI_CONFIG` names (an absolute path). Make it readable by you only (`chmod 600`):

```
NEBURYX_ASK_API_KEY_FILE=<absolute path of the file that holds the provider key>
NEBURYX_ASK_MAPPING_FOLDER=<absolute path of the Ask folder>
NEBURYX_SUMMARY_TOKEN_KEY_FILE=<absolute path of the summary token key: see The case summary in ai-preview.md>
NEBURYX_DEV=1
```

It may hold `NEBURYX_PROFILE`, `NEBURYX_DEV`, and the `NEBURYX_ASK_*`, `NEBURYX_SUMMARY_*`, `NEBURYX_ASSISTANT_*`, `NEBURYX_AGENT_*`, `NEBURYX_WATCHLISTS_FOLDER`, `NEBURYX_AI_CACHE*` and `NEBURYX_AI_MAX_SLOT_SHARE` settings above, each with a value; it refuses any other name, an empty value and a mode wider than `0600`, before anything is built or started, with a message that names the file or the setting and never a value. A non-empty value in your shell wins over the file's. Prefer `NEBURYX_ASK_API_KEY_FILE` to the key itself. Plain `pnpm dev` does not read this file.

It prints the addresses. Open the web app one; `GET /v1/sources` on the API lists the sources of your mapping. A change to a source file of the contracts, the API or the web app reaches the running app without restarting the command. The command does not check that the source login is read-only; use `test-source` for that (see the repository's `CLAUDE.md`).

## Stop

- Ctrl-C stops the API, the web server and the compilers. Nothing else was started, so nothing is left behind.
- Only one copy runs at a time on a machine, from any checkout: a lock in the temporary folder refuses a second copy and names the checkout and the process. If it says the lock cannot be read, or a takeover was under way and none is, delete the file or folder it names.

## If you used an earlier version

Earlier versions of `pnpm dev` started demo containers (the Docker Compose project `neburyx-dev`) and kept generated passwords in a `.env` in the repository root. Neither is used any more, and the command no longer removes them. If you have them, remove the project's containers and volumes with Docker's own commands (they carry the label `com.docker.compose.project=neburyx-dev`), and delete the old `.env` and `.dev` folder in the repository root.

## Checks that go with it

`pnpm test` includes a check that the root `.env.example` lists exactly the environment variables the API reads, each with a description. The tool itself is in `tools/dev`.
