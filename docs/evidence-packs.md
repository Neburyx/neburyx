# Evidence packs

An evidence pack is a signed zip of the evidence behind an investigation: a manifest, the elements, the evidence and the queries that read them, and a checksum list with its signature. This page covers what turns packs on, what the application does with one setting or none, where a stored pack lives and what a refused call answers. The pack format and the `neburyx verify-pack` command are in [Checking a pack offline](#checking-a-pack-offline), at the end of this page.

## What turns packs on

Packs are on when both settings are given and good. Neither is part of the mapping file, and neither depends on the `enterprise` profile.

| Variable | What it holds | When packs are on |
|---|---|---|
| `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` | The absolute path of a file that holds an Ed25519 private key in PKCS#8 PEM form. The file must be readable by its owner only: a file mounted as a secret needs mode 0400 or 0600. | Together with the store folder. The key is read when the application starts and its text is never written to a log, a message or a record. |
| `NEBURYX_EVIDENCE_STORE_DIR` | The absolute path of an existing folder that the application can write. Each pack is kept in it as one file named from the pack's id, written once, never replaced and set read-only for its owner. | Together with the signing key. The application creates no folder and writes nothing at start. |

### With Docker Compose

The shipped `deploy/compose/compose.yaml` does not pass either variable by name. The `api` and `migrate` services read the optional file `source.env` next to `compose.yaml` (mode 0600, never committed), so a line `NAME=value` there reaches both. The `api` container sees only two folders of the host: the mapping folder `config/` (or the folder `NEBURYX_CONFIG_DIR` names), read-only at `/etc/neburyx`, and the `neburyx-exports` volume at `/data/exports`, the folder of the export files.

- **The key** can sit under `config/`, for example as `config/evidence-signing.pem`, named by its path in the container: `NEBURYX_EVIDENCE_SIGNING_KEY_FILE=/etc/neburyx/evidence-signing.pem`. The API runs as the user `node` (uid 1000) in the container, and the key must be readable by that user and by nobody else: mode 0600 or 0400 (the owner is not checked, but the process must be able to read the file). On Linux, a file another user made with mode 0600 cannot be read by uid 1000: give it to that user with `sudo chown 1000 config/evidence-signing.pem`. The same holds for a key mounted as a secret.
- **The store folder** must exist and be writable by uid 1000. The shipped compose file mounts no writable folder for packs (its one writable mount is the export volume), and the application creates no folder, so **packs cannot be turned on with the shipped compose file alone**. You need a compose override file of your own that mounts a writable folder into the `api` service, with `NEBURYX_EVIDENCE_STORE_DIR` set to its path in the container. No such override ships with the repository.

Each pack's record (id, investigation, source, who made it and when, size, the hash of its checksum list) is kept in the database table `evidence_packs`, created by `neburyx migrate`. The table cannot be changed: a row is written once and no ordinary update, delete or truncate is allowed, for any role, the owner included. The one removal is the retention purge: when `retention.evidence_packs_days` is set (see [configuration](configuration.md#retention)), a daily task removes each pack created longer ago than that, and the database allows the removal only when an `evidence.pack.purge` audit event for the pack was written in the same transaction; the pack's file is removed after the commit. With the setting unset, nothing is ever removed. The purge needs an application database login that is neither the owner of the `evidence_packs` table (the login that ran `neburyx migrate`) nor a member of that owner role. When the period is set and the application login is the owner or a member of it, no pack is removed and, when the evidence feature is loaded, the start logs one warning. These protections cover ordinary statements: a login that owns the database can still drop the trigger or the table.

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

A pack read from the store is checked before any byte is returned: its file must be there, have the recorded size, hold a checksum list that hashes to the recorded value, and hold exactly the files that list names, each with its listed hash. The size is checked before the file is read (a file of another size is never read), the read stops one byte past the recorded size, and the whole file, signature and zip container included, must hash to the value kept with the record when the pack was stored, so a change to any byte of the stored file is found. A stored pack that fails the check is refused with an integrity error and returns nothing. When a pack is stored, the store refuses its record when the hash given is not the hash of the pack's checksum list or a field does not fit (the time is an ISO 8601 UTC time with milliseconds); the capture then keeps nothing.

## Capturing a pack

`POST /v1/investigations/{id}/evidence-packs` makes one pack of what the person is showing. It needs a signed-in Administrator or Investigator who owns the investigation, and an `Idempotency-Key` header (the same key and body again answers the first answer, with the replay header, and keeps one pack).

The body holds the references of the elements in view, never their content, and an optional `mask`:

```json
{ "mask": false, "entities": [], "edges": [], "aggregates": [], "derived": [] }
```

The server reads those elements again through the gate, for the caller, so what the person may not export is not in the pack. It answers `201` with `{ packId, sha256, sizeBytes, createdAtUtc }` and nothing else of the pack. `sha256` is the hash of the pack's checksum list; it is kept outside the pack.

**Limits.** A view is refused before anything is read when it holds more than 300 entities, 300 stored relationships or 100 aggregates (derived relationships count with the aggregates), the same three limits as an export. The answer is `INVALID_REQUEST` with `details.reason` `pack-too-large` and the limit that was exceeded. For a person a type is hidden from, a view that names more than one check of references reads is refused the same way, since their pack could never be opened again: the ends of relationships and the supports of derived ones count. A pack also keeps the history of every read that made it, up to 1,000 reads; a view that would need more is refused the same way.

**Refusals.**

| Answer | When |
|---|---|
| `400 INVALID_REQUEST` | The key is missing or malformed, the body is not valid, the view is over a limit (`pack-too-large`), or an item no longer resolves or may not be exported by the person (`export-view-changed`). Nothing is stored. |
| `403 ACCESS_DENIED` | The person is a Viewer. |
| `404 NOT_FOUND`, `409 CONFLICT` with `source-changed` | The investigation is not the person's, or its source was re-pointed or removed since the investigation was saved. Nothing is read. |
| `409 CONFLICT` with `pack-binding-changed` | The source, its policy version or what the person may see on it changed while the pack was being read, even if it changed back; or the person's role or grants changed before the pack was stored (a person disabled or signed out answers `401 UNAUTHENTICATED`, and a source taken from them `404 NOT_FOUND`). The reads were made, but no pack, file or capture event is kept. Make the pack again with a new `Idempotency-Key`. A refusal for a changed role or grants, or for a disabled person, that stored no pack is not kept: the same key starts a new capture. One found after the pack was stored is kept, and the same key answers `read-access-changed`. For any other cause the same key replays this answer while the policy version is the one stored with the key and the person can still read the source: once the source is lost the answer is `NOT_FOUND`, and after a change of the policy a failed access check gets `ACCESS_DENIED` and a passed one the general `CONFLICT`. A new key starts a new capture. |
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

### What a pack says it holds and what it lacks

`evidence.jsonl` has one line for each relationship in `elements.jsonl`, in the same order: `{ edgeRef, evidenceRefs, ... }`. The references are the ones the read returned for the relationship, in the order of the mapping's evidence properties, a repeated text kept; the pack does not make any. What a line says depends on the kind of relationship:

- **A stored relationship** lists its references. If the source returned no evidence record for it, the line has `evidenceRefs: []` and `"unavailable": { "code": "EVIDENCE_NOT_AVAILABLE" }`: the evidence that should exist could not be had. If some of its evidence values could not be shown (a value with no text to show, such as a list, a boolean or a point, or one whose text is longer than the identifier limit; text, numbers and temporal values are shown as their text), the line also has `unreadableProperties`, the names of the mapping's properties that hold them. A relationship whose only evidence values are unreadable is not called absent: it has records, which the pack cannot show, and the line says which properties hold them.
- **An aggregate relationship** (many relationships of one type between two entities) lists no evidence by its nature. Its line has `evidenceRefs: []` and `"unavailable": { "code": "no-stable-id" }`.
- **A derived relationship** has `evidenceRefs: []` and its `derivation`: the rule, its version, and the references of the relationships that support it. A supporting relationship that is not itself in the pack has its reference recorded and no evidence line; the pack does not say whether its evidence exists.

**Finding what is absent.** The manifest's `completeness.unavailableEvidenceRefs` lists the relationships whose evidence should exist and could not be had (the `EVIDENCE_NOT_AVAILABLE` lines). Each entry is the unpadded base64url text of the JSON of the relationship's reference, the same text `GET /v1/edges/{ref}` takes for a short reference; decoding it gives the `edgeRef` of exactly one line of `evidence.jsonl`. A reference longer than the endpoint's limit of 2,048 characters is still listed and still decodes offline; it cannot be used as a path segment. Aggregate relationships are not in this list, so a pack with only aggregates looks complete; find them by the code of their line, and by `counts.edges` against the lines of `evidence.jsonl`.

**What partial means.** `completeness.partial` is `true` when any read of the capture was cut short at its limit and the cut means there may be more than was returned (for example the read of the relationships that support a derived relationship). `completeness.partialQueryLines` lists the lines of `queries.jsonl`, counted from 1, whose read was cut short; the field is absent when none was. A capture in which an element vanished or the person may not export it is not partial: it is refused and no pack is kept.

**The not-retrieved count.** `completeness.notRetrieved` is the count of what the capture could not retrieve around the elements it holds, taken from previews the application already had, with its `quality` (`exact`, `estimated`, `lowerBound` or `unknown`) and `scope`; an `unknown` count has no value. It is the same for a whole and for a partial capture. It is not a count of the pack's lines.

**What the counts measure.** `counts.nodes` and `counts.edges` are the lines of each kind in `elements.jsonl`. `counts.evidenceRefs` is the number of references in the `evidenceRefs` lists of `evidence.jsonl`: one line can add none, one or several, and a repeated text counts each time.

A pack made before these fields existed has none of them and still verifies; a verifier built before them does not read a pack that has them.

## Listing packs

Two routes list the packs a person made, newest first:

- `GET /v1/evidence-packs`: the caller's own packs.
- `GET /v1/investigations/{id}/evidence-packs`: the caller's own packs of one investigation. An investigation that is not the caller's, is deleted or whose source changed is `404 NOT_FOUND`.

Only an Administrator or an Investigator sees packs; for a Viewer the list is empty. A pack is listed only while its investigation is the caller's, not deleted, on a source the caller may read and as the investigation left it. Neither route reads a source or a pack file. With packs off the answer is `503 EVIDENCE_UNAVAILABLE` with the reason of the status route.

Paging is as for every list ([API conventions](api-conventions.md)): `limit` is 25 by default and at most 100 (above 100 is `QUERY_BUDGET_EXCEEDED`, a value that is not a whole number of at least 1 is `INVALID_REQUEST`), and `cursor` is the `nextCursor` of the page before. A page may hold fewer items than asked for, even none, while `nextCursor` is not `null`. The first page has a `count` of the packs it holds, `exact` when it reached the end of the person's packs and `lowerBound` otherwise.

Each item has `packId`, `investigationId`, the investigation's `title` and `ref`, `sourceId`, `createdAtUtc`, `createdBy` (the caller's own name), `sizeBytes`, `retentionUntilUtc` (the creation time plus `retention.evidence_packs_days`; absent when that is unset) and `signature`: `signed`, or `stored-copy-changed` once a read or a download found that the stored file no longer matches what was stored. The list never holds anything from inside a pack.

