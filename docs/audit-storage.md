# How the audit table is stored

The audit table `audit_events` is a table partitioned by month. This page says how it is laid out, who can write to it, what the upgrade costs, and how to go back to the layout of the release before. The events themselves and who writes each are in [audit-events.md](audit-events.md).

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

A seal fixes the events of one window of time so that an event cannot be changed, removed or added there without the chain of seals no longer matching. Seals are written only when a sign-in mode is set (`auth.mode` in the mapping file): the job that writes them is loaded with the sign-in code, and with no mode there is no seal and nothing here applies. The command that checks a chain, `neburyx verify-audit`, is a later feature; until it exists, the checks a person can make by hand are the ones at the end of this section.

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

**How the sealer and the writers share the table.** An append takes a shared advisory lock, reads the database clock and then inserts. The sealer takes the same lock exclusively for a few statements twice in a run: first to read the clock (every event stamped before that moment has been committed or rolled back, and every later one is stamped after it), and again to check that no window changed since it was read and to write the seals. Reading, hashing and signing the events happen with no lock held. The sealer asks for the lock with a limit of 50 ms and asks again up to 5 times, so a writer that holds the lock for longer is never made to wait for it; a run that cannot get the lock fails and the next one tries again. Once a seal is written, an event that would fall in a sealed window is refused (`AU001`). An append whose clock reads exactly the end of the window that was just sealed is refused too, a case of about one in 300 million. A window that changed after it was read (a clock that stepped back) is not sealed; the run fails and a later run, once the clock has passed the end of the window, seals it with the new event.

**What a person can check by hand today.** That `seq` runs from 1 without a gap and each `window_start` is the `window_end` before it; that each `prev_seal_hash` is the `seal_hash` of the seal before it; that each `event_count` equals the number of events in its window; and that the `sealHash` of each log line equals the `seal_hash` of the seal with that `seq`.

## What the upgrade costs

`neburyx migrate` converts the existing table inside its one transaction: it makes the partitions, copies every event into the partition of its month with every column unchanged, checks that the counts are equal, and drops the old table. Events are kept, and a failure at any point leaves the old table as it was.

- The table is locked while it runs: reads of sources wait for their audit write, so plan the upgrade as a short stop of the API, as for any migration.
- The time is about 3 seconds for each million events (measured on one laptop with one Postgres container, 1,000,000 synthetic events: 2.9 s). It grows with the size of the table and with the number of its indexes, so measure it on a copy for a table of tens of millions of events.
- The disk holds the old table and the new one together until the end: allow about twice the current size of `audit_events` and its indexes (450 MB for the 1,000,000 events measured).

## Going back

The release before this one cannot write events once the application role has lost its right to insert, and it does not know the partitioned table. The migration is forward-only, so going back to that release is done with the script below, run with the migration role on the stopped API, before the previous image starts. It is the one exception to the rule that a migration is only added to ([migrations README](../services/api/migrations/README.md)).

The script, in one transaction:

- refuses to run when the table is not partitioned;
- copies every event into a plain table, checks that the counts are equal, drops the partitioned table, and gives the plain table the name, the primary key, the indexes and the rights of the old layout (read for the roles that could read, and insert for the application role recorded at the first migration);
- drops `audit_append`, `audit_create_partition`, `audit_partition_ensure`, `audit_lock_key` and `audit_seals`;
- removes the four migration names from the history, so that running `neburyx migrate` again applies them again and keeps the events;
- removes the jobs of the partitions and of the seals from the queue. It drops `audit_seals`, so the seals written so far are lost with it.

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
  DROP FUNCTION public.audit_lock_key();
  DROP TABLE public.audit_seals;
  DELETE FROM public.kysely_migration WHERE name IN ('0035-audit-partitions', '0036-audit-append', '0037-audit-direct-insert-closed', '0038-audit-create-partition');
  IF to_regclass('graphile_worker._private_jobs') IS NOT NULL THEN
    DELETE FROM graphile_worker._private_jobs WHERE task_id IN (SELECT id FROM graphile_worker._private_tasks WHERE identifier IN ('audit-partitions', 'audit-seals'));
  END IF;
END
$rollback$;
COMMIT;
```

Run it with the migration role, from a file: `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f audit-rollback.sql` (the `BEGIN` and `COMMIT` are in the script). A second run stops at the first check and changes nothing. After it the previous image starts, and a later `neburyx migrate` of this release converts the table again and keeps every event written in between. The time is that of the upgrade. The script leaves the tables and the migration history of the AI extension as they are.
