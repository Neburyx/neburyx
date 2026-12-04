# `@neburyx/ee-ai-runtime`

What the AI features share, as thin modules over the pinned libraries. The model runtime, the provider
clients, the audited call, recording and replay are not here: they are `@neburyx-kit/llm-runtime` and
`@neburyx-kit/llm-providers` (with `@neburyx-kit/contracts`), pinned as vendored tarballs in
`package.json` and checked against `vendor/neburyx-kit/checksums.txt`. Nothing comes from a registry.

## What stays here

| File | Duty |
|---|---|
| `key-file.ts`, `provider-key.ts` | read the provider key from its reference or key file; the reason a read fails is never kept |
| `provider-configuration.ts` | the provider settings of the environment, checked at start; a value that is not accepted names the variable, never the value |
| `feature-switches.ts` | the switches that turn one AI feature off, so an off feature opens no pool, starts no timer and spawns no thread |
| `failure-line.ts` | the one warning per failed model call, from fixed fields (`code`, `reason`, `status`, `errorType`), never text |
| `reply-contract.ts` | the product's request, answer and usage types, and the mapping to and from the libraries' types; the failure codes map onto the product's error table |
| `audit-adapter.ts`, `audited-contract.ts`, `audited-text-model.ts` | the parse of the audit detail and the product audit event written for each call; the audited model call |
| `text-model.ts`, `local-text-model.ts` | the text model of the configured provider; the one for a local loopback server (used by the evaluation tools, not selectable by an operator setting) |
| `recording-adapters.ts` | the recording and replay of the model over the product's provider type |
| `gate-client.ts`, `gate-reader.ts`, `gate-reader-codes.ts` | the one small interface through which AI code reaches the core; the read of a source goes through the gate and no other way |
| `tracing-guard.ts`, `tracing-guard-load.ts` | take the `LANGSMITH_*` and `LANGCHAIN_*` variables out of the environment before the agent framework loads; the operator's opt-in |

`src/testing/` (a fixture provider, a local stub server, a gate reader stand-in) is for tests; it is not
built into the package.

## Behaviour to know

- A model call whose action, actor or trace ID does not match `^[A-Za-z0-9._:/-]{1,200}$` is refused
  before the call is made, with `AUDIT_UNAVAILABLE`, no request and no model-call event.
- A model call, and an `ee/` data delivery, are refused when their audit record is not durably
  written. The audit adapter here and the application's durable audit writer (`services/api`), attached to the extension, are Neburyx's own.
- A redirect from the provider's address is refused, so the credential never leaves the configured
  origin; the failure line reads `unreachable` with the reason `redirect-refused`, never the target.
- A credential a provider echoes as an error type is recorded as `unrecognized`, and as the model of
  a reply it is never recorded: the event holds the configured model.
