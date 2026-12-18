# `@neburyx/ee-ask`

The enterprise extension: the AI route group (Ask, the case summary, the assistant and its threads,
and the agent run),
registered through the interfaces that Community code defines. It builds on `@neburyx/ee-ai-runtime`,
and `@neburyx/ee-assistant-agent` (which brings the loop), and on the vendored
`@neburyx-kit/grounded-answers` and `@neburyx-kit/llm-runtime`, pinned as
tarballs in `package.json` and checked against `vendor/neburyx-kit/checksums.txt`.

## What stays here

| Folder or file | Duty |
|---|---|
| `src/index.ts`, `configure.ts`, `route-guard.ts` | the extension, its start-up checks and the refusal of an AI route that is off |
| `src/folder/`, `src/classify/` | the loader of the Ask folder (`classification.md`, `intents.json`) and the classifier, which reads the model's reply strictly |
| `prompts/` | the fixed instructions sent to the model |
| `src/questions/`, `src/summary/`, `src/case-summary/` | the routes of Ask and the case summary, and the evidence assembly the answers are built from |
| `src/assistant/` | the Assistant: its routes, threads, the tool catalogue and registry, the checked `answer` tool and the turn's audit; every read goes through the gate's step |
| `src/audit-refusal.ts`, `audit-unavailable.ts` | the refusal of an answer whose audit record could not be stored |
| `src/eval/` | the product evaluation harness (see `tools/ask-eval`) |
| `src/compose-agent.ts`, `src/agent/` | the agent: its settings and whether it can run, its plan (the analysis steps in order, each under its own step key, and the plan's version) and the ranking of its leads |
| `src/agent-run/` | the agent run: its lifecycle and limits, the routes under `/v1/agent` (the plan, start, status, the wait for a heavy step and its decision, cancel, the result), the run store in Postgres and the run's record |
| `src/agent-run/checked-list.ts`, `saved-list.ts`, `saved-list-store.ts` | the checked list of a run, and the saved checked lists: one list for each person and investigation, holding identifiers, states and labelled figures, never a value |
| `src/patterns/` | the catalogue of the saved patterns offered for one question: each gets a key from the order of its description, so the model sees descriptions and keys only |

The answer check and its worker runner (`createCheckRunner`) are the `grounded-answers` library; the
loop is `agent-kit` (through `ee/assistant-agent`); the model port is `llm-runtime`. A file that did that work is gone from `ee/`.

## Behaviour to know

- An answer is accepted only when all of it is kept by the check. A check that cannot run (its worker
  failed, it timed out or the request was cancelled) refuses the answer; it never passes it unchecked.
- A model call, and a delivery of stored or source-derived data (a thread, a note, an answer, a stream
  part), is refused with `AUDIT_UNAVAILABLE` when its audit record was not durably written. No setting
  turns this off.
- Two log lines carry no text: `audit.write_refused` (the audit writer refused a write, with the
  event's ids and a fixed code) and `ai.audit_refused` (a refused answer whose refusal row could not
  be stored either, once for each turn or request, with ids and token counts).
- Every source read is a registered template or a parameterised read-only query of the operator's
  folder, run through the gate. The model never writes query text.
