# Install without cloning: the files to copy

This page holds every file the Community install needs, in full, for a reader who prefers to copy and paste instead of downloading. It is the same install as [Install on your own graph database](install.md#install-without-cloning-the-repository); read that page first for what you need and what to expect. Use this page when `curl` is not available (for example on Windows without WSL) or when you want to read each file before you save it.

**Words used here.** A *mapping* is the file that tells Neburyx how your graph is laid out and where your graph database is. A *source* is one graph database named in the mapping.

**What to do.**

1. Make a folder anywhere, for example `neburyx-install` in your home folder. This page calls it the Compose folder.
2. Save each of the first three blocks below in it, under the name in its heading, in the sub-folder the heading names. Use a plain-text editor, not a word processor.
3. Write the settings file by **one** of two routes. Either follow [Install on your own graph database](install.md#step-2-write-the-settings-file) from step 2 on, which writes `.env` with random passwords for you (this needs `openssl`); or, without `openssl`'s help, save the fourth block as `.env` and replace each value that says `REPLACE` as that block says, then start with `docker compose up --wait` and check as [step 4](install.md#step-4-check-that-it-is-ready) says. Do not do both: the command of step 2 leaves an existing `.env` alone.

The blocks are checked against the files of the repository by a test, so they are the files of the release that [Install](install.md#install-without-cloning-the-repository) names.

## 1. `compose.yaml`

Save as `compose.yaml` in the Compose folder. **Change nothing.** The long service names that begin with a setting's name are deliberate: when a setting is empty or wrongly made, Compose stops and names it.

```yaml
name: neburyx

services:
  NEBURYX_DB_ADMIN_PASSWORD-letters-and-digits-only:
    image: postgres:16.15
    restart: "no"
    environment:
      VALUE: ${NEBURYX_DB_ADMIN_PASSWORD:?set NEBURYX_DB_ADMIN_PASSWORD in the .env file}
    command:
      - sh
      - -c
      - |
        printf '%s' "$$VALUE" | grep -Eq '^[A-Za-z0-9]+$$' && exit 0
        echo "NEBURYX_DB_ADMIN_PASSWORD must be letters and digits only, because it is put into a connection string. Make one with: openssl rand -hex 24" >&2
        exit 1

  NEBURYX_DB_MIGRATION_PASSWORD-letters-and-digits-only:
    image: postgres:16.15
    restart: "no"
    environment:
      VALUE: ${NEBURYX_DB_MIGRATION_PASSWORD:?set NEBURYX_DB_MIGRATION_PASSWORD in the .env file}
    command:
      - sh
      - -c
      - |
        printf '%s' "$$VALUE" | grep -Eq '^[A-Za-z0-9]+$$' && exit 0
        echo "NEBURYX_DB_MIGRATION_PASSWORD must be letters and digits only, because it is put into a connection string. Make one with: openssl rand -hex 24" >&2
        exit 1

  NEBURYX_DB_APP_PASSWORD-letters-and-digits-only:
    image: postgres:16.15
    restart: "no"
    environment:
      VALUE: ${NEBURYX_DB_APP_PASSWORD:?set NEBURYX_DB_APP_PASSWORD in the .env file}
    command:
      - sh
      - -c
      - |
        printf '%s' "$$VALUE" | grep -Eq '^[A-Za-z0-9]+$$' && exit 0
        echo "NEBURYX_DB_APP_PASSWORD must be letters and digits only, because it is put into a connection string. Make one with: openssl rand -hex 24" >&2
        exit 1

  NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes:
    image: postgres:16.15
    restart: "no"
    environment:
      VALUE: ${NEBURYX_CURSOR_KEY:?set NEBURYX_CURSOR_KEY in the .env file}
    command:
      - sh
      - -c
      - |
        stripped=$$(printf '%s' "$$VALUE" | sed 's/=*$$//')
        printf '%s' "$$VALUE" | grep -Eq '^[A-Za-z0-9+/]+={0,2}$$' && [ "$${#stripped}" -ge 43 ] && exit 0
        echo "NEBURYX_CURSOR_KEY must be base64 text of at least 32 random bytes. Make one with: openssl rand -base64 32" >&2
        exit 1

  db:
    image: postgres:16.15
    restart: unless-stopped
    depends_on:
      NEBURYX_DB_ADMIN_PASSWORD-letters-and-digits-only:
        condition: service_completed_successfully
      NEBURYX_DB_MIGRATION_PASSWORD-letters-and-digits-only:
        condition: service_completed_successfully
      NEBURYX_DB_APP_PASSWORD-letters-and-digits-only:
        condition: service_completed_successfully
      NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes:
        condition: service_completed_successfully
    environment:
      POSTGRES_PASSWORD: ${NEBURYX_DB_ADMIN_PASSWORD:?set NEBURYX_DB_ADMIN_PASSWORD in the .env file}
      NEBURYX_DB_MIGRATION_PASSWORD: ${NEBURYX_DB_MIGRATION_PASSWORD:?set NEBURYX_DB_MIGRATION_PASSWORD in the .env file}
      NEBURYX_DB_APP_PASSWORD: ${NEBURYX_DB_APP_PASSWORD:?set NEBURYX_DB_APP_PASSWORD in the .env file}
    volumes:
      - neburyx-db:/var/lib/postgresql/data
      - ./initdb:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres"]
      interval: 3s
      timeout: 3s
      retries: 20

  migrate:
    image: ${NEBURYX_IMAGE:-neburyx}:${NEBURYX_TAG:-latest}
    command: ["migrate"]
    restart: "no"
    depends_on:
      db:
        condition: service_healthy
    environment:
      DATABASE_MIGRATION_URL: postgres://neburyx_migrate:${NEBURYX_DB_MIGRATION_PASSWORD:?set NEBURYX_DB_MIGRATION_PASSWORD in the .env file}@db:5432/neburyx
      DATABASE_APP_ROLE: neburyx_app
      NEBURYX_PROFILE: ${NEBURYX_PROFILE:-}
      NEBURYX_CONFIG: /etc/neburyx/neburyx.yaml
      NEBURYX_ASK_ENABLED: ${NEBURYX_ASK_ENABLED:-}
      NEBURYX_SUMMARY_ENABLED: ${NEBURYX_SUMMARY_ENABLED:-}
      NEBURYX_ASSISTANT_ENABLED: ${NEBURYX_ASSISTANT_ENABLED:-}
      NEBURYX_AGENT_ENABLED: ${NEBURYX_AGENT_ENABLED:-}
      NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: ${NEBURYX_DATABASE_CONNECT_TIMEOUT_MS:-}
    env_file:
      - path: ./source.env
        required: false
    volumes:
      - ${NEBURYX_CONFIG_DIR:-./config}:/etc/neburyx:ro

  api:
    image: ${NEBURYX_IMAGE:-neburyx}:${NEBURYX_TAG:-latest}
    command: ["api"]
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
      migrate:
        condition: service_completed_successfully
    environment:
      DATABASE_URL: postgres://neburyx_app:${NEBURYX_DB_APP_PASSWORD:?set NEBURYX_DB_APP_PASSWORD in the .env file}@db:5432/neburyx
      NEBURYX_CURSOR_KEY: ${NEBURYX_CURSOR_KEY:?set NEBURYX_CURSOR_KEY in the .env file}
      NEBURYX_CONFIG: /etc/neburyx/neburyx.yaml
      NEBURYX_PROFILE: ${NEBURYX_PROFILE:-}
      NEBURYX_ASK_ENABLED: ${NEBURYX_ASK_ENABLED:-}
      NEBURYX_SUMMARY_ENABLED: ${NEBURYX_SUMMARY_ENABLED:-}
      NEBURYX_ASSISTANT_ENABLED: ${NEBURYX_ASSISTANT_ENABLED:-}
      NEBURYX_AGENT_ENABLED: ${NEBURYX_AGENT_ENABLED:-}
      NEBURYX_AGENT_HEAVY_STEP_PERCENT: ${NEBURYX_AGENT_HEAVY_STEP_PERCENT:-}
      NEBURYX_AGENT_RUN_READS: ${NEBURYX_AGENT_RUN_READS:-}
      NEBURYX_AGENT_RUN_TIME_MS: ${NEBURYX_AGENT_RUN_TIME_MS:-}
      NEBURYX_AGENT_RUN_STEPS: ${NEBURYX_AGENT_RUN_STEPS:-}
      NEBURYX_AGENT_RUN_ROWS: ${NEBURYX_AGENT_RUN_ROWS:-}
      NEBURYX_AGENT_RUN_REFERENCES: ${NEBURYX_AGENT_RUN_REFERENCES:-}
      NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS: ${NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS:-}
      NEBURYX_ASK_PROVIDER: ${NEBURYX_ASK_PROVIDER:-}
      NEBURYX_ASK_CLASSIFICATION_MODEL: ${NEBURYX_ASK_CLASSIFICATION_MODEL:-}
      NEBURYX_ASK_EFFORT: ${NEBURYX_ASK_EFFORT:-}
      NEBURYX_ASK_TIMEOUT_MS: ${NEBURYX_ASK_TIMEOUT_MS:-}
      NEBURYX_ASK_MAX_RETRIES: ${NEBURYX_ASK_MAX_RETRIES:-}
      NEBURYX_ASK_MAX_TOKENS: ${NEBURYX_ASK_MAX_TOKENS:-}
      NEBURYX_ASK_MAPPING_FOLDER: /etc/neburyx/ask
      NEBURYX_AI_CACHE: ${NEBURYX_AI_CACHE:-}
      NEBURYX_AI_CACHE_TTL: ${NEBURYX_AI_CACHE_TTL:-}
      NEBURYX_AI_MAX_SLOT_SHARE: ${NEBURYX_AI_MAX_SLOT_SHARE:-}
      NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: ${NEBURYX_DATABASE_CONNECT_TIMEOUT_MS:-}
      NEBURYX_READINESS_LIMIT_MS: ${NEBURYX_READINESS_LIMIT_MS:-}
      NEBURYX_AUDIT_SINKS: ${NEBURYX_AUDIT_SINKS:-}
      NEBURYX_AUDIT_QUEUE_SIZE: ${NEBURYX_AUDIT_QUEUE_SIZE:-}
      NEBURYX_AUDIT_RETRY_LIMIT: ${NEBURYX_AUDIT_RETRY_LIMIT:-}
      NEBURYX_AUDIT_RETRY_WAIT_MS: ${NEBURYX_AUDIT_RETRY_WAIT_MS:-}
      NEBURYX_AUDIT_WRITE_TIMEOUT_MS: ${NEBURYX_AUDIT_WRITE_TIMEOUT_MS:-}
      NEBURYX_AUDIT_RETENTION_DAYS: ${NEBURYX_AUDIT_RETENTION_DAYS:-}
      NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES: ${NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES:-}
      NEBURYX_AUDIT_SIGNED_FROM: ${NEBURYX_AUDIT_SIGNED_FROM:-}
      NEBURYX_AUDIT_BATCH_WAIT_MS: ${NEBURYX_AUDIT_BATCH_WAIT_MS:-}
      NEBURYX_AUDIT_BATCH_ROWS: ${NEBURYX_AUDIT_BATCH_ROWS:-}
    env_file:
      - path: ./source.env
        required: false
    volumes:
      - neburyx-exports:/data/exports
      - ${NEBURYX_CONFIG_DIR:-./config}:/etc/neburyx:ro
    ports:
      - "127.0.0.1:${NEBURYX_PORT:-8080}:8080"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8080/readyz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
      interval: 5s
      timeout: 4s
      retries: 3
      start_period: 10s

volumes:
  neburyx-db:
  neburyx-exports:
```

## 2. `initdb/10-roles.sql`

Save as `10-roles.sql` in a sub-folder called `initdb` of the Compose folder. **Change nothing.** It makes the two database roles the first time the database starts. The file is plain text that the database reads; it need not be made executable.

```sql
\getenv migration_password NEBURYX_DB_MIGRATION_PASSWORD
\getenv app_password NEBURYX_DB_APP_PASSWORD

CREATE ROLE neburyx_migrate LOGIN PASSWORD :'migration_password';
CREATE ROLE neburyx_app LOGIN PASSWORD :'app_password';
CREATE DATABASE neburyx OWNER neburyx_migrate;
```

## 3. `config/neburyx.yaml`

Save as `neburyx.yaml` in a sub-folder called `config` of the Compose folder. The block is the sample file `neburyx.example.yaml`. **Change nothing to start**: with no source the app starts and lists none. To connect your own graph database, replace `sources: []` as [Install](install.md#the-mapping-file) says.

```yaml
# The mapping file of the Community install. Copy this file to neburyx.yaml in this folder and add your sources.
# With no sources the API starts and lists none. See docs/install.md.
sources: []

# The AI features need no switch in this file. They start with a provider key in source.env; see docs/ai-preview.md,
# "Switch the AI features on", for what else each one needs. Everything about Ask (the key, the model, the limits and the
# folder of intents) is set in the environment, not here. The block below is the older switch, which works only together
# with NEBURYX_PROFILE=enterprise on the api and migrate services.
# >>> ai preview example
# ai:
#   preview: true
# <<< ai preview example
```

## 4. `.env`

Save as `.env` (a file whose name begins with a dot) in the Compose folder. **Change the four values that say `REPLACE`.** Make each password with `openssl rand -hex 24` (letters and digits only, because the passwords are put into connection strings) and the cursor key with `openssl rand -base64 32`. Keep the file private and never share it: run `chmod 600 .env` after you save it. The last two lines choose the published image; leave them as they are.

```dotenv
NEBURYX_DB_ADMIN_PASSWORD=REPLACE-with-letters-and-digits
NEBURYX_DB_MIGRATION_PASSWORD=REPLACE-with-letters-and-digits
NEBURYX_DB_APP_PASSWORD=REPLACE-with-letters-and-digits
NEBURYX_CURSOR_KEY=REPLACE-with-base64-of-32-random-bytes
NEBURYX_IMAGE=ghcr.io/neburyx/neburyx
NEBURYX_TAG=0.2.2
```

Then, in the Compose folder, run `docker compose up --wait`, and check it as [Install](install.md#install-without-cloning-the-repository) says.

## 5. Every optional setting (`.env.example`)

**Change nothing here; you do not need this block to start.** It is the settings file the repository ships: each line that begins with `#` is an optional setting with its default and what it does. Copy a line into your `.env`, remove the `#` and give it a value to use it.

```dotenv
# Copy this file to .env next to compose.yaml and fill in the four values.
# Use letters and digits only: the passwords are put into connection strings.
# Make random ones with:  openssl rand -hex 24
NEBURYX_DB_ADMIN_PASSWORD=
NEBURYX_DB_MIGRATION_PASSWORD=
NEBURYX_DB_APP_PASSWORD=

# Signs page cursors so open pages survive a restart: base64 of at least 32 random bytes (openssl rand -base64 32). Keep the same key across restarts; never commit it.
NEBURYX_CURSOR_KEY=

# Optional. The folder that holds your mapping file, which must be called neburyx.yaml. The default is ./config, next to compose.yaml:
# copy config/neburyx.example.yaml to config/neburyx.yaml (git ignores it). The folder is mounted read-only.
# NEBURYX_CONFIG_DIR=./config
# The logins of your sources are not set here: put the variables your mapping names (auth.username_env, auth.password_env) in a file named
# source.env next to this one (chmod 0600, never committed). It is optional and needs Docker Compose 2.24 or later.

# Optional. The image and tag to run, and the port published on 127.0.0.1.
# NEBURYX_IMAGE=neburyx
# NEBURYX_TAG=latest
# NEBURYX_PORT=8080

# Optional. The older switch of the enterprise profile: leave it empty, or enterprise (the mapping file must then say ai.preview: true too; the AI features do not need it, a provider key in source.env is enough; with only one of the two the migrate service stops and says which is missing). See docs/ai-preview.md.
# NEBURYX_PROFILE=
# Optional. Prompt caching of the AI preview, when it is on: on or off (the default is on). An empty value counts as not set.
# NEBURYX_AI_CACHE=
# Optional. How long the cached prefix is kept: 5m or 1h (the default is 5m).
# NEBURYX_AI_CACHE_TTL=
# Optional. When the agent or a provider is enabled, the most of each pool of read slots (a source's and a person's) that AI reads, the agent's among them, may hold: above 0 and up to 1 (default 0.5, half); the rest is left to manual exploration. A value that is not accepted stops the api. Read by the api service.
# NEBURYX_AI_MAX_SLOT_SHARE=
# For the three AI switches below: off keeps a feature off; left on, the console's AI and privacy page can turn it off.
# Optional. Turns Ask off (off) or leaves it on (on, the default). Read by the api and migrate services, only when an AI provider key is set in source.env.
# NEBURYX_ASK_ENABLED=
# Optional. Turns the AI case summary off (off) or leaves it on (on, the default); read like NEBURYX_ASK_ENABLED.
# NEBURYX_SUMMARY_ENABLED=
# Optional. Turns the investigation assistant off (off) or leaves it on (on, the default); read like NEBURYX_ASK_ENABLED.
# NEBURYX_ASSISTANT_ENABLED=
# Optional. Turns the agent off (off), requires it (on: the api stops when it cannot run), or leaves it on where it can run (empty, the default). The agent calls no model and needs no provider key. Read by the api and migrate services with or without a key; with it off, no key, no evidence setting and the older switch off, the AI extension is not loaded, and its migrations are applied only where people sign in. See docs/ai-preview.md.
# NEBURYX_AGENT_ENABLED=
# Optional. The share of a run's reads, in percent, above which one step of the agent waits for the investigator (1 to 100, default 25); read by the api service.
# NEBURYX_AGENT_HEAVY_STEP_PERCENT=
# Optional. The gate reads one agent run may spend (1 to 100, default 40); read by the api service, like the run limits below.
# NEBURYX_AGENT_RUN_READS=
# Optional. The time of one agent run in milliseconds (1000 to 300000, default 60000).
# NEBURYX_AGENT_RUN_TIME_MS=
# Optional. The steps one agent run may take (1 to 100, default 20).
# NEBURYX_AGENT_RUN_STEPS=
# Optional. The rows one agent run may read (1 to 20000, default 2000).
# NEBURYX_AGENT_RUN_ROWS=
# Optional. The element references one agent run may keep in its record (1 to 20000, default 2000).
# NEBURYX_AGENT_RUN_REFERENCES=
# Optional. How long a step waits for the investigator's decision, in milliseconds (1000 to 1800000, default 600000).
# NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS=
# Optional. Absolute paths of files that replace the instructions of the assistant's answer from the view (the setting NEBURYX_ASSISTANT_VIEW_PROMPT_FILE) and its typology text (NEBURYX_ASSISTANT_TYPOLOGY_FILE), which the compose file does not pass on; the reply format is always added after them by the product. The prompt shipped with the product, assistant-view.md, is used when its setting is not set; the product ships no typology text: the source's own typologies.md in its Ask folder is used, and with none there is no typology section (the banking pack's Ask folder has one). See docs/ai-preview.md.
# Optional. The settings of Ask, when an AI provider key is set; read by the api service. The key is not set here: put NEBURYX_ASK_API_KEY=<key> in source.env next to this file (chmod 0600, never committed). The folder of intents is config/ask/<sourceId>/ in the folder of your mapping (intents.json and classification.md); you create it. The Community stack starts without it; with Ask on and a provider key set, config/ask/ must exist (empty is fine with no source) and, with sources configured, hold a subfolder for at least one of them. See docs/ai-preview.md.
# The model provider: anthropic (the default and the only value).
# NEBURYX_ASK_PROVIDER=
# The model that classifies a question (the default is claude-haiku-5-5). Give the name without a date suffix.
# NEBURYX_ASK_CLASSIFICATION_MODEL=
# How much work the model puts into a reply: low, medium, high, xhigh or max (the default is medium).
# NEBURYX_ASK_EFFORT=
# How long one call to the model may take, in milliseconds (1000 to 600000; the default is 60000).
# NEBURYX_ASK_TIMEOUT_MS=
# How many times a failed call is tried again (0 to 5; the default is 0).
# NEBURYX_ASK_MAX_RETRIES=
# The most tokens a reply may use (1 to 32768; the default is 8192).
# NEBURYX_ASK_MAX_TOKENS=
# Optional. How long opening one connection to the database may take, the lookup of its name included, in milliseconds (1000 to 120000; the default is 10000). Read by the migrate and api services.
# NEBURYX_DATABASE_CONNECT_TIMEOUT_MS=
# Optional. How long GET /readyz waits for its check of the database, in milliseconds (500 to 60000; the default is 2000). Read by the api service.
# NEBURYX_READINESS_LIMIT_MS=
# Optional. Where ordinary audit events go: postgres (the built-in store, the default), stdout (one line of JSON each, for a log shipper or a SIEM) or both, separated by a comma; stdout alone is refused at start. Events of reads and of privileged actions always go to the built-in store. Read by the api service.
# NEBURYX_AUDIT_SINKS=
# Optional. How many audit events one sink's queue holds before it drops new ones, 1 to 100000 (the default is 1000). An event queued when the process stops, or dropped because the queue is full, is lost.
# NEBURYX_AUDIT_QUEUE_SIZE=
# Optional. How many times a failed audit write is tried again, 0 to 10 (the default is 3).
# NEBURYX_AUDIT_RETRY_LIMIT=
# Optional. The wait before the first retry of an audit write in milliseconds, doubled for each later one, 10 to 60000 (the default is 500).
# NEBURYX_AUDIT_RETRY_WAIT_MS=
# Optional. How long one attempt to write an audit event may take in milliseconds, 100 to 60000 (the default is 5000).
# NEBURYX_AUDIT_WRITE_TIMEOUT_MS=
# Optional. How many days the audit trail and the history of saved patterns are kept before they are removed, a whole number from 90 to 2147483647 (the default is 365). Set it before an upgrade to keep them longer. While it is set, the console cannot change the value and one saved there is not used.
# NEBURYX_AUDIT_RETENTION_DAYS=
# Optional, only where evidence signing is on. Public keys that signed audit seals before the current key: absolute paths of PEM files inside the container, separated by commas, at most 15.
# NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES=
# Optional, only where evidence signing is on. The first day (YYYY-MM-DD, UTC) on which every audit seal was signed; older seals then need no signature before their month is removed.
# NEBURYX_AUDIT_SIGNED_FROM=
# Optional. How long the audit store holds the events of concurrent reads to write them as one group in milliseconds, 0 to 100 (the default is 2). A read is answered only after the group that holds its event is stored.
# NEBURYX_AUDIT_BATCH_WAIT_MS=
# Optional. The most events in one group, 1 to 500 (the default is 64).
# NEBURYX_AUDIT_BATCH_ROWS=
```
