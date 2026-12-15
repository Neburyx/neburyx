# `ee/`

Code for the Enterprise and AI features of Neburyx. It is open source, under the Apache-2.0 licence in [`LICENSE`](LICENSE), the same licence as the rest of the repository.

What may live here:

- Modules for the Enterprise scope (sign-in, policy, audit, evidence packs, and the AI features: model providers, Ask, summary and assistant), one folder per module.
- Nothing that the Community build needs to run.

Modules now (`ai-runtime`, `ask` and `assistant-agent` each have a README with the files they keep):

| Folder | What it keeps | What the libraries do |
|---|---|---|
| `ai-runtime/` | `@neburyx/ee-ai-runtime`: the reading of the key and the key file, the provider settings, the switches that turn one AI feature off, the failure line, the mapping of the libraries' replies onto the product's types and error table, the audit adapter (the parse of the audit detail and the product audit event), the gate client and reader, the tracing guard | `llm-runtime` and `llm-providers`: the model request, the provider clients, the audited call, recording and replay |
| `ask/` | `@neburyx/ee-ask`: the enterprise extension (`createEnterpriseExtension`) and its routes (Ask, the case summary, the assistant and its threads), the loader of the Ask folder, the classifier, the prompts, the evidence assembly, the tool catalogue and the checked `answer` tool, the product evaluation harness; loaded for the evidence settings alone it mounts no route and opens no store | `grounded-answers`: the answer check and its worker runner; `llm-runtime`: the model port; the loop is `agent-kit`, reached through `assistant-agent` |
| `assistant-agent/` | `@neburyx/ee-assistant-agent`: the thin port over the agent loop, the audited chat models, the tracing guard of the product | `agent-kit`: the loop, the tool set and its guard |
| `audit/` | `@neburyx/ee-audit`: a Postgres audit sink (`createAuditSink`) for `audit_events`, used by the test rigs; the application's own durable audit writer in `services/api` is what the audited calls write to | none |
| `auth/` | `@neburyx/ee-auth`: the sign-in extension (`createIdentityExtension`), which the entry scripts register apart from the others and the application loads only where `auth.mode` is set in the mapping file, whatever the AI and evidence settings; it keeps server-side sessions, names the person of a request from its session, checks the origin and proof of requests, serves sign-out, signs local accounts in with a password and an authenticator code, redeems invite and recovery links, changes a signed-in person's password (the pages for these are part of the web app) and has the host commands `admin invite`, `admin recovery-link`, `admin disable` and `admin enable`. With `sso` people sign in at an OpenID Connect provider and get a role from the provider's groups. `data/` holds the list of common passwords | none |
| `evidence/` | `@neburyx/ee-evidence`: the evidence pack format: the builder that turns captured lines into a signed zip (`manifest.json`, `SHA256SUMS` and its detached Ed25519 signature, with the pack hash kept outside the pack), a reader for the zip, the local Ed25519 signer and `verifyPackSignature`, and `loadSigningKey`, which reads the signing key from the owner-only file that `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` names; `verifyPack`, which checks a pack against a reviewer's public key, and the `verify-pack` command line command (`evidenceCommands`, which the evidence extension carries and `neburyx verify-pack <file> --public-key <file>` runs, offline); `loadEvidenceSettings`, which reads the signing key and the store folder (`NEBURYX_EVIDENCE_STORE_DIR`); the local store, which keeps each pack as a file in that folder and its record in the table `evidence_packs`; and `createEvidenceExtension`, which the image's entry script composes with the Ask extension. Packs are on where both settings are given, not behind the Enterprise switch; see [docs/evidence-packs.md](../docs/evidence-packs.md). The builder and the verifier open no source, database or socket | none |
| `migrations/` | SQL migrations of the `ee/` tables, applied by `neburyx migrate` where the extension is loaded (a provider key is set, the older preview switch is on, the agent switch is not `off`, or an evidence setting is given); see its [README](migrations/README.md) | none |

The libraries are the vendored `@neburyx-kit/*` tarballs, pinned and checked against `vendor/neburyx-kit/checksums.txt`; nothing is fetched from a registry (see [Kit artifacts](../docs/kit-artifacts.md)).

