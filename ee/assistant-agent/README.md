# `@neburyx/ee-assistant-agent`

What the Assistant's agent turn runs on, as a thin port. The loop, the tool set and its guard are the
vendored `@neburyx-kit/agent-kit` library (with `@neburyx-kit/llm-providers` and
`@neburyx-kit/llm-runtime`), pinned as tarballs in `package.json` and checked against
`vendor/neburyx-kit/checksums.txt`. Nothing comes from a registry.

## What stays here

| File | Duty |
|---|---|
| `agent-port.ts` | hands the library's loop the tools and the operator's tracing opt-in, and nothing else |
| `chat-port.ts` | the audited chat models: the audit of every model call, in the product's event shape |
| `tracing-guard.ts`, `tracing-guard-load.ts` | the product's own tracing guard (re-exported from `ee/ai-runtime`), loaded before the framework |
| `tool-guard-versions.json` | the record of the framework versions the tool guard covers; written only by the guard's update mode, never by hand |

The tools themselves (the tool catalogue and the checked `answer` tool) and every read stay in `ee/ask`,
where each read goes through the gate. Neburyx adopts none of the library's starter tools.

## Behaviour to know

- A model call is refused when its audit record is not durably written: the answer is withheld and
  the call answers `AUDIT_UNAVAILABLE`. The audit adapter (`ee/ai-runtime`) and the application's
  durable audit writer (`services/api`) that the audited chat model writes to are Neburyx's own.
- The action, actor and trace ID of a model call must match `^[A-Za-z0-9._:/-]{1,200}$`; a call that
  does not is refused before any request is sent, and no model-call event is stored.
- The tracing variables (`LANGSMITH_*`, `LANGCHAIN_*`) are removed before the framework loads and
  again at the start of each turn. With `NEBURYX_ASSISTANT_TRACING=on` only four are passed on; the
  switch never turns on verbose output.
- The chat model for an OpenAI-compatible endpoint (`createAuditedOpenAiChatModel`) is not selectable
  by an operator setting: nothing outside this package's tests calls it. A blank key counts as no key:
  the placeholder is sent and a blank bearer value never is.
- A redirect is refused, so the credential never leaves the configured origin; the stored failure
  holds the code `redirect-refused` and never the target. A credential a server echoes as an error
  type is recorded as `unrecognized`, and as the model of a reply it is never recorded.
