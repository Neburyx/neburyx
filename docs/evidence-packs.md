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
