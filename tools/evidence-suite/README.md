# tools/evidence-suite

Tests that an evidence pack is what it says it is, end to end: a pack made by the real capture route (the real API, the real gate over a scripted source, a store behind the seam, the local-key signer) and checked by the offline `verify-pack` command, as a reviewer would check it with only the pack and the public key.

| Command | Runs |
|---|---|
| `pnpm test:evidence` (from the root, or `pnpm test` in this folder) | The cases that need no container. They run in CI with the other unit tests. |
| `pnpm test:integration` (from the root) | Also the `*.integration.test.ts` files of this folder, over a real Postgres in a container. Needs Docker. |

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
| Each finding code says its own thing | `src/tamper.test.ts` | says a different thing for each finding code |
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
