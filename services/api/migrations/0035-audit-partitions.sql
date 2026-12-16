-- The audit table becomes a table partitioned by month (UTC) on `at`. Each stored event is copied into the partition of its own month with every column unchanged, and the old table is dropped in the same transaction.
-- Forward-only: the way back is the script in docs/audit-storage.md. After this file the previous image cannot write events once the direct INSERT right is taken away (see the migration that does it).

-- The one place that names, bounds and protects a partition. Only the owner runs it.
CREATE FUNCTION public.audit_partition_ensure(month date) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  partition_name text := format('audit_events_y%sm%s', to_char(month, 'YYYY'), to_char(month, 'MM'));
  following date := (month + interval '1 month')::date;
  lower_bound timestamptz := make_timestamptz(extract(year FROM month)::int, extract(month FROM month)::int, 1, 0, 0, 0, 'UTC');
  upper_bound timestamptz := make_timestamptz(extract(year FROM following)::int, extract(month FROM following)::int, 1, 0, 0, 0, 'UTC');
  holder name;
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = to_regclass(format('public.%I', partition_name)) AND inhparent = 'public.audit_events'::regclass) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'a table named % exists and is not a partition of the audit events', partition_name;
  END IF;
  EXECUTE format('CREATE TABLE public.%I (LIKE public.audit_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', partition_name);
  EXECUTE format('ALTER TABLE public.audit_events ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)', partition_name, lower_bound, upper_bound);
  -- the default privileges give a new table write rights; a partition is read by the application and written only through audit_append
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_class AS tables
    CROSS JOIN LATERAL aclexplode(tables.relacl) AS granted
    JOIN pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = format('public.%I', partition_name)::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM %I', partition_name, holder);
  END LOOP;
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_class AS tables
    CROSS JOIN LATERAL aclexplode(tables.relacl) AS granted
    JOIN pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_events'::regclass AND granted.grantee <> tables.relowner AND granted.privilege_type = 'SELECT'
  LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO %I', partition_name, holder);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION public.audit_partition_ensure(date) FROM PUBLIC;

DO $$
DECLARE
  definitions text[];
  index_names text[];
  holders name[];
  privileges text[];
  holder name;
  item text;
  month date;
  slot int;
BEGIN
  SELECT coalesce(array_agg(indexdef), '{}'), coalesce(array_agg(indexname), '{}') INTO definitions, index_names
  FROM pg_catalog.pg_indexes
  WHERE schemaname = 'public' AND tablename = 'audit_events' AND indexname <> 'audit_events_pkey';

  SELECT coalesce(array_agg(found.rolname), '{}'), coalesce(array_agg(found.privilege_type), '{}') INTO holders, privileges
  FROM (
    SELECT DISTINCT roles.rolname, granted.privilege_type
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_events'::regclass AND granted.grantee <> tables.relowner AND granted.privilege_type IN ('SELECT', 'INSERT')
  ) AS found;

  ALTER TABLE public.audit_events RENAME TO audit_events_unpartitioned;
  ALTER INDEX public.audit_events_pkey RENAME TO audit_events_unpartitioned_pkey;
  FOREACH item IN ARRAY index_names
  LOOP
    EXECUTE format('ALTER INDEX public.%I RENAME TO %I', item, item || '_unpartitioned');
  END LOOP;

  CREATE TABLE public.audit_events (LIKE public.audit_events_unpartitioned INCLUDING DEFAULTS INCLUDING CONSTRAINTS) PARTITION BY RANGE (at);
  ALTER TABLE public.audit_events ADD CONSTRAINT audit_events_pkey PRIMARY KEY (at, id);

  -- the new table starts with the rights the default privileges give; it keeps exactly the reading and inserting rights the old table gave, and none that change or remove a row
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_events'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON public.audit_events FROM %I', holder);
  END LOOP;
  FOR slot IN 1 .. coalesce(array_length(holders, 1), 0)
  LOOP
    EXECUTE format('GRANT %s ON public.audit_events TO %I', privileges[slot], holders[slot]);
  END LOOP;

  -- a partition for every month that holds an event, and for the current month and the next two (UTC)
  FOR month IN
    SELECT (date_trunc('month', at AT TIME ZONE 'UTC'))::date FROM public.audit_events_unpartitioned
    UNION
    SELECT (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') + step * interval '1 month')::date FROM generate_series(0, 2) AS step
  LOOP
    PERFORM public.audit_partition_ensure(month);
  END LOOP;

  INSERT INTO public.audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  SELECT id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail
  FROM public.audit_events_unpartitioned;

  IF (SELECT count(*) FROM public.audit_events) <> (SELECT count(*) FROM public.audit_events_unpartitioned) THEN
    RAISE EXCEPTION 'the audit events were not all copied into the partitions';
  END IF;

  DROP TABLE public.audit_events_unpartitioned;

  FOREACH item IN ARRAY definitions
  LOOP
    EXECUTE item;
  END LOOP;
END
$$;