## Reading and downloading a stored pack

Two routes serve a stored pack to a signed-in Administrator or Investigator. Neither reads a source or runs a query. The one query of both is `mask`: under a policy that masks the `pii` properties, a pack captured with values is served only to `mask=false` from a person who may turn masking off, and each time it is put on record.

- `GET /v1/evidence-packs/{id}` answers what the pack is: `status` (always `stored`), the pack, investigation and source ids, when it was made, its size and its hash, and part of its verified manifest (the format version, the id of the signing key, when the capture ran and its window, the counts, whether the capture is partial and which evidence references were unavailable, the redaction profile and the retention class and legal-hold flag). It also has `detail`: the source's server version, the counts of what was captured, the names of evidence properties whose values are not shown, and what the pack does not hold. It never says who made the pack, the policy version, the name of the database, the bookmarks or the list of files.
- `GET /v1/evidence-packs/{id}/download` answers the stored zip, exactly as it was stored, as an attachment named `evidence-pack-{id}.zip` with the media type `application/zip`.

Both answers carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. `status` is not a pack id: `/v1/evidence-packs/status` is the availability route above, and `/v1/evidence-packs/status/download` is `400 INVALID_REQUEST`.

**A saved link grants no access.** The address of a pack carries nothing that proves anything, and every call is checked again, whatever happened before. The same address that worked yesterday is refused today if the person may no longer read the source, is now a Viewer, no longer owns the investigation, or the source or the policy version is no longer what it was when the pack was captured. A pack does not expire on its own; retention is separate.

