# Evidence packs

An evidence pack is a signed zip of the evidence behind an investigation: a manifest, the elements, the evidence and the queries that read them, and a checksum list with its signature. This page covers what turns packs on, what the application does with one setting or none, where a stored pack lives and what a refused call answers. The pack format and the `neburyx verify-pack` command are in [technical-architecture.md](technical-architecture.md).

## What turns packs on

Packs are on when both settings are given and good. Neither is part of the mapping file, and neither depends on the Enterprise switch.

| Variable | What it holds | When packs are on |
|---|---|---|
| `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` | The absolute path of a file that holds an Ed25519 private key in PKCS#8 PEM form. The file must be readable by its owner only: a file mounted as a secret needs mode 0400 or 0600. | Together with the store folder. The key is read when the application starts and its text is never written to a log, a message or a record. |
| `NEBURYX_EVIDENCE_STORE_DIR` | The absolute path of an existing folder that the application can write. Each pack is kept in it as one file named from the pack's id, written once, never replaced and set read-only for its owner. | Together with the signing key. The application creates no folder and writes nothing at start. |

Each pack's record (id, investigation, source, who made it and when, size, the hash of its checksum list) is kept in the database table `evidence_packs`, created by `neburyx migrate`. The table cannot be changed: a row is written once and no update or delete is allowed, for any role.

## One setting or none

- **Neither setting:** the application starts and packs are unavailable. `GET /v1/evidence-packs/status` answers `{ "available": false, "reason": "not-configured" }` in a build that has the evidence code, and `not-in-this-edition` in a build that has none.
- **Only one setting, and it is good:** the application starts and packs are unavailable, with the reason `key-not-configured` (only the store folder) or `store-not-configured` (only the key).
- **A setting that is refused** (a relative path, a missing file or folder, a file that is not a key, a key readable by group or others, a folder the application cannot write): the application does not start. It exits with status `1` and writes one `invalid configuration: …` sentence for each problem to standard error. A sentence names the variable and never holds any text of the key or the path. A key that is refused stops the start whatever the other setting says.
- **A setting given in a build with no evidence code:** the start refuses with `invalid configuration: evidence packs are configured but this build has no evidence code`.

Giving either setting also makes `neburyx migrate` apply the migrations of the extension folder, including the table of packs.

## The status route

`GET /v1/evidence-packs/status` is always there and needs no permission beyond a signed-in person. It answers `{ "available": true }` or `{ "available": false, "reason": … }` with one of `not-in-this-edition`, `not-configured`, `key-not-configured` or `store-not-configured`.

A call that needs the store and cannot have it answers the error `EVIDENCE_UNAVAILABLE` (503, not retryable) with the same four reasons in `details.reason`.

## Where a pack is read back

A pack read from the store is checked before any byte is returned: its file must be there, have the recorded size, hold a checksum list that hashes to the recorded value, and hold exactly the files that list names, each with its listed hash. A stored pack that fails the check is refused with an integrity error and returns nothing. An append is refused as invalid when the hash given is not the hash of the pack's checksum list, or the fields do not fit (the time is an ISO 8601 UTC time with milliseconds).

## Capturing a pack

`POST /v1/investigations/{id}/evidence-packs` makes one pack of what the person is showing. It needs a signed-in Administrator or Investigator who owns the investigation, and an `Idempotency-Key` header (the same key and body again answers the first answer, with the replay header, and keeps one pack).

The body holds the references of the elements in view, never their content, and an optional `mask`:

```json
{ "mask": false, "entities": [], "edges": [], "aggregates": [], "derived": [] }
```

The server reads those elements again through the gate, for the caller, so what the person may not export is not in the pack. It answers `201` with `{ packId, sha256, sizeBytes, createdAtUtc }` and nothing else of the pack. `sha256` is the hash of the pack's checksum list; it is kept outside the pack.

**Limits.** A view is refused before anything is read when it holds more than 300 entities, 300 stored relationships or 100 aggregates (derived relationships count with the aggregates), the same three limits as an export. The answer is `INVALID_REQUEST` with `details.reason` `pack-too-large` and the limit that was exceeded. A pack also keeps the history of every read that made it, up to 1,000 reads; a view that would need more is refused the same way.

**Refusals.**

| Answer | When |
|---|---|
| `400 INVALID_REQUEST` | The key is missing or malformed, the body is not valid, the view is over a limit (`pack-too-large`), or an item no longer resolves or may not be exported by the person (`export-view-changed`). Nothing is stored. |
| `403 ACCESS_DENIED` | The person is a Viewer. |
| `404 NOT_FOUND`, `409 CONFLICT` | The investigation is not the person's, or its source changed since the investigation was saved. Nothing is read. |
| `503 EVIDENCE_UNAVAILABLE` | Packs are not on; `details.reason` is the reason of the status route. Nothing is read. |
| `503 AUDIT_UNAVAILABLE` | The audit event of the capture could not be written. The pack is rolled back and no file remains. |
| `409 CONFLICT` with `pack-id-taken` | The id made for the pack was already taken: try again. |
| `429 RATE_LIMITED` | The person is over their request rate on the source. |
| `500 INTERNAL_ERROR` | The pack could not be built or stored. Nothing is kept and the answer says nothing of why. |
| `504 QUERY_TIMEOUT`, `503 SOURCE_UNAVAILABLE` | The source did not answer in time or is down; nothing is stored. |

A pack and its audit event are stored in one database transaction: the record and the event commit together or not at all, and the file is removed when they do not. If the connection is lost while the commit is in flight, the outcome is not known: the file is left in place (a record with no file would be worse than a file no record names), and the answer is `INTERNAL_ERROR`. When standard output is chosen as an audit target, the one line its writer may already have queued before the failure is not taken back.

**What a pack holds.** The manifest says when the capture began and ended, where the reads ran (the database name, the server's version text, and the bookmarks the driver returned), the policy version, a reference to the person, whether the data was masked, and that retention is the customer's own. The `elements.jsonl` file holds the nodes and relationships after redaction; `queries.jsonl` holds one line for each read: the template and its version, the SHA-256 of its text, the parameters as the read took them (an element's stable ID, or the token the server made for an element of a keyed type, never the value), when it completed and whether it was partial. A string over the source's value limit, and every value a read filtered by, is written as `[redacted]`; the names of sources, types and rules stay.

- A capture is not a snapshot. A pack holds several reads taken one after another; its bookmarks are causal lower bounds of those reads, so a later read of the same source with any of them sees at least what the capture saw. They do not freeze the graph.
- The reference to the person is a keyed hash of the person's id. It is the same for the same person only while the application's cursor key stays the same.
- The evidence behind each relationship is not in a pack yet: `evidence.jsonl` is empty and the manifest lists no unavailable evidence.

