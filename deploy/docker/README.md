# deploy/docker

The container image: one image that holds the API, the built web app and the host commands listed below.

Build it from the repository root:

```bash
docker build -f deploy/docker/Dockerfile -t neburyx .
```

A build from a clone gives the web app no release version, so its documentation links name `main`. A release is built with `--build-arg NEBURYX_VERSION=<major>.<minor>.<patch>`, which makes the links name the tag `v<version>` (the release script does this; see [the release README](../release/README.md#the-version-in-the-app)). Any other value stops the build.

Start it with one of these commands (`api` is the default):

```bash
docker run --rm -e DATABASE_MIGRATION_URL=… -e DATABASE_APP_ROLE=… neburyx migrate
docker run --rm -p 127.0.0.1:8080:8080 -e DATABASE_URL=… neburyx api
docker run --rm -e DATABASE_URL=… -e NEBURYX_CONFIG=… -v …:… neburyx test-source --name <source> [--write-probe]
docker run --rm -e DATABASE_URL=… -e NEBURYX_CONFIG=… -v …:… neburyx source rebind <source> --confirm <source>
```

| Command | What it does |
|---|---|
| `api` | Runs the API and serves the web app. |
| `migrate` | Creates or upgrades the application database. |
| `test-source --name <source> [--write-probe]` | Tests one configured source and its mapping (below). |
| `source rebind <source> [--confirm <source>]` | Confirms a source that was pointed at another database on purpose (below). |
| `type-rules` | Prints what the mapping file hides from each role and whether that is what is recorded; it changes nothing and reads no source. It needs `DATABASE_URL`, `NEBURYX_CONFIG` and a migrated database, not an API that has started. |
| `type-rules record` | Records what the mapping file hides from each role, for each of its sources, prints what each role newly hides and shows, and writes an audit event for each source that changes. It needs what `type-rules` needs; it works with no API running (`docker compose run --rm --no-deps api type-rules record`). |
| `init --source <source> --uri <uri> [--database <name>] [--username-env <name>] [--password-env <name>] [--connect-wait-ms <ms>] [--out <file>]` | Reads the schema of a Neo4j database through the gate and writes a draft mapping, to standard output or to a new file with `--out`; it never overwrites a file. The credentials come from the variables the two `-env` flags name (`NEO4J_USERNAME` and `NEO4J_PASSWORD` by default); the database is `neo4j` unless `--database` names another. |
| `admin invite --role <administrator\|investigator\|viewer> [--name <name>] [--email <address>] <sign-in name>` | Prints a one-time invite link for a new person (user-based sign-in). |
| `admin recovery-link --reset <password\|authenticator> <sign-in name>` | Prints a one-time link that resets a person's password or authenticator (user-based sign-in). |
| `admin disable <sign-in name> \| --id <account id> \| --email <address>` | Disables an account (any sign-in mode). |
| `admin enable <sign-in name> \| --id <account id> \| --email <address>` | Enables a disabled account again (any sign-in mode). |
| `admin break-glass create [--replace]` | Creates the break-glass account of single sign-on, asking for its name, password and authenticator in an interactive terminal (`docker run -it`); `--replace` gives the existing one a new password and authenticator and ends its sessions. |
| `admin break-glass unlock` | Clears the sign-in limits of the break-glass account (single sign-on). |
| `grant [--sensitive] <person> <source>`, `revoke <person> <source>`, `grants [<person>]` | Gives a person a source, takes it back, or lists the grants. With sign-in on, nobody reads a source without one ([grants](../../docs/grants.md)). |
| `link <source> <entity-type> <stable-id> [--case-ref <reference>] [--expires-in <hours>]` | Prints a signed deep link ([signed links](../../docs/signed-links.md)). |
| `verify-audit` | Checks the audit trail against its seals ([audit storage](../../docs/audit-storage.md#checking-the-trail)). |
| `verify-pack <pack-file> --public-key <key-file>` | Checks a downloaded evidence pack offline, with the signer's public key: the signature, every checksum and the manifest ([evidence packs](../../docs/evidence-packs.md#checking-a-pack-offline)). |

The `admin` commands work on an installation: they need the same `DATABASE_URL` and `NEBURYX_CONFIG` (with `auth.mode` set) as the API, the mapping file mounted and an API that has started once on the database; see [Set up sign-in](../../docs/identity.md). `verify-pack` opens no database.

- `test-source` tests one configured source as the local identity and prints the server version, whether it is supported, a summary of the mapping, whether the login can write (from its privileges where the server lists them, otherwise "not verified") and whether the mapping fits the source: the labels, relationship types, indexes and stable ids it names must exist, and a failure is exit `1`. It also prints, for each entity type that has a mapped relationship, whether the server counts its neighbors from the degree of the node (cheap), by expanding (not cheap) or in a way it could not tell, and the server version that was found on; these results never change the outcome. When the API starts, a mapping that does not fit a source it can reach stops the start with a message that names the problem; a source that is down at the start is checked when it first answers, and a failing check marks it unavailable with the reason. A finding refuses no read by itself: what it does not name is read as usual, and a missing or unready index refuses only the reads that need it. It exits `0` for pass and warn, `1` for fail and for a configuration or database problem, and `2` for a usage error or a source name that is not configured. It needs the same `DATABASE_URL` and mapping file as the API, the credentials the mapping names, and an API that has started once. With `--write-probe` it also opens a write transaction on the source, runs one statement that creates an empty node, and rolls the transaction back, to confirm that a login cannot write; use it in a test environment, never against a source you cannot afford to touch. It prints a line on stderr before it does.
- `source rebind` confirms a source that was pointed at another database on purpose, so that its investigations open normally again. It needs a `test-source` run on the new connection first, reads nothing from the source and prints no address or login; see [docs/source-rebind.md](../../docs/source-rebind.md).
- The image carries the enterprise code (`/app/ee`, with its `LICENSE` and the default prompt files in `/app/ee/ask/prompts`; no typology text is shipped: a source's own `typologies.md` in its Ask folder is used, and `NEBURYX_SUMMARY_TYPOLOGY_FILE` or `NEBURYX_ASSISTANT_TYPOLOGY_FILE` name an operator's file instead) and loads it where the agent is not switched off (`NEBURYX_AGENT_ENABLED` unset, empty or `on`; the agent calls no model and needs no key), where an AI provider key is set (`NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE`) and Ask, the summary or the assistant is on, where both `NEBURYX_PROFILE=enterprise` and `ai.preview: true` in the mapping file are set, or where `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` or `NEBURYX_EVIDENCE_STORE_DIR` is set. The start-up of the image is the script `entrypoint.mjs`, which registers the enterprise code and then runs the same commands as above, in the same process; with `NEBURYX_AGENT_ENABLED=off`, no provider key, the older switch off and neither evidence setting this part of the enterprise code is never loaded. With only one of the two older settings set, `api` and `migrate` stop and say which is missing. When the AI features are on, the `api` command also needs the Ask settings from the environment (`NEBURYX_ASK_MAPPING_FOLDER` while Ask is on; see [Switch the AI features on](../../docs/ai-preview.md)). Give the `migrate` command the same provider key and on/off settings (`NEBURYX_AGENT_ENABLED` included), the two evidence settings, `NEBURYX_PROFILE` and `NEBURYX_CONFIG` as the `api` service (and mount the mapping file in it), so that it also applies the enterprise migrations. The enterprise code keeps its own copy of the shared contracts under `/app/ee/ask/node_modules`; the two copies are compatible because the API checks a reply by calling the schema it holds, never by comparing classes.
- The sign-in code (`/app/ee/auth`, with its `data` folder) is loaded apart from the rest: only where `auth.mode` is set in the mapping file, whatever the settings above, by `api` and `migrate` alike, and it switches no other feature on. With `user_based`, people sign in with local accounts ([Set up sign-in](../../docs/identity.md)). With `sso`, people sign in at an OpenID Connect provider and get a role from its groups ([Single sign-on](../../docs/identity.md#single-sign-on)). Give `migrate` the same `NEBURYX_CONFIG` as `api`. With a mode, `server.public_url` must be set, and a request for sign-in or for a person is accepted only when it arrives as it says (see [configuration](../../docs/configuration.md#sign-in)); over loopback `http`, publish the port on loopback only.
- The image holds no credentials and no `neburyx.yaml`. Settings arrive as environment variables;
  the configuration file is mounted. It runs as the unprivileged `node` user and stops cleanly on
  `SIGTERM` and `SIGINT`.
- The API listens on `0.0.0.0:8080` inside the container. Publish the port on `127.0.0.1` only, as
  above: with no `auth.mode` set the app has no sign-in.
- `pnpm test:image` builds the image and checks it with a Postgres container (it needs Docker and
  takes a few minutes). CI also builds it for `linux/amd64` and `linux/arm64`:
  `docker buildx build --platform linux/amd64,linux/arm64 -f deploy/docker/Dockerfile --output type=oci,dest=neburyx.oci.tar .`
  then `node deploy/docker/check-platforms.mjs neburyx.oci.tar`.