**What a pack is served against.** A pack records, when it is captured, a hash of the identity of the source it was read from (the address and database of the source, the same value an export records; the record keeps the hash, never the address) and the policy version text exactly as the application gave it. A pack is served only while the source still has that identity and the policy version is still that text, so a source that was pointed at another database since is no longer the source the pack describes, even though its name is the same. A pack made before these values were kept is not served.

**The checks, in order.** Packs are on; the application can check access at all; the pack exists; the investigation is the person's and belongs to the pack's source; the person may still read the source and may still read packs; the source and the policy version are those the pack was captured under; then the stored file is read once and checked as described above, together with its signature (when the pack was signed by the key the application holds now), its checksum list, its manifest, and that the manifest names the same pack, investigation and source as the record. For a person a type is hidden from, everything the proved file names in `elements.jsonl` and `evidence.jsonl`, the supports of a derived relationship included, is then read again through the gate (one request against the rate, within 300 entities, 300 stored relationships and 100 aggregated or derived ones): the pack is served only while all of it comes back to them and it states no count of what it does not list as a number. A refused pack is kept and never altered. Only then is the event of the read or the download stored, and only then is anything sent. A pack signed by a key the application no longer holds is still served when it is otherwise untouched; the offline check below with the old public key is what proves its signature.

**Answers.**

