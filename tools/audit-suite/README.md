# Audit suite

One command runs what proves the audit trail:

```bash
pnpm test:audit
```

It needs Docker (the tests start Postgres). CI runs the Postgres part, `pnpm test:audit:postgres`, in the `audit` job,
and those tests run in no other job. They are the tests of this package that need Postgres and, in `services/api/src`,
the tests under `audit/`, the `migrate/audit-*`, `patterns/pattern-events*` and `profile/ee-audit*` tests.

## Actions whose event is refused

An action must not take effect when its event cannot be stored. `src/privileged.ts` says which rows of the rule table
and which scheduled jobs that holds for, and what proves each: a case here, in which the database refuses the event and
the database and the files are compared before and after, or a test of its own that does the same. Some events are
written only for a person something is hidden from: the calls that expect them, and the cases of the rename of an
investigation and of the save of its draft, run in an installation whose mapping file hides a type that no call reads.
A test also fails when a marked row or job has neither, when a row with an event of its own, a `GET` aside, is classed neither as a change nor as
a read, and when the application registers a job that is not listed.

A call to the model service is not counted as a change. The event of a question or a summary says what came of the call,
so it is written after the call: refusing it holds the answer back and cannot undo the call.

## What each route and command records

`src/route-groups.ts` splits the routes of the rule table (`services/api/src/audit/route-rules.ts`) into groups. The
calls of a group are in the file it names: each runs on a new installation over Postgres and holds the events it adds
to exactly those it expects. An event the table says goes first is stored by the time of the answer, and a queued one
only once the writer is let go. A test of this package compares the expected events of a group with the table. The host
commands and the scheduled jobs have their calls in `src/command-runs.integration.test.ts`. The model service is a
stand-in on the loopback address, so no key and no network are needed.

## No stored event holds a value

The calls of the suite run over fixtures in which what a person, the source or the mapping gives holds a marker
(`src/marked-installations.ts` and the call files): the names of accounts, the address and login of the source, a property
of every node, titles, notes, names of views and patterns, case references, search text, questions and replies of the
model, parts of URLs, the text of a query of the operator's folder and a stable ID the mapping marks as personal data.
After each call of a route and each run of a command or job, every column of every row of `audit_events` and
`pattern_events`, and every line of the `stdout` sink, is searched for the marker, the secrets the fixtures sign in with and
the one address every client has (`src/marked-events.ts`). A plain stable ID, which a reference may hold, carries no
marker. The only marked value the trail may hold is the client address of a sign-in of the break-glass account, succeeded
or refused. `src/no-values.integration.test.ts` plants values and shows that they are reported.

The application's other logs are not searched here. The identity tests (`services/api/src/identity/`, run by
`pnpm test:identity`) search what the sign-in flows leave behind, those logs included, for passwords, codes, keys and tokens.

## No secret of the console

`src/console-secrets.integration.test.ts` sends every operation of the console (`services/api/src/testing/console-inventory.ts`) and the test of a source: answered, refused, and failing in the source, the model
service, the audit record and the application's database; and a migration and a start against a database that refuses the login, is not there or does not answer, and a migration that raises. Every answer and its headers, the audit CSV among them, the application's log
at every level, every line of standard output and every audit row are searched, plainly, percent-encoded and in base64, for the secrets of the installation: the source's host, database name, login and
password, the model key, the identity provider's secret, the authenticator keys, passwords, session cookies and proofs, issued links, and the application's database passwords and address. Two things are
allowed: the host in the connection field of the list of sources, which an Administrator is given for a source they hold a grant on, and a link in the one answer that issues it. `src/console-secrets.test.ts` puts a
secret in each place searched and shows that it is found. That a link is not in the page, the address or the browser's storage after its dialog is closed is a browser test, `tools/ux/tests/console-links.spec.ts`.

