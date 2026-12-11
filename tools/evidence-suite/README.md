# tools/evidence-suite

Tests that an evidence pack is what it says it is, end to end: a pack made by the real capture route (the real API, the real gate over a scripted source, a store behind the seam, the local-key signer) and checked by the offline `verify-pack` command, as a reviewer would check it with only the pack and the public key.

| Command | Runs |
|---|---|
| `pnpm test:evidence` (from the root, or `pnpm test` in this folder) | The cases that need no container. They run in CI with the other unit tests. |
| `pnpm test:integration` (from the root) | Also `src/download.integration.test.ts`, over a real Postgres in a container. Needs Docker. |

## By hand against a real source

`pnpm measure` (in this folder) times a capture at the three limits over the scripted source; it is the figure of record. `pnpm measure:real` does the same against a source of your own, read-only, and is never run in CI. It takes two paths from the environment and no secret: `NEBURYX_MEASURE_MAPPING`, the mapping file of the source, and `NEBURYX_MEASURE_ENV_FILE`, the env file (mode 0600) that holds the logins the mapping names. `NEBURYX_MEASURE_SOURCE` picks a source of the mapping, and `NEBURYX_MEASURE_SEARCH` (2 or more characters) picks where the view starts when the mapping has no demo case. It opens one investigation, expands neighbors through the gate until the view holds 300 entities, takes the relationships and aggregates that the expansion returned (up to 300 and 100), captures it three times through the route and prints times, sizes and counts only. A source may not have enough relationships to reach every limit; the printed view says what was reached.

## How it runs

The suite imports the API's export rig (`services/api/src/testing/export-rig.ts`) the way the save suite does, adds the capture route of `ee/evidence` as the extension and reads the stored bytes back from the store. The verifier is run through `runVerifyPackCommand` with the pack and the key held in memory, so no file is read and no connection is opened. A defect the suite finds is reported to the code's owner; the suite does not repair what it checks.

Every check that can say "this is fine" has a canary: a stand-in that passes everything, which the check must catch.

## Named tests

`named-tests.test.ts` fails if a test named here is not found in its file, and if this page holds a private identifier.

