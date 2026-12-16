# How the audit table is stored

The audit table `audit_events` is a table partitioned by month. This page says how it is laid out, who can write to it, what the upgrade costs, and how to go back to the layout of the release before. The events themselves and who writes each are in [audit-events.md](audit-events.md).

## Layout

- One partition for each calendar month in UTC, named `audit_events_yYYYYmMM` (December 2026 is `audit_events_y2026m12`), holding the events whose time falls from 00:00 UTC on the first of that month up to 00:00 UTC on the first of the next. The time of an event is the database's own clock, and the month is the UTC month whatever the time zone of the session or of the server.
- The primary key is `(at, id)`, as before. The indexes of the table are made on the parent and so exist on every partition.
- There is no default partition. An event whose month has no partition is refused by the database, and the action that raised it is refused or counted as failed as for any other audit write that fails.
- The table `audit_seals` is made with the layout and is empty. Nothing writes it yet; a row in it that is ahead of the database clock makes every append fail, which is how a later seal will close its window.

## Who can write

- Every event is added by the function `audit_append`, which the migration role owns and the application role can run. It takes the time from the database clock, so the application cannot choose it, and it refuses an event that is not after the end of the latest seal. A refusal is the SQLSTATE `AU001`; a lock that is not free within 200 ms is `55P03`; a month without a partition is `23514`. The function runs with a fixed search path and writes nothing else.
- The application role can read the table and every partition. It has no right to insert into, update, delete from or truncate the parent or any partition, and a partition made later has none either.
- The function `audit_create_partition(month)` makes the partition of a month for the application role: it refuses a date that is not the first of a month, and a month more than six months after the current UTC month.
- A job that starts with the API and runs every day makes the partitions of the current month and the two after it. A partition that cannot be made is logged as `audit.partition_failed` with the month and a fixed code, the other months are still tried, and the job runs again. These three months are a working figure, kept as a constant of the job.

`GET /readyz` reports both: `checks.auditAppend` is `rejecting` (and the probe answers 503) when the clock is not after the latest seal or the current month has no partition, and `auditPartitions` counts the partitions from the current month on and says `low` when fewer than two are left. See [audit-events.md](audit-events.md#what-get-readyz-shows).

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
- removes the job of the partitions from the queue.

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
    DELETE FROM graphile_worker._private_jobs WHERE task_id IN (SELECT id FROM graphile_worker._private_tasks WHERE identifier = 'audit-partitions');
  END IF;
END
$rollback$;
COMMIT;
```

Run it with the migration role, from a file: `psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f audit-rollback.sql` (the `BEGIN` and `COMMIT` are in the script). A second run stops at the first check and changes nothing. After it the previous image starts, and a later `neburyx migrate` of this release converts the table again and keeps every event written in between. The time is that of the upgrade. The script leaves the tables and the migration history of the AI extension as they are.