## The register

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
| A read whose event the database refuses releases nothing | `tools/audit-suite/src/refused-read.integration.test.ts` | lists and opens nothing of another person’s investigation for an Administrator |
| A read whose event the database refuses releases nothing | `services/api/src/audit/audit-store.integration.test.ts` | is answered once its event is stored, and refused with no data |
| A read whose event the database refuses releases nothing | `tools/audit-suite/src/privileged-routes.integration.test.ts` | releases nothing the model gave for %s, and answers once the event is stored |
| The application login cannot update, delete or truncate the trail | `services/api/src/migrate/audit-direct-insert.integration.test.ts` | refuses the application role every write on the table |
| The application login cannot update, delete or truncate the trail | `services/api/src/migrate/audit-partitions.integration.test.ts` | refuses the application role every statement that changes or removes an event |
| The application login cannot update, delete or truncate the trail | `services/api/src/audit/audit-append.integration.test.ts` | lets the application role read and add a seal and refuses it any change or removal |
| A month past its retention is removed only as recorded | `services/api/src/audit/retention-drop.integration.test.ts` | is dropped, and everything else is kept |
| A month past its retention is removed only as recorded | `services/api/src/audit/retention-drop.integration.test.ts` | holds an event that differs from what was sealed |
| A month past its retention is removed only as recorded | `services/api/src/audit/retention-drop.integration.test.ts` | when the event that records its drop cannot be written |
| Pattern history past its retention is removed only as recorded | `services/api/src/patterns/pattern-events-table.integration.test.ts` | removes the expired rows, leaves every other row as it was |
| Pattern history past its retention is removed only as recorded | `services/api/src/patterns/pattern-events-table.integration.test.ts` | removes nothing when its event cannot be written |
| A privileged action whose event is refused changes nothing | `tools/audit-suite/src/privileged-routes.integration.test.ts` | changes nothing for %s, and does it once the event is stored |
| A privileged action whose event is refused changes nothing | `tools/audit-suite/src/privileged-commands.integration.test.ts` | %s ends in failure and changes nothing, and does it once the event is stored |
| A privileged action whose event is refused changes nothing | `tools/audit-suite/src/privileged-commands.integration.test.ts` | %s removes nothing while its event is refused, and removes it once the event is stored |
| A view event that cannot be stored fails no action | `tools/audit-suite/src/privileged-routes.integration.test.ts` | fails no save, rename or delete of a named view, and is only missing from the trail |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/no-values.integration.test.ts` | is reported in a stored event, and in a column either table gets later |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/no-values.integration.test.ts` | is reported in a line of the log sink |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/no-values.integration.test.ts` | is held for a sign-in that succeeds and one that is refused, and reported in the event of any other action |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/account-routes.integration.test.ts` | $row adds the rows expected: $what |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/source-routes.integration.test.ts` | $row adds the rows expected: $what |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/source-routes.integration.test.ts` | send the source the text typed and a stable ID marked as personal data, and no stored event or log line holds either |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/saved-work-routes.integration.test.ts` | $row adds the rows expected: $what |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/evidence-routes.integration.test.ts` | $row adds the rows expected: $what |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/ai-routes.integration.test.ts` | $row adds the rows expected: $what |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/privileged-routes.integration.test.ts` | changes nothing for %s, and does it once the event is stored |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/privileged-commands.integration.test.ts` | %s ends in failure and changes nothing, and does it once the event is stored |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/privileged-commands.integration.test.ts` | %s removes nothing while its event is refused, and removes it once the event is stored |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/command-runs.integration.test.ts` | $row ($what) adds the rows expected and no other |
| No stored event holds a value, query text or an address | `tools/audit-suite/src/command-runs.integration.test.ts` | $name adds its rows with something to do, and none with nothing to do |
| Every route and command writes the events its rule says | `tools/audit-suite/src/account-routes.integration.test.ts` | $row adds the rows expected: $what |
| Every route and command writes the events its rule says | `tools/audit-suite/src/account-routes.integration.test.ts` | $row ($what) does not answer before $written is stored |
| Every route and command writes the events its rule says | `tools/audit-suite/src/source-routes.integration.test.ts` | $row adds the rows expected: $what |
| Every route and command writes the events its rule says | `tools/audit-suite/src/source-routes.integration.test.ts` | $row ($what) does not answer before $written is stored |
| Every route and command writes the events its rule says | `tools/audit-suite/src/saved-work-routes.integration.test.ts` | $row adds the rows expected: $what |
| Every route and command writes the events its rule says | `tools/audit-suite/src/saved-work-routes.integration.test.ts` | $row ($what) does not answer before $written is stored |
| Every route and command writes the events its rule says | `tools/audit-suite/src/evidence-routes.integration.test.ts` | $row adds the rows expected: $what |
| Every route and command writes the events its rule says | `tools/audit-suite/src/evidence-routes.integration.test.ts` | $row ($what) does not answer before $written is stored |
| Every route and command writes the events its rule says | `tools/audit-suite/src/ai-routes.integration.test.ts` | $row adds the rows expected: $what |
| Every route and command writes the events its rule says | `tools/audit-suite/src/ai-routes.integration.test.ts` | $row ($what) does not answer before $written is stored |
| Every route and command writes the events its rule says | `tools/audit-suite/src/command-runs.integration.test.ts` | $row ($what) adds the rows expected and no other |
| A request for values without the mask is recorded, shown or not | `tools/audit-suite/src/source-routes.integration.test.ts` | $row adds the rows expected: $what |
| The list of other people’s investigations and each open of one are recorded | `tools/audit-suite/src/saved-work-routes.integration.test.ts` | $row adds the rows expected: $what |
| The list of other people’s investigations and each open of one are recorded | `tools/audit-suite/src/refused-read.integration.test.ts` | lists and opens nothing of another person’s investigation for an Administrator |
| Events are stored by month, in partitions bounded in UTC | `services/api/src/migrate/audit-partitions.integration.test.ts` | bounds every partition at 00:00 UTC on the first of a month |
| Events are stored by month, in partitions bounded in UTC | `services/api/src/audit/audit-append.integration.test.ts` | stores the event with the database time, in the partition of the current UTC month, every other column as given |
| A sealed window is checked against its events | `services/api/src/audit/verify-months.integration.test.ts` | is checked against its events, also when the partition was replaced by an empty one made for the month |
| A sink that refuses a pattern event fails no change of the pattern | `tools/audit-suite/src/privileged-routes.integration.test.ts` | fails no save, share, change or delete of a saved pattern, and counts each event it loses |
| The write probe of a source test is recorded | `tools/audit-suite/src/command-runs.integration.test.ts` | $row ($what) adds the rows expected and no other |
| The trail of a person a type is hidden from is the same whether or not the source holds hidden records | `tools/audit-suite/src/hidden-trail.integration.test.ts` | is the same over a source that holds a hidden record as over one that does not |
| No operation of the console gives out, shows or writes down a secret | `tools/audit-suite/src/console-secrets.integration.test.ts` | when each operation succeeds, and when it is refused, in %s |
| No operation of the console gives out, shows or writes down a secret | `tools/audit-suite/src/console-secrets.integration.test.ts` | when the source and the model fail, in %s |
| No operation of the console gives out, shows or writes down a secret | `tools/audit-suite/src/console-secrets.integration.test.ts` | when the audit record cannot be written, in %s |
| No operation of the console gives out, shows or writes down a secret | `tools/audit-suite/src/console-secrets.integration.test.ts` | when the application’s database fails, in %s |
| No operation of the console gives out, shows or writes down a secret | `tools/audit-suite/src/console-secrets.integration.test.ts` | when the database refuses the login or the database, a migration fails and nothing answers at its address |

## Pending

| Claim | Missing |
|---|---|