How an extension registers: Community code defines a registry and a contract (`ProfileExtension`, in `packages/contracts`) and never imports `ee/`. The image's entry script registers a loader for the extension; Community loads it only when the switch is on, mounts its route groups with the permission each route declares, and applies its migrations folder.

Rules:

- **Community code never imports from `ee/`.** `ee/` plugs in through the interfaces that Community code defines.
- **One image.** `ee/` is built into the same image as the rest. Its AI code path runs where an AI provider key is set and the feature is on (`NEBURYX_ASK_ENABLED`, `NEBURYX_SUMMARY_ENABLED` and `NEBURYX_ASSISTANT_ENABLED` turn a feature off); the older pair, the start-up variable `NEBURYX_PROFILE=enterprise` with `ai.preview: true` in `neburyx.yaml`, still decides the edition and the enterprise audit, and a start with only one of them is refused with a clear message.
- **The switch is a safety rail, not a lock.** The code is open, so whoever runs a deployment can set both parts. The switch keeps AI features from reaching a source by accident.
- No customer-specific code, no real data, no credentials.

## What the libraries took over

The model runtime (the request, the provider clients for Anthropic and for a local OpenAI-compatible server, the audited call, the label rule below, recording and replay), the answer check and its worker runner, the agent loop and its tool guard, and the scoring helpers are libraries, not code of `ee/`. A file that did this work is gone from `ee/`; each package keeps a thin module over the library and the product's own parts, listed in its README. The check worker runs in a worker thread once a check measures over a set time, with a cap on the threads and a refusal, never a hang, when a worker fails; `docs/benchmarks/ai-runtime.md` records the figures behind the offload.

## Audit

Neburyx keeps the audit. A model call is refused before it is made when its action, actor or trace ID does not fit the label rule of the audit event (ASCII letters, digits and `._:/-`, 1 to 200 characters), and an answer, a stream part or stored or source-derived data delivered through an `ee/` path is refused with `AUDIT_UNAVAILABLE` when its audit record was not durably written. The audit adapter (`ee/ai-runtime`) and the application's durable audit writer, which is attached to the extension and which the libraries' audited calls write to, are Neburyx's own. See [Audit events](../docs/audit-events.md).

## The assistant's agent loop

The loop itself (which tools the model is offered, the call limit, the last call that offers `answer` alone, the cut of a request that does not fit) is the vendored `@neburyx-kit/agent-kit` library; `ee/assistant-agent` hands it the tools and the operator's tracing opt-in and nothing else. What stays in `ee/ask` (`assistant/agent-turn.ts`): every read, which goes through the gate's step and so keeps its own step, row and input counters; the checks on an answer, which accept it only when all of it is kept; and the model call's audit. A tool is offered only if the application's registry offers it, and a call to any other name is refused before anything runs. The checks that hold this are listed in [`docs/architecture-checks.md`](../docs/architecture-checks.md#the-tools-the-assistant-offers-a-model). Neburyx adopts none of the libraries' starter tools and no lookup-provider implementation.

## Testing the AI features without a model

`ee/ai-runtime/src/testing/` holds what the tests of the AI features use so that no test calls a live model: a fixture provider that answers from scripted replies keyed by prompt id and version, a local stub server, and a gate reader stand-in. The libraries' own conformance cases are run through the fixture and through the real client against the stub server. It is not built into the package or the image, and the package's main entry exports none of it; tests of the AI packages import it by relative path.

How well Ask classifies a question is scored by the code in `ee/ask/src/eval`, reached through the entry script of [`tools/ask-eval`](../tools/ask-eval/README.md). It runs the product's own classifier over a replay of recorded replies of the model (`replayProvider`), so a scoring run makes no model call. A recording run wraps the real provider (`recordingProvider`) so that every question makes exactly one call, never more than the budget given, and keeps only the question, the model's reply and the name of the model, in the form a replay reads; it needs a key and is run by hand against the synthetic demo packs, never against a source with real data. See the README of `tools/ask-eval` for the commands, the targets and the baseline.
