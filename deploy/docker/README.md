# deploy/docker

The container image: one image that holds the API, the built web app, the `migrate` command, the `test-source` command and the `source rebind` command.

Build it from the repository root:

```bash
docker build -f deploy/docker/Dockerfile -t neburyx .
```

Start it with one of four commands (`api` is the default):

```bash
docker run --rm -e DATABASE_MIGRATION_URL=… -e DATABASE_APP_ROLE=… neburyx migrate
docker run --rm -p 127.0.0.1:8080:8080 -e DATABASE_URL=… neburyx api
docker run --rm -e DATABASE_URL=… -e NEBURYX_CONFIG=… -v …:… neburyx test-source --name <source> [--write-probe]
docker run --rm -e DATABASE_URL=… -e NEBURYX_CONFIG=… -v …:… neburyx source rebind <source> --confirm <source>
```

- `test-source` tests one configured source as the local identity and prints the server version, whether it is supported, a summary of the mapping, whether the login can write (from its privileges where the server lists them, otherwise "not verified") and whether the mapping fits the source: the labels, relationship types, indexes and stable ids it names must exist, and a failure is exit `1`. It also prints, for each entity type that has a mapped relationship, whether the server counts its neighbors from the degree of the node (cheap), by expanding (not cheap) or in a way it could not tell, and the server version that was found on; these results never change the outcome. When the API starts, a mapping that does not fit a source it can reach stops the start with a message that names the problem; a source that is down at the start is checked when it first answers, and a failing check marks it unavailable with the reason. A finding refuses no read by itself: what it does not name is read as usual, and a missing or unready index refuses only the reads that need it. It exits `0` for pass and warn, `1` for fail and for a configuration or database problem, and `2` for a usage error or a source name that is not configured. It needs the same `DATABASE_URL` and mapping file as the API, the credentials the mapping names, and an API that has started once. With `--write-probe` it also opens a write transaction on the source, runs one statement that creates an empty node, and rolls the transaction back, to confirm that a login cannot write; use it in a test environment, never against a source you cannot afford to touch. It prints a line on stderr before it does.
- `source rebind` confirms a source that was pointed at another database on purpose, so that its investigations open normally again. It needs a `test-source` run on the new connection first, reads nothing from the source and prints no address or login; see [docs/source-rebind.md](../../docs/source-rebind.md).
- The image carries the enterprise code (`/app/ee`, with its `LICENSE` and the default prompt files in `/app/ee/ask/prompts`; no typology text is shipped: a source's own `typologies.md` in its Ask folder is used, and `NEBURYX_SUMMARY_TYPOLOGY_FILE` or `NEBURYX_ASSISTANT_TYPOLOGY_FILE` name an operator's file instead) and loads it where the agent is not switched off (`NEBURYX_AGENT_ENABLED` unset, empty or `on`; the agent calls no model and needs no key), where an AI provider key is set (`NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE`) and Ask, the summary or the assistant is on, or where both `NEBURYX_PROFILE=enterprise` and `ai.preview: true` in the mapping file are set. The start-up of the image is the script `entrypoint.mjs`, which registers the enterprise code and then runs the same commands as above, in the same process; with `NEBURYX_AGENT_ENABLED=off`, no provider key and the older switch off the enterprise code is never loaded. With only one of the two older settings set, `api` and `migrate` stop and say which is missing. When the AI features are on, the `api` command also needs the Ask settings from the environment (`NEBURYX_ASK_MAPPING_FOLDER` while Ask is on; see [Switch the AI features on](../../docs/ai-preview.md)). Give the `migrate` command the same provider key and on/off settings (`NEBURYX_AGENT_ENABLED` included), `NEBURYX_PROFILE` and `NEBURYX_CONFIG` as the `api` service (and mount the mapping file in it), so that it also applies the enterprise migrations. The enterprise code keeps its own copy of the shared contracts under `/app/ee/ask/node_modules`; the two copies are compatible because the API checks a reply by calling the schema it holds, never by comparing classes.
- The sign-in code (`/app/ee/auth`, with its `data` folder) is loaded apart from the rest: only where `auth.mode` is set in the mapping file, whatever the settings above, by `api` and `migrate` alike, and it switches no other feature on. With `user_based`, people sign in with local accounts ([Set up sign-in](../../docs/identity.md)). With `sso` the sign-in page cannot start a sign-in yet and no role is given, so it is not ready to use ([Single sign-on](../../docs/identity.md#single-sign-on)). Give `migrate` the same `NEBURYX_CONFIG` as `api`. With a mode, `server.public_url` must be set, and a request for sign-in or for a person is accepted only when it arrives as it says (see [configuration](../../docs/configuration.md#sign-in)); over loopback `http`, publish the port on loopback only.
- The image holds no credentials and no `neburyx.yaml`. Settings arrive as environment variables;
  the configuration file is mounted. It runs as the unprivileged `node` user and stops cleanly on
  `SIGTERM` and `SIGINT`.
- The API listens on `0.0.0.0:8080` inside the container. Publish the port on `127.0.0.1` only, as
  above: with no `auth.mode` set the app has no sign-in.
- `pnpm test:image` builds the image and checks it with a Postgres container (it needs Docker and
  takes a few minutes). CI also builds it for `linux/amd64` and `linux/arm64`:
  `docker buildx build --platform linux/amd64,linux/arm64 -f deploy/docker/Dockerfile --output type=oci,dest=neburyx.oci.tar .`
  then `node deploy/docker/check-platforms.mjs neburyx.oci.tar`.
