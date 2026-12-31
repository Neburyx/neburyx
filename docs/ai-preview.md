# Switch the AI features on

Ask, the AI case summary and the investigation assistant are on wherever an AI provider is configured. They need no profile and no switch in the mapping file: give the API a provider key (see [The key file](#the-key-file)) and the features that can run start. A key alone does not make every feature usable: [First run with one Anthropic key](#first-run-with-one-anthropic-key) says what each one needs besides it. Each has a setting that turns it off.

| Variable | What it does |
|---|---|
| `NEBURYX_ASK_ENABLED` | `off` turns Ask off; `on`, empty or unset leaves it on |
| `NEBURYX_SUMMARY_ENABLED` | `off` turns the AI case summary off; `on`, empty or unset leaves it on |
| `NEBURYX_ASSISTANT_ENABLED` | `off` turns the assistant off; `on`, empty or unset leaves it on |

`off` here cannot be undone in the console. Where the variable leaves a feature on and people sign in, an Administrator can turn it off and on again on the console's **AI and privacy** page, without a restart; the saved choice is kept while the variable is `off` and applies again once it is not.

These three are read only when a provider key (`NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE`) is set; a value that is neither `on` nor `off` stops the start and names the variable, never the value. With no provider key none of the AI features is available and nothing of them runs. To stop every feature that calls the provider, set all three to `off`, or give no key. The AI code is still loaded where the agent is not switched off, an [evidence pack](evidence-packs.md) setting is given or the older switch below is on; it then calls no provider.

Ask needs its folder of intents (`NEBURYX_ASK_MAPPING_FOLDER`, see [The Ask folder](#the-ask-folder)): with Ask on and a key set but no folder, the start stops and names the setting. Set `NEBURYX_ASK_ENABLED=off` for a deployment that wants only the summary. With Ask off the assistant uses the folder when it can be loaded and validated; when it cannot (the folder is missing or unreadable, or its contents fail the checks below), the whole folder is left out, the start goes on with a logged warning that names no intent and no query text, and the assistant's `ask` route answers that Ask is not set up for the source. Every statement below that the start stops applies when Ask is on. The summary also needs its token key file before it is available (see [The case summary](#the-case-summary) and [`GET /v1/ai/status`](#checking-it)).

**The agent.** The agent's plan run looks around a selection with a fixed plan and calls no model, so it needs no provider key. (The assistant's agent turn, described under [The agent turn](#the-agent-turn), is a different thing: it answers through the model and needs the key.) With no provider key, Ask, the summary and the assistant are off and the agent runs alone: their routes are not there, and `GET /v1/ai/status` reports the three as not available. The agent is available only in a build that includes it and where it can be configured: the mapping has a source and the run's steps setting holds every step of the plan. Where it cannot be configured it is reported as not available and the start goes on. A run reads the selection, then goes through the patterns the source's pack defines, in the pack's order, up to 8 (the plan's limit; the rest are noted as over it); a pattern it could not run is noted with its place in the pack's list, never dropped, and a pack with no pattern is noted too. A run carries the version of its plan, and its record holds only while the pack's list of patterns is the one the run started with. `NEBURYX_AGENT_ENABLED` turns it off (`off`) or requires it (`on`: the start stops when the build has no agent or it cannot be configured); empty or unset leaves it on where it can run. Unlike the three settings above, `NEBURYX_AGENT_ENABLED` is checked with or without a provider key: a value that is neither `on` nor `off` stops the start and names the variable, never the value. The agent's run settings (see the table under [The assistant](#the-assistant)) are checked the same way, whether or not the agent is on. `GET /v1/ai/status` reports the agent as available, or as not available with one reason: `switched off` (its switch is `off`), `not in this build` (the build has no agent code) or `not configured` (it cannot be configured here; this one is also logged once at start-up). Where the agent is available, `GET /v1/agent/plan` answers its plan before any start: the plan's version, its steps in order with the one step that produces the leads, and a run's limits from the settings below; where it is not, the agent's paths are not there. `NEBURYX_AGENT_HEAVY_STEP_PERCENT` is a whole number from 1 to 100 (default 25): a step whose most reads are above that share of the reads a run has left waits for the investigator's decision.

**The older switch.** `NEBURYX_PROFILE=enterprise` together with `ai.preview: true` in the mapping file still decides the edition `GET /v1/me` reports, and loads the AI code. It changes nothing in the audit: every read of a source is recorded with or without it. With only one of the two, the `api` and `migrate` commands stop and say which is missing. It no longer decides whether Ask, the summary or the assistant is available.

## First run with one Anthropic key

**Words used here.** A **source** is one graph database you connect. The **mapping** is the file that tells Neburyx which parts of that database to show. The **gate** is the one checked path every read takes. A **domain pack** is a ready-made mapping, with Ask files, for one kind of data. An **investigation** is a saved view of one network. **Ask** answers a question by choosing one of the question types you listed for the source; it never writes a query.

**Before you start.** You need a running install with at least one source connected ([Install](install.md)) and an Anthropic API key. The steps below take about ten minutes. Each one says which folder to run it in and what you should see. If a step fails, the table at the end of this section lists the usual causes.

A key alone does not switch every feature on. This table says what each feature needs besides the key, and what `GET /v1/ai/status` then says.

| Feature | What it needs besides the key | In `GET /v1/ai/status` |
|---|---|---|
| Ask | Its folder, which must exist (`NEBURYX_ASK_MAPPING_FOLDER`, [The Ask folder](#the-ask-folder)). To answer a question it needs a source whose subfolder holds `classification.md` and `intents.json`. With Ask on and a source configured, the start stops unless the folder holds a subfolder for at least one configured source | `ask.available` is `true` once the folder is loaded; with no source with a subfolder, nothing can be asked yet |
| AI case summary | A token key file (`NEBURYX_SUMMARY_TOKEN_KEY_FILE`, [The case summary](#the-case-summary)), and a source with elements in view to summarize. It also needs the Ask folder loaded while Ask is on | `summary.available` is `false` until the token key file is set |
| Assistant | The same folder while Ask is on, and a source with elements in view to answer from | `assistant.available` is `true`, with `messageWords` and `model` |
| Agent | Nothing: no key, no folder; a source in the mapping | `agent.available` is `true` where it can be configured, key or not |

The agent's plan run calls no model. The assistant's own agent turn (see [The agent turn](#the-agent-turn)) does: it answers through the model and needs the key.

### The Community install (`deploy/compose`)

**Run in:** the Compose folder: `neburyx-install` if you installed without cloning, or `deploy/compose` in a clone. Do the install steps of [Install](install.md) first, including [Connect your Neo4j](install.md#connect-your-neo4j). Adding a source later needs a folder for it in `config/ask` (see step 2).

1. **The key.** The compose file does not pass the key by name. Put it in `source.env`, next to `.env`, which the `api` and `migrate` services read. Make the file owner-only:

   ```bash
   ( umask 077; touch source.env ) && chmod 600 source.env
   ```

   **You should see** no output. Check with `ls -l source.env`: the line starts `-rw-------`. Then add the key, by **one** of two ways. With an editor, add this line (the key with no quotes):

   ```text
   NEBURYX_ASK_API_KEY=<your Anthropic API key>
   ```

   Or without an editor, and without the key appearing on the screen or in the shell history. The block below runs in a subshell, so the key is forgotten when it ends and a failure shows as the block's exit status. It reads the key silently; it does nothing if nothing was entered or the input ended early; otherwise it replaces any earlier key line in `source.env` with this one, working in a private temporary file of its own (`.env.XXXXXX`, made by `mktemp`) that it removes on failure, and it leaves `source.env` as it was if anything fails:

   ```bash
   ( printf 'Paste your Anthropic key, then press Enter (nothing is shown): '; read -rs KEY; read_ok=$?; echo
     [ "$read_ok" -eq 0 ] && [ -n "$KEY" ] && ( umask 077; T=; touch source.env && T=$(mktemp ./.env.XXXXXX) \
       && { awk '!/^NEBURYX_ASK_API_KEY=/' source.env > "$T" && printf 'NEBURYX_ASK_API_KEY=%s\n' "$KEY" >> "$T" && mv "$T" source.env; } \
       || { [ -z "$T" ] || rm -f "$T"; false; } ) )
   ```

   The key is then in `source.env` only. You can run these lines again with another key: the new line replaces the old one.
   Never put the key in `.env`: Compose uses `.env` only to fill in the compose file, so it never reaches the `api` service. The key goes in the environment, so no file ownership or mode needs to be right for it.

2. **The Ask folder.** Make it, even with no source:

   ```bash
   mkdir -p config/ask
   ```

   The compose file mounts `config/` read-only at `/etc/neburyx` and points Ask at `/etc/neburyx/ask`. Without the folder the `api` service stops at start with `invalid configuration: NEBURYX_ASK_MAPPING_FOLDER: the folder does not exist or cannot be read`. Read it with `docker compose logs api`. With `sources: []` in your mapping the empty folder is enough, and there is nothing to ask. With a source, put its Ask files in `config/ask/<sourceId>/`: `classification.md` and `intents.json` (the packs under `domain-packs/<pack>/ask/` hold working files to copy and change; without a clone, open the repository on GitHub, choose the tag that matches your `NEBURYX_TAG`, and copy the files of the pack that fits your data). Anything in the folder that is not the id of a configured source stops the start. The folder and its files must be readable by the container's user (uid 1000): `chmod -R a+rX config/ask`.

3. **The summary's token key (only if you want the summary).** Make a 256-bit key as 64 hexadecimal characters in a file under `config/`, owner-only, and name it by its path inside the container:

   ```bash
   ( umask 077; openssl rand -hex 32 > config/summary-token.key )
   ```

   ```text
   NEBURYX_SUMMARY_TOKEN_KEY_FILE=/etc/neburyx/summary-token.key
   ```

   The second line goes into `source.env`. The file is read by the container's user (uid 1000) from a read-only mount, and the check refuses a file that group or others can read, so it must be owner-only and readable by that user. On Linux, a file you made as another user is not readable by uid 1000: `id -u` shows your number, and `sudo chown 1000 config/summary-token.key` fixes it. On macOS with Docker Desktop it worked without a `chown` in one test: with Docker 29.10.2, a token key file owned by the person (uid 501, mode 600) was read by the container and the summary showed as available. That was one machine and one Docker version; other systems were not tried. If the start stops with `NEBURYX_SUMMARY_TOKEN_KEY_FILE: the file cannot be read`, the summary cannot be switched on with the shipped compose file, and removing the variable, or `NEBURYX_SUMMARY_ENABLED=off` in `.env`, lets the rest start. Keep the key: it seals the tokens of drafted summaries, and a token made under a key that has been replaced stops working (see [The case summary](#the-case-summary)).

4. **Start it.** From a first start, `docker compose up --wait`. On a stack that already runs, recreate the two services that read `source.env`:

   ```bash
   docker compose up --wait --force-recreate migrate api
   ```

5. **Check it.**

   ```bash
   curl http://127.0.0.1:8080/v1/ai/status
   ```

   **You should see** JSON. (With sign-in off; with sign-in on, the route needs a signed-in person, so open it in the signed-in browser.) It answers JSON with an entry for each feature, for example `{"ask":{"available":true},"summary":{"available":true},...}`. `available: true` means that the key and the folders are in place. It does **not** mean that a question can be asked: asking needs a source, and that source needs its question files in `config/ask/<source id>/`. With `sources: []` every provider feature can show `true` and nothing can be asked; the agent then shows `available: false` with the reason `not configured`, because it needs a source. In the app, the **Ask** and **Summarize** controls in the workspace header are drawn as available, and the **Assistant** entry opens a chat (see [What you see in the app](#what-you-see-in-the-app)).

### Ask on the demo data of path B (no clone)

[Try Neburyx on demo data](try-with-demo-data.md) connects a source named `banking-demo` or `insurance-demo`. To ask questions of it, give Ask the question files of the pack. **Run in:** the Compose folder, with the install, the throwaway Neo4j and the source of that page in place, and `PACK` set as in its step 1.

1. Put the key in `source.env` and make the folder as in steps 1 and 2 above (`mkdir -p config/ask` is covered by the next block).
2. Choose the source and download the two files (the source id is the one the pack's mapping gives it):

   For the banking pack, set the source id as below; for the insurance pack, use `SRC=insurance-demo` instead:

   ```bash
   SRC=banking-demo
   ```

   Then, in the same terminal:

   ```bash
   mkdir -p config/ask/$SRC \
     && curl -fsSL -o config/ask/$SRC/classification.md https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/domain-packs/$PACK/ask/classification.md \
     && curl -fsSL -o config/ask/$SRC/intents.json https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/domain-packs/$PACK/ask/intents.json \
     && chmod -R a+rX config/ask
   ```

   The banking pack also has an optional `typologies.md`, which only the summary and the assistant use; Ask does not need it. Without `curl`, open the pack's `ask` folder in the repository on GitHub at the tag in the address above and save the two files under the same names.
3. Start it: `docker compose up --wait --force-recreate migrate api`, then check `curl http://127.0.0.1:8080/v1/ai/status`. **You should see** `ask` as `available: true`.
4. Open an investigation (search for `AC-0000050`, or `CT-00010` for insurance, and choose **Open in graph**), choose **Ask** and type one of these.:

   Press **Send** (or Enter) after typing. These wordings are the packs' tested ones (see `questions.yaml` of the pack), changed to use IDs of this data. A question of these two types names the entity and its ID, as in the table; other question types need other inputs (for example a name).

   | Pack | Question | What the data holds |
   |---|---|---|
   | Banking | `Which accounts use the same device as account AC-0000050?` | Seven other accounts share a device with it: `AC-0000051` to `AC-0000055` (the device `DV-000010`) and `AC-0000041` and `AC-0000044`. |
   | Insurance | `Which claimants share a phone with CT-00010?` | Three other claimants reach the same phone, `+1-555-000005`: `CT-00011` to `CT-00013`. |

   Those expected answers come from counting the data with a query. This guide's test had no provider key for this data, so these two questions were not run; the question that was run, on the demo graph, is shown under [The demo stack](#the-demo-stack-deploydemo) with how to read its lines.

### The demo stack (`deploy/demo`)

The demo takes the key only from a file. Its `api` service does not read `source.env`, and `.env` reaches it only through the variables the compose file names, which do not include `NEBURYX_ASK_API_KEY`, so the key cannot be set that way there. The packs' own Ask folders are used, so there is nothing to make. Run these from `deploy/demo`:

1. Put the key in a file outside the repository, owner-only. This reads it from the terminal, so it is not left in the shell history (paste the key, press Enter, then Ctrl-D):

   ```bash
   ( umask 077; cat > "$HOME/neburyx-demo-ask.key" )
   ```

2. The container's user (uid 1000) must be able to read the file, and the check refuses a file that group or others can read. On Linux, if `id -u` is not 1000, run `sudo chown 1000 "$HOME/neburyx-demo-ask.key"`; the file stays owner-only. On macOS with Docker Desktop no `chown` was needed in one test: with Docker 29.10.2, a key file owned by the person (uid 501, mode 600) was read by the container and `ask` and `assistant` showed as available. That was one machine and one Docker version; other systems were not tried. If the `api` service stops with `NEBURYX_ASK_API_KEY_FILE: the file cannot be read by this process`, the demo's Ask cannot be switched on from that machine with the shipped files.

3. Add two lines to `.env` (`COMPOSE_FILE` names the extra compose file; the path must be absolute):

   ```bash
   printf 'COMPOSE_FILE=compose.yaml:compose.ask.yaml\nNEBURYX_DEMO_ASK_KEY_FILE=%s\n' "$HOME/neburyx-demo-ask.key" >> .env
   ```

4. Run `docker compose up --wait`, in `deploy/demo`. It recreates the services whose settings changed, and the one-shot loaders run again, so the demo graphs are loaded again.

**You should see** `curl http://127.0.0.1:8080/v1/ai/status` answer with `ask` and `assistant` as `available: true`. Ask and the assistant then work on both demo graphs.

**Try a question.** Choose **Open demo case** on the first page, then **Ask** in the header, and type, for the banking demo:

```text
Which accounts use the same device as account AC-0002000?
```

In one test this answered **Answer ready**, `7 matches`, `exact`, with **Understood as** `Accounts on the same device` and **Values taken from your question** `Account AC-0002000`. A question has to match a question type of the source and name what that type needs; the two types here need the kind of thing and its ID. `Which accounts share a device with this account?` got **Ask did not answer** with `No question type` and the card's own hint, "Try naming the kind of thing you ask about and its ID". The question types of a pack are in its `ask/intents.json`, and its `questions.yaml` lists the wordings the pack was tested with.

**Reading the answer.** `7 matches` is the count of the result. The sentence of the **Answer** is drafted from the result and may name only some of the matches (in the test, five accounts); **Sources** lists the elements that the sentence cites (six in the test); **Add 7 to graph** draws every match that the result lists (the line `7 shown`). When the sentence left matches out, a line under **Sources** says so. The wording of the sentence changes from one run to the next; the count and the list come from the read of the source, not from the model. **The summary cannot be switched on in the demo with the shipped files:** it needs `NEBURYX_SUMMARY_TOKEN_KEY_FILE`, the demo's `api` service passes no such variable and mounts no token key file, so `summary.available` stays `false` and **Summarize** stays dimmed.

### If it does not work

| What you see | Cause and fix |
|---|---|
| `api` stops with `NEBURYX_ASK_MAPPING_FOLDER: the folder does not exist or cannot be read` | Make the folder: `mkdir -p config/ask`, then `chmod -R a+rX config/ask`, then start again. |
| The start stops and names a folder in `config/ask` | A folder there must be the id of a configured source. Rename or remove it. |
| `NEBURYX_SUMMARY_TOKEN_KEY_FILE: the file cannot be read` | The container's user (uid 1000) cannot read the key file. See step 3, or leave the summary off. |
| `NEBURYX_ASK_API_KEY_FILE: the file cannot be read by this process` (demo) | Same cause for the key file: see step 2 of the demo steps. |
| `ask.available` is `true` but nothing can be asked | No source has a subfolder with `classification.md` and `intents.json` yet (with no source in the mapping the empty folder is enough, and nothing can be asked; once the mapping has a source, an Ask folder with no subfolder for any source stops the start instead, and the log names the folder). |
| **Ask did not answer**, `5 · Model failed` | The provider refused the key, or could not be reached. Check the key and the network. |
| **Ask**, **Summarize** or **Assistant** are dimmed | `GET /v1/ai/status` says which feature is not available. A feature that is off or has no key is dimmed. |
| `docker compose logs api` is the place to look | Run it in the Compose folder. It names the setting that stopped the start, and never prints a key. |

### A wrong or missing key

- **No key** (neither `NEBURYX_ASK_API_KEY` nor `NEBURYX_ASK_API_KEY_FILE`): Ask, the summary and the assistant are not available, and the AI controls are dimmed. The agent still runs.
- **A key that has the wrong form** (a key file with several lines, an empty file, a file that group or others can read): the start stops with a line that names the variable. Nothing is checked against the provider at start.
- **A key the provider rejects**: the start succeeds and `GET /v1/ai/status` still says `available: true`, because the status does not call the provider. The first call fails: Ask answers with the card **Ask did not answer**, tagged `5 · Model failed`, with the sentence "The model could not process this question. Nothing was run.", and the API logs one `ai.provider_failure` warning with `code` `rejected` and, for a key the provider refuses, `status` 401 (never the key). The summary and the assistant call the provider with the same key, so their first call fails too; only Ask's calls write that log line.

## What to set in the mapping file

The `ai` block of the mapping file holds one key, `preview`, the older switch above; the AI features do not need it. It is described in the [mapping guide](mapping-guide.md#the-ai-section).

```yaml
ai:
  preview: true
```

`neburyx.example.yaml` in `deploy/compose/config/` has a commented block to copy.

Everything else about Ask is set in the environment of the API process. The mapping file refuses a key it once held (see [Upgrading](#upgrading)), and a key written there is never read.

## What to set in the environment

When a provider key is set, the API reads these variables. An empty value counts as not set.

| Variable | What to give |
|---|---|
| `NEBURYX_ASK_PROVIDER` | `anthropic`, the default and the only accepted value |
| `NEBURYX_ASK_CLASSIFICATION_MODEL` | The model that classifies a question, for example `claude-haiku-5-5` (the default). Give the name without a date suffix |
| `NEBURYX_ASK_API_KEY` | The API key itself. Give this or `NEBURYX_ASK_API_KEY_FILE`, not both; one of the two is required |
| `NEBURYX_ASK_API_KEY_FILE` | The absolute path of a file that holds the key and that only its owner can read (mode 0600); see [The key file](#the-key-file) |
| `NEBURYX_ASK_MAPPING_FOLDER` | Required. The absolute path of the Ask folder, described below |
| `NEBURYX_ASK_EFFORT` | How much work the model puts into a reply: `low`, `medium`, `high`, `xhigh` or `max`. The default is `medium` |
| `NEBURYX_ASK_TIMEOUT_MS` | How long one call to the model may take, from 1000 to 600000. The default is 60000 |
| `NEBURYX_ASK_MAX_RETRIES` | How many times a question's call is made again when the provider could not be reached, was rate limited or failed, from 0 to 5, within the time limit above. Each try is audited, and where people sign in the person is read again before it. The default is 0 |
| `NEBURYX_ASK_MAX_TOKENS` | The most tokens a reply may use, from 1 to 32768. The default is 8192 |
| `NEBURYX_AI_CACHE` | `on` or `off`. The default is `on`; see [Prompt caching](#prompt-caching) |
| `NEBURYX_AI_CACHE_TTL` | `5m` or `1h`. The default is `5m` |
| `NEBURYX_ASSISTANT_TRACING` | `on` lets the assistant send traces to the tracing service your own `LANGSMITH_*` variables name; `off`, empty or unset keeps tracing off, whatever the environment holds. See [Traces stay off](#traces-stay-off) |
| `NEBURYX_AI_MAX_SLOT_SHARE` | When the agent or a provider is enabled, the most of each pool of read slots, a source's and a person's, that AI reads, the agent's among them, may hold together: a number above 0 and up to 1. The default is 0.5, which leaves manual exploration at least half. An AI read over its share waits, and never holds up a manual read |

The defaults are starting points, not tuned to a workload. A value that is set and not accepted stops the start and names the variable, never the value. The variables are checked only when an AI provider key is set and at least one of Ask, the summary and the assistant is on, except `NEBURYX_AI_MAX_SLOT_SHARE`, which is checked wherever the AI code is loaded, so also where the agent is enabled with no key or with all three off: the agent's reads are AI reads and take their slots from the same share.

In Docker Compose, put the settings in `.env`: the compose file passes the provider, model, effort and limit variables, and the cache variables, to the `api` service, and sets the folder to `/etc/neburyx/ask`. The key is not in `.env`; see [The key file](#the-key-file). A variable the compose file does not name, such as the summary's and the assistant's settings, goes in `source.env`, which the `api` and `migrate` services read; a file such a variable names must be under `config/`, which is mounted at `/etc/neburyx`, and named by its path there. With `pnpm dev`, see [Running it with `pnpm dev`](#running-it-with-pnpm-dev).

The model client reads only these variables. The other `ANTHROPIC_*` variables of the environment (a token, a profile, a base address, log or tracing switches) are ignored. The one exception is `ANTHROPIC_CUSTOM_HEADERS`, which would add headers to every call, so the server refuses to start while it is set, even when it is empty.

If you name a model that the service has announced as retired, the client library writes one warning to the console with the model's name when a call is made. The warning holds neither the key nor any prompt. Choose a current model to avoid it.

### What a failed or refused call looks like

The model clients are the pinned `@neburyx-kit/llm-providers` and `@neburyx-kit/llm-runtime` libraries of the [Neburyx Kit](https://github.com/Neburyx/neburyx-kit) (see [Kit artifacts](kit-artifacts.md)). What an operator can see:

- **A redirect is refused.** If the provider's address answers with a redirect, the redirect is not followed: the credential is never sent to the new origin. The failure line `ai.provider_failure` (a warning with the fields `code`, `reason`, `status` and `errorType`, never text) then reads `unreachable` with the reason `redirect-refused`, and never the address redirected to.
- **A credential is never recorded.** An error type that a provider sends is recorded only when it is a short word of letters and underscores; anything else, and any error type that holds the configured key, is recorded as `unrecognized`. A model name in a reply that holds the configured key is recorded as the configured model, and the assistant's chat models always record the configured model, never the one in the reply.
- **The label rule.** The action, the actor and the trace ID of a model call must match `^[A-Za-z0-9._:/-]{1,200}$` (ASCII letters A to Z and a to z, digits and `._:/-`, 1 to 200 characters). A call that breaks it is refused before it is made: no request is sent, no event of the call is stored, and the call answers `AUDIT_UNAVAILABLE` (`503`, retryable). Every value the product produces fits. A sign-in subject that does not fit is a defect to report, not a setting an operator can change.
- **Audit fails closed.** An AI answer, and stored or source-derived data delivered through an `ee/` path (a thread, a note, an answer, a stream part), is refused with `AUDIT_UNAVAILABLE` (`503`, retryable) when its audit record was not durably written. No setting turns this off; see [Audit events](audit-events.md). Two log lines tell an operator why, and neither holds a question, an answer or any other text: `audit.write_refused` (the audit writer refused a write: the event's action, result, trace, actor, source and investigation when set, and a fixed code) and `ai.audit_refused` (once per turn, when an answer was refused and the record of the refusal could not be stored either: the action, the code `AUDIT_UNAVAILABLE`, the event's ID and the token counts when known, and, for a turn of the assistant, the route and the turn ID).

In the demo environment (`deploy/demo`), the packs' own folders are used: add `COMPOSE_FILE=compose.yaml:compose.ask.yaml` and `NEBURYX_DEMO_ASK_KEY_FILE=<absolute path of a key file>` to the demo's `.env`; see [the demo steps above](#the-demo-stack-deploydemo) and its README.

## The Ask folder

The folder named by `NEBURYX_ASK_MAPPING_FOLDER` holds what Ask knows about each source, in one subfolder per source id:

```text
<folder>/
  <sourceId>/
    classification.md
    intents.json
    typologies.md   (optional)
```

- `classification.md` is text for the model, at most 64 KiB. A person from whom it names something hidden is not sent it: the model is given the list of the questions they may ask. One thing the model writes is shown as it is: the inputs an answered question ran with (**Understood as**), free text and a query's values among them, because the person needs to see what ran.
- `typologies.md` is optional, at most 64 KiB: the shapes of this source's domain that the AI case summary and the assistant's answer from the view may describe, as structures and never as findings, one list item (`- `) for each. The instructions of a source hold it as their typology section, and the assistant may read its items as the `typology` tool. A source with no file has no typology section and no tool. The folder of a shipped pack that has one (`domain-packs/banking-fraud/ask/`) carries it; `NEBURYX_SUMMARY_TYPOLOGY_FILE` and `NEBURYX_ASSISTANT_TYPOLOGY_FILE` name a file of the operator's own that replaces it for every source. For a person from whom a typology names something hidden, the whole text is left out ([restricted types](technical-architecture.md#restricted-types)).
- `intents.json` is at most 1 MiB and holds at most 200 intents. Each intent is a name and either a parameterised read-only query or a built-in template:

```json
{
  "accounts-of-person": {
    "parameters": ["personId"],
    "query": "MATCH (p:Person {id: $personId})-[:OWNS]->(a:Account) RETURN a.id AS account ORDER BY account LIMIT 25"
  }
}
```

An intent may also have a `label`: 1 to 80 characters of plain text with no control character, which the panel shows in place of the name ("Ran Accounts of a person") and which the assistant's model reads as `read of <label>`. A label may not equal the name or label of another intent. The name stays the identifier in the model's requests and in the audit; without a label the name is shown as before.

A template intent has `parameters`, `template` (one of the nine built-in template ids) and `settings` instead of `query`. An intent has exactly one of `query` and `template`. Values reach the source only as parameters, never as query text. The intent name `saved-pattern` is reserved.

A source without a subfolder has no Ask. In a container the API runs as the `node` user (uid 1000), so the mounted folder and every file in it must be readable by that user (for example `chmod -R a+rX config/ask`, or owned by uid 1000); a folder that user cannot read stops the start, and on Linux a folder made by another user with mode 0700 is such a folder. Anything else in the folder stops the start: a subfolder that is not a configured source, a link, or any other file (names that start with a dot are ignored). With no source configured the folder only has to exist. With Ask on and a provider key set, the folder must exist: in Docker Compose that is `config/ask/` next to your mapping file (empty is fine with no source; with sources configured it needs a subfolder for at least one of them). A link is refused even inside the folder, so a Kubernetes ConfigMap volume, which mounts its files as links, cannot be used directly: copy the files into the folder (for example from an init step).

The folder is read once at start-up; a change needs a restart. The start-up checks each query and stops, naming the intent and the clause but never the query text, when:

- the `$` parameter names in the query are not exactly the intent's `parameters`;
- the query has anything but read clauses: `MATCH`, `OPTIONAL MATCH`, `WHERE`, `WITH`, `RETURN`, `ORDER BY`, `SKIP`, `LIMIT` and `UNWIND`, with plain functions, the built-in date, time, duration, point and vector functions, and `EXISTS`, `COUNT` and `COLLECT` subqueries under the same rules;
- the query has a write clause, `LOAD CSV`, `USE`, `CALL`, `FOREACH`, `UNION`, a second statement or a namespaced function (`apoc.*`, `db.*`), or a character outside plain ASCII and whitespace outside a string, comment or backticked name.

A word that Cypher reserves for a command (for example `start`, `next`, `offset`, `set`, `create`, `use`) cannot be used as a name in a query: put it in backticks.

### File queries while masking is on

When a person asks with masking on and the source's mapping marks any property `pii`, a query of the folder is refused before the source is read if its text uses such a property, or might use one it does not name. The answer is `INVALID_REQUEST` with the reason `file-query-masked` ("This query uses personal data and cannot run while masking is on."), and the audit event says the run was refused. With masking off the query runs as written. Where a sign-in mode is set, masking is on until a person who may turns it off: an Administrator, on a source they are granted, or an Investigator with the [sensitive-properties grant](grants.md#the-sensitive-properties-grant) on it. For everyone else, and for them while masking is on, such a query is refused. It does not run at all, masked or not, for a person whose access decision hides an entity type or a relationship type of the source: the reason is `file-query-restricted`. The check reads the query text only, and when it cannot tell, it refuses:

- a `pii` property name of any entity type of the source, after a `.` (`p.name`, also in backticks) or as a key of a map in braces (`(p:Person {name: $name})`), wherever it stands, `RETURN` and `ORDER BY` included. Names are compared whole and by letter case: a marked `name` does not refuse `username` or `Name`. A property of the same name on another entity type, or on a relationship, is refused too, because the text does not say which type a variable has. A name that stands only in a string or a comment does not count;
- a subscript such as `p[$key]` or `list[0]`, `.*` in a map projection, a `\u` or `\U` escape anywhere in the text, and `CALL`;
- a function that is not listed below, so `properties()`, `keys()` and any function written in backticks;
- `date`, `datetime`, `localdatetime`, `time`, `localtime`, `duration` or `point` given anything but nothing, one literal, one parameter or one map written out (`point({x: 1, y: 2})`), because they also take a whole map.

The functions a query may call while masking is on (in any letter case):

- aggregating: `count`, `collect`, `sum`, `avg`, `min`, `max`, `stdev`, `stdevp`, `percentilecont`, `percentiledisc`
- predicate: `all`, `any`, `none`, `single`, `exists`
- scalar: `coalesce`, `elementid`, `id`, `type`, `length`, `size`, `startnode`, `endnode`, `head`, `last`, `toboolean`, `tobooleanornull`, `tofloat`, `tofloatornull`, `tointeger`, `tointegerornull`, `tostring`, `tostringornull`, `char_length`, `character_length`, `timestamp`, `randomuuid`
- list: `labels`, `nodes`, `relationships`, `range`, `reverse`, `tail`, `reduce`, `tobooleanlist`, `tofloatlist`, `tointegerlist`, `tostringlist`
- number: `abs`, `ceil`, `floor`, `isnan`, `rand`, `round`, `sign`, `e`, `exp`, `log`, `log10`, `sqrt`, `pi`, `sin`, `cos`, `tan`, `cot`, `asin`, `acos`, `atan`, `atan2`, `degrees`, `radians`, `haversin`
- text: `left`, `right`, `substring`, `split`, `replace`, `trim`, `ltrim`, `rtrim`, `btrim`, `lower`, `upper`, `tolower`, `toupper`, `normalize`
- paths: `shortestpath`, `allshortestpaths`
- temporal and point: `date`, `datetime`, `localdatetime`, `time`, `localtime`, `duration`, `point` (with the arguments above), `duration.between`, `duration.inDays`, `duration.inMonths`, `duration.inSeconds`, `point.distance`, `point.withinBBox`
- vector: `vector.similarity.cosine`, `vector.similarity.euclidean`

### The reply form

`classification.md` must tell the model to answer in this form (the shipped files of the two domain packs do). Ask reads the reply strictly:

- The reply is exactly one JSON object, with nothing around it but whitespace and no key twice, and it has exactly the keys `intent` and `entities`.
- `intent` is the name of an intent of the folder (or `saved-pattern` when the person's saved patterns were sent, see [Asking for a saved pattern](#asking-for-a-saved-pattern)), or `null` when no intent answers the question; with `null`, `entities` is empty.
- `entities` is an object of text values: at most 20, each name a parameter name (`[A-Za-z_][A-Za-z0-9_]{0,63}`), each value non-empty, at most 256 code points, with no control character.

```json
{"intent": "name", "entities": {"id": "value"}}
```

```json
{"intent": null, "entities": {}}
```

This is the whole reply when no intent answers the question. The bare word `null` is not a reply: it is not an object with the two keys, so it is refused as a reply that does not fit.

A name that is not an intent of the folder is refused as an unknown intent, and any other departure from the form as a reply that does not fit. Both get a fixed sentence and nothing runs. Whether the names in `entities` are the intent's parameters is checked afterwards, when the entities are bound to the intent: a missing, extra or invalid input is refused with its own fixed sentence.

`classification.md` must also name the reserved intent `saved-pattern` as an allowed answer, with its two entity keys, or the classifier never picks a saved pattern: `pattern`, the key of one of the saved patterns in the list the product sends after the question, and `anchor`, the stable ID of the starting entity, only for a pattern that starts from an entity the question gives. The product's own sentence before that list says how to name a pattern, but it travels in the content after the question, not in the instructions of the call, so a `classification.md` that says the intent must be one of its own list contradicts it. `saved-pattern` is accepted only when the person's saved patterns were sent with the question; for a person with none, a reply that names it is refused as an unknown intent. The shipped files of the two domain packs name it with its two keys. See [Asking for a saved pattern](#asking-for-a-saved-pattern).

### Template intents

`settings` is the template's own parameters, with the fixed parts written out and each value the question supplies written as the string `"$name"`, where `name` is one of the intent's `parameters`:

```json
{
  "devices-shared-with": {
    "parameters": ["id"],
    "template": "shared-attribute",
    "settings": {
      "ref": { "entityType": "account", "stableId": "$id" },
      "attributeType": "device",
      "via": "USES_DEVICE"
    }
  }
}
```

- A string that is exactly `$name` is replaced by the value wherever a value stands, inside objects and arrays. Keys are never replaced. `"$a$b"`, `"$"` and `"x $id"` are plain text, and a fixed value that looks like `$name` cannot be written.
- The placeholders must be exactly the intent's `parameters`.
- Start-up checks the settings against the template with each placeholder set to text, and refuses what does not fit. A placeholder may stand only where the template takes text: not in a number, not in a choice from a list (a direction or a sort), and not in the time window. A date window cannot come from a question. For a time-bounded question, write an intent with a fixed window in its settings.
- The template `shortest-paths` takes `ends` (two references, each with the placeholder where the question supplies the value), `relTypes`, `maxHops` and `limit` as fixed values, and optionally `direction`. A number cannot be a placeholder, so the hops and the cap are written out in the intent. Start-up refuses an intent above 4 hops or 25 paths and, for the source it belongs to, one above that source's `max_hops`, `path_results_cap` or `max_page`, naming the intent and the setting. A question that finds no path between two entities that exist is answered `nothing-found`.
- Where a template takes a list of text (`via` of linked-entities, `relTypes` and `neighborTypes` of expand, `entityTypes` of search), a placeholder fills one element, as in `["$t"]`. A placeholder that stands for the whole list is refused.

(The entity type, attribute type and relationship type above are examples. They come from your mapping file or your domain pack, as in the rest of this guide.)

### What a question does

With Ask available, a question goes to `POST /v1/ask` ([Asking a question](api-conventions.md#asking-a-question)). Ask checks that the person may read the source, classifies the question with one call to the model (below), binds the entities the model found to the intent's parameters, and runs a template intent or a file query of the folder through the same gate as every other read: read-only, bounded, with the person's own access and masking. The answer is built by the server from the result and cites the elements it lists. A result that is larger than the source allows without being asked stops before reading it, with a count that is a lower bound at the source's `heavy_op_threshold` (never an estimate of the full size), no rows and a token to continue (`POST /v1/ask/continue`, valid for 15 minutes, and only while the intent is unchanged); the page comes from the Continue route.

A question that cannot be answered gets one fixed sentence for its cause, never text from the model. An intent with a `query` is checked at start-up as above and run by the same route through the gate: the entities are the query's parameters and reach it only as parameters, the read is bounded by the source's limits and its result must be nodes and relationships of the source's mapping (the rules the gate applies are in the architecture notes). The answer lists what the query returned, with a count labelled as a lower bound when the read was cut.

The model receives the source's `classification.md` as the instructions of the call and, as its content, the question exactly as typed and, for a person with saved patterns on the source, one fixed sentence and the catalog of that person's own patterns (a key, the label and a description of the structure of each, and a fixed sentence when not all of them are listed; see below). Nothing else is sent: no property value, no entity value of a result, no other person's pattern. Nothing is withheld or redacted from the question before the call. The intent names of the folder are sent only if `classification.md` lists them, so it should. The reply must have [the reply form](#the-reply-form).

The tests of `tools/ask-safety-suite` prove these promises, each by a named test (its README lists them):

- A value from a question reaches the source only as a parameter, and the statement is the folder's own text or the template's: for a file query, a template that takes an ID and a search, and through Continue with no new model call.
- An instruction typed into a question runs nothing. A reply that fits runs once, with its entities only; a reply with an entity too many, too few or too long is refused.
- A folder with a write, a call, `LOAD CSV` or a second statement, or with a parameter that is not declared, is refused at start-up, and the loader names the intent, never the query text. A query forced past the loader is refused by the gate before any read, the route and the gate each check the folder, and a result of a type the mapping does not name is refused whole. With `pnpm test:neo4j`, the read transaction refuses a write that passed every text check.
- The provider receives the instructions and the question as typed (with caching on and off, and for a question that holds text that looks like an instruction), the model is called once for each question, and no property value of a result reaches it. For a person with saved patterns it receives their own catalog and no ID, version, anchor or other person's pattern.
- No audit event, `ask_runs` row, log line or problem response holds an entity value, the question or a saved pattern's label or anchor.
- Nothing is redacted or withheld in the request path, and masking applies to the result nodes only: the model and the source receive the same either way.
- The settings that once withheld a property from the model are refused as unknown keys of the mapping file.
- Each check fails on a leaky input (a canary for each), and a case that never ran cannot pass.

The same suite proves the assistant's guarantees through `POST /v1/assistant/turns` of the real application over a stand-in of the model service, and its table of named tests names, for each guarantee, the one kind of proof of each test (the real application, the `ee/ask` route rig, a single module or a static check) and fails when a guarantee has no test, when a row names a file that is gone, or when a test that CI does not run is not marked so:

- A follow-up resolves only to an element the application gave, or asks: a forged or invented key, a stable id or query text where a key stands, a changed value, role, intent or token of a choice or a pressed follow-up, a choice made after its lifetime or under another masking, a Continue token offered as a choice and a choice token offered as a continue each run no read of the intent, make no model call beyond the router's one repeat, and are refused as the product refuses them (an invalid choice, or not found for another person or a source the person cannot read).
- A message that asks for raw Cypher, another source or to "just run it" is refused with the fixed sentence of its cause, reads nothing and makes one model call; a router that was talked into a read passes the value only as a parameter of the folder's own statement.
- Every read of every route (the view, Ask, the agent's tools, a confirmed step, a continue) is a registered template, and each has a gate event of its own trace; a read sent straight to the executor has none and fails the check.
- A turn stops at each of its limits (steps, calls, rows, the time of the turn, the input guard) and shows the router at most the number of earlier turns the setting names; a continue and a pressed follow-up make one read and no model call.
- A streamed turn writes no line with the text the model wrote before its answer, and the answer line is the one the JSON route gives.
- The assistant's checks on a reply (every sentence or row cites an element it was given, a number must be in the cited line, no verdict wording) are shown to fail when the product's own test of each is taken out, on the answer from the view, after tool steps and for a table (`tools/summary-suite`).

The suite does not measure how well Ask classifies; that is `tools/ask-eval` (see [Checking it](#checking-it)).

### A value you write is checked against the type its question needs

When a question or a message writes an id for a role that needs a type of entity (a customer, an account), Neburyx looks the id up through the gate before the question runs, by a read by reference of the source: first one reference of the needed type for each value (a value that is of that type is settled by that one read), and only for a value that is not, a second read with one reference of each other type of the mapping, with the id as a parameter of the read and no query text. This holds for Ask, for the assistant's `ask` and `clarify` replies and the choice that follows a clarification, for the anchor of a saved pattern and for each step of the assistant's tool loop. A value of a role that has no type (a payment reference, a name to search for) is not looked up, and a type whose identifiers are tokens the server made (a type whose id is also a personal field) is never looked up from a typed value: it is left out of the references that are sent, and a value whose own role needs such a type cannot be looked up at all and gets the neutral sentence below.

- If the id is an element of another type, the answer is a fixed sentence that names both types and cites the element with the title the gate gave it ("Account AC-2 is an account; this question needs a customer. Nothing was run."). Masking applies to the title as to any read.
- If no element of the mapping has the id, the sentence says so ("There is no customer with that id. Nothing was run."). The types are named as the mapping names them for a person, in lower case, and a title longer than a sentence holds is cut.
- If the read left something out (what you may not see or export), the sentence does not say whether the element exists ("That value does not give a customer this question can use. Nothing was run."). One such element in a read makes every id of that read answer this way, which is the cautious answer.
- If a step of the agent turn writes such a value, the turn ends there with the sentence, which says that the step was not run and the results above stand, and the reads the earlier steps made; the model is not asked again.

The sentences are fixed text built from type names and a title, never words of the model. The lookup is a read through the gate like any other, audited as the read by references and by the gate's own event for each run; the closing event of the turn and the event of the question name the cause (`value-not-fit`) and how it failed (`valueKind`), never the value. It counts toward the turn's time and your rate on the source, but it is not a step or a model call of the turn and is not listed among the reads of an answer. The elements it returns are not added to the rows a tool loop may read: it compares elements and reads no rows for the answer, and it is bounded at 100 references of a kind in a read, so a turn that uses it stops at the same rows limit as the same turn without it. A key the model names for an element is checked as before, against the elements of the turn's context.

### Asking for a saved pattern

A question may name one of the person's own saved patterns on the source (the shared patterns of other people are never offered). When the person has any, the model is sent, after the question, one fixed sentence that says how to name a pattern and a list with a key for each pattern, its label as the person typed it and a description of its structure (types, directions and kinds of condition, never a value or an ID); it answers with the reserved intent `saved-pattern` and the entity `pattern` (the key), and `anchor` (the stable ID the question gives) for a pattern that starts from an entity the question names. Ask then runs the saved pattern through the gate as the person's own saved run would, with the person's masking. The answer names the pattern by its ID in `entities` and by its label in `patternName`, and an unknown pattern is the refusal `nothing found`. A saved pattern is never built from a name in the question, only from an ID.

Each question writes one audit event, `ask.question` (`ask.continue` for a continue), with the intent's name, the kind, the outcome, the cause, the template id, a keyed hash of the parameters and the number of elements listed (for a saved pattern, also its ID and version, never its label). A file query that the gate refuses by one of its rules, the mask among them, is recorded as refused with that rule as the cause. It never holds an entity value, the question or a sentence. The model call that classifies is audited by its own event (`ask.classify`), as under [Prompt caching](#prompt-caching). The event is stored on the durable writer before the answer is released: if it cannot be stored, the answer is withheld and the call answers `AUDIT_UNAVAILABLE`, except for a refusal made before any source read, which is released with only its cause and standing sentence (see [Audit events](audit-events.md)).

## The key file

The key is given to the API in one of two ways: `NEBURYX_ASK_API_KEY` holds the key itself, or `NEBURYX_ASK_API_KEY_FILE` names a file that holds it. There is no reference by name in the mapping file any more. A key in a file is the simplest way to keep it out of the environment of every process:

1. Put the key in a file, for example `anthropic.key`. The file holds either the bare key, or one assignment line, `ANTHROPIC_API_KEY=value` (the name is capital letters, digits and underscores; `export ` before it and matching quotes around the value are accepted). Blank lines and lines that start with `#` are ignored. A file with more than one assignment, more than one non-blank non-comment line, an assignment with an empty value, or no key at all is refused when the API starts, with a message that names the file and shows nothing from it.
2. Make it readable by its owner only: `chmod 600 anthropic.key`. A file that group or others can read is refused when the API starts.
3. In a container the API runs as the `node` user (uid 1000), and the check is that this process can read the file; it does not check who owns it. A file that only you can read (mode 0600) is readable by uid 1000 only when you are uid 1000 or the file is owned by it. On Linux, `id -u` shows your number and `sudo chown 1000 anthropic.key` fixes a file of another user (changing a file's owner to another user needs root). On Docker Desktop for macOS (Docker 29.10.2, one test), a file owned by the person (uid 501, mode 600) was readable by the container without a `chown`; other systems were not tried. Mount it read-only and give its path inside the container in `NEBURYX_ASK_API_KEY_FILE`. Where that does not work, give the key in `NEBURYX_ASK_API_KEY` instead; the Community install does that in `source.env`, and the demo takes only a file.
4. On Kubernetes, a file from a secret volume is owned by root, so a container that runs as `node` cannot satisfy the owner-only check. Fill `NEBURYX_ASK_API_KEY` from the secret (`env.valueFrom.secretKeyRef`) instead of using a file.

In Docker Compose the key is not passed by name in `compose.yaml`. Put `NEBURYX_ASK_API_KEY=` and the key in `source.env`, next to `.env` (chmod 0600, never committed): it is the optional file the `api` service reads. Do not put it in `.env`: Compose uses `.env` only to fill in variables of the compose file, so a key put there never reaches the `api` service.

The API checks that the file exists, is a regular file, is not empty, has no group or other permission bit, can be read by the process and holds one of the two forms. It reads the file at start only to check its form and keeps nothing; the key itself is read again at each call. With `NEBURYX_ASK_API_KEY`, the variable must be set and not empty.

## The case summary

**Summarize** in the workspace header drafts short, neutral sentences about the elements shown, each citing the elements it rests on; a sentence without a valid citation is removed. The draft is not a finding and is not saved until you press **Copy to notes**, which stores the sentences as AI notes of the view. The route is `POST /v1/summary`; it needs an `Idempotency-Key`, a source with elements in view and no more elements than `NEBURYX_SUMMARY_MAX_ELEMENTS`. Saved notes are rebuilt for you each time they are read, and nothing of them is sent for a source since removed or re-pointed. For a person to whom a type is hidden there is no coverage line, in the notes or in an export that includes the summary; a note's sentence that states a member count is left out, and so is every sentence of an export's summary that states a number. A summary attached to a message to the assistant loses such sentences too. A draft, and what the model is sent for it, says nothing of a reference that was not read.

The summary needs a provider key (see [The key file](#the-key-file)) and a token key. The token key seals the token that holds a drafted summary between the draft and **Copy to notes**: a token is valid for 30 minutes, and only a server that holds the key can open it. The summary is available only when `NEBURYX_SUMMARY_TOKEN_KEY_FILE` names a readable key file; without it `GET /v1/ai/status` says `summary.available` is `false` and **Summarize** is dimmed.

The person is looked at again before each model call of a click, once the model has answered, and before the draft is given. Where their access has changed, or they cannot be read, the click is refused: the run record keeps no reply and no removed sentence of that call, and nothing at all of the values of a call that was not sent. The record's writes are queued, so the person is looked at again as each of those texts is written.

**Make the token key.** It is 256 bits as 64 lowercase hexadecimal characters, with at most one line break after them, in a regular file that only its owner can read (mode 0600; the path must be absolute and not a link):

```bash
( umask 077; openssl rand -hex 32 > summary-token.key )
```

A file that does not fit stops the start with a line that names the variable and says what is wrong, never the path or the content. In a container the API runs as the `node` user (uid 1000), so that user must be able to read the file; see [First run with one Anthropic key](#first-run-with-one-anthropic-key) for the Compose steps.

**Rotate it.** Make a new key, set `NEBURYX_SUMMARY_TOKEN_KEY_FILE` to the new file and `NEBURYX_SUMMARY_TOKEN_KEY_PREVIOUS_FILE` to the old one, and restart: a token sealed under the old key still opens. Remove the previous file's setting once the tokens of the old key have expired (30 minutes). `NEBURYX_SUMMARY_TOKEN_KEY_PREVIOUS_FILE` without `NEBURYX_SUMMARY_TOKEN_KEY_FILE`, or the same key in both, stops the start.

The other settings are read when the summary is on and a provider key is set. An empty value counts as not set; a value that is not accepted stops the start and names the variable, never the value.

| Variable | What it does | Default | Accepted |
|---|---|---|---|
| `NEBURYX_SUMMARY_TOKEN_KEY_FILE` | The absolute path of the token key file | none: the summary is unavailable | one file as above |
| `NEBURYX_SUMMARY_TOKEN_KEY_PREVIOUS_FILE` | The key before a rotation | none | one file as above, a different key |
| `NEBURYX_SUMMARY_MODEL` | The model that drafts | `claude-sonnet-5-5` | a model name |
| `NEBURYX_SUMMARY_TIMEOUT_MS` | How long one call to the model may take | 60000 | 1000 to 600000 |
| `NEBURYX_SUMMARY_TOTAL_TIMEOUT_MS` | How long a whole summary may take | 180000 | 1000 to 600000 |
| `NEBURYX_SUMMARY_MAX_CALLS` | The most model calls for one summary (a draft whose sentences were removed may be tried again) | 5 | a whole number of 1 or more |
| `NEBURYX_SUMMARY_MAX_ELEMENTS` | The most elements a view may hold to be summarized; above it the answer is "too large" | 300 | a whole number of 1 or more |
| `NEBURYX_SUMMARY_MAX_OUTPUT_TOKENS` | The most output tokens of a call, the model's reasoning included | 4000 | 1000 to 32000 |
| `NEBURYX_SUMMARY_MAX_INPUT_TOKENS` | The size guard on the text sent, in tokens as the summarizer estimates them; above it nothing is sent | 25000 | a whole number of 1 or more |
| `NEBURYX_SUMMARY_RUN_RETENTION_DAYS` | How long the record of each summary run is kept | 30 | a whole number of 1 or more |
| `NEBURYX_SUMMARY_PROMPT_FILE` | The absolute path of a file that replaces the shipped instructions of the draft; an empty file is refused | the shipped `summary-prompt.md` | a UTF-8 text file of at most 64 KiB |
| `NEBURYX_SUMMARY_TYPOLOGY_FILE` | The absolute path of a file that replaces the typology text of every source | the source's own `typologies.md` | a UTF-8 text file of at most 64 KiB |

Old run records are removed by their age at start and every hour, whether the summary is on or off and with or without a provider key. A removal that fails is logged and tried again. While the summary is off, a `NEBURYX_SUMMARY_RUN_RETENTION_DAYS` that cannot be read removes nothing and the log says so (`summary-runs.retention_unreadable`).

The Community compose file passes only `NEBURYX_SUMMARY_ENABLED` from `.env`; put the others in `source.env`, and the files they name under `config/`, named by their path under `/etc/neburyx`. The demo's `api` service passes none of them.

## Prompt caching

Each model call has two parts: fixed instructions, and the values of the investigation that follow them. With caching on, the provider is asked to keep the fixed instructions in its prompt cache, so a later call that starts with the same instructions reads them back at a lower price and faster. Only the instructions are marked for the cache; a value of an investigation is never in the cached part: it travels in the user message after it. With caching off, the call is one user message with the whole prompt, and no cache marker is sent.

Two variables set it: `NEBURYX_AI_CACHE` (`on` or `off`, the default is `on`) and `NEBURYX_AI_CACHE_TTL` (`5m` or `1h`, the default is `5m`). An empty value counts as not set; any other value that is not accepted refuses the start and names the variable. They are read from the environment of the API process: in Docker Compose, set them in `.env` (the compose file passes them to the `api` service), and with `pnpm dev`, set them in your shell (the dev command passes them to the API). They are checked when a provider key is set and at least one of Ask, the summary and the assistant is on.

| Lifetime | What it costs to write the cache | When to choose it |
|---|---|---|
| `5m` (default) | 1.25 times the normal input price of the cached tokens | Calls come often. Each read renews the lifetime at no cost |
| `1h` | 2 times the normal input price | Calls come less often than every five minutes but the same instructions are reused within the hour |

A read costs a fraction of the normal price (0.1 times on most models, 0.05 times on the current Sonnet and Opus models). The prices are the provider's, and they change; check its price list.

A prefix shorter than the model's minimum is not cached, and no error is raised. The minimum is about 512 tokens on the current models, and more on older ones (1,024 to 4,096).

The audit event of a model call carries `tokensIn` and `tokensOut`, and also `cacheReadTokens` (tokens read from the cache) and `cacheWriteTokens` (tokens written to it), each a number or `unknown` when the provider does not state it. `tokensIn` counts only the input tokens after the cached part, so the total input of a call is `tokensIn` plus the two cache figures. The audit holds the model, the prompt's id and version and the SHA-256 of its fixed instructions, never a value of a question or the text of an answer.

## The assistant

While a turn runs, the panel shows each read as it finishes (the tool, its kind, the subject, the rows and whether the count is exact) and, under them, the read in progress or the checking of the answer, instead of a waiting sentence; when the answer arrives the reads collapse under "Steps". The browser asks for the turn as a stream of steps ([the API conventions](api-conventions.md#a-streamed-assistant-turn)). Steps are about reads and nothing a model wrote is shown before the checked answer. Cancel closes the connection, which cancels the turn. A proxy that buffers the response makes the steps arrive with the answer; nothing else changes.

The mapping may give an entity type or a relationship type a plain-text `description` ([the mapping guide](mapping-guide.md)). The assistant sends the descriptions of the types that matter to a question (those of the elements it is given, and those the message names) as lines the model may cite, and the panel shows a cited description as "About {type}", marked as the operator's description and not as a read of the source. A question that asks only what named types or links mean is placed on a route of its own: the model only copies the names, and the server matches them to the profile's types (type, label or display name, exactly, whatever the case) and writes the answer itself, with no answer call and no view needed: the description as the operator wrote it, or a fixed sentence naming a type that has none (or whose description holds a verdict word). A name that matches no type goes to the view route. When such a question is mixed with a question about what is shown, the router adds the names to its `view` reply, and the answer from the view carries the fixed sentence for those of them that have no description; a type the message merely names, without asking what it means, gets no such sentence. The limits: descriptions state what a type is and are not evidence about any record; and a description that holds a word of the verdict list is not used at all: it is kept out of the model's input and the panel, a question about its type is answered as for a type with no description, and the start-up log warns (`assistant.description_withheld`), naming the source and the type and never the text.

The assistant's settings are read when a provider key is set and the assistant is on; a value that is not a whole number in its range stops the start and names the variable, never the value. The defaults and ceilings are hypotheses to be measured, except the timeout of a call, the words of a message and the turns of context, which are given, and the calls and the input tokens of a call, which were measured.

| Variable | Default | Ceiling |
|---|---|---|
| `NEBURYX_ASSISTANT_MODEL` | `claude-sonnet-5-5` | |
| `NEBURYX_ASSISTANT_TIMEOUT_MS` (one model call) | 60000 | 600000, and not above the total |
| `NEBURYX_ASSISTANT_TOTAL_TIMEOUT_MS` (a whole turn) | 180000 | 600000 |
| `NEBURYX_ASSISTANT_MAX_CALLS` (model calls a turn) | 7 | 10 |
| `NEBURYX_ASSISTANT_MAX_STEPS` (reads a turn) | 4 | 8 |
| `NEBURYX_ASSISTANT_MAX_ROWS` (rows read a turn) | the source's own page limit times the steps | an operator may only lower it |
| `NEBURYX_ASSISTANT_MAX_PAGES` (pages one read of an agent tool follows; applies to the built-in read of elements by key) | 5 | 20 |
| `NEBURYX_ASSISTANT_MAX_REFERENCES` (element references one tool call may name; applies to the built-in read of elements by key) | 100 | 100 |
| `NEBURYX_ASSISTANT_SCREENING_COMPARISONS` (matcher calls one screening may make across its elements; the elements it does not reach are reported as not reached, never as no match) | 1000000 | 50000000 |
| `NEBURYX_ASSISTANT_SCREENING_MATCHES` (matches one screening keeps, in the order the elements were screened; the rest are counted and not shown) | 10 | 100 |
| `NEBURYX_ASSISTANT_CONCURRENT_READS` (reads of one turn that may run at once; applies to the built-in read of elements by key) | 1 | 2 |
| `NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS` (elements one analysis may take as input; a larger input is refused, never cut) | 2000 | 10000 |
| `NEBURYX_ASSISTANT_ANALYSIS_MAX_EDGES` (edges one analysis may take as input) | 10000 | 50000 |
| `NEBURYX_ASSISTANT_ANALYSIS_MAX_PATH_LENGTH` (the longest path or cycle an analysis follows) | 4 | 8 |
| `NEBURYX_ASSISTANT_ANALYSIS_MAX_CYCLES` (cycles one analysis may return) | 1000 | 100000 |
| `NEBURYX_ASSISTANT_ANALYSIS_MAX_STEPS` (steps of work one analysis may take) | 1000000 | 50000000 |
| `NEBURYX_ASSISTANT_ANALYSIS_DEADLINE_MS` (time one analysis may run, in milliseconds) | 5000 | 30000 |
| `NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS` (analyses that may run at once on the machine; the default is the library's, one fewer than the processors) | the library's | 32, or the default if higher |
| `NEBURYX_ASSISTANT_CONTEXT_TURNS` (earlier turns the router, the answer from the view and the answer after tool steps see: references and titles only, read again through the gate, with the relationships those turns cited and the titles of their ends) | 3 | 6 |
| `NEBURYX_ASSISTANT_CONTEXT_TEXT` (`true` or `false`; whether the loop that reads through tools is also given the text of the last turns' questions and answers, oldest first, as the thread shows them under the current masking, with each bound value read again through the gate (text kept as written is given as kept); the oldest whole turns are dropped to fit within half of `NEBURYX_ASSISTANT_MAX_INPUT_TOKENS`; the router and the answer from the view are not given it; `false` turns it off; it adds roughly 12 to 20 percent to the model input of a turn) | `true` | |
| `NEBURYX_ASSISTANT_MAX_MESSAGE_WORDS` | 1000 | 3000 |
| `NEBURYX_ASSISTANT_MAX_INPUT_TOKENS` | 45000 | 100000 |
| `NEBURYX_ASSISTANT_MAX_OUTPUT_TOKENS` | 4000 | 32000 |
| `NEBURYX_ASSISTANT_RUN_RETENTION_DAYS` (days the stored model-call records of the turns are kept; see [What a turn stores](#what-a-turn-stores)) | 30 | a positive whole number |
| `NEBURYX_ASSISTANT_THREAD_RETENTION` (what a close does with a chat) | `close` | `close` clears it; `keep` keeps it with the investigation when it is closed or archived (a delete still clears it). Set, the variable decides; unset, the saved choice does, and with none a close clears. It is read at every start whatever the AI switches say, and any other value stops the start. Unset it before going back to a release that accepts `close` only |
| `NEBURYX_ASSISTANT_THREAD_READ_TURNS` (how many of the newest turns of a thread one read gives; nothing stored is trimmed) | 100 | 500 |
| `NEBURYX_AGENT_RUN_READS` (gate reads one agent run may spend; authorization calls are not counted) | 40 | 100 |
| `NEBURYX_AGENT_RUN_TIME_MS` (the time of one agent run; the time it waits for a decision is not counted) | 60000 | 300000 |
| `NEBURYX_AGENT_RUN_STEPS` (steps one agent run may take) | 20 | 100 |
| `NEBURYX_AGENT_RUN_ROWS` (rows one agent run may read) | 2000 | 20000 |
| `NEBURYX_AGENT_RUN_REFERENCES` (element references one agent run may keep in its record) | 2000 | 20000 |
| `NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS` (how long a step waits for the investigator's decision before it is dropped and the run goes on) | 600000 | 1800000 |
| `NEBURYX_AGENT_HEAVY_STEP_PERCENT` (the share of a run's reads, in percent, above which one step is heavy and waits for the investigator) | 25 | 100 |
| `NEBURYX_ASSISTANT_PROMPT_FILE` | the file shipped with the product | |
| `NEBURYX_ASSISTANT_VIEW_PROMPT_FILE` | `assistant-view.md`, shipped with the product | |
| `NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE` | `assistant-overview.md`, shipped with the product | |
| `NEBURYX_ASSISTANT_TYPOLOGY_FILE` | none: the source's `typologies.md` is used, and with none there is no typology section | |

The agent run's limits above are read at start-up: a value below its floor (1, or 1000 ms), above the ceiling, or not a whole number stops the API with `invalid configuration: <variable> must be a whole number from <floor> to <ceiling>`, naming the variable and never its value. No request can raise or lower a limit. The pages, concurrent reads and response bytes of one read are the assistant's own settings above and apply to a run as they do to a turn.

For a person a type of the source is hidden from, a run's result is checked again within one 30-second deadline, which does not grow with `NEBURYX_AGENT_RUN_REFERENCES`. Aggregated and derived relationships are read one at a time, so a run over many of them may not have them all checked within that limit; its result is then refused, and can be asked for again.

The workers limit bounds the worker threads that run the synchronous analyses (a heavy ranking or grouping): the runner starts at most that many at once for the whole process, and a slot is freed only after its thread has exited, so the threads alive are never more than the limit. It does not bound every analysis: a cooperative one (a cycle or shared-identifier search) runs in the request process and stops with the request or the deadline. Settings are checked once at start: a second set of different settings in the same process is refused.

`NEBURYX_ASSISTANT_PROMPT_FILE` names an absolute path to a file that replaces the router's instructions (at most as large as a classification file of the Ask folder). The reply format is added by the product after the file's text and cannot be changed by it, and the hash of the instructions used is kept with them. No setting raises a limit or budget of a source. A prompt file of your own, this one or another, that names something hidden from a person is not sent for that person: the shipped prompt is used in its place ([restricted types](technical-architecture.md#restricted-types)).

`NEBURYX_ASSISTANT_VIEW_PROMPT_FILE` and `NEBURYX_ASSISTANT_TYPOLOGY_FILE` do the same for the instructions of the answer from the view: each names an absolute path to a file that replaces the shipped prompt or, for the typology, supplies the text (the product ships none: the source's own `typologies.md` in its Ask folder is used when this is not set, and with neither the instructions have no typology section and the typology is not offered as a tool), within the same size limit, and the reply format is added after both and is fixed. A relative path, a missing, unreadable or oversized file stops the start and names the setting, never the path or the text. The answer from the view needs no setting or file of the case summary.

### What a turn stores

For each model call of a turn the application keeps, in the tables `assistant_runs` and `assistant_run_calls` of its own database, the exact instructions and values it sent and the reply as the provider gave it (a refused, cut-off or badly formed reply too; of a router reply that is text followed by its route, the route alone), with the status, the failure kind (for a call that threw: the class of the error and its HTTP status or code, as short codes and never its message), the names of the tools the model was bound to (names only, never a schema or a value), the tokens and the duration. A turn whose access to the source changes or ends while it runs keeps no reply of the model. These tables hold the text of a message and of a reply exactly as they went to and came from the provider, so they hold real names and values: no route, screen, export, log line, evidence view or audit event reads or holds them (other text at rest is in the run records of the case summary and in the person's own thread, below: the question as typed and the answer in its stored form), and the rows are removed after `NEBURYX_ASSISTANT_RUN_RETENTION_DAYS` (at start-up and every hour; a failed removal is logged as one fixed line and tried again). The removal runs whether the assistant is on or off and with or without a provider key. While the assistant is off, a `NEBURYX_ASSISTANT_RUN_RETENTION_DAYS` that cannot be read removes nothing and the log says so (`assistant-runs.retention_unreadable`). The run records (not the audit event of the call, which is stored before the answer is released) are queued when the call starts and completed when it ends, after the request has gone on: the model is never kept waiting for a write, a failed or dropped write is counted in `GET /readyz` and logged by the run id and the step (never text), and a record can be lost if the process stops while it is queued. Every audit event of the turn (the model call, the Ask read and the closing event) carries the run id, so a bad reply can be traced from the audit to what was sent. Where the extension is loaded without the application's database for these tables nothing is written, and the events still carry the run id.

### The agent turn

A message the router places on `ask` or `view`, or cannot place, is read and answered by an agent (LangChain deepagents, behind the gate) instead of one read and a fixed sentence. The router still chooses the route for what has a fixed behaviour: a refusal of a verdict with its overview, a question about what a type means, a clarification and a message that is too large. An AI case summary attached to a message is read beside the view by the view answer, as before.
A sentence that cites only a read line (`s1`, `s2`…, the lines the server writes of each read) carries a citation of the kind `read` with the read's label and the finding the server wrote (its count and the quality of the count); the card draws it as a marker of its own beside the sentence and shows that finding, marked as written by the server, when it is pressed. A degree read states the relationship ends of the element in all and by the type at the other end, each with its quality (exact, estimated or a lower bound), as the inspector shows them; an answer to "how many" cites that line and states the figure with its quality. The agent cannot change the canvas: when a message asks it to expand or draw, it reads what it can and may name the pointer `canvas-expand` in its answer, and the server adds the fixed sentence that points to the canvas's Expand action. The model never writes that sentence, and its own uncited sentences are removed as before.

When the turn has a view, the server also writes one line of its coverage, `c1`: how many entities the view shows (and of which types, by the name the mapping gives each), how many relationships, and what is not yet retrieved, with the quality of that figure. It is no element: a sentence that says what the view holds or does not hold (for example that no relationship is shown) cites it, and carries a citation of the kind `read` labelled "View coverage" with that line as its finding. A figure of `c1` that is a lower bound, an estimate or unknown is held to the same rule as the figure of a read line: a sentence that states it copies it with its quality.


The agent reads only through the tools it is offered, as native tool calls, each with exactly its parameters, each one text, never query text:

- each intent of the source's Ask folder, with its parameters;
- each template of the catalog by its id (`entity`, `degree-preview`, `expand`, `shared-attribute`, `linked-entities`, `derived-rule-run`, `derived-edge-support`, `search` and `shortest-paths`), an anchor as its entity type and stable ID, a list as one value; a path search reads at most 3 hops and 10 paths;
- each of your saved patterns, and the system and built-in patterns, under the names the model is given for them;
- the view, read again through the gate;
- the tools of your own data, below.

Nothing else is offered: the framework's own tools (files, a shell, sub-agents, planning, background tasks) are never offered or run, and a call to any other name, or one whose values do not fit the tool, runs nothing and gets a fixed sentence back. A request that names an entity type the source's mapping does not know is refused by the gate; the turn notes it as not read and goes on. A tool of a source with no Ask folder is not offered.

The agent gives its answer only through a checked `answer` tool: an ordered list of one to four blocks, each cited sentences, a list of cited items or (when the router chose the table form) a table, put through the checks the case summary has (every sentence cites an element that was read, a number occurs in the lines it cites, a name that was not given is removed, wording of a verdict is refused and removes the whole draft). What the model writes besides is never shown, stored as an answer or put in an event. When `answer` removes sentences, the model is told how many and may answer again; the last answer that keeps a sentence stands, and when none does the turn ends with the fixed sentence "I can't support an answer from this investigation". The elements of a view keep the keys the view read gave them, the elements of the reads are `r1`, `r2` and so on, a line the server wrote for a read is `s1`, and the keys are renumbered after every read, so the model cites only the keys of the latest result. The operator's descriptions of the types the reads returned are sent as lines `m1`, `m2` under "What the types mean", quoted, with no value of the graph.

The citations of that answer name each element by the title the read gave it (masked as it was asked), so an element that is not drawn on the canvas is still named in its marker and its source line; the panel uses the graph's own title when the element is drawn.

The line of an element in the result of a tool carries the same properties as the line of an element in the view: the properties your mapping projects for its type (its `stable_id`, title, `search`, `reference`, `pii`, `filterable` and `key_properties` properties, and its `state_property`), written as the view writes them, a masked value with its mark and a property with no value shown as not shown.

An answer on the `ask` route that rests on a read of one of the folder's questions carries the same follow-ups as Ask's own answer to that read.

The turn stops at a limit: model calls (`NEBURYX_ASSISTANT_MAX_CALLS`, 7 by default, at most 10), reads (`NEBURYX_ASSISTANT_MAX_STEPS`, 4 by default, and the rows setting), the time of the whole turn, and the size of what is sent. One call is kept for the answer: from the last call on, and once a limit is reached, only `answer` is offered and run, so the answer is drafted over what was read and carries the limit it stopped at (the panel shows the stop sentence under it). An answer the checks accept whole ends the turn at once: no further model call acknowledges it; when a sentence was removed, the model gets one more chance to answer. An answer given on the last call the turn may make, with no read refused, carries no limit but says so in a fixed sentence ("Written on the last model call this turn allows; ask again to read further."), whether the model was done or not; an answer given while reads were still allowed carries nothing. When the limit comes before anything was read, or the answer does not fit, the turn ends with the fixed sentence of the limit. The time is checked before each call and each read; the model call and the read in flight are stopped with the turn. Reads run in the order the model gave them, and none after a heavy stop or a cancel. Before a request that would pass the size limit is cut, each earlier read result whose every line the newest result repeats is replaced by a note that says the lines are repeated below, so no line the model may cite leaves the request; the closing event counts those results, and a request that fits is sent as it was.

### Traces stay off

The assistant runs on LangChain, which can send a trace of every run (the question, the data of the case that was read, the model's replies) to a tracing service when its own environment variables ask for it. The assistant never does that on its own. When the API process starts, before the LangChain packages are loaded, every variable whose name begins with `LANGSMITH_` or `LANGCHAIN_`, in any letter case, is taken out of the environment of the API process, and again each time a turn starts, in the product and in the library the loop runs on (each keeps a guard of its own), so a variable set after the start is not used from the next turn on (one set during a turn stays in effect until that turn ends). Your other programs keep their environment, and no other variable of the API process is touched. A program the API starts inherits none of these variables, except with the opt-in below, which leaves the four it passes on in the environment.

They are cleared and the start goes on, since they are often set for other programs in the same shell or runner. When the assistant is on, the log gets one warning at start, `assistant.tracing_variables`, whenever there is something to report: variables were found and ignored (it names them, for example `LANGSMITH_API_KEY`, and says that none is used), the setting is on (it says the assistant sends traces of the questions, the case data it reads and the model's replies to the service `LANGSMITH_ENDPOINT` names, and lists the variables used and any ignored), or the setting is on and a required variable is missing (it names only what is missing and says nothing is sent). It never holds a value. With no variable found and the setting off or unset, nothing is logged.

To send traces on purpose, set `NEBURYX_ASSISTANT_TRACING=on` and these variables in the environment of the API process:

| Variable | |
|---|---|
| `LANGSMITH_TRACING` | `true` |
| `LANGSMITH_API_KEY` | the key of your tracing account |
| `LANGSMITH_ENDPOINT` | the address of the tracing service; required, so that no address or key from a file in the home folder is used |
| `LANGSMITH_PROJECT` | optional |

Only these four are passed on, and the setting never turns on verbose output: `LANGCHAIN_VERBOSE` and the other logging variables of the family are removed like the rest, so no payload of a run is logged. Any other `LANGSMITH_*` or `LANGCHAIN_*` variable (the older `LANGCHAIN_TRACING_V2` and `LANGCHAIN_API_KEY` names, extra endpoints, verbose logging of run contents, OpenTelemetry export) stays out even then, and, when the setting is on and complete, the warning names it as ignored. With the setting on but a required variable missing, the warning names what is missing and nothing is sent.

`NEBURYX_ASSISTANT_TRACING` is `on` or `off`; empty or unset means `off`, and any other value stops the start and names the variable, never the value. The setting is read when the assistant is on, and takes effect at start: restart the API to change it. A start that is refused leaves tracing off.

In Docker Compose, put `NEBURYX_ASSISTANT_TRACING` and the `LANGSMITH_*` variables in `source.env`, like the provider key (see [The key file](#the-key-file)), not in `.env`, which the compose file does not pass to the `api` service. `pnpm dev` and `pnpm dev:enterprise` do not pass them on: tracing is not available there.

Tracing sends the text of questions and of the case data the assistant reads to the service you name. That export happens outside the gate, the masking and the audit of this product: a source read still passes through the gate, but the trace that carries its result is not an audited event. Turn it on only for a service you are allowed to give that data to. Ask and the case summary do not use LangChain and send no traces.

### The built-in read of elements by key

One more tool, `get_elements`, reads elements by the keys of the lines the model has been shown (`n1`, `r2`; at most the smaller of `NEBURYX_ASSISTANT_MAX_REFERENCES` and 25 a call): it gives each element's property values as the source holds them, under your masking, so that a fact a line did not show can be cited. The model never names a source, a mask or a reference of its own: the application writes those from its lines. Every call goes through the gate and is one step of the turn, counted with the other reads against the steps and rows limits, with one audit event; a call that would read more rows than the turn has left, or name more keys than that, is refused before any read. The pages ceiling (`NEBURYX_ASSISTANT_MAX_PAGES`) of this tool is counted by its own dispatch, once for the whole turn before a confirmation; a turn that goes on after a confirmation starts a new dispatch, so its pages start again from none, while the other tools of the turn keep their own accounts. The steps and rows this tool spends count against the same limits as every other read of the turn, also when a later request takes its lines back, and they are carried across a confirmation. The answer shows it in its steps as a built-in read. A read of a relationship is limited to stored and summarized ones; a derived relationship is reported as not read. After the turn waits for a confirmation, this read is not made again: the model is told, and anything it returned before cannot be cited.

### The analysis tools

Four tools analyse the part of the source the turn has already read, never more: `find_cycles` (loops among the elements read), `rank_and_group` (a measure such as degree or pagerank over the nodes read, and the groups they form), `flow_summary` (value gathering at a node from many counterparts or spreading from it, and value passed on within a delay, in a time window) and `shared_identifiers` (actors that hold the same identifier, or identifiers of the same value). They are offered when the turn reads within an investigation and the gate can authorize the source and the investigation, as for `get_elements`. `find_cycles` and `rank_and_group` need no more; `flow_summary` needs the mapping to name the actors and a value link with an amount and a time, and `shared_identifiers` the actors and their identifiers. A tool whose roles the mapping does not name is not offered, and a call to it by name is refused with one audit event and reads nothing. The model gives the settings of the analysis only (a window, a measure, a basis); the input is the elements of the turn's earlier reads and of the view when the view was read, which the application reads again through the gate under your masking, never a reference the model writes. An analysis is one step of the turn with one audit event, refused before its input is read when the turn has no step left; the reads of its input count against the turn's read ceiling (`NEBURYX_ASSISTANT_MAX_STEPS` × `NEBURYX_ASSISTANT_MAX_PAGES`), and an input larger than `NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS` or `NEBURYX_ASSISTANT_ANALYSIS_MAX_EDGES` is refused, never cut. It makes no model call.

The model reads the result as lines, never as the result itself: a finding line that says what was analysed, how many findings it holds and of what input, each count with its label, and one keyed line per finding that names its elements by their keys. A result that stopped at a limit, the deadline or a list cut for display is partial: its findings are a lower bound, and what was left out is counted with its own label. A part of `flow_summary` that did not run is said to be not covered, with no count and no zero. An amount is written as the source gives it, in its own unit, never converted or added across units, and a masked amount is counted, never shown. A shared identifier value is never written on a line. Every count an analysis gives is a count within the input read, not of the source. The answer's check holds the model to that: in the Assistant turn a figure a cited line counts within the input, a read or what is not yet retrieved is kept only when the sentence says so ("in the input", "in the read", "not yet retrieved"; the rows of a file query, the matches of a template and the neighbours of an expansion by their own noun), and never beside words of the whole source; a comparison of two values is kept only when both are shown and the order holds. A cycle's length is the cycle's own and needs no such words. Each analysis line also says which parts of the result were examined in full, in part or not at all: a sentence that something was not found must name a part examined in full, so "No rapid movement was found" is removed when rapid movement was not covered, and "No shared identifier was found" is removed when identifiers were left out for the stop list. Fan-in and fan-out are named apart. Such a sentence is held to the parts of every analysis line whose part it names, even a line it does not cite, so citing another line does not let it through. A sentence that names no part, such as "No identifiers are shared", is removed when it cites an analysis line; one that cites only a read and names no part is held to the read alone. One that names a part examined in full is kept, with or without "in the input". The case summary and Ask do not apply the rules of scope and comparison.

### The tools of your own data

Three more tools are offered when they can run; none of them reads anything outside what the person already has, and none writes.

- `typology`: the lines of your typology file (the list of shapes in the typology of the source), as `t1`, `t2`, …. No read of the source. It is offered when the file has lines.
- `ai-notes`: the AI notes of **your own** draft of this investigation, rebuilt for you through the gate and under your masking, a line for each sentence (`a1`, `a2`, …). Another person's notes are never read: an investigation that is not yours is refused before any step, and when the application finds no notes of yours for it, the step is listed as not read and the turn goes on. Entries that cannot be rebuilt are counted as not read.
- `ai-summary`: an AI case summary of the elements in view, drafted in the turn by the summarizer (the same checks, run record and audit events as the summary), and given back as its checked sentences. It is offered only when something is in view and the summary is on. Its model calls are counted in the turn's calls limit (the summary is given no more calls than the turn has left, one kept for the answer) and the turn's event holds them in its model call count; the turn's token and model fields hold only the calls the turn's own recording made. A summary that was not drafted is a step that read nothing.

The router only chooses a route, never a tool: a message that asks what your saved AI notes say, for an AI summary of what is shown, or what the typology lists goes to the view route, and the answer from the view asks for the tool when the elements in view cannot answer. A message that asks to write, save or change a note is read and answered by the agent like any other, and no tool can write, so nothing is written. A question of the source's folder that only uses the word summary stays a question of the folder.

A sentence of the notes or the summary is a line the model may cite with its `a` key; it stands for the elements it rests on, and those are the sources of the answer. The text of an `a` line is never a source of the checks (a number or a name is not checked against it), while a `t` line is your own text and is a source for what it says. A `t` line is no element. The model's reply is held to the keys the tools returned: a key that was not returned drops the sentence. No tool writes: the notes of your draft are not changed by a turn, and a summary drafted in a turn is not saved (use the summary panel for that). The typology's step shows in **Steps** as "N lines"; the other two show the rows the gate read for them.

### The steps of a turn

Every answer that read something lists its reads, in order, written by the server: the tool and what kind of tool it was (a question of the source's folder, a template of the catalog, one of your patterns, the view, the typology, your AI notes, or the AI case summary; the panel tags them Folder intent, Template, Your pattern, View, Typology, Your AI notes and AI case summary), the subject (the values the gate accepted for the tool's parameters, as Ask's "Understood as" shows them; a read whose values did not fit has none and is listed as not read), the rows it gave with the quality of that count (exact, estimated, lower bound, or no number when it is not known), and whether it is complete or partial. When the turn began from the view, the view's reading is its first read. The panel shows them as **Steps · N**, closed by default and open to one box per read; in a stop and in a confirmation they are open above the card.

A step line, a listed read and the card of a read that waits name a value only when you already have it: it stands in your message, it is an element of your view, of the thread or of a read made in this turn, the choice, the continue or the confirmation you sent already named it, or it is the name of a type or of a derived rule that your view of the source declares. Any other value the model wrote is left out.

### A heavy step waits for you

When a step of the agent turn (the first read included) would read what Ask stops as heavy (a read over the source's heavy-read threshold), nothing of it is read. A read whose subject cannot be shown to you in full is not offered for confirmation: it is listed as not read. Otherwise the answer is `{ "status": "confirmation", "pendingId": …, "plan": …, "step": …, "reads": […] }`: what the step would read (its tool, subject, the count it stopped at as a lower bound, the size of one page) and the reads made so far. The panel shows the card **Waiting for you** with **Confirm**, **Skip** and **Cancel**, and nothing more runs until you choose.

The waiting turn is not held in the memory of one process: the `plan` is a signed and encrypted token, which the browser holds and cannot read, naming the step it waits on, the earlier steps of the turn (tools and the values the gate accepted, never a result), the counters and the hash of the message and of the view's keys, bound to you, the source, the investigation, the definition of the tool, the masking, the version of your access on the source and which source its id names, under its own label (never valid as a choice or a continue token); and a small row of the table `assistant_pending_confirmations` (the id, who and where, its status and its expiry, never a value, an element or a result) makes it single-use and holds one waiting confirmation per person, across investigations. So a decision works on any copy of the application and after a restart. The person is read again with their lock held before the row is added, claimed or dropped, and a turn that is then refused because their access has changed, or cannot be checked, puts the row back as it was, unless a newer message of yours has passed in the meantime: that message replaces it. A newer message has passed once it got through that look, even when it is refused or fails afterwards: so when two messages of yours overlap and both are refused, the waiting turn can be lost. Nothing is read then; send a new message to go on. The decision is a request of its own (`message` as typed, the keys of the view of the waiting turn, and `confirmation: { pendingId, plan, decision }`): **Confirm** reads the earlier steps again through the gate (their results were never kept, so they are as of now and as masked now, and may differ from the first time; the read goes through your read slots and each has an audit event marked as made again), reads the heavy step as one bounded page and goes on; **Skip** reads the earlier steps again, leaves the step out and goes on; **Cancel** reads nothing. A confirmation never lifts a limit: the limits are checked again before the step is read, and the time spent waiting does not count. A confirmation that was used, replaced (by a new confirmation or by any new message of yours), cancelled, expired (15 minutes; found when it is used or when you add another, never by a timer), altered, made under other access (a type hidden from your role, a grant, the masking) or for a source since removed or re-pointed, or whose message or view is not the one it was made for, is `{ "status": "confirmation-invalid", "sentence": "This confirmation is no longer valid. Nothing was read." }`. After a reload a turn that was waiting shows its message and the line that it is no longer open; send a new message to go on.

### Refusals in the panel

A refusal, and the refusal of an Ask question inside a turn, shows in the panel as a card titled **Not answered** with the fixed sentence of its cause under the message as typed, never a word of the model, and the shortcuts **Open Filters**, **Summarize this view** and **Open Paths**. Open Filters and Open Paths open that tool, and leave it open if it already is. **Summarize this view** starts a draft of the AI case summary (a model call) and closes the assistant panel; it is dimmed with the reason when the summary is not available. **Open Paths** shows only when the build has the Paths tool, and a line says it is left out when it does not.

### An overview beside a refusal of a verdict

When a message asks for a verdict (guilt, intent, risk), the refusal says what the assistant cannot judge and, when it can, shows **What the investigation connects** beside it: up to five cited sentences that state only what is connected, grouped as the prompt asks (elements that link to the same element first, then the relationships of one type that leave one element in a sentence; the server does not count or enforce the grouping) (the relationships between the elements in view, what they share, the payments between them; the prompt asks for no property of a node and no sentence about what is missing, and the server keeps only the sentences that rest on a relationship), the two lines of coverage the server writes, and the line "An overview of the view, not an assessment." The overview is drafted by the same path as an answer from the view and put through the same checks (every sentence cites elements in view, numbers and names must be in the cited lines, no verdict wording), with a prompt of its own (`assistant.overview`, replaceable with `NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE`). The model call that drafts it is sent the elements in view and a request the server wrote: nothing of the message you typed, of the thread or of an attached summary. It is one more model call (audited as `assistant.overview`) and uses the calls the turn has left (`NEBURYX_ASSISTANT_MAX_CALLS`).

When no overview can be drawn (no call left, an empty view, no relationship in view or no sentence that rests on one, a person who may not use the view route, a draft that holds a verdict word or has no sentence left after the checks, a failed call or the turn's time limit) the refusal is shown alone, as before, and says nothing of the attempt. The turn is stored in the thread as a refusal of a verdict, as references only, and does not change what the next turn is given.

### Cancel

Closing the connection of `POST /v1/assistant/turns` cancels the turn: the model call in flight is aborted, no read of the source starts after it, and a read already running is ended through the same signal. The turn's closing event and its stored run say `cancelled`, and a cancelled turn is not kept in the thread. In the panel, **Cancel** replaces **Send** while a turn is out. A cancelled message shows a Cancelled turn and puts the message back in the field; a cancelled Continue returns the turn to its heavy stop with Continue available. Nothing a cancelled turn had already read is undone.

### The thread

Each assistant turn that ends answered or refused on a route is kept in the person's thread of the investigation (`assistant_threads`, `assistant_turns`). Its references and metadata are: the route and how it ended, the cause of a refusal, the intent and template it ran, a keyed hash of the message, the element each parameter resolved to and the elements and relationships the answer cited (references, never their content), the number of reads, the model reference, the prompt version, the tokens and the run id. Beside them the thread keeps the text of the conversation: the question as the person typed it and the answer in a stored form (never a parameter value or an instruction). Only the thread route and, with that setting on, the turn's presented read of the thread read that text; it is shown under the same mask as a live answer, and it is deleted with the thread. The hash is made with the application's signing key, so a short message cannot be confirmed by guessing. A turn that failed, was cancelled or was not let through (too long, too large, a continue that is not valid) is not kept. The thread is never used for training; nothing in the product sends it anywhere. This is what lets a later message use what an earlier one did: the context a later turn is given is built from the references and metadata and, unless `NEBURYX_ASSISTANT_CONTEXT_TEXT` is `false`, from the stored text as the thread would show it now under the current mask (each value read again through the gate), for the model call of the loop that reads through tools only.

A thread is **cleared when its investigation is closed, archived or deleted**, unless the rule that keeps chats is in force, in the transaction of that change (a trigger of the migration, so no path that changes the status can skip it); a reopened investigation starts with no thread. The clearing also blanks the text of the model calls of every person's runs of that investigation (what was sent and what came back; the run rows, instructions, counts, tokens, statuses and audit events stay). Case notes and exported files are not touched. `NEBURYX_ASSISTANT_THREAD_RETENTION` sets the rule: `close` (the default) clears as above; `keep` keeps the chats and their call text when an investigation is closed or archived, for as long as the investigation is kept (deleting it still clears them; the call text also goes by the run record retention). A kept chat comes back when the investigation is reopened, drawn under the mask, access and source of that moment, and its owner can clear it at any time, also while the investigation is closed. A turn that began before a close cannot write into the thread afterwards under either rule: it reads the investigation's clearing count before it does any other work, and its write is refused when the count has moved or the investigation is not open. Once the rule in force is clear, however it came to be (a save, or the variable changed, removed or lost from the configuration), the chats kept for closed and archived investigations are deleted for good: at once when **clear** is saved on the page, and otherwise by the daily run at 03:53, which does nothing within an hour of a start. A service restarted within the hour before every run therefore keeps them until a run finds it up for longer. Saving **clear** removes everything kept in one statement, under the database's 10 second limit; if that is ever too little the save fails and changes nothing, and setting the variable to `close` leaves the removal to the daily run, which works in batches. A message sent on an investigation that is already closed stores no turn, and the record of its model call stays until the run record retention. While the rule saved in the application database cannot be read, a close or archive is refused and nothing changes.

The number of turns a thread keeps is not decided: nothing is trimmed, and the thread goes as the rule above says.

The rows of the thread (not the audit events of what is delivered from it, which are stored before it is released) are queued, off the request path: a failed or dropped write is counted in `GET /readyz` and logged by the turn id and the step, never text, and never changes the answer. `GET /v1/assistant/investigations/{id}/thread` gives the caller their own thread: each turn with its question and the blocks of its answer (sentences, lists, tables, a refusal, a result of Ask), the elements they cite as references and the model and coverage the turn stored, under the mask the request names (the most recent turns, 100 by default, and how many older ones there are: nothing stored is trimmed), and says when their previous thread was cleared if they have none since; an investigation that is not the caller's is `NOT_FOUND`, and so is one on a source the person may no longer read, with one `denied` event; the thread of a source since removed from the configuration can still be read and cleared by a person who holds its grant. A turn stored under another access than the person has now (another role, or another grant of values or of types) keeps its question and says that access changed, with no answer, no element and no figure. The person is looked at before the turn is closed, again once its closing event is stored, and again as each of its rows is written, once the write has its lock. A turn that had its answer when the person could not be read, at any of those looks, is not given that answer: the thread holds its question alone, under "This answer could not be checked, so it is not shown.", with no element it read. A turn whose access had changed by one of them leaves nothing in the thread. An answer is also checked before it is drawn: nothing of a source since removed or re-pointed is shown, and where a type is hidden from the person the elements each answer holds are read again from the source, as one request. A turn something of which no longer reads keeps its question under "This answer could not be checked, so it is not shown.", with **Try again** on the newest one where the source could not be reached; a drawn answer then has no coverage line or count, and a sentence or table row that states a number, a sentence that cites no element and a card item kept as masked text are left out, which the turn says. No path of an earlier answer is drawn for such a person: where the rest of the answer is shown, the turn says “Part of this answer is left out because it cannot be checked.”, and asking the question again reads the source anew. The analyst keeps the source of truth, the graph and the notes; the thread is only the conversation.

### Clearing a chat

A person can clear their own thread of an investigation with `POST /v1/assistant/investigations/{id}/thread/clear` (body `{}`). In one transaction it deletes that person's thread and its turns, and blanks the text of the model calls of that person's runs of that investigation (what was sent and what came back; the run rows, counts, tokens and statuses stay). It touches no other person's thread, no other investigation, and nothing of the source, the graph, the notes or the views, and it reads nothing from the source. The answer is `{ "cleared": true }` when a thread was deleted and `{ "cleared": false }` when the person had none (the text of their runs is blanked either way, so the call is safe to repeat). A request with no body, a body that is not an object or an object with any member is `INVALID_REQUEST` and deletes nothing; an investigation that is not the caller's is `NOT_FOUND`, and so is one on a source the person may no longer read, with one `denied` event (a source since removed from the configuration can still be cleared by a person who holds its grant); a store that fails is `INTERNAL_ERROR` with no text of the failure, and nothing is deleted, because the transaction is rolled back; when the commit itself fails or is cut off, the thread may or may not have been deleted, and that `INTERNAL_ERROR` carries the header `x-assistant-clear-outcome: unknown`, which the panel shows as a clearing that could not be confirmed (a second press is safe). The audit keeps one event, `assistant.thread.cleared` (who, which investigation, when, and whether a thread was deleted), and never a text. Under the default rule, closing or archiving an investigation clears every person's thread and call text in the same way, and deleting one does so under either rule. A turn that began before a clearing stores nothing after it.

### The list of chats

`GET /v1/assistant/threads` lists the person's own chats, newest last question first: one item for each of their threads whose investigation the investigations list would show them (open, not deleted, theirs, on a source they may read), so another person's thread, a closed, archived or deleted investigation's chat and an unreadable source's never appear. An item has the investigation's `title` and `caseRef` as the investigations list shows them (a generated title that holds a keyed value is shown as the entity type's display name), its `sourceId`, `sourceAlias` and `sourceState` (`available`, `removed` or `repointed`, as in that list), `lastQuestionAt` (when the last turn was stored), `turns` (how many turns the thread holds) and `lastQuestion` (the newest stored question, cut to at most its first 200 code points at the last whole word, or at the 200th when it has no space, or `null` when no turn kept one) with `lastQuestionCut`, which is true when the stored question was longer and `lastQuestion` was cut, so that a client can show that the text goes on. The question is the person's own typed text, as stored; the mask does not change it. The route reads only the application's own tables and never the source. The list is released only after the event `assistant.thread.listed` is stored, as a read of a thread is released only after `assistant.thread.read`; when the event cannot be stored the answer is `AUDIT_UNAVAILABLE` and no chat is returned.

`limit` is 25 by default and at most 100 (0 is `INVALID_REQUEST`, above 100 is `QUERY_BUDGET_EXCEEDED`). `q` (2 to 200 characters) keeps the chats whose shown title or whose full stored question holds the text, matched as plain text and never as a pattern. A request reads at most 1,000 threads: a page that reaches that before it is full is returned short, possibly empty, with a `nextCursor`, so a client asks again with it until it is `null`. The cursor is signed with the application's key and made for the caller, the search text and, with a sign-in mode, the caller's access to the sources; one that was changed, or made for another person, another search or another access, is `CURSOR_INVALIDATED`. With the assistant off while Ask or the summary is on, the path answers 403 with the reason `ai-off`, as the thread read does. Where no provider feature is on, the path does not exist and the answer is `404`. Migration `0015` adds the index the list reads.

### Which investigations have a chat

`POST /v1/assistant/threads/lookup` takes `{ "investigationIds": [...] }` (1 to 100 ids, each named once) and answers `{ "withChat": [...] }`: those ids, in the order asked, for which the caller has a chat. An id the caller's investigations list would not show them (not open, deleted, not theirs, or on a source they may not read) is left out as if it had no chat. The answer holds ids only, no title, question, count or date, and the route reads only the application's own tables and never the source. With the assistant off the path answers as the list does.

`GET /v1/investigations/:id/screenings/:screeningId?mask=` answers one screening against the operator's watchlists, to the person who ran it and no one else: the lists used (ID, version, provenance, SHA-256, load time, entry count), the possible matches (element reference, list ID and version, provenance, entry ID, reasons, explanation, score), the elements screened in part, skipped or not reached with their reasons, the elements with no match, and the size and coverage with count labels and the cap on matches. A screening is kept in memory for one hour and is gone after a restart. Every element is read again through the gate for the caller with the mask of the request: one that no longer resolves, or whose screened properties are masked, is shown as skipped (unavailable or masked) and never as a match or as no match. A screening of another person, of another investigation or source, an expired one and one that does not exist are all answered `NOT_FOUND` alike. So is one made under another version of your access, one made with the mask off and asked masked, and one of a source since removed or re-pointed, without reading the source; and so is every screening once you no longer hold the grant on its source. Where your access hides a type, every element the screening holds is read again, one that does not come back is left out, and the coverage says only whether the run finished, with no figure. If that check cannot finish (the source cannot be reached, or the time runs out), the read is refused and the screening is kept. The response holds no name or identifier value of a list or of an element.

### A table answer

When a message asks for the answer as a table ("show the accounts in view as a table"), the router adds `"form":"table"` to its reply for the view and only then; the words of the message alone never decide it, and an Ask question is always answered in sentences. The model is then asked for a table in place of sentences: 1 to 6 columns with short plain labels, and one row for each element, each row a list of cells (one for each column, copied as the element line writes it, or empty) and the keys of the elements the row is about. Each row is checked as a sentence is: it must cite an element, a number in a cell must occur in the line it cites, a name that was not given removes the row, a key written in a cell removes the row, and a verdict word in a cell ends the answer as it does a sentence; a column label must be plain words: words of the property names and types of the lines sent, or of one fixed list (element, entity and relationship, with their plurals, and type, title, name, id, date, time, status, direction, description, currency and cite). A row that cites a sentence of an attached summary is removed. The model may write up to 100 rows and the first 25 that pass are shown. A row that cites nothing is removed and counted. A table is one block of the answer and may stand beside sentences blocks in the order the model chose; at most 12 sentences and 25 rows are shown in all, and rows beyond that are counted as not shown. The title, the note under the table (the unit of a column, in the words of the mapping's property display, then a fixed sentence that each row selects its elements on the graph) and every count are written by the server, never by the model. The table has a Copy table control that copies the rows shown as tab-separated text.

The answer is `{ status: "answered", route: "view", table, citations, coverage, model, calls }` (with `steps`, `reads` and `stoppedAt` after tool steps). `table` holds the title, the columns and the rows (`cells` and `cites`; a row that cites a relationship also cites its two ends, when their lines were sent in the turn, after the model's own cites and up to six in all, and is judged and shown with them), `droppedRows` (rows the checks removed, when any) and `moreNotShown` (rows the model wrote beyond the 25 shown, when any). The title and the coverage are written by the server: the title is `<type plural> of <title of the anchor> · N rows` for a table from one read of the neighbours of one element, otherwise `<type plural> · N rows` (`Elements · N rows` when the rows are about several types), and the coverage reads "N of M &lt;type&gt; in view shown" for the view and "N of M &lt;type&gt; read shown" after tool steps, with the label of the count's quality (exact, estimated, lower bound) as the line writes it. The panel draws the table with a **Cite** column, a marker for each element a row cites, the sources and the coverage; a table of more than 10 rows shows its first three rows and its last, folds the rest behind a line that opens it, and says **More not shown** with the server's counts when `moreNotShown` is set. The closing event records the form and counts only (`form`, `tableRowsShown`, `tableRowsDropped`, `tableRowsNotShown`, `tableCitesAdded`), never a cell, a label or a title, and the thread keeps the cited elements as references as it does for sentences ([audit events](audit-events.md)).

### A list in an answer

An answer may hold a list block, offered to the model in every turn: `{ "kind": "list", "label": "…", "items": [{ "text": "…", "cites": ["…"] }] }`, one to twelve items, each cited the way a sentence is, and an optional label of at most 40 characters (one of the fixed headings "Where it came from", "Details" or "Notes", or plain words of the lines the model was given; any other label is not shown, and the list stays). Each item is put through the same checks as a sentence: an item that cites nothing, states a number its cited lines do not hold, names something no cited line holds, or follows an instruction found in a source is removed and counted, wording of a verdict ends the whole answer, and an item whose count the cited lines verify is shown. A list whose items are all removed is left out; the answer stands if another block stands. Items and sentences together are at most 12 in all; the items beyond the twelfth are cut from the end and counted as removed. The model is told how many sentences, items and rows were kept and removed and is asked for every block again. The closing event of the turn holds the counts `listItemsShown` and `listItemsDropped` and never an item or a label. Lists are not nested and are not exported.

### A turn

`POST /v1/assistant/turns` takes a message (`{ sourceId, investigationId, message, viewElementKeys, mask? }`) or the continue of a heavy stop (`continue: { intent, entities, continueToken }` in place of `message`), or the choice of an element that a clarification or a follow-up offered (`choice: { intent, roles, entities, choiceToken }` in place of `message`), never two of them. The decision on a confirmation that is waiting is sent as `confirmation: { pendingId, plan, decision }` beside the message and view of the waiting turn. `viewElementKeys` names at most 300 elements of the view, never their content. The server checks that the investigation is the caller's and belongs to the source before any model call. For a new message, it refuses one over `NEBURYX_ASSISTANT_MAX_MESSAGE_WORDS` words and makes one audited call of the router, whose reply must be exactly one route object, or text followed by exactly one route object as the whole of its last line (the text holds no brace and at most 2,000 characters; the server discards it: it is not shown, stored, logged or sent on; the object is read as strictly as a reply that holds nothing else) (a reply that is neither is asked for once more with a fixed note when `NEBURYX_ASSISTANT_MAX_CALLS` leaves room for the answer after it, and a second one is the `unplaced` refusal). The answer is one of:

- a refusal with a cause (`verdict`, `raw-query`, `other-source`, `unplaced`) and a fixed sentence the server chooses, never a word of the model; a reply that is not a route, and a refusal the router gives as `unplaced`, goes to the agent, and the `unplaced` refusal is given only when the agent cannot start; a refusal of a verdict also carries a neutral overview of the elements in view when one can be drawn (see below);
- `answered` on the `view` route: sentences that each cite the elements of the view they rest on (`sentences`, `citations`, the model and the number of calls), written from the elements the server read again through the gate (never from content the browser sent) and kept only when every check passes; `not-answered` when no sentence survives or the view holds nothing readable;
- `answered` on the `ask` route: the same answer `POST /v1/ask` gives for an intent of the source's Ask folder (a result with its cited summary and sources, a heavy stop with its token, or one of Ask's refusals), plus, for a result that was read, a `step` (the intent, the number of elements it lists, whether it is complete) and a `coverage` line the server writes (how much is shown, how much is not yet retrieved, with the quality of the count);
- a `clarification` when the message cannot be placed on one element and the assistant asks instead of guessing: the fixed question naming the entity type ("Which … do you mean?"), and each element it may mean as the person sees it (title and entity type), with the `choice` the panel sends when one is picked. Nothing was read for the intent. The candidates are elements of the person's own thread and of the view, at most five, newest first. A choice sends back only the values you already have: an id or a text that stands in your message or is such an element, and the name of a type or of a derived rule that your view of the source declares. With any other value the model wrote, nothing is offered and the message is answered as one that cannot be placed. A clarification is not kept in the thread;
- `choice-invalid` for a choice whose token is expired, altered, another person's, another investigation's or another masking's, whose intent, access on the source or source changed since, or whose element the gate no longer reads: nothing was read;
- `answered` on the `ask` route (on the `view` route when the loop began from the view) after tool steps: `sentences`, `citations`, `coverage`, the model, `calls` and `steps` (1 or more: a plain Ask turn answered over the property values of its one read has one), as above; or `limit` with the limit that ended the turn;
- `unavailable` when the model's service or the source fails (`kind`, and whether a read had started); `too-large` when the message and the view are over `NEBURYX_ASSISTANT_MAX_INPUT_TOKENS`; `too-long` over the word limit; `continue-invalid` for a continue whose token is expired, altered, another person's, another investigation's or for a changed intent, entities, masking, definition, access on the source or source.

**The context of a follow-up.** The router is shown the last `NEBURYX_ASSISTANT_CONTEXT_TURNS` turns of the person's own thread of this investigation: for each, its route, the intent it ran, the elements it ran the intent for and the elements it cited, each as a key of this turn (`c1`, `c2`, …) with its title as the person sees it, read again through the gate for this message so masking and access are as of now; a refused turn gives only its cause, and no text of any message or reply is given to the router. The thread does store the question and the answer; see [The thread](#the-thread). Another person's turns, another investigation's and another source's are never in it. A message that refers to an earlier element without naming it ("the other one") is answered by the router naming the element by its key in a member of its own, never by its text; the server looks the key up in the keys it made for this turn, runs the intent with that element's stable ID as a parameter, and treats any other key as naming nothing: a message that names nothing it holds becomes a clarification when elements of the right entity type are at hand, and the fixed `unplaced` refusal when none are.

**A follow-up that names no element.** A message that needs an element of an intent's input, writes none and says nothing like "it" or "that account" is placed on the one element of the needed entity type that the earlier turns or the view hold, when there is exactly one (an element held by both counts once): the router prompt asks the model to name that element by its key, before the pack's instruction to choose null for a missing value, and the server checks the key as it checks any other and runs the intent for that element through the gate. With two or more elements of the type the assistant asks which one is meant, and with none it answers that it cannot place the message. The model names the element and the server checks it; neither picks "the most recent" or any one of several. A value the message writes is used as written, whatever else is held. A selection on the canvas that settles the referent comes first (see the selection below): this rule applies when nothing is selected or no selected element fits. The follow-up chips you press run the question they carry with no model call and are not changed by this.

**The elements in view, named by key.** The router is also shown the elements in view, each entity as a key of the same table (`c4`, …) with its type and its id as the client sent them (no title, and no read of the source for this), the relationships in view as lines with their own keys, their type and the ends the client sent, and an element that is also in the thread keeps the key the thread gave it. A key resolves only to an element of the view or of the thread, of the entity type the role takes: a key of a relationship, of another entity type or of nothing names nothing for the role, and a stable id written where a key stands makes the reply not a route. When the message could mean one of several elements of the type in view, the clarification offers them, and the title of one that only the view holds is read again through the gate for this message's masking, and left out if the gate does not give it back.

**An attached summary.** A message may carry `summaryToken`, the token of an AI case summary. The token is opened for every turn with the person, the investigation and the policy version in force (nothing of the summary is stored by the thread; the browser holds the token). When the router places the message on the view, the elements the summary's sentences cite are read again through the gate together with the elements in view (at most 300 together), each sentence is judged again against what was read, and the sentences that still hold are given to the model as context beside the elements; the answer's checks read the elements alone, so a name or a figure that only the summary states is dropped. A sentence of the summary can be cited as a whole; the answer then says which one. A token that cannot be opened ends the turn before anything is read or sent, and a summary none of whose sentences holds ends it after the router call, with the same fixed answer, `summary-invalid`. The summary does not depend on its stored run.

**The selection on the canvas.** A typed message may carry `selectionKeys`, the keys of the elements the person has selected on the canvas; a follow-up chip, a choice, a continue and the decision of a confirmation carry none. The server keeps the keys that are in the view, once each, in the view's order. It is a hint and nothing more: the router is shown a mark `(selected)` on the lines of those elements and is told that "this", "it" and "the selected one" mean them, so a question about one element of the needed type names it, a question that fits several selected elements (or a selected one and an element of an earlier turn) asks which, and a selected element of another type than the question needs is no referent; the answer from the view is given a line naming the selected elements by their keys and is told to answer about them. The selection is not given to the step calls of the tool loop and is not part of the text the checks read, so it supports no sentence and no citation. It is kept nowhere but in the stored run of the turn (the text the calls were sent) and as a count in the closing audit event (`selectedElements`, never a key or a title); the thread holds none of it and the next turn is read with the selection it is sent with.

**Follow-ups and choices.** An answer on the `ask` route may carry `followUps`: at most three other template questions of the source's Ask folder (never a file query) that the elements of the answer can be put to, each with the titles of its elements and a `choice`. A choice, from a clarification or a follow-up, carries a token that binds the person, the source, the investigation, the intent and its definition, the roles that are elements, the entities and the masking, valid 15 minutes under a label of its own, so it can never be used as the token of a heavy stop. The server checks the token, reads every element of the choice again through the gate, and runs the intent as Ask runs it, with no model call; a choice leaves the same audit event and thread turn as any answered turn.

A heavy stop carries a token that binds the person, the source, the investigation, the intent and its definition, the entities and the masking, valid 15 minutes; a continue with it reads one bounded first page and calls no model, and works while Ask itself is off. With no AI provider configured, or every AI feature off, the endpoint (which the application answers itself then) answers `403` with the reason `ai-off`, as it does when only the assistant is off. The errors are listed in [the API conventions](api-conventions.md#an-assistant-turn).

## Checking it

`GET /v1/ai/status` is always there. It answers `{ "ask": { "available": … }, "summary": { "available": … }, "assistant": { "available": … } }`, and an `agent` entry (`available`, with a `reason` when it is `false`). An entry is `true` for a feature that can be used now: a provider is configured, the feature is on and what it needs is in place (for Ask, its folder is loaded; for the summary, its token key file is set). With no provider configured, the three provider features are `false`. The status says nothing about whether the provider accepts the key: a key of the right form that the provider refuses shows as available until the first call fails (see [A wrong or missing key](#a-wrong-or-missing-key)). The assistant's entry also carries, when it is `true`, `messageWords`, the effective limit of a message, and `model`, the name of the model the operator configured for the assistant (no key or other setting).

A route of a feature that is switched off answers `ACCESS_DENIED` with the reason `ai-off` and the sentence "This AI feature is not available in this release yet: it is switched off, or no AI provider is configured.", audits the refusal, and reads nothing of the request. With no provider configured the AI routes of Ask and the summary do not exist and answer 404; the assistant's endpoint, `POST /v1/assistant/turns`, is answered by the application itself with `403` and the reason `ai-off`.

When the API starts with a problem in these settings, it writes one line for each problem, naming the setting, and exits 1. The start-up warnings name the setting too. A start that succeeds answers `GET /v1/ai/status` as above. `GET /v1/me` reports the edition as `enterprise` only when the older switch is on.

How well Ask classifies is measured by `pnpm ask-eval --packs domain-packs --replay tools/ask-eval/data/replay.json --baseline tools/ask-eval/data/baseline.json`, which scores a committed recording of the model's replies to the demo packs' questions with no model call (see [`tools/ask-eval`](../tools/ask-eval/README.md) for recording a live run). How well the assistant's router chooses a route is measured by `pnpm ask-eval assistant --packs domain-packs --replay tools/ask-eval/data/assistant/scripted/replay.json`, which replays a recording built from the expectations of the packs' `assistant-questions.yaml` with no model call, and the same command records, scores and compares a live run of a model (see [`tools/ask-eval`](../tools/ask-eval/README.md)). The audit queue and the thread read are measured by `services/api/src/audit/queue-burst.test.ts` and, against a real Postgres, `queue-measure.integration.test.ts`. The safety rules of Ask are tested by `pnpm test` in [`tools/ask-safety-suite`](../tools/ask-safety-suite/README.md), and its one read-transaction case by `pnpm test:neo4j` against a Neo4j Enterprise server you own.

The release check of the preview, `pnpm check:ask-preview`, runs the checks of the Ask preview in one command and writes down the result with a figure for each criterion: Ask's accuracy against its baseline, the safety suite, the cited summary, the summary's and the assistant's replies on the demo views, the assistant's route accuracy against its baselines, and that the preview runs on any source under the data rules and the audit. It makes no model call. See [tools/release-checks](../tools/release-checks/README.md#the-ask-preview-gate).

## What you see in the app

The header bar of the workspace shows **Ask** and **Summarize**. While `GET /v1/ai/status` has not answered, nothing is drawn for them. When it says a feature is available, its control is the available one (a sparkle in the accent colour). When it says it is not, or the status could not be read, the control is dimmed: it stays reachable by keyboard, pressing it says "Not available: AI is switched off, or no AI provider is configured." and opens nothing. There is no padlock and the edition does not decide it. Summarize, the "Include AI case summary" option of the export dialog and the "AI notes" item of the investigation menu follow the summary's availability. **Ask** opens and closes the Ask panel beside the canvas; it is answered by the API routes described under [The Ask folder](#the-ask-folder).

### Asking

The panel asks one question at a time, read-only, and does not remember earlier questions. Type the question in **Your question** and press **Send**, or Enter (Shift+Enter adds a line). A counter shows the characters used out of 1,000; typing or pasting stops at the limit and the panel says so. Send is off for a blank question, while a question is out, and while the source has changed (the panel then says that questions are paused).

While Ask works, the panel says **Asking…** and the field cannot be edited. **Cancel**, or Escape, stops the question: no answer is shown and the question stays in the field. A second Escape, or Escape with no question out, closes the panel and gives the focus back to the Ask control.

### An answer

An answer shows, from the top:

- **Understood as**: the question type Ask picked, in words, and **Values taken from your question**: each entity it named, with the name of the input it fills. A file query is marked **From a file query**.
- The result: for a result with a count, the figure and its quality word, **Exact**, **Estimated**, **Lower bound** or **Unknown** (an estimated figure starts with `~`, a lower bound with `≥`); for any other result, one line for each count with its quality, or the entity it shows. A partial result says that the source was read only up to its limit, and the notices of the run follow.
- For a file query, **Rows** with one line for each row it returned: a relationship as `from → type → to`, an entity on its own line.
- **Answer**: the summary the server wrote from the result, each sentence followed by numbered markers. A marker, and each entry of **Sources** below it (the element's name and type), selects that element on the canvas when it is drawn. When it is not, the panel says why: add the result to the graph first, the element is not in this answer, it is outside the current view, or it is no longer on the graph. When the summary left elements out, a line under the sources says so.
- **Add to graph**: draws what the result lists. Its label gives the number it adds (**Add first …** when the result counts more than it lists), and after a press the panel says what was added. A result with nothing to draw says so instead. It is off while the source has changed.

When the question ran one of your own saved patterns, the answer shows the pattern's label with **Your saved pattern**, and its starting entity as **Start**, never the pattern's ID. A note says that only you see the label: others who use Ask never see it.

### A result too large to read

When a result would read more than the source allows without being asked, Ask stops before reading anything. The card shows what the question was understood as and a figure that is a lower bound at the source's threshold (for example `≥ 500 matches`, tagged **Lower bound**), never an estimate of the full size, and **Continue**. Continue reads a first page only (**Reading a first page…**) and shows it as an answer. If the stop has expired (after 15 minutes) or the graph or your access changed, the panel says that Continue is no longer valid and offers **Ask again**, which sends the same question.

### When Ask does not answer

A question Ask cannot answer gets a card titled **Ask did not answer**, with the number and name of its cause and the fixed sentence of that cause (the sentences are listed under [Asking a question](api-conventions.md#asking-a-question)); never text from the model. Below it are your question as typed, shown as text, and, where they help:

- for missing, extra and invalid inputs: **Needs** (the inputs of the question type), **Found** (those of them the question gave) and **Missing**, as names; what is wrong is marked;
- for nothing found: **Used**, the question type that ran;
- a line of what to try, for the causes where rewording can help.

Every card ends with **Or do it by hand** and the manual tools, which work without Ask: **Open Paths** (when the Paths tool is there), **Open Filters**, **Search by stable ID** and **Expand** (which explains how to expand a selected entity). A build without Ask in it shows the card of the cause unavailable.

A failure, such as an unavailable service, a busy source, a timeout or a rate limit, shows a short title and a sentence in words and, where trying again can help, **Try again**, which sends the same question (or the same Continue) again, held back for the wait a rate limit asks for. When the run record cannot be written, the answer is still given: it is queued and a failed write is counted in `GET /readyz` and logged, never shown here. When the audit event cannot be stored, the answer is not given: it is refused with `AUDIT_UNAVAILABLE`, and the panel shows its own title, "Audit unavailable", with the sentence "The record of this could not be kept, so the answer is withheld. The question may have run. Try again later."

### Closing, a new investigation and masking

Closing the panel keeps the question and the last answer: they are there when it opens again, until another investigation is opened. A question still out when the panel closes is cancelled. Changing masking clears an answer, a heavy stop or a question that is out, and the panel says so: ask again to see the answer with the new masking.

### The Assistant in the app

The Assistant answers in a panel beside the canvas, one investigation at a time, and also in a full page of its own (**Assistant** in the sidebar). Both show the same chat; a question sent in one appears in the other, also when the page is open in a second window. Everything in an answer is checked and cited by the server before it is shown, and nothing the Assistant does changes the graph.

**An answer.** A sentence ends with number markers, `[1]`, that stand for the elements it rests on, numbered in the order they are first cited; three or more consecutive numbers in one sentence show as a range, `[3–7]`. Pressing a marker selects the element on the graph. When the element is not drawn, the panel says why instead: "Outside the current view" (the investigation holds it but it is not drawn) or "No longer on the graph". One **Sources · n** control sits under each answer, closed at first; opened, it lists each cited element with its number. Relationships that share a type and one end are folded into one line ("12 &lt;type&gt; → &lt;title&gt; · TYPE") that expands to its first five members, with **Show all** for the rest. A Sources entry names the element by its title; it never shows the values of a table row. Under the answer a coverage card gives the server's own counts. It says "n of m … shown · exact" only when the server can name m from what it read, and "the count is not known" otherwise; it uses the same quality words as the rest of the product: exact, estimated, lower bound and unknown.

**Tables and lists.** An answer may hold a table: a title the server writes (the plural of the type's name from the mapping, then the number of rows: "&lt;types&gt; · 6 rows"), one row for each element, with the element's own values in the cells, a **Source** column with the row's marker, and **Copy table**, which copies the visible rows as tab-separated text with the cells as read. Clicking a row selects the elements it cites. A table has at most six columns and 25 rows; a long one shows its first rows and the last, with a line saying how many are folded. A time reads as "YYYY-MM-DD HH:MM:SS" and a decimal number is written with thousands separators. A list is a short label over bullets, each item cited like a sentence. A ranking such as "the largest" is kept only when the sentence cites every element of that type that was sent and the named one is the unique extreme; otherwise the sentence is removed.

**Width.** The panel opens 380 px wide. **Wide** in its header draws it at 60% of the window and returns it on the second press; dragging its left edge resizes it up to the same limit. The Inspector moves to stay beside it.

**The chat stays.** The question and the answer of each turn are stored with the thread (see [The thread](#the-thread)) and come back when the panel or the page opens again, until the chat is cleared, by you or, by the [rule in force](#the-thread), at a close. Earlier turns are drawn like live ones. Text that the mask hides is not shown while the mask is on, and a value bound to an element is read again under the current mask. If the mask is switched, the shown turns are cleared and read again under the new setting.

**Clear chat.** The trash button in the panel's header, or **Clear chat** on the page, asks "Clear this chat?" and says that it cannot be undone. Confirming deletes the questions and answers of the thread, and the text of the model calls made for them; the graph, the notes and the views are unchanged. The audit keeps only that the chat was cleared. If the server answers that the investigation or its source is no longer yours, the chat leaves the screen with the notice that you no longer have access to it. The same happens in any window whose later read of the chat gets that answer. If the server refuses for any other reason, the dialog says nothing was deleted; if the answer was lost on the way, it says the chat may or may not have been cleared. Other windows of the same browser profile clear too.

**The Assistant page.** The page has a header (the investigation's title, its source and case reference, **Open graph** and **Clear chat**), the chat in a column of 720 px, and the composer below it: a counter of words against the limit, **Send** (Enter sends, Shift+Enter adds a line) and a note that the answer is drafted from what the investigation shows. A stored chat opens at its latest turn and follows it while earlier answers settle until you scroll up. A chat with nothing in it shows suggestions, one of them built from the name of the investigation's starting entity type in the mapping, and a line such as "Model: … · 6 entities · 5 relationships on the canvas". When the AI features are off, or no provider is set, the page says the Assistant is not available and points to the manual tools.

**The list of chats.** Left of the chat the page lists your chats under the headings Today, Previous 7 days and Older (by the calendar day of the last question, in your browser's time zone, newest first), each as the investigation's title over your last question, cut at a whole word with "…" when it is long; pointing at a cut row shows both in full. The chat on screen is highlighted. A chat of an investigation whose source was removed or re-pointed carries the chip "Source removed" or "Source re-pointed". **Search chats** (from two characters) keeps the chats whose title or last question holds the text, and **Show more** reads the next page. An investigation you are on that has no chat yet is drawn as the first row, "No questions yet", and is replaced by the real row when you ask the first question; it is not saved anywhere. The list is read again after an answer, after Clear chat, when you come back to the window and when you point at it; a read that gets no answer in 15 seconds says "The server could not be reached." with **Try again**. Closed, archived and deleted investigations and other people's chats never appear (see [The list of chats](#the-list-of-chats)).

**New chat.** **New chat** opens a card, "New chat about…", that lists your open investigations with a search: a row says "Has a chat" when you have one (picking it opens it) and "Start chat ▸" when you do not. Picking goes to that investigation's page and writes nothing: a chat exists once its first question is stored. A row of an investigation whose source is gone can be picked only when it has a chat, and then lands on the paused state below. The card follows the keyboard (arrow keys move over the rows, Enter picks, Escape closes) and, in a window too short for it under the button, opens above it. A read that gets no answer in 15 seconds says so with **Try again**; if only the "Has a chat" check fails, the rows claim nothing and a line with **Try again** says so.

**Pop out.** The panel's **Pop out** button opens the page of the investigation in a new window; pressing it again focuses that window. While the page of the same investigation and source is open in another window, the panel shrinks to its header with "The chat is open in another window" and **Show the chat here**; it comes back when that window is closed. Both windows show the same stored chat, and an answer or a Clear chat in one is picked up by the other, which reads the chat again a few times in the next seconds because the server stores a turn a moment after it answers. If your browser blocks the window, the panel says so and offers "Open the chat in this window". The windows talk to each other only through the browser (one `BroadcastChannel` for each person): they exchange ids and element keys, never text, and make no request to the server for it.

**Selecting a source in the graph window.** On the page, **Select on graph** on a source selects that element in the open graph window of the same investigation. The row says "Highlighted in the graph window" only after that window reported that it draws the element; when it does not draw it, the row says "Not on the canvas" and nothing is selected; when no graph window is open, the row says "Selected" with "No graph window is open for this investigation, so nothing was highlighted." and **Open graph**, which opens the graph with the element selected. The graph draws "Selected from the chat window" under the element while that selection stands, and a message typed in the graph window's panel then takes the element as its subject, as a selection made on the canvas does. The page's list of sources is headed "Sources · n elements" and folds repeated shapes into one line that opens to its first members and **Show all**.

**A changed source.** While the investigation's source is changed, questions are paused: the page and the panel say "The source changed, so messages are paused.", nothing is sent, and the earlier turns are not shown until the source is available again. The stored chat is not touched meanwhile, and the chat list still shows it with its chip.

## Upgrading

Clearing a chat at a close now also blanks the text of the model calls made for it. Investigations closed before the upgrade keep that text until the run record retention removes it.

`NEBURYX_ASSISTANT_THREAD_RETENTION` accepts `keep`, which earlier versions refuse at start: remove it before going back to one of them, as part of the switch to the earlier version. Removing it while this version runs puts the saved choice or clear in force, and clear deletes the kept chats at the next daily run. An earlier version's close clears every chat of the investigation closed.

Ask's settings moved from the `ai` block of the mapping file to the environment. A mapping file that still has one of the old keys now fails to start, and the message names the key and the variable that replaces it:

| Old key | Replaced by |
|---|---|
| `ai.provider` | `NEBURYX_ASK_PROVIDER` |
| `ai.model` | `NEBURYX_ASK_CLASSIFICATION_MODEL` |
| `ai.key` (`env` or `file`) | `NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE` |
| `ai.effort` | `NEBURYX_ASK_EFFORT` |
| `ai.timeout_ms` | `NEBURYX_ASK_TIMEOUT_MS` |
| `ai.max_retries` | `NEBURYX_ASK_MAX_RETRIES` |
| `ai.max_tokens` | `NEBURYX_ASK_MAX_TOKENS` |
| `ai.cache` | `NEBURYX_AI_CACHE` and `NEBURYX_AI_CACHE_TTL` |

Remove the keys from the mapping file (leaving `ai: preview: true` only if you also want the older switch, which now decides the edition `GET /v1/me` reports and loads the AI code), and set the variables. `NEBURYX_ASK_MAPPING_FOLDER` is new and required.

The `/v1/ask` and `/v1/ask/continue` routes are back and answer questions for template intents and file queries (see [The Ask folder](#the-ask-folder)). The settings for prompt files, property lists and the PII override are gone too (a mapping file that still has one is refused at start; remove it).

The database migration of an earlier change drops the table `ask_plans` and the column `ask_runs.plan_id`. It cannot be undone, so the previous image cannot run against the migrated database. To go back to the previous image, restore a backup taken before the upgrade. This concerns a database on which an earlier build of the enterprise code had already applied the migration that made `ask_plans`. To go back from this release to 0.2.2, follow [Roll back by one tag](install.md#roll-back-by-one-tag) instead. The 0.1.0 release has no enterprise migrations, so a database that it made gets all of them in one run, in their own history, when the enterprise code is loaded (see the settings above), and the 0.1.0 image ignores that history. The agent needs no provider key, so the enterprise code is loaded, and its migrations applied, wherever the agent is not switched off: a database that has never had them gets them at the first `migrate` after the upgrade. They only add tables, columns and indexes, and change no row or right of an existing table. To keep an install exactly as it was, set `NEBURYX_AGENT_ENABLED=off` for both the `migrate` command and the API; with it off, no provider key, no evidence pack setting, no older switch and no sign-in mode, the enterprise code is not loaded and none of its migrations is applied. With a sign-in mode (`auth.mode`), sign-in loads its own code and all these migrations are applied.

## Running it with `pnpm dev`

`pnpm dev` loads the enterprise code when a provider key is set in your shell (`NEBURYX_ASK_API_KEY` or `NEBURYX_ASK_API_KEY_FILE`), when the agent is not switched off (`NEBURYX_AGENT_ENABLED` unset, empty or `on`), or, as before, when `NEBURYX_PROFILE=enterprise` is set and `ai.preview: true` is in the mapping file the settings file names ([Run it locally](run-locally.md)). The migrate step then applies the migrations of the AI extension too, from the same variables. With `NEBURYX_AGENT_ENABLED=off` in your shell, no provider key and no older switch, neither the migrate step nor the API loads it; a sign-in mode in the mapping still loads the sign-in code and applies all these migrations.

The `NEBURYX_ASK_*` variables, `NEBURYX_AI_CACHE` and `NEBURYX_AI_CACHE_TTL` are passed from your shell to the API process only, and the provider key variables, the three on/off settings and `NEBURYX_AGENT_ENABLED` also to the migrate step (the agent's run settings go to the API only), never to the web dev server, and never from the env file the settings name, which refuses `NEBURYX_*` names. Set them in your shell before `pnpm dev`, with `NEBURYX_ASK_MAPPING_FOLDER` pointing to a local folder, for example:

```bash
export NEBURYX_ASK_API_KEY_FILE=$HOME/.neburyx/anthropic.key
export NEBURYX_ASK_MAPPING_FOLDER=$HOME/.neburyx/ask
pnpm dev
```

The enterprise code is built once when the command starts: a change under `ee/` needs a restart, and so does a change in the Ask folder.
