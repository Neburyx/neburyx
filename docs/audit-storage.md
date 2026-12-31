# How the audit table is stored

The audit table `audit_events` is a table partitioned by month. This page says how it is laid out, who can write to it, what the upgrade costs, and how to go back to the layout of version 0.2.2 and earlier. The events themselves and who writes each are in [audit-events.md](audit-events.md).

## Layout

- One partition for each calendar month in UTC, named `audit_events_yYYYYmMM` (December 2026 is `audit_events_y2026m12`), holding the events whose time falls from 00:00 UTC on the first of that month up to 00:00 UTC on the first of the next. The time of an event is the database's own clock, and the month is the UTC month whatever the time zone of the session or of the server.
- The primary key is `(at, id)`, as before. The indexes of the table are made on the parent and so exist on every partition.
- There is no default partition. An event whose month has no partition is refused by the database, and the action that raised it is refused or counted as failed as for any other audit write that fails.
- The table `audit_seals` holds the seals of the trail (see [Seals](#seals)). A row in it that is ahead of the database clock makes every append fail, which is how a seal closes its window.

## Who can write

- Every event is added by the function `audit_append`, which the migration role owns and the application role can run. It takes the time from the database clock, so the application cannot choose it, and it refuses an event that is not after the end of the latest seal. A refusal is the SQLSTATE `AU001`; a lock that is not free within 200 ms is `55P03`; a month without a partition is `23514`. The function runs with a fixed search path and writes nothing else.
- The application role can read the table and every partition. It has no right to insert into, update, delete from or truncate the parent or any partition, and a partition made later has none either.
- The function `audit_create_partition(month)` makes the partition of a month for the application role: it refuses a date that is not the first of a month, and a month more than six months after the current UTC month.
- A job that starts with the API and runs every day makes the partitions of the current month and the two after it. A partition that cannot be made is logged as `audit.partition_failed` with the month and a fixed code, the other months are still tried, and the job runs again. These three months are a working figure, kept as a constant of the job.

`GET /readyz` reports both: `checks.auditAppend` is `rejecting` (and the probe answers 503) when the clock is not after the latest seal or the current month has no partition, and `auditPartitions` counts the partitions from the current month on and says `low` when fewer than two are left. See [audit-events.md](audit-events.md#what-get-readyz-shows).

## Seals

A seal fixes the events of one window of time so that an event cannot be changed, removed or added there without the chain of seals no longer matching. Seals are written only when a sign-in mode is set (`auth.mode` in the mapping file): the job that writes them is loaded with the sign-in code, and with no mode there is no seal and nothing here applies. The command `neburyx verify-audit` checks a chain; see [Checking the trail](#checking-the-trail).

**Windows.** A window is five minutes of UTC time aligned to the epoch (00:00 to 00:05, 00:05 to 00:10, and so on), from its start up to but not including its end. The first seal is the window that holds the earliest event. After it, every window that has ended on the database's clock is sealed in order, with no gap, and a window with no event is sealed too. A job runs when the API starts and every minute, so a window is sealed within about a minute of its end; it seals at most 288 windows (one day) in a run, in writes of 12, and a start over a long history takes several runs.

**What a seal holds.** `seq` (1 for the first seal, then the previous plus 1), `window_start` and `window_end`, `event_count`, `events_hash`, `prev_seal_hash`, `seal_hash`, `signature` (null when no key is configured) and `sealed_at`.

**The events hash.** Each event of the window, in the order of `(at, id)`, is written as one line: the JSON text of an array of twelve values, in the order `id`, `at`, `actor_id`, `actor_role`, `action`, `result`, `source_id`, `investigation_id`, `resource_type`, `resource_ref`, `trace_id`, `detail`. Every value is a string or `null`. The ids are the lower-case text of the uuid. `at` is UTC with six fraction digits (`2026-12-15T10:00:00.123456Z`), whatever the time zone of the session. `detail` is the text the database gives for `detail::text` (a jsonb prints its keys in its own order, with a space after each colon and each comma), `null` when the column is empty and the string `"null"` when it holds a JSON null. The text is the one `JSON.stringify` of ECMAScript makes: no spaces between values; a quotation mark and a backslash are written `\"` and `\\`; the control characters below U+0020 are written `\b`, `\f`, `\n`, `\r` and `\t` for those five and as `\u00` and two lower-case hex digits for the rest; every other character, non-ASCII ones included, is written as it is. `events_hash` is the SHA-256 of the lines, each followed by one line feed, one after the other; a window with no event has the SHA-256 of nothing, `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

**The seal hash.** `seal_hash` is the SHA-256 of these bytes joined in this order: `prev_seal_hash` (32 bytes), `seq` (8 bytes, big endian), `window_start` and `window_end` (each 8 bytes, big endian, microseconds since the epoch), `event_count` (4 bytes, big endian) and `events_hash` (32 bytes). The `prev_seal_hash` of the first seal is 32 zero bytes; that of every other seal is the `seal_hash` of the one before it.

A worked example, with two events of one window starting at 2026-12-15 10:00:00 UTC. The two lines are:

```text
["0192f000-0000-7000-8000-000000000001","2026-12-15T10:00:00.123456Z","0192f000-0000-7000-8000-00000000ffff","investigator","graph.expand","success","alpha","0192f000-0000-7000-8000-0000000000a1","entity","ref-1","trace-1","{\"count\": 1}"]
["0192f000-0000-7000-8000-000000000002","2026-12-15T10:00:00.123457Z","0192f000-0000-7000-8000-00000000ffff","system","audit.read","denied",null,null,null,null,"trace-2",null]
```

Their `events_hash` is `3279e6b7d7a4e06d2402f4130b39592ca2a4512d2ccdbf515e9e8df49188986f`. As seal number 1 (the window 10:00:00 to 10:05:00, `event_count` 2, 1797328800000000 and 1797329100000000 microseconds since the epoch), its `seal_hash` is `2e1d6d5565343fa7bec2bac75b1fcbf319afc53c0e8857dae760cc3275559106`.

**The signature.** When a signing key is configured, every seal carries the Ed25519 signature of the 32 bytes of its `seal_hash`, 64 bytes, made with the key that signs evidence packs: the file named by `NEBURYX_EVIDENCE_SIGNING_KEY_FILE` (see [evidence-packs.md](evidence-packs.md)). A key file that is refused stops the start, whether or not evidence packs are used. With no key the signature is null, and a seal is never written unsigned while a key is configured: if the signing fails, the run writes nothing and the next run tries again. A seal holds no key id, so a checker has to try the keys it is given after a key has been replaced.

**The log line.** Each seal is also written to the application log, as one line at level `info`: `event` `audit.seal`, `seq`, `sealHash` in hex and `windowEnd`, and nothing of any event. The line is an anchor outside the database: seals that are rewritten in the table no longer match the lines. An operator who sets the log level above `info` does not get these lines, so keep the log at `info` or below and keep it where the database's administrators cannot change it. A failed run is one line at level `error`, `event` `audit.seal_failed` with a fixed `code`, and the next run tries again; events are still written while the sealer fails, and the seals catch up when it runs again.

**How the sealer and the writers share the table.** An append takes a shared advisory lock, reads the database clock and then inserts. The sealer takes the same lock exclusively for a few statements twice in a run: first to read the clock (every event stamped before that moment has been committed or rolled back, and every later one is stamped after it), and again to check that no window changed since it was read and to write the seals. Reading, hashing and signing the events happen with no lock held. An append holds its lock until its transaction ends. So that an abandoned transaction cannot keep it, every connection on which the API or one of its commands opens a transaction sets `idle_in_transaction_session_timeout` to 60 seconds, and the database ends a session that sits idle inside a transaction for longer. `neburyx migrate` does not set it. The 60 seconds are a working figure, not a measured one. The sealer asks for the lock with a limit of 50 ms and asks again up to 5 times, so a writer that holds the lock for longer is never made to wait for it; a run that cannot get the lock fails and the next one tries again. Once a seal is written, an event that would fall in a sealed window is refused (`AU001`). An append whose clock reads exactly the end of the window that was just sealed is refused too, a case of about one in 300 million. A window that changed after it was read (a clock that stepped back) is not sealed; the run fails and a later run, once the clock has passed the end of the window, seals it with the new event.

**What the check makes.** That `seq` runs from 1 without a gap and each `window_start` is the `window_end` before it; that each `prev_seal_hash` is the `seal_hash` of the seal before it; that each `event_count` and `events_hash` are those of the events now in its window; and that the `sealHash` of each log line equals the `seal_hash` of the seal with that `seq`. `neburyx verify-audit` makes all of them; a person can make them by hand with the format above.

## Checking the trail

```text
neburyx verify-audit [--from <time>] [--to <time>] [--public-key <key-file>]... [--log <log-file>]...
```

The command recomputes the seals and reports the first seal that does not match. It works on the database named by `DATABASE_URL`, the connection string of the application login, which needs no more than it has; the configuration file is not read and the API need not be running. It opens one connection, reads in one read-only snapshot, writes nothing (no row, not even an audit event) and closes the connection when it ends. The snapshot starts with a share lock on `audit_events`, so a partition cannot be dropped under a run; a drop of a partition therefore waits for the check, and while it waits it holds back the writes of events. Drop a partition with a `lock_timeout` below 200 ms (the limit `audit_append` has itself), so that a drop that has to wait gives up and is tried again after the check: a drop that waits longer than that makes the writes of events fail closed.

| Flag | Meaning |
|---|---|
| `--from <time>` | Check the seals whose window ends after this time. Without it, or with a time at or before 1970, from the first seal, which must then be seal 1. |
| `--to <time>` | Check the seals whose window ends at or before this time. Without it, to the last seal. |
| `--public-key <key-file>` | An Ed25519 public key in PEM form (`BEGIN PUBLIC KEY`; a private key or a certificate is refused) that made the signatures; up to 16, repeated, and a signature is valid when any of them made it. Give every key that has been in use. The file must be a regular file of up to 64 KiB. |
| `--log <log-file>` | A regular file of the application log, read for the `audit.seal` lines; up to 16, repeated. A line may have text before its first `{`, as a compose log has, and a line over 64 KiB is not read. A compressed file is not decoded, so it holds no line. |

The seals are signed with the evidence-pack signing key (see [Evidence packs](evidence-packs.md)). Its public key comes from the private key file: `openssl pkey -in <private-key-file> -pubout -out <public-key-file>`.

With `--public-key`, every seal in the range must carry a signature that one of the keys made, and with `--log`, every seal in the range must have been logged: a seal from before the key was configured, or from a log that was rotated away, reads as `signature-missing` or `anchor-missing`. Choose `--from` after them, or leave the option out for that check.

A time is `YYYY-MM-DD` (midnight UTC) or `YYYY-MM-DDTHH:MM:SS[.ffffff]Z`, always UTC. A time is in the years 0001 to 9999; one outside them is refused. `--from` must be before `--to`. (A library caller that gives a range whose start is not before its end gets no seal in it.)

| Exit | Meaning |
|---|---|
| `0` | Verified. The report says what was and was not checked. |
| `1` | A mismatch. The output names the seal and what is wrong. |
| `2` | Not checked: a wrong argument, a file that cannot be read, a key that is not an Ed25519 public key, a database that cannot be reached or read, or no seal in the range. The message is on the error stream and holds no address, login, value or text of the database. |

A run that passes:

```text
PASS
range: seal 1 to seal 288 (288 seals)
chain: ok
events: checked against 288 seals
months not kept: none
signatures: checked on 288 seals
anchors: matched 288 seals
```

In a run that passes, `months not kept` names the months whose events could not be read because their partition was dropped, and a line says when the range starts after seal 1. A run that finds an altered event:

```text
FAIL
  seal 12 (window 2026-12-15T10:00:00.000000Z to 2026-12-15T10:05:00.000000Z): events-changed: the events of the window were changed after they were sealed (sealed 4, found 4)
seals checked before the first finding: 11
```

Seals are read in the order of `seq`, 500 at a time, and the events of a window 2,000 at a time. The run stops at the first seal with a finding and reports every finding of that seal (chain, events, signature and log). Seals are read in one snapshot; the logs are read before it, so a seal written after the logs were copied and before the snapshot is in the range and has no line in them: it is reported as `anchor-missing`. Neither stream holds an event value, a hash, a signature, a line of a log or a key; the counts are numbers only. A statement that takes longer than 60 s, or a connection that is not made in 10 s, ends the run with exit `2`.

| Finding | What it means |
|---|---|
| `seal-malformed` | A field of the seal is missing or cannot be right: a hash that is not 32 bytes, a signature that is not 64, a window that is empty, before 1970, after the year 9999 or not a time, a `seq` below 1, a count below 0. A seal whose window end is not a time is selected by every range (except a range whose start is not before its end), so that a bounded range cannot hide it. |
| `seal-premature` | The window ends after the time of the database, or the seal says it was written before its window ended. The application login can insert a seal, so a forged one is possible; this is one of the ways it shows. A clock that was stepped back shows it too, and a clock stepped back makes `audit_append` refuse writes as well: run the check again once the clock has passed the window. |
| `seal-missing` | A seal with the expected `seq` is not in the table: it was removed, or the table ends before the logs say it does. The output holds no window for it, as it is not known. The same finding is made when the range holds no seal, or holds seals that leave out a seq below or above them, and the logs name that seq with a window that ends in the range and the table has no such row; if the table has a row for it with other bounds, the finding is `anchor-mismatch` of that seal. |
| `window-gap` | The window does not begin where the one before it ended. |
| `chain-broken` | `prev_seal_hash` is not the `seal_hash` of the seal before. |
| `seal-changed` | The seal's own hash is not the hash of its fields. |
| `events-changed` | The window holds as many events as were sealed, and they are not the same. |
| `events-missing` | The window holds fewer events than were sealed. |
| `events-added` | The window holds more events than were sealed. |
| `events-before-chain` | The range starts at seal 1 and the table holds events before its window. |
| `signature-missing` | Keys were given and the seal has no signature. |
| `signature-invalid` | No given key made the signature of the seal. |
| `anchor-missing` | Logs were given and none holds a line for the seal. |
| `anchor-mismatch` | The logs hold another hash or another window end for the seal, or more than one different line for it (a chain that was written again), or the table holds a seal that the logs name in the range with bounds that are outside it (a trail removed and sealed again from an earlier start shows this for the seals the logs name). |

**What a pass does not prove.** The report says what was not checked, and these hold even when it passes:

- A range that starts after seal 1 is chained to the seal before it as that seal is stored. The seals before the range are not checked, and neither are the events of their windows. Check from the start for a full check.
- The events after the last seal are not sealed yet and are not checked; how many there are depends on how recently the sealer ran.
- The logs are captured on their own, not in the snapshot of the database. On a live installation, end the range (`--to`) at the end of the window of the last seal that the supplied logs hold: the sealer may be catching up on windows, and a seal written since the logs were copied is otherwise reported as `anchor-missing`.
- A month whose partition was dropped is checked from its seals alone: the chain, the signatures and the logs, not the events, which are gone. The report names the months. That the drop was allowed is not checked.
- Without keys, the application login, which can insert seals, can add a seal that links correctly. A table that is rewritten from some point on with a new, consistent chain passes a check that has no independent source: the signatures are what a rewrite cannot make without the key, and the logs are what it cannot rewrite without access to them. A table whose last seals were removed also passes without logs. Keep the keys and the logs, and give both.
- A log that holds more than 2,000,000 different seals, or more than 8 different lines for one seal, is refused with exit `2` (the logs hold more seals, or more different lines for one seal, than a check takes): give the logs of the range, and look at the file that holds the extra lines.
- Someone who controls the signing key, the database and the logs can rewrite all three; nothing here protects against that.
- A table emptied of its seals gives exit `2` (nothing to check), unless the logs name a seal in the range, which is a mismatch.
- A log that was changed together with the table gives no protection. A backup restored over the table reads as a mismatch against the logs, which is right: the table no longer holds what was sealed.
- The length and the alignment of a window are not checked: the hash binds them, and a window of another length is a seal that cannot be told from a genuine one by its fields.

## Retention

A month of the trail is removed once the retention, in days of 24 hours, has passed since it ended (365 by default, never fewer than 90), by the database's clock. The retention is `NEBURYX_AUDIT_RETENTION_DAYS` when that is set and not empty; otherwise the newest value saved in the settings (`retention.audit_days`), otherwise 365. A daily task does it, at 02:47 UTC, where a sign-in mode is set; without one, no month is removed. The task does not run at start, so a retention set too short can be corrected before anything goes.

The task first checks the month as `verify-audit` does, and removes it only when the check passes and the seals cover the whole month: every 5-minute window from its start, or from the first seal, to its end. A month that fails the check, or that is not fully sealed, is kept, logged as `audit.partition_kept` with the month and a reason, and looked at again the next day; the other months go on.

**A saved value.** An Administrator changes it on the page **AI and privacy**, which asks first before a shorter value; each change is recorded as `admin.settings.update`. It is read at each run of either task, and again before each attempt to remove a month, so a longer value saved while a month is being checked keeps that month; `audit.partition_left` says so when its removal had already been announced. A value saved after the database has started the removal does not stop it. A saved value that cannot be read, or is not a whole number of days from 90 up, removes nothing: the log says `settings.retention_unreadable` and `/readyz` answers `unknown`. Setting `NEBURYX_AUDIT_RETENTION_DAYS` is the way out, since the saved value is then not read. A value saved while a sign-in mode was set still applies when it is turned off, and the variable is then the way to change it.

**Signatures.** Where a signing key is configured, every seal of a month must also carry a signature that the configured key, or an earlier key you name, made. Where none is configured, signatures are not checked.

- After the signing key is replaced, name the public keys that signed before in `NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES`: absolute paths of PEM files (`BEGIN PUBLIC KEY`), separated by commas, at most 15. A file that cannot be read or holds no Ed25519 public key stops the start.
- Seals written before a signing key was configured carry no signature, and their months would be kept for good. Name the first day, in UTC, on which every seal was signed in `NEBURYX_AUDIT_SIGNED_FROM` (`YYYY-MM-DD`, no default; a value that is not a date, or is after today, stops the start). A seal whose window starts before that day needs no signature; every later one still does. A month with such a seal is removed only when the seals chain unbroken from it to a later seal whose signature verifies, so there must be a signed seal already.

What the date gives up: for the seals it lets off, the check rests on the events, on the hash chain and on the later signature, not on a signature of their own. Someone who rewrites those seals must still rewrite every seal up to the signed one, which needs the key; keep the date as early as it can be.

The log line and the `audit.partition.drop` event say which of the three it was in `signatures`: `checked`, `not-checked-signing-date` or `not-checked-no-key`.

**Pattern history.** The history of saved patterns (who saved, changed, shared, copied or deleted one, and when) is kept for the same number of days. A daily task removes older rows at 03:53 UTC in every install, with or without a sign-in mode, through one database function; the database refuses every other way of removing a row. A run that removes rows writes `audit.pattern_events.purge` with their number in the same transaction, and when that event cannot be written nothing is removed. The function refuses a login that owns the table or belongs to its owner role, so the application needs a database role of its own.

What goes is the events of the month. The seals stay, and `verify-audit` afterwards checks their chain and reports the month's windows as not checked against events. The removal is recorded in the trail as `audit.partition.drop`, in the transaction that removes the month, and the month's last seal number and hash are written to the log (`audit.partition_removing`, with the days it was asked with and where they came from) before it. A removed month cannot be brought back, so take what has to be kept longer out of the database first, or raise the setting.

The removal gives way to the running product: it never waits for a lock that would hold an audit write back. When the trail is busy it leaves the month for the next day.

One limit remains. For its last step, one audit insert and the removal of the month's partition, it holds the lock on the trail. An event written in that moment waits for it and succeeds, unless the database needs longer than the writer's 200 ms limit for the step. Such a write fails, the read it would have recorded is refused (nothing is served without a record), and the month is still removed whole or not at all. A sealing run that meets the step asks for the lock five times, waiting up to 50 ms each time with 50 ms between; if all five are used up it gives up and tries again at its next run. The events of the month are not read during the step.

`GET /readyz` says what the last run did in `auditRetention`, which never changes the status:

| `status` | `blockedMonths` | Means | What to do |
|---|---|---|---|
| `ok` | 0 | The last run removed every month past the retention, or there was none. | Nothing. |
| `blocked` | a number | That many months past the retention are still there: a month failed its check, is not sealed to its end, or could not be removed. | Find `audit.partition_kept` in the log for the month and the reason. `busy` clears by itself. For any other reason run `neburyx verify-audit` over the month before changing anything. |
| `unknown` | `null` | No run has finished in the last 48 hours: none yet, one is going, one could not list the months, or the state cannot be read. | If it lasts beyond a day, find `audit.retention_failed` in the log and check that the job runner is running. |
| `off` | `null` | No sign-in mode is set, so no month is removed. | Nothing. |

## What the upgrade costs

`neburyx migrate` converts the existing table inside its one transaction: it makes the partitions, copies every event into the partition of its month with every column unchanged, checks that the counts are equal, and drops the old table. Events are kept, and a failure at any point leaves the old table as it was.

- The table is locked while it runs: reads of sources wait for their audit write, so plan the upgrade as a short stop of the API, as for any migration.
- The time is about 3 seconds for each million events (measured on one laptop with one Postgres container, 1,000,000 synthetic events: 2.9 s). It grows with the size of the table and with the number of its indexes, so measure it on a copy for a table of tens of millions of events.
- The disk holds the old table and the new one together until the end: allow about twice the current size of `audit_events` and its indexes (450 MB for the 1,000,000 events measured).

## Going back

A build that already writes into the partitioned table through `audit_append` runs on a newer schema as it is: going back to one is the image tag alone, and nothing below is run.

Version 0.2.2 and earlier cannot write events once the application role has lost its right to insert, and do not know the partitioned table. They also fail on a run of the AI extension that ended because the access check could not be made. The migration is forward-only, so going back to one of them is done with the script below, run with the migration role on the stopped API, before the previous image starts. It is the one exception to the rule that a migration is only added to ([migrations README](../services/api/migrations/README.md)).

**Read this before you go back: an earlier release lets people see and do more.** Going back removes rules, not only features. Where people sign in (`auth.mode` is set), release 0.2.2 and the other 0.2 releases do not enforce these, and release 0.1 has no sign-in at all: whoever reaches it reads everything.

- **Grants.** Every signed-in person with a role reads every source in the mapping file. [Grants](grants.md) are ignored, so a person you took a grant back from reads that source again.
- **Hidden types.** `hidden_types` does not exist there: everyone who reads a source sees all of its types.
- **Masking.** Properties marked `pii` are shown to signed-in people. They are masked only where a person turns masking on, and that holds for what the AI features send to the model provider and for what an [external lookup](external-lookup.md) sends to an outside destination.
- **Viewers.** A Viewer is refused only a table export, evidence packs, a case summary and the assistant's answers about what is on the screen, and their message to the assistant has by then gone to the model provider. They can save, change and delete investigations and patterns, save views and export a view as a file, send an external lookup, ask the source questions with Ask and start an agent run.
- **Saved work and files.** Investigations, saved views and notes go to their owner whatever the owner may see now, including what was saved while a grant they have since lost, or a type since hidden, still let them see it. So do the export files and evidence packs made while 0.2.2 or an earlier release ran. Those a signed-in person made under a later release are refused there, and trying to download such an export deletes its file.
- **Saved source limits.** The earlier release does not show them. They are kept, and shown again once this release runs.
- **AI switches.** An AI feature that an administrator turned off in the console is on again there unless the environment turns it off. Set its variable off before you start the earlier release. What was saved is kept, and applies again once this release runs.
- **The audit trail.** While an earlier release runs, events are not sealed and none is removed when its retention ends: 0.2.2 removes nothing by age. A retention saved in the console is kept, and applies again once this release runs.

An earlier release also refuses to start on a mapping file that holds a key it does not know, `hidden_types` and `links` among them. Taking `hidden_types` out so that it starts shows those types to everyone who signs in. Without `links`, a [deep link](signed-links.md) with no signature opens, and a signed link is refused there, so the links that your other systems make stop working.

Do these first, before you run the script: `admin disable` of this release cannot write its audit event once the script has run.

1. Download the exports you still need. An earlier release refuses them and deletes their files.
2. Keep out everyone who may not see all of every source in the mapping file, with every type and every `pii` value, and everyone whose saved work or files hold something they may no longer see. Stop them reaching the application at your proxy or network, or [disable their accounts](identity.md#disable-or-let-a-person-back-in); `disable` also takes back an open invite. Some people cannot be disabled, so keep them out at the proxy or network: the last active Administrator, a [break-glass account](identity.md#break-glass-account), and with single sign-on a person who has never signed in, who has no account yet (the provider can keep that person out too).
3. Where `pii` values must not reach the model provider or an outside destination, take the AI provider key out of `source.env` and leave `NEBURYX_LOOKUP_CONFIG` unset.
4. Do not count on taking a source out of the mapping file: that stops new reads of it, but what people saved from it stays theirs to open. A download of an export of it is refused and deletes the file.

A build made between 0.2.2 and this one has some of these rules and not others: check which before you go back to it.

The script, in one transaction:

- refuses to run when the table is not partitioned;
- copies every event into a plain table, checks that the counts are equal, drops the partitioned table, and gives the plain table the name, the primary key, the indexes and the rights of the old layout (read for the roles that could read, and insert for the application role recorded at the first migration);
- drops `audit_append`, `audit_create_partition`, `audit_partition_ensure`, `audit_drop_partition`, `audit_purge_pattern_events`, `audit_lock_key`, `audit_seals`, `audit_retention_state` and `pattern_history_purges`, and puts back the trigger function that refuses every removal of pattern history;
- removes from the history the five migrations of the audit trail and the seven added after them, so that running `neburyx migrate` again applies them again and keeps the events (what those later seven added stays, with what it holds: the columns, the table of recorded type rules and the table of console settings; each adds only what is missing);
- gives each run of the AI extension whose cause or closing cause is `access-unchecked` the cause `store`, which the earlier release reads, puts both cause checks of `agent_runs` back as they were, and takes their migration out of the history of the extension, so the next `migrate` applies it again. The extension's later migration that added `hidden_types` to `agent_runs` comes out with it, as `migrate` refuses to apply a migration behind a later one; its column stays, with what it holds, and it adds only a missing one. The migrations of the saved source limits and of the team names come out of that history too, and the table of limits and the two columns of `teams` stay;
- removes the jobs of the partitions, of the seals, of the retention and of the pattern history from the queue. It drops `audit_seals`, so the seals written so far are lost with it.

```sql
BEGIN;
SET LOCAL lock_timeout = '30s';
DO $rollback$
DECLARE
  definitions text[];
  holders name[];
  holder name;
  item text;
BEGIN
  IF (SELECT relkind FROM pg_catalog.pg_class WHERE oid = to_regclass('public.audit_events')) IS DISTINCT FROM 'p' THEN
    RAISE EXCEPTION 'the audit table is not partitioned, so there is nothing to roll back';
  END IF;
  LOCK TABLE public.audit_events IN ACCESS EXCLUSIVE MODE;

  SELECT coalesce(array_agg(indexdef), '{}') INTO definitions
  FROM pg_catalog.pg_indexes
  WHERE schemaname = 'public' AND tablename = 'audit_events' AND indexname <> 'audit_events_pkey';

  SELECT coalesce(array_agg(DISTINCT roles.rolname), '{}') INTO holders
  FROM pg_catalog.pg_class AS tables
  CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
  JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
  WHERE tables.oid = 'public.audit_events'::regclass AND granted.grantee <> tables.relowner AND granted.privilege_type = 'SELECT';

  CREATE TABLE public.audit_events_plain (LIKE public.audit_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
  INSERT INTO public.audit_events_plain (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  SELECT id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail
  FROM public.audit_events;
  IF (SELECT count(*) FROM public.audit_events_plain) <> (SELECT count(*) FROM public.audit_events) THEN
    RAISE EXCEPTION 'the audit events were not all copied';
  END IF;

  DROP TABLE public.audit_events;
  ALTER TABLE public.audit_events_plain RENAME TO audit_events;
  ALTER TABLE public.audit_events ADD CONSTRAINT audit_events_pkey PRIMARY KEY (at, id);

  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_events'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON public.audit_events FROM %I', holder);
  END LOOP;
  FOREACH holder IN ARRAY holders
  LOOP
    EXECUTE format('GRANT SELECT ON public.audit_events TO %I', holder);
  END LOOP;
  FOR holder IN
    SELECT roles.rolname
    FROM public.neburyx_setup AS setup
    JOIN pg_catalog.pg_roles AS roles ON roles.rolname = setup.app_role
  LOOP
    EXECUTE format('GRANT INSERT ON public.audit_events TO %I', holder);
  END LOOP;

  FOREACH item IN ARRAY definitions
  LOOP
    EXECUTE item;
  END LOOP;

  DROP FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb);
  DROP FUNCTION public.audit_create_partition(date);
  DROP FUNCTION public.audit_partition_ensure(date);
  DROP FUNCTION public.audit_drop_partition(date, integer, bigint, bytea, text, uuid, text);
  DROP FUNCTION public.audit_purge_pattern_events(integer, uuid, text);
  CREATE OR REPLACE FUNCTION public.pattern_events_are_append_only() RETURNS trigger LANGUAGE plpgsql AS $trigger$
  BEGIN
    RAISE EXCEPTION 'pattern events are append-only' USING ERRCODE = '23514';
  END
  $trigger$;
  ALTER FUNCTION public.pattern_events_are_append_only() RESET search_path;
  DROP TABLE public.pattern_history_purges;
  DROP FUNCTION public.audit_lock_key();
  DROP TABLE public.audit_seals;
  DROP TABLE public.audit_retention_state;
  IF to_regclass('public.agent_runs') IS NOT NULL THEN
    UPDATE public.agent_runs SET cause = 'store' WHERE cause = 'access-unchecked';
    UPDATE public.agent_runs SET closing_cause = 'store' WHERE closing_cause = 'access-unchecked';
    ALTER TABLE public.agent_runs
      DROP CONSTRAINT IF EXISTS agent_runs_cause_known,
      DROP CONSTRAINT IF EXISTS agent_runs_closing_cause_known,
      ADD CONSTRAINT agent_runs_cause_known CHECK (cause IS NULL OR cause IN ('cancelled-by-user', 'access-lost', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size')),
      ADD CONSTRAINT agent_runs_closing_cause_known CHECK (closing_cause IS NULL OR closing_cause IN ('cancelled-by-user', 'access-lost', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size'));
    DELETE FROM public.kysely_migration_ee WHERE name IN ('0046-agent-run-check-cause', '0048-agent-run-hidden-types', '0051-source-limits', '0054-assistant-thread-retention', '0055-team-names');
  END IF;
  DELETE FROM public.kysely_migration WHERE name IN ('0035-audit-partitions', '0036-audit-append', '0037-audit-direct-insert-closed', '0038-audit-create-partition', '0040-audit-retention', '0042-title-source-and-saved-access', '0043-replayed-refusals', '0047-export-references', '0049-view-name-generated', '0050-recorded-type-rules', '0052-settings', '0053-account-version');
  IF to_regclass('graphile_worker._private_jobs') IS NOT NULL THEN
    DELETE FROM graphile_worker._private_jobs WHERE task_id IN (SELECT id FROM graphile_worker._private_tasks WHERE identifier IN ('audit-partitions', 'audit-seals', 'audit-retention', 'purge-pattern-history'));
  END IF;
END
$rollback$;
COMMIT;
```

Run it with the migration role, from a file: `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f audit-rollback.sql` (the `BEGIN` and `COMMIT` are in the script). In the Compose install, where the database publishes no port, [Roll back by one tag](install.md#roll-back-by-one-tag) gives the command. A month the retention removed stays removed. A second run stops at the first check and changes nothing. After it the previous image starts, and a later `neburyx migrate` of this release converts the table again and keeps every event written in between. The time is that of the upgrade. Apart from those runs, the script leaves the tables and the migration history of the AI extension as they are.

Version 0.2.2 does not read all of what was written after it. Except for an export downloaded there, none of this is removed, and this release reads it again once it runs:

- an AI note that a signed-in person added to a draft is listed as one that cannot be read;
- the stored text of an assistant answer that holds a sentence written by the server is not shown, while its turn stays in the thread;
- an evidence pack that a signed-in person made is refused as made under other access, and the `verify-pack` command of that release does not accept it;
- an export that a signed-in person made is refused at download as made under other access, and that release then deletes its file: download it before you go back;
- the result of an agent run that a signed-in person made is refused, and its checked list shows only the figures that its plan fixed;
- the checked list of a run that ended because the access check could not be made can fail to load, since its closing event keeps that cause. Audit events are never rewritten. Such a run whose final state was not yet stored stays running there, and its person cannot start another until its investigation is closed or this release runs again.

It also knows no source grants: a person with a role reads every configured source there, whatever was granted in this release. Decide who may sign in before you go back.
