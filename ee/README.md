# `ee/`

Code for the Enterprise and AI features of Neburyx. It is open source, under the Apache-2.0 licence in [`LICENSE`](LICENSE), the same licence as the rest of the repository.

What may live here:

- Modules for the Enterprise scope (sign-in, policy, audit, evidence packs, and the AI features: model providers, Ask, summary and assistant), one folder per module.
- Nothing that the Community build needs to run.

Modules now:

| Folder | What it is |
|---|---|
| `ask/` | `@neburyx/ee-ask`: the enterprise extension (`createEnterpriseExtension`); the AI route group, with `POST /v1/ask` (a question) and `POST /v1/ask/continue` (one more bounded page of a result stopped as heavy); the provider interface (`ModelProvider`, whose request is a prompt id and version, the fixed instructions and the values) and the audited model call; the loader of the Ask folder (`<folder>/<source id>/classification.md` and `intents.json`, read and checked at start-up); the classifier, which sends the source's `classification.md` and the question to the model and reads its reply strictly; the server-built cited answer; and `configure`, which checks the AI settings of the environment at start-up (the mapping file holds only `ai.preview`) |
| `assistant-agent/` | `@neburyx/ee-assistant-agent`: what the assistant's agent turn runs on: the thin port over the vendored agent loop (`agent-port.ts`), the chat model port that puts the audit under every model call (`chat-port.ts`), and the guard that keeps the tracing variables out of the environment (`tracing-guard-load.ts`) |
| `migrations/` | SQL migrations of the `ee/` tables, applied by `neburyx migrate` only where the AI extension is loaded (a provider key is set, or the older preview switch is on): `0001-audit-events.sql`, `0002-ask-runs.sql`, `0003-ask-plans.sql`, `0004-drop-ask-plans.sql` and `0005-ask-runs-intent.sql` (see its [README](migrations/README.md)) |

How an extension registers: Community code defines a registry and a contract (`ProfileExtension`, in `packages/contracts`) and never imports `ee/`. The image's entry script registers a loader for the extension; Community loads it only when the switch is on, mounts its route groups with the permission each route declares, and applies its migrations folder.

Rules:

- **Community code never imports from `ee/`.** `ee/` plugs in through the interfaces that Community code defines.
- **One image.** `ee/` is built into the same image as the rest. Its AI code path runs where an AI provider key is set and the feature is on (`NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED` and `NEBURYX_ASSISTANT_ENABLED` turn a feature off); the older pair, the start-up variable `NEBURYX_PROFILE=enterprise` with `ai.preview: true` in `neburyx.yaml`, still decides the edition and the enterprise audit, and a start with only one of them is refused with a clear message.
- **The switch is a safety rail, not a lock.** The code is open, so whoever runs a deployment can set both parts. The switch keeps AI features from reaching a source by accident.
- No customer-specific code, no real data, no credentials.

## The AI runtime

`ee/ai-runtime` holds what the AI features share, in the same image:

- the provider layer: the model request and answer types, the Anthropic adapter, the reading of the key, the provider settings, the audited model call and the failure line;
- the gate client, the one small interface through which AI code reaches the core (running an intent or a template, re-reading a view, checking that the caller may read a source or an investigation, and the caller's saved patterns); the import check of `tools/workspace-checks` fails on any other way for `ee/ask` or `ee/ai-runtime` to reach the core or a source;
- the shared checks on a model's reply and the evaluation harness (the replay and the recording providers);
- the check runner, which runs a reply check in a worker thread once it measures over a set time, with a cap on the threads and a refusal, never a hang, when a worker fails;
- the switches that turn one AI feature off, so that a feature that is off opens no database pool, starts no timer and spawns no thread.

`ee/ask` (Ask and the AI case summary) builds on it. `docs/benchmarks/ai-runtime.md` records the measured share of read slots and the figures behind the offload.

## The assistant's agent loop

The loop itself (which tools the model is offered, the call limit, the last call that offers `answer` alone, the cut of a request that does not fit) is the vendored `@neburyx-kit/agent-kit` library; `ee/assistant-agent` hands it the tools and the operator's tracing opt-in and nothing else. What stays in `ee/ask` (`assistant/agent-turn.ts`): every read, which goes through the gate's step and so keeps its own step, row and input counters; the checks on an answer, which accept it only when all of it is kept; and the model call's audit. A tool is offered only if the application's registry offers it, and a call to any other name is refused before anything runs. The checks that hold this are listed in [`docs/architecture-checks.md`](../docs/architecture-checks.md#the-tools-the-assistant-offers-a-model).

## Testing the AI features without a model

`ee/ai-runtime/src/testing/` holds what the tests of the AI features use so that no test calls a live model: a fixture provider that answers from scripted replies keyed by prompt id and version, and the model libraries' own conformance cases, which the fixture and the real client (against a local stub server) are run through. The model runtime and the providers live in the kit libraries (`llm-runtime`, `llm-providers`); `ee/ai-runtime` keeps the thin modules over them (reply contract, product usage and audit adapter, key reading and provider configuration). It is not built into the package or the image, and the package's main entry exports none of it; tests of the AI packages import it by relative path.

How well Ask classifies a question is scored by the code in `ee/ask/src/eval`, reached through the entry script of [`tools/ask-eval`](../tools/ask-eval/README.md). It runs the product's own classifier over a replay of recorded replies of the model (`replayProvider`), so a scoring run makes no model call. A recording run wraps the real provider (`recordingProvider`) so that every question makes exactly one call, never more than the budget given, and keeps only the question, the model's reply and the name of the model, in the form a replay reads; it needs a key and is run by hand against the synthetic demo packs, never against a source with real data. See the README of `tools/ask-eval` for the commands, the targets and the baseline.