| Answer | When |
|---|---|
| `200` | The pack is whole and the person's access holds. The event is stored first. |
| `400 INVALID_REQUEST` | The id is not a pack id, or a query other than `mask=true` or `mask=false` was sent. |
| `403 ACCESS_DENIED`, reason `pack-access-changed` | The person's access changed: access to the source, the role or the policy version, or the application cannot tell; or, for a person a type is hidden from, the pack names something they no longer see, names more than one check reads, states a count of what it does not list (any picture counts as one) or holds a line this release cannot read. It is also the answer for a pack captured with values when the person's reads are masked and showing values was not asked for or is not allowed, and for a pack stored before the hash of the whole file was kept. The answer never says which. |
| `403 ACCESS_DENIED`, reason `pack-source-changed` | The source is no longer the one the pack was captured from, was removed, or the pack was made before its source identity was kept. |
| `404 NOT_FOUND` | No such pack of this person: an unknown id, a pack of another person's investigation and a pack of a deleted investigation are one answer. |
| `500 EVIDENCE_PACK_DAMAGED` | The stored file no longer matches what was stored. It has no details, is not retryable, and nothing of the file is sent. The stored file is left as it is. |
| `503 EVIDENCE_UNAVAILABLE` | Packs are not on; `details.reason` is the reason of the status route. |
| `503 AUDIT_UNAVAILABLE` | The event of the read or the download, or of the check's read by references, could not be stored, so nothing was returned. |
| `503 SOURCE_UNAVAILABLE` or `SOURCE_BUSY`, `504 QUERY_TIMEOUT` | The check of a person a type is hidden from got no answer from the source in time. Try again; the pack is kept. |

**Audit.** A read is recorded as `evidence.pack.read` and a download as `evidence.pack.download`, each with the pack id, its hash and its size, and each stored before the answer is given (see [audit-events.md](audit-events.md)). A refusal is recorded with its cause only, queued, and never in the answer; the event of an unknown pack names no pack.

**Checking a downloaded pack.** A downloaded pack is a signed record of what was captured and is not a legal archive: it proves the files are as the application signed them, not that anything in them is legal evidence. Anyone with the public key can check it with no access to the application: `neburyx verify-pack <pack-file> --public-key <key-file>` checks the signature, every checksum and the manifest, and exits `0` for a pack that passes, `1` with the findings for a pack that is damaged, and `2` for a file that cannot be read, a key that is not an Ed25519 public key or a wrong command line.

