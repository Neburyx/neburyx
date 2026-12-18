# deploy/compose

The Community install: the Neburyx image and a Postgres container, reachable only from this machine.

The tag `local` that the command below sets is what `docker build -f deploy/docker/Dockerfile -t neburyx:local .` makes, from the repository root. To use the published image instead, skip the build and set `NEBURYX_IMAGE=ghcr.io/neburyx/neburyx` and `NEBURYX_TAG=0.2.0` in `.env` in place of `NEBURYX_TAG=local`.

```bash
cd deploy/compose
[ -e .env ] && echo ".env exists; not overwritten" || ( umask 077; cat > .env <<EOF
NEBURYX_DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_MIGRATION_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_APP_PASSWORD=$(openssl rand -hex 24)
NEBURYX_CURSOR_KEY=$(openssl rand -base64 32)
NEBURYX_TAG=local
EOF
)
cp config/neburyx.example.yaml config/neburyx.yaml
docker compose up --wait
```

The command that writes `.env` refuses to touch a `.env` that already exists: Postgres sets its role passwords only when its volume is first made, so new passwords written over a running install would lock the app out of its own database, and a new cursor key would make open pages say "Start again". Changing a password after the first start is not done by this command. Never commit `.env`.

If `up` stops with an error that names a service after a setting, for example `service "NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes" didn't complete successfully`, run `docker compose logs NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes` with that service's name: it says what is wrong with the setting and how to make a valid one.

To fill in `.env` by hand instead of the command above, run `cp .env.example .env` and `chmod 600 .env`, put three random passwords and the cursor key in it, and set `NEBURYX_TAG=local`, the tag that the build above makes.

- `db` is the official Postgres image. Its first start creates the database `neburyx`, a migration role
  that owns it and an app role.
- `migrate` runs `neburyx migrate` with the migration role and exits. `api` starts only after it has
  finished successfully, and connects with the app role. The `api` service never sees the migration
  password.
