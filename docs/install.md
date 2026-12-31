# Install Neburyx Community

This guide puts Neburyx Community on your own machine with Docker Compose and connects it to your own graph database with a read-only login. It also covers what comes after: rotating a login, retention, upgrading and rolling back.

## Which path do I take?

Pick one. You do not need to clone the repository for the first two.

| Path | Who it is for | What it needs | How long |
|---|---|---|---|
| **A. Install on my own graph database** (the default), no clone | An analyst or an administrator who has a graph database that speaks Bolt and Cypher, such as Neo4j, and a read-only login for it | Docker, `curl` and `openssl`; the graph database; **no clone** | A few minutes, most of it the download of the two images, which depends on your connection |
| **B. I have no data yet: try Neburyx on demo data**, no clone | Anyone who wants to see Neburyx on data before pointing it at a graph of their own | The install of path A, and a throwaway Neo4j that the page starts for you with one command; **no clone** | A few minutes on top of path A, most of it the download of the Neo4j image (about 1 GB) |
| **C. Build from source** | A developer, or a team that builds its own image | Docker, `git` and `openssl`; **a clone of the repository** | The image build took about 40 seconds in one measured run, then the same start as path A |

- **Path A:** go on to [Install without cloning the repository](#install-without-cloning-the-repository). It is also the way to start path B.
- **Path B:** do steps 1 to 4 of path A (they need no graph database), then follow [Try Neburyx on demo data](try-with-demo-data.md). A bigger demo that starts its own graphs needs a clone: [the demo stack](demo-stack.md).
- **Path C:** go on to [Build from source](#build-from-source). The one command to get the files is `git clone https://github.com/Neburyx/neburyx neburyx`.

## Words used in this guide

- **Source:** one graph database that Neburyx reads. It is named in the mapping.
- **Mapping:** the file `neburyx.yaml` that says where your graph database is and what the labels and properties of your graph mean. It holds no password.
- **Gate:** the one checkpoint that every read of your graph database goes through. It checks, limits and records the read, and it runs only built-in templates and the read-only queries you write in your own mapping folder.
- **Domain pack:** a ready-made mapping for one kind of graph (for example banking fraud), kept in [`domain-packs`](../domain-packs/README.md). You can copy one and change it.
- **Investigation:** one saved piece of work on one source: the entity you started from, what you loaded, your filters and your notes.
- **Compose folder:** the folder that holds `compose.yaml`. It is `neburyx-install` on path A and `deploy/compose` of the clone on path C. **Every command in this guide runs in the Compose folder** unless its step names another folder.

## Supported graph databases

Neburyx supports graph databases that speak Bolt and Cypher. It connects over Bolt and reads with Cypher.

Neo4j is one of them: use 5.26 LTS or a 2026 release. The examples in this guide, such as the statements that create a read-only login, are written for Neo4j. On another database, create the login the way that database's own documentation says.

## What you need

- Docker Engine 28 or later with Docker Compose 2.24 or later. Check with `docker version` and `docker compose version`. With an older Engine, other machines on the same network segment can reach a port published on `127.0.0.1`. The settings files in this guide are optional files, which older Compose versions refuse.
- `openssl`, to make random passwords. macOS and most Linux systems have it. On Windows, use WSL, or make the values by hand as [the copy-and-paste page](compose-template.md) says.
- Path A: `curl` (the same systems have it). Without it, use [the copy-and-paste page](compose-template.md). Path C: `git`.
- A graph database that speaks Bolt and Cypher ([supported graph databases](#supported-graph-databases)) and a login for it, for the step [Connect your Neo4j](#connect-your-neo4j). You can install and start Neburyx first with no source and add the source afterwards.
- Port 8080 free on this machine, or another port that you set as `NEBURYX_PORT`.
- A mapping file that describes your graph. [The domain packs](../domain-packs/README.md) explain how to write one.

This guide was checked on macOS with Docker Desktop. It was not tried on Windows.

## Install without cloning the repository

Path A. You download three small files, write one settings file, and Compose pulls the published image `ghcr.io/neburyx/neburyx` at tag `0.2.2`. The files are those of the release `v0.2.2`, so they match that image.

### Step 1. Download the files

**Run in:** your home folder. Open a terminal (on macOS, the Terminal app; Docker Desktop must be running) and, if it is not in your home folder, run `cd ~` first. Run this block **once**: it makes a folder called `neburyx-install` in your home folder and leaves you inside it. If that folder already exists it changes nothing and says so, so it cannot replace a mapping you edited; each download runs only if the one before it worked. Compose names the project `neburyx`, so a second copy of this folder on the same machine would share the first one's containers and database; keep one install on a machine, or set `COMPOSE_PROJECT_NAME` in each `.env` to a name of its own.

```bash
[ -e neburyx-install ] && echo "neburyx-install already exists: nothing was changed" || {
  mkdir -p neburyx-install/initdb neburyx-install/config && cd neburyx-install \
  && curl -fsSLO https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/deploy/compose/compose.yaml \
  && curl -fsSL -o initdb/10-roles.sql https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/deploy/compose/initdb/10-roles.sql \
  && curl -fsSL -o config/neburyx.yaml https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/deploy/compose/config/neburyx.example.yaml \
  && ls -R
}
```

**You should see** the three files and nothing else (the layout of `ls` differs between systems):

```text
compose.yaml
config
initdb

./config:
neburyx.yaml

./initdb:
10-roles.sql
```

What each file is: `compose.yaml` starts the database and the app; `initdb/10-roles.sql` makes the database's two roles the first time it starts; `config/neburyx.yaml` is the mapping, here the sample with no source. No file needs to be made executable. The reference list of every setting, `.env.example`, is at `https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/deploy/compose/.env.example`; you do not need it to start.

**If you cannot use `curl`** (for example on Windows without WSL), open [the copy-and-paste page](compose-template.md) and save its first three blocks as files with the names it gives, then go on to step 2. (Its fourth block is the `.env` file for a reader who fills it in by hand; save it instead of running the command of step 2, never both.)

### Step 2. Write the settings file

**Run in:** the Compose folder, `neburyx-install`. The block above left you there; if you opened a new terminal, or step 1 said that the folder already exists, run `cd ~/neburyx-install` first (`pwd` prints the folder you are in). `.env` begins with a dot, so Finder and `ls` hide it; `ls -a` shows it.

This one command makes `.env` with random passwords and a cursor key, and names the published image:

```bash
[ -e .env ] && echo ".env exists; not overwritten" || ( umask 077; cat > .env <<EOF
NEBURYX_DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_MIGRATION_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_APP_PASSWORD=$(openssl rand -hex 24)
NEBURYX_CURSOR_KEY=$(openssl rand -base64 32)
NEBURYX_IMAGE=ghcr.io/neburyx/neburyx
NEBURYX_TAG=0.2.2
EOF
)
```

**You should see** nothing printed, and a new file `.env` in the folder. If it prints `.env exists; not overwritten`, a `.env` is already there and was left as it is.

The command refuses to touch a `.env` that already exists: Postgres sets its role passwords only when its volume is first made, so new passwords written over a running install would lock the app out of its own database, and a new cursor key would make open pages say "Start again". Changing a password after the first start is not done by this command. Never commit `.env`.

The cursor key signs the cursors of paged lists. Keep the same key across restarts: with it, a page that a person has open can still load its next page after the API restarts; without it, that page says "Start again", and, with the AI features on, the keyed hashes of the parameters in the audit events of Ask runs differ from one start to the next, so two runs of one question cannot be matched across a restart. Never commit it.

### Step 3. Start it

**Run in:** the Compose folder.

```bash
docker compose up --wait
```

The first start downloads two images, `ghcr.io/neburyx/neburyx:0.2.2` and `postgres:16.15`, so it takes longer than the next ones.

**You should see** a lot of log lines, then the command returns to your prompt. The last lines say `Container neburyx-api-1 Healthy`. During a first start the database may print a line that begins `ERROR:  relation "graphile_worker.migrations" does not exist`; it belongs to the first migration and is not a problem. Check that the command succeeded with `echo $?`, which prints `0`.

`up` stops before the database or the app starts if a password or the cursor key is missing or breaks its rule: the error at the end of its output names the service that failed. If `up` stops with an error that names a service after a setting, for example `service "NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes" didn't complete successfully`, run `docker compose logs NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes` with that service's name: it says what is wrong with the setting and how to make a valid one. Those services run once and then show as `Exited (0)` in `docker ps -a`: that is normal.

### Step 4. Check that it is ready

**Run in:** any folder.

```bash
curl http://127.0.0.1:8080/readyz
```

**You should see** `{"status":"ready","checks":{"database":"ok","migrations":"ok"},"sources":{"reachable":0,…` and so on. An image newer than 0.2.2, such as one you build from the source, also lists `"auditAppend":"ok"` among the checks. (Without `curl`, open `http://127.0.0.1:8080/readyz` in a browser.) Then open `http://127.0.0.1:8080` in a browser. With the `sources: []` mapping you downloaded, the page is titled "Investigations", carries the tag "No sign-in", says "No source connected" and "No investigations yet". Nothing is wrong: the next sections add your source. If you have no Neo4j of your own yet, go on with [Try Neburyx on demo data](try-with-demo-data.md) instead. If you set `NEBURYX_PORT`, use that port in both places.

## Loopback only

The install publishes the API on `127.0.0.1` only: other machines cannot reach it, and Postgres publishes nothing. As shipped the app has no sign-in, so **do not change the published address**. [Set up sign-in](identity.md) turns sign-in on, on a fresh application database. Neburyx cannot see how Docker publishes its port, so it cannot warn you if you change it.

Confirm it. **Run in:** the Compose folder.

```bash
docker compose port api 8080
```

**You should see** `127.0.0.1:8080` (or your `NEBURYX_PORT`). Any other address, such as `0.0.0.0`, means the app is open to your network: run `docker compose down`, put the compose file back as shipped and start again.

## Connect your Neo4j

A source is one graph database, named in the mapping file. Neburyx reads it and never writes to it. Everything in this section runs in the Compose folder. You can do it after the install above has started with no source, and the install stays up while you do it.

### The mapping file

Open `config/neburyx.yaml` in the Compose folder with a text editor and replace its `sources: []` line with the block below (change the names to yours), or keep your mapping in another folder and set `NEBURYX_CONFIG_DIR` in `.env` to that folder; the file in it must be called `neburyx.yaml`. The folder is mounted read-only. [The domain packs](../domain-packs/README.md) describe how to write the mapping. This is the smallest one that loads:

```yaml
sources:
  - id: my-graph
    uri: "bolt://neo4j.internal.example:7687"
    database: neo4j
    auth: { kind: basic, username_env: MY_GRAPH_USER, password_env: MY_GRAPH_PASSWORD }
    entities:
      - type: account
        label: Account
        stable_id: accountId
```

- `uri` is read **inside the `api` container**. `localhost` there is the container, not your machine. Give an address that the container can reach, and give an address, not a name that is slow to resolve (see [The readiness limit](#the-readiness-limit)). For a Neo4j that runs on the same Mac as Docker Desktop, use `bolt://host.docker.internal:7687` (a name Docker Desktop gives to your machine; on Linux it is not set, so give the machine's own address).
- The login is never in the mapping. `username_env` and `password_env` name two variables, which you set in the next step.

### The source login

**Run in:** the Compose folder. Put the two variables in a file named `source.env` next to `.env`. The command adds to the file, so that nothing already in it is lost; if it already holds these names, edit them instead:

```bash
( umask 077; touch source.env ) && chmod 600 source.env && cat >> source.env <<'EOF'

MY_GRAPH_USER=neburyx_reader
MY_GRAPH_PASSWORD=replace-with-the-password
EOF
```

**Open `source.env` in a text editor now and replace both values with the real login** (`replace-with-the-password` is a placeholder, not a password). Write each value as it is. A password that holds a `$`, a space or a `#` needs care: Compose reads a `$` in an env file as the start of a variable. Put such a value between single quotes (`MY_GRAPH_PASSWORD='pass$word'`), which Compose takes literally, or use a password of letters and digits. Never commit the file (git ignores it in a clone). `docker compose config` prints the values of this file once it exists, so never paste or share its output. Apply the change, together with the mapping you edited above (Compose does not notice a change inside the mounted mapping file by itself, so recreate the service):

```bash
docker compose up --wait --force-recreate api
```

**You should see** the `api` service restart and the command return to your prompt. `curl http://127.0.0.1:8080/v1/sources` (or `http://127.0.0.1:8080/v1/sources` in a browser) then lists the source. If `source.env` is missing, or a variable it needs is not set, the API still starts, logs `source.credentials_missing` for that source and does not read it.

### A login that can only read

Give Neburyx a login that can read and nothing else. On a Neo4j that has roles, that is a role with access to the database, the right to traverse and read its graph, and the rights to list its indexes and constraints so the index checks can run. A Neo4j administrator makes it with the statements below, run on the Neo4j server in the database `system`: connect with `cypher-shell -d system`, or type `:use system` first in `cypher-shell` or Neo4j Browser. Neo4j refuses an administration command in a session on any other database. They grant read privileges only (replace `<database>` and the password):

```
CREATE ROLE neburyx_read_only;
GRANT ACCESS ON DATABASE <database> TO neburyx_read_only;
GRANT MATCH {*} ON GRAPH <database> TO neburyx_read_only;
GRANT SHOW INDEX ON DATABASE <database> TO neburyx_read_only;
GRANT SHOW CONSTRAINT ON DATABASE <database> TO neburyx_read_only;
CREATE USER neburyx_reader SET PASSWORD 'replace-with-the-password' CHANGE NOT REQUIRED;
GRANT ROLE neburyx_read_only TO neburyx_reader;
```

Neburyx never writes, but it does not take the login's word for it: `test-source` checks what the login can do. A login that holds any privilege beyond access, traverse, read, match, execute, load, and listing indexes and constraints is reported as one that can write.

### Check the source

**Run in:** the Compose folder.

```bash
docker compose run --rm --no-deps api test-source --name my-graph
```

**You should see** the server version, a summary of the mapping, whether the login can write, whether the mapping fits the source, and how the server counts the neighbors of each entity type, then an `Outcome:` line (`pass` or `warn`) and an exit code of 0. Read the `Read-only:` line **and the `Login can write:` line under it**. You want `Login can write: no`. `Login can write: yes` comes with `Outcome: warn` and exit code 0, so it does not stop anything: do not investigate your data until you have a login that can only read.

| Line | What it means |
|---|---|
| `Read-only: privileges inspected` | The server listed the login's privileges. The next line, `Login can write: no` or `yes`, says what they allow. |
| `Read-only: not verified` | The server cannot list privileges, or the list could not be read. Nothing is claimed about the login. |
| `Read-only: write probe` | You ran `--write-probe`, which tries one write in a transaction that is always rolled back. Use it only in a test environment, never on a source you cannot afford to touch. |

The exit code is `0` for pass and warn, `1` for fail (and for a configuration or database problem), and `2` for a usage error or a source name that is not in the mapping.

If it does not work:

| Exit code | What to do |
|---|---|
| `0` | The source passed or warned. Read the `Mapping checks:` lines for any warning. |
| `1` | The check failed, or the configuration or the database could not be read. Read the `Reason:` line: a refused sign-in means the values in `source.env`; an unreachable source means the `uri` (an address the container can reach); a mapping finding names the part of the mapping to fix. |
| `2` | A usage error, or a source name that is not in the mapping file. Check the name after `--name` against the `id` in `config/neburyx.yaml`. |

When the check passes, refresh the app in your browser, open **Search**, choose the source and search for an ID you know is in your graph (a value of the property you gave as `stable_id`, or of a property you listed as searchable). If nothing is found, the mapping does not yet describe what the graph holds: [the mapping guide](mapping-guide.md) says how to check each key.

### What the demo does not verify

The Community demo prints `Read-only: not verified` for both of its sources. Neo4j Community cannot list privileges, and the demo's logins are ordinary logins that can write. The product only reads, but the demo does not prove that a login cannot write, and this guide claims nothing more for it. A source on a server that lists privileges reports what it found. On Community the start also logs an info line (level 30) `source.read_failed` with `UnsupportedAdministrationCommand` for each source (`docker compose logs api` shows it): the start check asks for the login's privileges, the server refuses, and Neburyx goes on with `not verified`. That is expected.

### The readiness limit

`/readyz` allows 2 seconds for its check of the database. The API looks the database name up once and keeps the address, so a database name that is slow to resolve (a `.local` name can take about 5 seconds on macOS) costs one lookup at start and `/readyz` stays ready; a start or a `neburyx migrate` that cannot open a connection within 10 seconds stops and says the name lookup or the connection took too long. In this install the database is `db`, so a slow name does not arise. To change them, set `NEBURYX_READINESS_LIMIT_MS` (500 to 60000, for `/readyz`) or `NEBURYX_DATABASE_CONNECT_TIMEOUT_MS` (1000 to 120000, for a connection; the `migrate` service reads it too) in `.env`: the compose file passes both on, and an empty value counts as not set. The [API README](../services/api/README.md) (*Probes*) describes them. A source's `uri` is a different path: give it an address, as above.

## Switch the AI features on (optional)

Nothing here is needed to run Neburyx. Ask, the assistant and the AI case summary are unavailable until you give an AI provider a key; the agent's plan run needs no key. With an Anthropic key, Ask, the assistant and the AI case summary can run; each needs a little more than the key. The steps, in the Compose folder:

1. Put `NEBURYX_ASK_API_KEY=<your key>` in `source.env` (mode 0600; not in `.env`, which never reaches the `api` service).
2. Make the Ask folder (it may be empty): `mkdir -p config/ask`. Without it the `api` service stops at start and `docker compose logs api` names `NEBURYX_ASK_MAPPING_FOLDER`. A source gets its Ask files in `config/ask/<source id>/` (`classification.md` and `intents.json`; the packs under `domain-packs/<pack>/ask/` have working ones to copy), and once the mapping has a source, the folder must hold a subfolder for at least one of them.
3. For the summary only: make its token key under `config/` and name it in `source.env`.
4. Recreate the two services that read `source.env`: `docker compose up --wait --force-recreate migrate api`.

[First run with one Anthropic key](ai-preview.md#first-run-with-one-anthropic-key) gives each step in full, what `GET /v1/ai/status` then says, and what you see when the key is wrong. The agent's plan run needs no key.

## Rotate a source's login

Rotating the login of a source needs a restart of the `api` container, because it reads the login when it starts.

1. On your graph database, create the new login with the same role as the old one (see [A login that can only read](#a-login-that-can-only-read)).
2. Put the new values in `source.env`.
3. Recreate the container: `docker compose up --wait --force-recreate api`.
4. Check it: `docker compose run --rm --no-deps api test-source --name my-graph`. A wrong value shows as `Outcome: fail` with `Reason: The source refused the sign-in.`
5. Only then revoke the old login on your graph database.

The cursor key is kept, so a page that a person has open still loads its next page after the recreate.

## If a source is pointed at another database

If you change a source's `uri` or `database` in the mapping, its investigations open read-only until you confirm the change, so that none quietly shows another graph. Recreate the API with the changed file (`docker compose up --wait --force-recreate api`), test the new connection with `test-source`, then confirm it. The command refuses until the API has started with the new mapping and a test has reached the new connection:

```bash
docker compose run --rm --no-deps api source rebind my-graph --confirm my-graph
```

What a person sees meanwhile, and what the command checks, is in [source-rebind.md](source-rebind.md).

## Retention

How long deleted investigations stay restorable and how long export files are kept are set by an optional `retention` block in the mapping file:

```yaml
# retention:
#   deleted_investigations_days: 30
#   exports_days: 7
```

The defaults are 30 and 7 days, and each takes 1 to 365. A key the file sets decides its value, which the console then cannot change; leave it out to let an Administrator set it on the page **AI and privacy**, where it applies to what is made or deleted from then on. A value in the file that is out of range or of the wrong type stops the API at start and names the key, and a change to the file applies after the API restarts. Evidence packs are kept for ever unless you set `evidence_packs_days` (1 to 36500) in the same block. See [configuration.md](configuration.md#retention).

The history of saved patterns in every install and, where sign-in is on, whole months of the audit trail are also removed once they are older than `NEBURYX_AUDIT_RETENTION_DAYS`, 365 days by default ([retention](audit-storage.md#retention)). In this install, set it in `.env`, not in `source.env`. Left unset, an Administrator can change it on the page **AI and privacy**.

## Try it on demo data (path B)

You have installed Neburyx and have no graph database of your own to connect yet. [Try Neburyx on demo data](try-with-demo-data.md) starts a throwaway Neo4j with one command, loads a few hundred synthetic nodes into it with one script, points the install you just made at it and walks you through an investigation. It needs no clone. It changes nothing in your own graph database, because it does not touch it.

Once an investigation opens, [the user guide](guide/index.md) shows how to read it, task by task.

## Build from source

Path C. You clone the repository, build the image yourself and run it with the same compose file.

**Run in:** any folder where you want the clone to live. This makes a folder called `neburyx`:

```bash
git clone https://github.com/Neburyx/neburyx neburyx
cd neburyx
```

**Run in:** `neburyx`, the repository root. This builds the image and names it `neburyx`:

```bash
docker build -f deploy/docker/Dockerfile -t neburyx .
docker image ls neburyx
```

**You should see** build output, then a table with one row whose repository is `neburyx` and whose tag is `latest`. The build took about 40 seconds in one measured run.

**Run in:** `neburyx`. This goes to the Compose folder of the clone, makes the mapping file (git ignores it, so your mapping is never committed) and writes the settings file:

```bash
cd deploy/compose
[ -e config/neburyx.yaml ] || cp config/neburyx.example.yaml config/neburyx.yaml
[ -e .env ] && echo ".env exists; not overwritten" || ( umask 077; cat > .env <<EOF
NEBURYX_DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_MIGRATION_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_APP_PASSWORD=$(openssl rand -hex 24)
NEBURYX_CURSOR_KEY=$(openssl rand -base64 32)
EOF
)
```

The settings file names no image: Compose then runs the image `neburyx` at the tag `latest`, which is the one you just built. The same refusal to overwrite a `.env` holds as in path A, for the same reason, and the same cursor-key rule.

To fill `.env` in by hand instead of the command above, run `cp .env.example .env` and `chmod 600 .env` in the Compose folder, then make the values with `openssl rand -hex 24` (run it three times, one for each password; letters and digits only, because the passwords are put into connection strings) and `openssl rand -base64 32` (the cursor key). Leave `NEBURYX_IMAGE` and `NEBURYX_TAG` commented out, as the file has them.

Then run steps 3 and 4 of path A above, in `neburyx/deploy/compose`. Without the build, or with the image under another name, Compose says it cannot find `neburyx:latest`.

To run the published image from a clone instead, skip the build and add `NEBURYX_IMAGE=ghcr.io/neburyx/neburyx` and `NEBURYX_TAG=0.2.2` to `.env`.

## Upgrade

**Run in:** the Compose folder, except where a block says otherwise.

A mapping file that sets a key of the `retention` block keeps deciding it; the key for deleted investigations covers deleted saved patterns too. Before going back to an earlier version, which does not read the values saved in the console, set those you rely on in the mapping file.

*Path A (published image).* Each release has its own tag. To upgrade to a newer one, download `compose.yaml` of that release again (the same address as in step 1 with the new tag in place of `v0.2.2`; the other files of the folder stay as they are, and the database keeps its data: what is in `initdb` runs only when the database is first made, so an install that has `initdb/10-roles.sh` from an earlier release needs no change there), set `NEBURYX_TAG` in `.env` to the new tag without the `v`, and run:

```bash
docker compose up --wait
```

*Path C (your own build).* Build the new image with a tag of your own, so that the earlier one stays: go to the repository root, update the clone, build, and come back (here with the tag `0.3.0` as an example):

```bash
cd ../..
git pull
docker build -f deploy/docker/Dockerfile -t neburyx:0.3.0 .
cd deploy/compose
```

Then set `NEBURYX_TAG` in `.env` to that tag and run the same command as above.

The database migrations run before the API starts. If you start the containers yourself, run `neburyx migrate` with the new image before you start the new API:

- On the database of release 0.2.2 or earlier, the API does not start until `migrate` has run. It exits and tells you to run `neburyx migrate`; where the mapping file has no type rule, the reason it gives is that the audit store cannot take a write.
- Where the database lacks only the table of recorded type rules and the mapping file has no type rule, the API starts, reports not ready and is ready once `migrate` has run, without a restart. With a type rule in the file it does not start, and says to run `neburyx migrate` first. After `migrate` it still does not start until the rules are recorded, with `docker compose run --rm --no-deps api type-rules record`.

Where the AI code is loaded (by default it is, for the agent; see [the compose README](../deploy/compose/README.md#the-ai-settings)) or people sign in, they include the enterprise migrations, which are applied last and recorded in their own history; the `migrate` service reads the same `source.env`, on/off settings, mapping and `NEBURYX_PROFILE` as the `api` service, so with only one of the two older switch settings `migrate` stops first and says which is missing (see [the compose README](../deploy/compose/README.md)). If an enterprise migration fails, the others of that run stay applied. [Switch the AI features on](ai-preview.md) says how to set them up.

Upgrading from 0.2.2 or earlier, check these before you start the new release:

- **Where people sign in, nobody reads a source until you grant it.** This release needs a grant for each person and source, Administrators included, and 0.2.2 has none. Once the new release runs, give each one with `docker compose run --rm --no-deps api grant <person> <source>` ([grants](grants.md)). Properties marked `pii` are masked for everyone who signs in; only a person whose grant allows it can [turn masking off](grants.md#the-sensitive-properties-grant). A Viewer can no longer save, export or use the AI features.
- **In user-based mode, `admin disable` counts Administrators differently.** It now refuses to disable the last local Administrator even where an emergency account, or an account left over from single sign-on, still has that role. With single sign-on nothing changes.
- **Where people sign in, earlier files are refused.** Export files and evidence packs made before the upgrade are refused afterwards, and trying to download such an export deletes its file. Download what you need before you upgrade.
- **Old records are removed.** The history of saved patterns in every install and, where sign-in is on, whole months of the audit trail are removed once they are older than `NEBURYX_AUDIT_RETENTION_DAYS`, 365 days by default ([retention](audit-storage.md#retention)). To keep them longer, set it in `.env` before you start the new release, and start it with that release's `compose.yaml`: the one of 0.2.2 does not pass the setting on. A value in `source.env` does not work: the compose file sets the variable itself, so the API gets an empty value, which means 365 days.
- **The upgrade copies the audit table.** Allow about twice its current size on disk, and a short stop, as reads wait for their audit record while it is copied ([cost](audit-storage.md#what-the-upgrade-costs)).
- **A `degree` entry may now be refused.** One whose `property` or `observed_at` is the `stable_id` of another entity type stops the start, and the message names the entry ([degree counts](../domain-packs/README.md#degree-counts-you-maintain-yourself)).
- **So may the `pii` marks of a source.** A source may mark at most 2,000 properties `pii`, and the name of each, written `Type.property`, may be at most 512 characters. A mapping over either limit stops the start, and the message says which.

### Rules that hide types from a role

A [`hidden_types` rule](grants.md#hide-types-from-a-role) hides types of a source from a role.

- **Before you add a rule, upgrade every process and stop any older one:** an older process cannot check it.
- **Record a rule before you restart with it:** write it in the mapping file, run `docker compose run --rm --no-deps api type-rules record`, then `docker compose up --wait --force-recreate api`. The API does not start with rules that are not recorded ([the steps](grants.md#add-or-change-a-rule)).
- **While a rule is in use, do not go back to a release from before `hidden_types`:** such a release refuses a mapping file that holds the key, and checks nothing without it. See [Going back](audit-storage.md#going-back).
- **A change to which properties a source marks `pii`** makes that source's earlier export files, evidence packs and chat answers unavailable to signed-in people. **Restart every process after one:** a process with the old file still serves the value unmarked.

## Roll back by one tag

**Run in:** the Compose folder.

**Going back to 0.2.2 or earlier from a later release is more than the tag, and the earlier release enforces less:** it ignores grants and hidden types, shows `pii` values to signed-in people unless they turn masking on, and lets a Viewer save and export. Read [Going back](audit-storage.md#going-back) before you change anything: it says what you lose, what to do first and gives the script the database needs. Do what it says to do first, while the later release still runs. Then, with the later release's tag and `compose.yaml` still in place:

1. Save the script of that page, from `BEGIN;` to `COMMIT;`, as `audit-rollback.sql` in the Compose folder.
2. Stop the API: `docker compose stop api`. Leave the database running.
3. Run the script:

   ```bash
   docker compose exec -T db sh -c 'PGPASSWORD="$NEBURYX_DB_MIGRATION_PASSWORD" psql -h 127.0.0.1 -U neburyx_migrate -d neburyx -v ON_ERROR_STOP=1' < audit-rollback.sql
   ```

   It worked when the output ends with `COMMIT`. The script is one transaction, so a run that stops with an `ERROR` has changed nothing. Do not start the earlier release until the script has worked. Running it again is safe: on a database already rolled back it stops and says `there is nothing to roll back`.
4. Change the tag as below. Between the script and the change, do not run `docker compose up`: with the later release's tag it runs `migrate`, which converts the audit table again.

To go back, set `NEBURYX_TAG` to the previous tag (on path A, put the `compose.yaml` of that release back too) and run `docker compose up --wait` again. The older image's migrate step accepts a database that has migrations it does not ship: it applies only what is pending, prints `nothing to apply` when nothing is, and never undoes a migration.

- Going back one tag is supported. Going back further is not: the command cannot tell how far back an image is, so it accepts any, but compatibility is promised for the previous tag only.
- A migration file of the older image that is not applied yet but sorts before one that is applied is refused: the run stops, names the file and applies nothing, because it would run after migrations that on every other database run after it.
- From 0.2.2 the previous tag is 0.2.1. 0.2.2 changes no migration (it changes the web app, two log levels, the role script of a new install and the documentation), so its database is the one 0.2.1 makes; going back to 0.2.1 was not run by hand for this release.
- From 0.2.1 the previous tag was 0.2.0. 0.2.1 changed no migration and no behaviour of the product, so its database was the one 0.2.0 makes; going back to 0.2.0 was not run by hand for that release.
- From 0.2.0 the previous tag was 0.1.0. Going back to it was run by hand: a stack started on 0.1.0 with its own mapping, upgraded to 0.2.0 and put back on 0.1.0 kept its saved work, and the migrate step printed `nothing to apply`. Exports, saved patterns, evidence packs, sign-in accounts and saved property filters were not tried. The 0.1.0 image refuses a mapping that uses keys added since it (for example `description`, `analysis_role`, `screening` and `property_display`): remove them before going back, as [the mapping guide](mapping-guide.md) says for `property_display`.

## If something goes wrong

Run each fix in the Compose folder.

| What you see | What it means and what to do |
|---|---|
| Step 1 says `neburyx-install already exists: nothing was changed`, but an earlier try stopped at a failed download | The folder is half made and holds nothing of yours yet. Go back to your home folder with `cd ~`, check with `ls -R neburyx-install` that you changed nothing in it, remove it with `rm -rf neburyx-install` and run the block again. |
| `curl: (22) The requested URL returned error: 404` in step 1 | The address is wrong or the tag does not exist. Copy the line again from this page; each address names the tag `v0.2.2`. |
| `up` stops with `set NEBURYX_… in the .env file` | `.env` is missing or a value is empty. Compose reads `.env` from the folder you run it in: change to the Compose folder, and write `.env` as in step 2. |
| `up` stops and names a service after a setting, such as `NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes` | That setting breaks its rule. Run `docker compose logs` with the service's name: it says what is wrong and how to make a valid value. |
| The `db` service keeps restarting (`exited with code 126`), its log says `bad interpreter: Permission denied`, and `migrate` says `the database could not be reached` | You are using the script `initdb/10-roles.sh` of release 0.2.0 or 0.2.1, which has to be executable. Run `chmod +x initdb/10-roles.sh` (or take `initdb/10-roles.sql` of a later release instead and delete the script), then `docker compose down -v` (this removes the half-made database, which holds nothing yet) and `docker compose up --wait`. Running `up` again alone does not help: the database was already half made. |
| `pull access denied` or `manifest unknown` for the image | On path A, check `NEBURYX_IMAGE` and `NEBURYX_TAG` in `.env` against step 2. On path C, the image was not built, or has another name: build it as above. |
| Port 8080 is in use | Set `NEBURYX_PORT` in `.env` to a free port, run `docker compose up --wait` again and open that port. |
| `up` refuses the optional settings file, or an option it does not know | Your Compose is older than 2.24. Upgrade Docker Compose. |
| A service did not become healthy | `docker compose ps` shows which one; `docker compose logs api`, with that service's name in place of `api`, says why. |
| `/readyz` answers but your source is listed as unreachable | Run [`test-source`](#check-the-source) and read its `Reason:` line. |
| You want to start over | `docker compose down -v` in the Compose folder removes this install's containers and its database. It cannot be undone. |

## Stop and remove

**Run in:** the Compose folder. `docker compose stop` stops the stack and keeps everything; start it again with `docker compose up --wait`. `docker compose down` stops and removes the containers and keeps the database and the export files. `docker compose down -v` also removes them. Do not use `-v` to upgrade or roll back.