| What it proves | File | Test |
|---|---|---|
| A pack made by the capture route passes `verify-pack` and carries the pack hash of the answer | `src/end-to-end.test.ts` | passes verify-pack with the public key and carries the pack hash of the answer |
| A pack holds the six files, lists them in `SHA256SUMS` and states that it is not a legal archive | `src/end-to-end.test.ts` | holds the six files of a pack |
| Two captures of one view differ only in the fields the format names | `src/end-to-end.test.ts` | differs between two captures of one view only in the fields the format names |
| The end-to-end check fails for a verifier that passes everything | `src/end-to-end.test.ts` | reports a problem for a verifier that passes every pack |
| The signing key is in no audit event, response body or log line | `src/key-leak.test.ts` | is in no audit event, response body or log line of a capture, a refusal and a failure |
| The key check finds a key in each of its forms | `src/key-leak.test.ts` | is found by the check in a text that holds it |
| Each way of changing, removing or adding a file, rewriting the sums, editing the manifest, using another key or damaging the zip fails `verify-pack` with its own finding | `src/tamper.test.ts` | fails verify-pack with its own finding when |
| Every finding the verifier can report is produced by at least one case | `src/tamper.test.ts` | is told by every finding code of the verifier at least once across the cases |
| Each finding code says its own thing, but the one pair that says a file is missing | `src/tamper.test.ts` | says a different thing for each finding code, but the one pair that says a file is missing |
| What a failed check says holds no content of the pack and no key | `src/tamper.test.ts` | holds no byte of the pack or of a key in what it says about a damage |
| A truncated zip and bytes that are not a zip exit 2 with one sentence and no path | `src/tamper.test.ts` | says of an unreadable pack that it is not a pack zip |
| The tamper check fails for every case when the verifier passes everything | `src/tamper.test.ts` | reports a problem for every case when the verifier passes every pack |
| Evidence that is not available is listed as absent with the state the evidence read reports, and the pack still verifies | `src/partial-and-absent.test.ts` | lists that relationship as absent with the state the evidence read reports |
| A capture cut at its limit says partial and names the query line, and `verify-pack` says so | `src/partial-and-absent.test.ts` | says partial and names the query line when the read of the supports of a derived relationship reaches its cap |
| A read that fits its cap leaves the capture complete | `src/partial-and-absent.test.ts` | says complete when the same read fits its cap |
| The counts equal the lines of the files, carry their quality, and an aggregate and a derived relationship are told apart from absent evidence | `src/partial-and-absent.test.ts` | equal the lines of the files and carry the quality and scope the reader gave |
| A view over a limit is refused with nothing read and nothing stored | `../../services/api/src/evidence/capture-route.test.ts` | refuses a view over a limit as pack-too-large with the limits and reads nothing |
| A view whose item no longer resolves is refused and nothing is stored | `../../services/api/src/evidence/capture-route.test.ts` | refuses a view whose item no longer resolves as export-view-changed, and stores nothing |
| A view with an item the person may not export is refused | `../../services/api/src/evidence/capture-route.test.ts` | refuses a view with an item the person may not export as export-view-changed |
| An audit write that fails refuses the capture and keeps no pack | `../../services/api/src/evidence/capture-route.test.ts` | answers AUDIT_UNAVAILABLE and keeps no pack when the audit event cannot be written |
| The store rules are written once and run on the stub and on a store written from the interface and a bucket, with no path | `../../ee/evidence/src/testing/conformance.ts` | appends a pack and reads it back byte for byte |
| Every unavailable reason is told, rejects every operation but the status and writes nothing | `src/store-conformance.test.ts` | says it is unavailable for |
| The member check and the duplicate check fail for a store that removes or overwrites | `src/store-conformance.test.ts` | fail for a store that has a member that removes a pack and for one whose second append of an id overwrites |
| The conformance suite is written against the interface alone | `src/store-conformance.test.ts` | is written against the interface alone |
| The local store reads back byte for byte and refuses a changed file, over a real Postgres | `../../services/api/src/migrate/evidence-local-store.integration.test.ts` | refuses a read with the integrity error and no byte when the file is gone or a byte changed |
| A stored row is refused every update and delete, by the application login and by the owner | `../../services/api/src/migrate/evidence-packs.integration.test.ts` | refuses every update and delete of a stored row, by the application login and by the owner, and leaves the row |
| Two appends of one id at once leave one file and one row | `../../services/api/src/migrate/evidence-local-store.integration.test.ts` | does not pick up a pack id twice at once |
| A view of exactly the three limits is accepted, ends before the capture's deadline and passes `verify-pack` | `src/at-the-limits.test.ts` | is accepted, ends before the deadline of its reads and passes verify-pack |
| A view over a limit is refused naming the limit, before any read | `../../services/api/src/evidence/capture-route.test.ts` | refuses a view over a limit as pack-too-large with the limits and reads nothing |
| A downloaded pack is the stored bytes, passes `verify-pack`, and its pack hash is the one in the answer, the record and the summary | `src/download.test.ts` | is the stored bytes, passes verify-pack, and its pack hash is the one in the answer, the record and the summary |
| A stored zip changed by a byte, or rebuilt so its own checks pass, is refused as damaged, no byte is served and the refusal is audited | `src/download.test.ts` | is refused as damaged, serves no byte and leaves an event of the refusal when it is changed by a byte |
| A person who lost the grant is refused, audited, and no source is read | `src/download.test.ts` | is refused, the refusal is audited, and no source is read |
| A stored zip rebuilt so that its own checks pass is refused the same way | `src/download.test.ts` | is refused as damaged, serves no byte and leaves an event of the refusal when it is rebuilt so its own checks pass |
| A build with no evidence code, or with the extension and no setting, no key or no store, says so on the status route and on every other route of the family, reads nothing and writes nothing | `src/editions.test.ts` | says so on the status route and on every other route of the family, reads nothing and writes nothing: %s |
| A configured build reaches the store behind the seam from every route of the family | `src/editions.test.ts` | reaches the store behind the seam from every route of the family, and the status route says available |
| A pack made with the picture holds `view.png`, lists it in the sums and passes saying the picture is present | `src/view-image.test.ts` | holds view.png as it was sent, lists it in the sums and passes verify-pack saying the picture is present |
| A picture changed by a byte and the zip rebuilt is named as changed | `src/view-image.test.ts` | fails verify-pack naming view.png as changed when one byte of it is changed and the zip rebuilt |
| A picture removed from the pack is named as missing | `src/view-image.test.ts` | fails verify-pack naming view.png as missing when it is removed |
| A pack made without the picture holds none, says it is absent and passes | `src/view-image.test.ts` | holds no view.png, its manifest says the picture is absent and verify-pack passes saying so |
| A picture the capture refuses (not canonical base64, not a PNG, a text chunk, too large) is refused with the reason of its own, and the largest one allowed is taken | `../../services/api/src/evidence/capture-route.test.ts` | takes the largest picture the limit allows through the route |
| The page lists the files of a pack, the manifest fields a reviewer reads, the command with its exit codes and what verification does not prove | `src/docs-check.test.ts` | lists the files of a pack, the fields of the manifest a reviewer reads, the command with its exit codes and what verification does not prove |
| Every finding code of the verifier has a line on the page | `src/docs-check.test.ts` | has a line for every finding the verifier can report, and finds a code that has none |
| The page, the README and the sources hold no private identifier | `src/docs-check.test.ts` | holds no private identifier, coverage tag or private repository in the page, the README or any source of the suite |
| Each mitigation of the tampering row of the threat table is mapped to named tests that exist | `src/docs-check.test.ts` | has three mitigations, and each is mapped to named tests of the suite that exist |
| Every promise of the evidence pack code has a row in this table | `src/docs-check.test.ts` | each has a row in the table of named tests |
| A stored zip of the local store changed on its disk by a byte is refused as damaged on read and download, serves no byte and leaves a refusal event | `src/download.integration.test.ts` | is refused as damaged on read and download, serves no byte and leaves a refusal event when a byte is changed |
| A stored zip of the local store rebuilt with the sums rewritten and the signature kept is refused the same way | `src/download.integration.test.ts` | is refused as damaged on read and download, serves no byte and leaves a refusal event when the sums are rewritten and the signature kept |
| A file of a stored row that is missing is refused as damaged | `../../services/api/src/evidence/pack-access.integration.test.ts` | answers EVIDENCE_PACK_DAMAGED when the file of a stored row is missing |