### The picture of the view

A capture may carry the picture of the view as the browser drew it. The request's optional `viewImage` is the base64 text of a PNG: the standard alphabet, `=` padding, no line breaks and no `data:` prefix, at most 11,184,812 characters. The capture route takes a body of up to 12 MiB (`12582912` bytes). Other routes keep their own limits: 1 MiB by default, with a few routes that set another (the draft of an investigation, for one; see [API conventions](api-conventions.md)).

The server checks the PNG's structure and bounds, never its content, and never decodes or inflates the image data:

- At most 8 MiB (8,388,608 bytes) of PNG, a width and height of at most 8,192 pixels each and at most 16,777,216 pixels in all, read from the header.
- 8-bit RGB or RGBA, not interlaced, with the chunks `IHDR`, `PLTE`, `IDAT` and `IEND` and the colour and size notes `sRGB`, `gAMA`, `cHRM` and `pHYs` before the image data, each of the right length and in the right order, every CRC right, nothing after `IEND`. Any other chunk is refused, among them every chunk that can carry text or other data (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `iCCP`, `tIME`).
- A picture that fails any check refuses the whole capture with `INVALID_REQUEST` (reason `view-image-refused`). The check runs before the first read of the source; nothing is stored or audited. The browser leaves out any chunk its encoder added that the server does not accept before it sends, and sends no picture when the result still would not pass.

The check does not look at what the picture shows. The picture is the browser's own drawing, signed as it was sent: the server cannot tell from the pixels that it matches the elements of the pack. A masked capture's picture is drawn from the masked read of the same items, or from a canvas that already shows masked values. When a capture is read masked and its request did not send `mask: true`, the picture was drawn without the mask: the server drops it, unchecked, and the pack has no picture. That is so for a person a policy masks, one whose reveal stops holding before the capture reads included. The manifest's `redactionProfile` says how the elements were read, which is not always what the request sent. A pack for a person a type is hidden from never has a picture: the drawing shows counts of what a view does not list, on an aggregated relationship and beside an expanded entity, which their pack states nowhere. That is intended, not damage: the manifest lists `view.png` as absent, as for any picture that was not drawn, and `neburyx verify-pack` passes the pack and reports the image as absent. A PNG export is different. It is a one-time copy of what the person sees on their own screen at that moment, checked at the export like any other, and the server neither keeps nor repeats it, so it is drawn as the screen shows it, those counts included.

When a capture has no picture, the pack has no `view.png`, `objects` does not list it, and the manifest says so: `"absent": [{ "path": "view.png", "reason": "not-drawn" }]`. A pack with the picture has `view.png` in `SHA256SUMS` and in `objects` and no `absent` key. `neburyx verify-pack` passes a pack of either kind and reports whether the image is present; it refuses a pack whose manifest says the picture is absent while the pack holds it (`manifest-absent-but-present`). A verifier built before the `absent` key refuses a manifest that has it, as it does for every key added to the manifest; the format version stays 1.


## Checking a pack offline

A pack can be checked by anyone who has the pack file and the public key of the signer, with no access to the application, its database or its source.

### The files of a pack

| File | What it holds |
|---|---|
| `manifest.json` | What the pack is: the format version, the id of the signing key, the pack, investigation and source ids, when the capture ran, the fields below, and the statement that a pack is not a legal archive. |
| `elements.jsonl` | The nodes and relationships of the view as captured, after redaction. |
| `evidence.jsonl` | One line for each relationship: its evidence references, why evidence is missing when it is, and the derivation of a derived relationship. |
| `queries.jsonl` | One line for each read that made the pack: the template and its version, the hash of its text, the parameters the read took, when it completed and whether it was cut short. |
| `view.png` | Optional. The picture of the view as the browser drew it. |
| `SHA256SUMS` | The SHA-256 of every file above, `manifest.json` included. |
| `SHA256SUMS.sig` | A detached Ed25519 signature over `SHA256SUMS`. |

The pack hash is the SHA-256 of `SHA256SUMS`. The application keeps it outside the pack (in the record of the pack and in the answer to a capture), so a pack that is rebuilt with consistent checksums does not have the stored hash.

The manifest fields a reviewer reads:

- `capturedAtUtc` and `captureWindow`: when the capture began and ended. A pack is a re-runnable capture and not a snapshot: the reads ran one after another, and their results can differ from a later run.
- `sourceReadContext`: the database name, the server's version text and the bookmarks the reads returned.
- `policy`: the policy version, a keyed reference to the person and the redaction profile. A pack captured with no sign-in has `formatVersion` `1` and the version `0`. A pack captured by a signed-in person has `formatVersion` `2` and states the version of that person's access to the source as text, such as `investigator.g2.s0.m1`: the role, the counter of the person's grants, and whether the sensitive-properties grant and masking applied. Where types of the source were hidden from the person, the text goes on with `.r` and 16 hex digits that stand for what was hidden, and list no name. Where the source's mapping marked any property `pii`, it ends with `.p` and 16 hex digits that stand for those marks, and list no name either; once the marks change, the pack is no longer read or downloaded. `verify-pack` reads both; a release that knows only `1` reports a pack of `2` as a format it does not know.
- `counts`: the lines of `elements.jsonl` by kind and the number of evidence references.
- `completeness`: whether the capture is partial, which lines of `queries.jsonl` were cut short and which evidence references were unavailable.
- `objects`: the files the pack holds besides the manifest, with their media types; `absent` says when the picture was not drawn.
- `retention`: the retention class and the legal-hold flag.
- `signingKeyId`: the SHA-256 of the DER form of the public key that signed the pack.
- `generator`: what made the pack, as `neburyxVersion`. The application writes `unversioned` there; a pack does not record the product version that made it.
- `notice`: the statement that a pack is not a legal archive.

### The command

```text
neburyx verify-pack <pack-file> --public-key <key-file>
```

The flag may come before or after the file. The key file holds an Ed25519 public key in PEM form. The command reads two files and writes nothing; it needs no configuration and no database.

| Exit | Meaning |
|---|---|
| `0` | The pack passes. The output starts with `PASS` and gives the pack hash, the pack id, when it was captured, the id of the signing key, whether the capture is complete or partial with the number of unavailable evidence references, whether the picture is present, and the not-a-legal-archive statement. |
| `1` | The pack is damaged. The output starts with `FAIL` and has one line of the form `  <code>: <sentence>` for each finding. |
| `2` | The file cannot be read as a pack zip, the key is not an Ed25519 public key, or the command line is wrong. One sentence goes to standard error and it holds no path. |

### What each finding means

| Code | What it says |
|---|---|
| `entry-damaged` | An entry of the zip does not match its own header. |
| `file-duplicate` | A name appears more than once in the zip. |
| `file-extra` | The zip holds a file that is not a file of a pack. |
| `file-missing` | A file of a pack is not in the zip. |
| `file-unlisted` | A file is not listed in `SHA256SUMS`. |
| `file-changed` | A file does not match its checksum in `SHA256SUMS`. |
| `checksums-invalid` | `SHA256SUMS` is not a list of checksums of the pack files. |
| `format-version-unsupported` | The manifest states a format version this command does not know. |
| `manifest-invalid` | The manifest does not fit the manifest of a pack. |
| `manifest-objects-mismatch` | The manifest lists objects that differ from the files of the pack. |
| `manifest-absent-but-present` | The manifest says the picture is absent and the pack holds it. |
| `signature-missing` | `SHA256SUMS.sig` is not in the zip. |
| `signature-invalid` | The signature is not a signature of `SHA256SUMS` by the given key. |
| `wrong-key` | The pack was signed by another key than the one given. |

### What verification proves and what it does not

A pack that passes was signed by the holder of the key given, and no file has changed since: every file is the one that was signed. It does not prove that the data in the pack is true, that the source was unchanged when the pack was made or is unchanged now, or who held the key: the command checks the signature against the key it is given and cannot say who that key belongs to. The signature does not show when the pack was made beyond what the manifest says, and a pack is not a legal archive.

The application adds two protections of its own. The table of stored packs is append-only: a row is never updated or deleted by an ordinary statement, and the one removal is the retention purge. The stored hash of each pack's checksum list, and the hash of the whole stored file, are checked on every read and every download, so a stored file that was changed after the fact is refused and never served.
