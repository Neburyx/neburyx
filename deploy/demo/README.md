# deploy/demo

A compose setup that runs Neburyx against two synthetic demo graphs, one for each domain pack (`banking-fraud` and `insurance-claims`), so that you can evaluate the product without a graph of your own. It uses synthetic data only. It is the bigger, contributor-and-evaluator route and needs a clone of the repository. [The demo stack page](../../docs/demo-stack.md) walks through it from the first command to the demo case. To see Neburyx on a few hundred synthetic nodes with no clone, use [Try Neburyx on demo data](../../docs/try-with-demo-data.md) (path B of [the install guide](../../docs/install.md#which-path-do-i-take)).

**Words.** A *source* is one Neo4j database that Neburyx reads; the demo has two. The *mapping* is the file that says where each is and what its labels mean; the demo writes it for you from the domain packs. A *domain pack* is a ready-made mapping for one kind of graph. The *gate* is the one checkpoint that every read goes through.

## Start the demo

**You need** Docker with Compose, `git` and `openssl`, and the repository: this README is a file of it. A clone of the repository is required because the demo builds its graph loader from the repository's files. If you have none yet, run `git clone https://github.com/Neburyx/neburyx neburyx` in any folder, and every step below starts in the new `neburyx` folder, the repository root.

**1. Build the image.** **Run in:** the repository root. To use the published image instead, skip this; step 2 says what to add to `.env`.

```bash
docker build -f deploy/docker/Dockerfile -t neburyx .
```

**You should see** build output and no error at the end.

**2. Write the settings.** **Run in:** the repository root. The first line moves you into `deploy/demo`; if you run the block from another folder, the `.env` is written in the wrong place.

```bash
cd deploy/demo
[ -e .env ] && echo ".env exists; not overwritten" || ( umask 077; cat > .env <<EOF
NEBURYX_DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_MIGRATION_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_APP_PASSWORD=$(openssl rand -hex 24)
NEBURYX_CURSOR_KEY=$(openssl rand -base64 32)
DEMO_NEO4J_PASSWORD=$(openssl rand -hex 24)
EOF
)
```

**You should see** nothing printed, and a new file `.env` in `deploy/demo`. If you skipped step 1 to use the published image, add its two lines now (run in `deploy/demo`):

```bash
printf 'NEBURYX_IMAGE=ghcr.io/neburyx/neburyx\nNEBURYX_TAG=0.2.2\n' >> .env
```

**3. Start the demo.** **Run in:** `deploy/demo`.

```bash
docker compose up --wait
```

**You should see** a lot of log lines, then your prompt. The last lines say `Container neburyx-demo-api-1 Healthy`. The first start builds the loader image from the repository, so it takes longer than the next ones.

The command that writes `.env` refuses to touch a `.env` that already exists: Postgres sets its role passwords only when its volume is first made, so new passwords written over a running install would lock the app out of its own database, and a new cursor key would make open pages say "Start again". Changing a password after the first start is not done by this command. Never commit `.env`. The demo's Neo4j password must be at least 8 characters.

If `up` stops with an error that names a service after a setting, for example `service "NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes" didn't complete successfully`, run `docker compose logs NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes` with that service's name: it says what is wrong with the setting and how to make a valid one.

To fill in `.env` by hand instead of the command above, run `cp .env.example .env` and `chmod 600 .env` in `deploy/demo` (the block above already moved you there; from the repository root, run `cd deploy/demo` first) and give each setting in it a value; the file says how.

**4. Open the app.** Open `http://127.0.0.1:8080` in a browser. **You should see** the page "Investigations" with a button "Open demo case" for each of the two sources. In a terminal, `curl http://127.0.0.1:8080/v1/sources` lists the two demo sources, each `connected` and `synthetic`.

## If the demo does not start

| What you see | What to do |
|---|---|
| `up` stops with `set … in the .env file` | `.env` is missing or a value is empty. Run step 2 from the repository root, and check that `.env` is in `deploy/demo`. |
| `up` names a service after a setting | `docker compose logs` with that service's name says what is wrong. |
| Port 8080 is in use | Set `NEBURYX_PORT` in `.env` to a free port and start again. |
| Compose cannot find the image `neburyx` | Run step 1, or name the published image in `.env`. |
| `docker compose logs api` shows two info lines (level 30) `source.read_failed` with `UnsupportedAdministrationCommand`, one for each source, at start | Expected, and harmless. The start check asks the server to list the login's privileges, which Neo4j Community refuses; Neburyx then reports `Read-only: not verified` and goes on. |
| A service is not healthy | `docker compose ps` shows which one; `docker compose logs` with its name says why. |
| Docker runs out of memory | See **Memory** below and give Docker more. |

## What is in the demo

- **What starts.** Postgres and the product (the same services as `deploy/compose`, reused rather than copied), two Neo4j Community containers (one per pack), a loader for each that builds the demo graph with `tools/demo-graph`, and a step that writes the one mapping file the API reads from the packs' own files. The API starts only after the migration, the mapping step and both loaders have finished.
- **Loopback only.** Only the API is published, on `127.0.0.1` (port 8080, or `NEBURYX_PORT`). Neo4j and Postgres publish nothing. The demo has no sign-in, so do not change the published address. Use Docker Engine 28 or later: with an older engine, other machines on the same network segment can reach a port published on `127.0.0.1`.
- **Memory.** Each Neo4j container is given a fixed 1 GB heap and a 256 MB page cache. The containers of the whole stack together used at most 3,911 MiB and 4,471 MiB at their peak in two runs that sampled every 3 seconds while the graphs were loading and the tests ran; allow more than that for Docker.
- **Synthetic data.** Both graphs hold generated data and each source is flagged `synthetic`. The dates of the data end at the day the graph was built, so a question about the last 7, 30 or 90 days finds data; the answers hold for a few days after a start (the recent activity of the demo account is placed in the last days before the build day), and a restart builds the graph again for the new day, which moves the window. Both Neo4j containers share the login in `.env`.
- **Read-only is not verified here.** Neo4j Community cannot list privileges, so `test-source` reports `Read-only: not verified` for both demo sources, and the demo logins are ordinary logins that can write. The product only reads, but this demo does not prove the login cannot write. A source on a server that lists privileges reports what it found.
- **Switch Ask on.** Ask is off in the demo unless you ask for it, and it takes its key from a file only: the demo's `api` service does not read `source.env`, and `.env` reaches it only through the variables the compose file names, which do not include the key. Both packs ship an Ask folder (`domain-packs/<pack>/ask/`). To use them:
  1. Put the key of the model service in a file outside the repository that only its owner can read. This reads it from the terminal, so it stays out of the shell history (paste the key, press Enter, then Ctrl-D): `( umask 077; cat > "$HOME/neburyx-demo-ask.key" )`.
  2. The `api` container runs as user 1000. The check is that it can read the file and that group and others cannot (mode 0600); it does not check the owner. On Linux, if `id -u` is not 1000, run `sudo chown 1000 "$HOME/neburyx-demo-ask.key"`. On macOS with Docker Desktop this has not been tested for this guide: if the `api` service stops with `NEBURYX_ASK_API_KEY_FILE: the file cannot be read by this process`, Ask cannot be switched on from that machine with the shipped files.
  3. Add two lines to `.env`: `COMPOSE_FILE=compose.yaml:compose.ask.yaml` and `NEBURYX_DEMO_ASK_KEY_FILE=` followed by the absolute path of that file (`printf 'COMPOSE_FILE=compose.yaml:compose.ask.yaml\nNEBURYX_DEMO_ASK_KEY_FILE=%s\n' "$HOME/neburyx-demo-ask.key" >> .env`).
  4. Run `docker compose up --wait`. It recreates the services whose settings changed, and the one-shot loaders run again, so the demo graphs are loaded again.

  The override file `compose.ask.yaml` turns on the enterprise profile and `ai.preview` in the combined mapping, copies each pack's Ask folder into the demo's config volume (`/config/ask/<source id>/` inside the containers; nothing is written to your checkout) and mounts the key file read-only at `/run/ask/key`. Nothing is created on your machine if the file is missing: with the variable empty Compose stops and names the variable, and with no file at the path `docker compose up` stops and names the path. The key never goes into `.env`. Ask and the assistant then work on both demo graphs; `curl http://127.0.0.1:8080/v1/ai/status` shows them as available. **The AI case summary cannot be switched on in the demo with these files:** it needs `NEBURYX_SUMMARY_TOKEN_KEY_FILE`, and the demo's `api` service passes no such variable and mounts no token key file. The agent's plan run needs no key. A key the provider refuses is found on the first question: the start succeeds, and Ask answers "The model could not process this question. Nothing was run." See [Switch the AI features on](../../docs/ai-preview.md#first-run-with-one-anthropic-key) for the settings.
- **Check a source.** With the stack running, **run in** `deploy/demo`:

  ```bash
  docker compose run --rm --no-deps api test-source --name banking-demo
  docker compose run --rm --no-deps api test-source --name insurance-demo
  ```

  **You should see**, for each, the server version, the mapping summary, the read-only line and the degree lines for each entity type, and an exit code of `0` for pass and warn. Keep `--no-deps`: without it Compose starts the loaders again, which resets the graphs.
- **Start again.** (**Run in** `deploy/demo`.) Loading is for a fresh or a stopped stack: stop it first (`docker compose stop`), then run `docker compose up --wait`. Running `up` on a stack that is already running starts the finished loaders again and resets the graphs under the running API.
- **Rebuild the loader.** The loader image is built from this checkout the first time. After a change to a pack or to `tools/demo-graph`, run `docker compose build` (and then stop the stack and start it again).
- **Compose version.** The demo files use `extends` and the YAML tags `!reset` and `!override`, which need a newer Compose than the plain files of the Community install (2.24). The lowest Compose version that accepts them has not been tested (`!override` may need a later patch release than 2.24.0); use a current one.
- **The development override.** `compose.dev.yaml` publishes Postgres and each demo graph on a loopback address (`127.0.0.1`) at a port Docker picks, so tests and tools on the same machine can reach them. The compose tests use it with only those three services started (`db`, `demo-banking-graph` and `demo-insurance-graph`). It is not needed to use the demo.
- **Remove everything.** `docker compose down -v`, run in `deploy/demo`, removes the containers and the volumes. It cannot be undone; the demo holds nothing of yours.