- The Community stack runs as it is, with the agent on where it can run: the agent's plan run calls no model and needs no key, so the AI extension is loaded and migrated for it by default. (The assistant's own agent turns do call the model and need the key.) `NEBURYX_AGENT_ENABLED=off` in `.env` switches it off; the compose file passes it to the `api` **and** the `migrate` services, so that both make the same decision, and with it off and no provider key the extension is neither loaded nor migrated. The agent's run settings (`NEBURYX_AGENT_HEAVY_STEP_PERCENT` and the `NEBURYX_AGENT_RUN_*` limits, see [Switch the AI features on](../../docs/ai-preview.md)) in `.env` go to the `api` service, and so does `NEBURYX_AI_MAX_SLOT_SHARE`, the share of the read slots that AI reads may hold, when the agent or a provider is enabled (the agent's reads are AI reads; a value that is not accepted stops the `api` service). To use the AI features, put an AI provider key in `source.env` (see below): the `api` and the `migrate` services both read that file, and the AI extension is loaded and migrated with only the key. `NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED` and `NEBURYX_ASSISTANT_ENABLED` in `.env` turn a feature off. The older switch is `NEBURYX_PROFILE=enterprise` in `.env`: the compose file passes it to the `api` **and** the `migrate` services, and both read the same `config/neburyx.yaml` (the `migrate` service has the mapping mounted too, so that it applies the enterprise migrations). `NEBURYX_PROFILE=enterprise` together with `ai.preview: true` in `config/neburyx.yaml` switches the AI preview on; with only one of the two the `migrate` service stops first and says which is missing, and the `api` service never starts. A mapping that is missing or invalid stops `migrate` the same way. The same `.env` also takes `NEBURYX_AI_CACHE` and `NEBURYX_AI_CACHE_TTL` (prompt caching of the AI preview), `NEBURYX_ASK_PROVIDER`, `NEBURYX_ASK_CLASSIFICATION_MODEL`, `NEBURYX_ASK_EFFORT`, `NEBURYX_ASK_TIMEOUT_MS`, `NEBURYX_ASK_MAX_RETRIES` and `NEBURYX_ASK_MAX_TOKENS` (Ask's settings, see [Switch the AI features on](../../docs/ai-preview.md)), `NEBURYX_DATABASE_CONNECT_TIMEOUT_MS` and `NEBURYX_READINESS_LIMIT_MS`; each is optional, and an empty value counts as not set. Ask's key is not in `.env`: put `NEBURYX_ASK_API_KEY=` and the key in `source.env` (chmod 0600, never committed), which the `api` and the `migrate` services read (the `migrate` service needs to know that a key is set, so that it applies the enterprise migrations). The `api` service reads Ask's folder of intents from `config/ask/<sourceId>/` of the folder that holds your mapping (mounted read-only at `/etc/neburyx`, so the folder is `/etc/neburyx/ask` in the container); you make it with `mkdir -p config/ask`. The stack starts without it while no provider key is set. With a key and Ask on, the folder must exist, or the `api` service stops and names `NEBURYX_ASK_MAPPING_FOLDER`; with sources in your mapping it must also hold a subfolder (`classification.md` and `intents.json`) for at least one of them. The `migrate` service gets no other Ask setting. The AI case summary needs one more file, its token key, which also goes under `config/` and is named by its container path in `source.env` (`NEBURYX_SUMMARY_TOKEN_KEY_FILE=/etc/neburyx/summary-token.key`): [First run with one Anthropic key](../../docs/ai-preview.md#first-run-with-one-anthropic-key) gives the steps, what `GET /v1/ai/status` says and what a wrong key looks like. A variable that this compose file does not name (the summary's and the assistant's settings, the evidence, watchlist and lookup settings, `NEBURYX_EXPORT_DIR`) reaches the `api` service only through `source.env`.
- Export files are kept in the `neburyx-exports` volume, mounted at `/data/exports` (the image creates it for the `node` user with mode 0700). To keep them elsewhere, set `NEBURYX_EXPORT_DIR` in `source.env` (the compose file does not pass it from `.env`) and mount a folder that the container's user (uid 1000) can write at that path with a Compose override file of your own; the shipped file mounts only the volume. `docker compose down -v` removes the volume with the database.
- The API is published on `127.0.0.1` only (port 8080, or `NEBURYX_PORT`); Postgres is not published. The
  app has no sign-in as shipped, so do not change the published address. [Set up sign-in](../../docs/identity.md) turns it on.
- **Use Docker Engine 28 or later.** With an older engine, other machines on the same network segment can reach a port published on `127.0.0.1`.
- **Your mapping.** The `api` service reads the mapping file `config/neburyx.yaml` (next to `compose.yaml`; git ignores it), mounted read-only at `/etc/neburyx`. The shipped `config/neburyx.example.yaml` holds no sources. To keep your mapping elsewhere, set `NEBURYX_CONFIG_DIR` to that folder; the file in it must be called `neburyx.yaml`. Without the file the `api` service stops and names it.
- **Your source's login.** The mapping names the variables of each login (`auth.username_env`, `auth.password_env`). Put them in a file named `source.env` next to `.env`, mode `0600`, never committed. The file is optional and needs Docker Compose 2.24 or later; `docker compose config` prints its values, so do not share that output. See [docs/install.md](../../docs/install.md).
- To upgrade, set `NEBURYX_TAG` to the new tag and run `docker compose up --wait` again. Migrations run
  before the API starts.
- `NEBURYX_CURSOR_KEY` signs page cursors. Make one with `openssl rand -base64 32`, keep it in `.env` (never commit it) and keep the same key across restarts, so a page a person has open can still load its next page after the API restarts. `docker compose up` stops with a message naming the key if it is not set, and the API refuses a key that is not base64 of at least 32 bytes.
- `docker compose up` stops with a message naming any password or the key that is not set.
