# Audit suite

One command runs what proves the audit trail:

```bash
pnpm test:audit
```

It needs Docker (the tests start Postgres). CI runs the Postgres part, `pnpm test:audit:postgres`, in the `audit` job,
and those tests run in no other job. They are the tests of this package that need Postgres and, in `services/api/src`,
the tests under `audit/`, the `migrate/audit-*`, `patterns/pattern-events*` and `profile/ee-audit*` tests.

The register below says what proves each claim. A test of this package fails when a named test is gone, renamed or
skipped, when its file holds a group that may not run or a test marked to run alone, when the command does not run its
file, when a test of the trail is run by no CI job or by two, or when a claim has no row.

## Proved

| Claim | File | Test |
|---|---|---|
| `verify-audit` reports an altered event | `tools/audit-suite/src/tampering.integration.test.ts` | reports a changed event and its seal |
| `verify-audit` reports an altered event | `services/api/src/audit/verify-command.integration.test.ts` | fails on an altered event, exits 1, names the seal and the window |
| `verify-audit` reports a deleted event | `tools/audit-suite/src/tampering.integration.test.ts` | reports a removed event and its seal |
| `verify-audit` reports a deleted event | `tools/audit-suite/src/tampering.integration.test.ts` | reports an event moved to another window |
| `verify-audit` reports a deleted event | `services/api/src/audit/verify-events.integration.test.ts` | is events-missing, with the stored and the found count |
| `verify-audit` reports an inserted event | `tools/audit-suite/src/tampering.integration.test.ts` | reports an event added into a sealed window |
| `verify-audit` reports an inserted event | `services/api/src/audit/verify-events.integration.test.ts` | is events-added, with the two counts |
| `verify-audit` reports a broken seal chain | `tools/audit-suite/src/tampering.integration.test.ts` | reports a changed seal |
| `verify-audit` reports a broken seal chain | `tools/audit-suite/src/tampering.integration.test.ts` | reports a seal removed from the middle of the chain |
| `verify-audit` reports a broken seal chain | `tools/audit-suite/src/tampering.integration.test.ts` | reports a seal removed from the start of the chain |
| `verify-audit` reports a broken seal chain | `tools/audit-suite/src/tampering.integration.test.ts` | reports a seal removed from the end of the chain when the seal log is given |
| `verify-audit` reports a broken seal chain | `services/api/src/audit/verify-chain.integration.test.ts` | reports a seal removed from the middle with the first seq that is gone |
| `verify-audit` says what it did not check | `tools/audit-suite/src/tampering.integration.test.ts` | says the anchors were not checked for a seal removed from the end with no seal log |
| A late insert into a sealed window fails closed | `services/api/src/audit/audit-append.integration.test.ts` | refuses a row when the latest seal ends after the database clock |
| A late insert into a sealed window fails closed | `services/api/src/audit/append-rejected.integration.test.ts` | refuses a single write and a whole group with no row stored |
| A late insert into a sealed window fails closed | `tools/audit-suite/src/refused-read.integration.test.ts` | releases nothing while a seal ends after the database clock |
| A read whose event the database refuses releases nothing | `tools/audit-suite/src/refused-read.integration.test.ts` | releases nothing while a seal ends after the database clock |
| A read whose event the database refuses releases nothing | `tools/audit-suite/src/refused-read.integration.test.ts` | releases nothing while the month has no partition |
| A read whose event the database refuses releases nothing | `services/api/src/audit/audit-store.integration.test.ts` | is answered once its event is stored, and refused with no data |
| The application login cannot update, delete or truncate the trail | `services/api/src/migrate/audit-direct-insert.integration.test.ts` | refuses the application role every write on the table |
| The application login cannot update, delete or truncate the trail | `services/api/src/migrate/audit-partitions.integration.test.ts` | refuses the application role every statement that changes or removes an event |
| The application login cannot update, delete or truncate the trail | `services/api/src/audit/audit-append.integration.test.ts` | lets the application role read and add a seal and refuses it any change or removal |
| A month past its retention is removed only as recorded | `services/api/src/audit/retention-drop.integration.test.ts` | is dropped, and everything else is kept |
| A month past its retention is removed only as recorded | `services/api/src/audit/retention-drop.integration.test.ts` | holds an event that differs from what was sealed |
| A month past its retention is removed only as recorded | `services/api/src/audit/retention-drop.integration.test.ts` | when the event that records its drop cannot be written |
| Pattern history past its retention is removed only as recorded | `services/api/src/patterns/pattern-events-table.integration.test.ts` | removes the expired rows, leaves every other row as it was |
| Pattern history past its retention is removed only as recorded | `services/api/src/patterns/pattern-events-table.integration.test.ts` | removes nothing when its event cannot be written |

## Pending

| Claim | Missing |
|---|---|
| A privileged action whose event is refused changes nothing | a refusal by the database for every such action, in one place |
| Every route and command writes the events its rule says | one call of each, with the events it has to leave |
| No stored event holds a value, query text or an address | a search of every stored event and log line for marked values |
