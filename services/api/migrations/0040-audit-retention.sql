-- The retention of the audit trail: what its daily task last did, and the one way the application removes a month of it. The task that calls the function verifies the month first; the function itself checks the age, that the seals account for every event, and nothing of the contents, the hashes or the signatures.
-- Forward-only: a removed month cannot be brought back by reversing this schema. The previous image never calls the function.

-- One row: the run that started last. The API answers `/readyz` from it, so a restart and every copy answer the same.
CREATE TABLE public.audit_retention_state (
  single boolean PRIMARY KEY DEFAULT true CHECK (single),
  run_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  completed_at timestamptz,
  blocked_months integer CHECK (blocked_months >= 0),
  CHECK ((completed_at IS NULL) = (blocked_months IS NULL))
);

-- The default privileges give a new table every write right; the row is added and replaced, never removed, and the public holds nothing on it.
REVOKE ALL ON public.audit_retention_state FROM PUBLIC;
DO $$
DECLARE
  holder name;
BEGIN
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_retention_state'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE DELETE, TRUNCATE ON public.audit_retention_state FROM %I', holder);
  END LOOP;
END
$$;

CREATE FUNCTION public.audit_drop_partition(month date, retention_days integer, last_seq bigint, last_seal_hash bytea, signatures text, event_id uuid, trace_id text) RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '50ms'
SET "TimeZone" = 'UTC'
SET "DateStyle" = 'ISO, YMD'
AS $$
DECLARE
  lower_bound timestamptz;
  upper_bound timestamptz;
  partition_name name;
  partition_id oid;
  qualified text;
  destination record;
  covered record;
  reference record;
  total bigint;
  mismatched boolean;
BEGIN
  IF month IS NULL OR month <> date_trunc('month', month)::date THEN
    RAISE EXCEPTION 'an audit partition starts on the first day of a month' USING ERRCODE = '22023';
  END IF;
  IF signatures IS NULL OR signatures NOT IN ('checked', 'not-checked-signing-date', 'not-checked-no-key') THEN
    RAISE EXCEPTION 'say whether the signatures of the month were checked' USING ERRCODE = '22023';
  END IF;
  lower_bound := make_timestamptz(extract(year FROM month)::int, extract(month FROM month)::int, 1, 0, 0, 0, 'UTC');
  upper_bound := make_timestamptz(extract(year FROM (month + interval '1 month'))::int, extract(month FROM (month + interval '1 month'))::int, 1, 0, 0, 0, 'UTC');

  -- the partition is found by its bounds, whatever it is called; a month that has none is already gone
  SELECT child.relname, child.oid, format('%I.%I', schemas.nspname, child.relname) INTO partition_name, partition_id, qualified
  FROM pg_catalog.pg_inherits AS link
  JOIN pg_catalog.pg_class AS child ON child.oid = link.inhrelid
  JOIN pg_catalog.pg_namespace AS schemas ON schemas.oid = child.relnamespace
  CROSS JOIN LATERAL regexp_match(pg_get_expr(child.relpartbound, child.oid), 'FROM \(''(.+?)''\) TO \(''(.+?)''\)') AS found(bounds)
  WHERE link.inhparent = 'public.audit_events'::regclass
    AND found.bounds[1]::timestamptz = lower_bound AND found.bounds[2]::timestamptz = upper_bound;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- elapsed seconds, floored, so no interval is added to a time and the largest retention cannot overflow; 90 days is the least, whatever is asked
  IF floor(extract(epoch FROM clock_timestamp() - upper_bound))::bigint < greatest(coalesce(retention_days, 90), 90)::bigint * 86400 THEN
    RAISE EXCEPTION 'the audit month is not past the retention' USING ERRCODE = 'AU002';
  END IF;

  -- one removal at a time, refused at once: a second one queued on the partition would make every exclusive lock below fail for as long as it waited
  IF NOT pg_try_advisory_xact_lock(hashtextextended('public.audit_drop_partition', 0)) THEN
    RAISE EXCEPTION 'another audit month is being removed' USING ERRCODE = '55P03';
  END IF;

  -- no lock of audit_events yet: the counting below must not hold an append back; this mode stops every write of the month
  -- a table that is no longer the one found says nothing about the month: the caller asks again, and the month is looked up afresh
  BEGIN
    EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE', qualified);
  EXCEPTION WHEN undefined_table THEN
    RAISE EXCEPTION 'the partition of the audit month changed while it was waited for' USING ERRCODE = '55P03';
  END;
  -- the month was looked up before the lock: the table that is locked must still be the partition that was found, with those bounds
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_inherits AS link
    JOIN pg_catalog.pg_class AS child ON child.oid = link.inhrelid
    CROSS JOIN LATERAL regexp_match(pg_get_expr(child.relpartbound, child.oid), 'FROM \(''(.+?)''\) TO \(''(.+?)''\)') AS found(bounds)
    WHERE link.inhparent = 'public.audit_events'::regclass AND link.inhrelid = partition_id AND to_regclass(qualified) = partition_id
      AND found.bounds[1]::timestamptz = lower_bound AND found.bounds[2]::timestamptz = upper_bound
  ) THEN
    RAISE EXCEPTION 'the partition of the audit month changed while it was waited for' USING ERRCODE = '55P03';
  END IF;

  SELECT count(*) AS seals,
         coalesce(bool_and(
           sealed.window_start >= lower_bound AND sealed.window_end <= upper_bound
           AND sealed.window_end - sealed.window_start = interval '5 minutes'
           AND mod(extract(epoch FROM sealed.window_start), 300) = 0
           AND CASE WHEN sealed.previous_end IS NULL THEN sealed.window_start = lower_bound OR sealed.seq = 1
                    ELSE sealed.window_start = sealed.previous_end AND sealed.seq = sealed.previous_seq + 1 END
         ), false) AS regular,
         max(sealed.window_end) AS last_end,
         coalesce(sum(sealed.event_count), 0) AS events
  INTO covered
  FROM (
    SELECT seals.seq, seals.window_start, seals.window_end, seals.event_count,
           lag(seals.window_end) OVER (ORDER BY seals.seq) AS previous_end,
           lag(seals.seq) OVER (ORDER BY seals.seq) AS previous_seq
    FROM public.audit_seals AS seals
    WHERE seals.window_end > lower_bound AND seals.window_start < upper_bound
  ) AS sealed;

  EXECUTE format('SELECT count(*) FROM %s', qualified) INTO total;

  IF covered.seals > 0 THEN
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.audit_seals AS seals WHERE seals.window_start >= $1 AND seals.window_end <= $2 AND seals.event_count <> (SELECT count(*) FROM %s AS events WHERE events.at >= seals.window_start AND events.at < seals.window_end))',
      qualified) INTO mismatched USING lower_bound, upper_bound;
    IF NOT covered.regular OR covered.last_end <> upper_bound OR total <> covered.events OR mismatched THEN
      RAISE EXCEPTION 'the seals do not account for the events of the audit month' USING ERRCODE = 'AU003';
    END IF;
    SELECT seals.seq, seals.seal_hash INTO reference FROM public.audit_seals AS seals WHERE seals.window_end = upper_bound ORDER BY seals.seq DESC LIMIT 1;
  ELSE
    -- a month with no seal holds nothing and lies wholly before the first one, or it is kept
    IF total <> 0 THEN
      RAISE EXCEPTION 'the seals do not account for the events of the audit month' USING ERRCODE = 'AU003';
    END IF;
    SELECT seals.seq, seals.seal_hash INTO reference FROM public.audit_seals AS seals WHERE seals.seq = 1 AND seals.window_start >= upper_bound;
  END IF;
  IF reference.seq IS NULL OR reference.seq IS DISTINCT FROM last_seq OR reference.seal_hash IS DISTINCT FROM last_seal_hash THEN
    RAISE EXCEPTION 'the seals are not the ones that were verified' USING ERRCODE = 'AU003';
  END IF;

  -- From the first lock that holds appends back to the commit nothing is waited for: each lock is taken at once, or all are given up and tried again.
  -- The append lock is among them, since the event below takes it: a sealer that asks for it while this transaction holds it would wait, and every later append behind the sealer. So is the partition the event goes into.
  FOR attempt IN 1 .. 20
  LOOP
    BEGIN
      LOCK TABLE ONLY public.audit_events IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE NOWAIT', qualified);
      -- the partition of now, and of a minute on for a month that turns over while this runs
      FOR destination IN
        SELECT schemas.nspname, child.relname
        FROM pg_catalog.pg_inherits AS link
        JOIN pg_catalog.pg_class AS child ON child.oid = link.inhrelid
        JOIN pg_catalog.pg_namespace AS schemas ON schemas.oid = child.relnamespace
        CROSS JOIN LATERAL regexp_match(pg_get_expr(child.relpartbound, child.oid), 'FROM \(''(.+?)''\) TO \(''(.+?)''\)') AS found(bounds)
        WHERE link.inhparent = 'public.audit_events'::regclass
          AND found.bounds[1]::timestamptz <= clock_timestamp() + interval '1 minute' AND found.bounds[2]::timestamptz > clock_timestamp()
      LOOP
        EXECUTE format('LOCK TABLE %I.%I IN ROW EXCLUSIVE MODE NOWAIT', destination.nspname, destination.relname);
      END LOOP;
      IF NOT pg_try_advisory_xact_lock_shared(public.audit_lock_key()) THEN
        RAISE EXCEPTION 'the append lock is busy' USING ERRCODE = '55P03';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 20 THEN
        RAISE;
      END IF;
    END;
    PERFORM pg_sleep(0.01);
  END LOOP;

  PERFORM public.audit_append(event_id, '00000000-0000-4000-8000-000000000000'::uuid, 'system', 'audit.partition.drop', 'success', NULL, NULL,
    'audit_partition', to_char(month, 'YYYY-MM'), trace_id, jsonb_build_object('retention', jsonb_build_object('month', to_char(month, 'YYYY-MM'), 'events', total, 'signatures', signatures)));

  EXECUTE format('DROP TABLE %s', qualified);
  RETURN total;
END
$$;

REVOKE ALL ON FUNCTION public.audit_drop_partition(date, integer, bigint, bytea, text, uuid, text) FROM PUBLIC;

-- Pattern history goes at the same age. This is the one function that removes a row of pattern_events: the trigger
-- of 0017, replaced below, lets a delete through only for it, run as the owner of the table by a login that is
-- not the owner, and only for a row at least 90 days old.

-- The transaction in which the function is removing rows. Only the owner has a right on it, so the application login cannot say that its own delete is the function's.
CREATE TABLE public.pattern_history_purges (transaction_id xid8 PRIMARY KEY);
REVOKE ALL ON public.pattern_history_purges FROM PUBLIC;

DO $$
DECLARE
  holder name;
BEGIN
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.pattern_history_purges'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON public.pattern_history_purges FROM %I', holder);
  END LOOP;
END
$$;

CREATE FUNCTION public.audit_purge_pattern_events(retention_days integer, event_id uuid, trace_id text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  latest numeric;
  removed bigint;
BEGIN
  IF pg_catalog.pg_has_role(session_user, current_user, 'MEMBER') THEN
    RAISE EXCEPTION 'the pattern history purge cannot run for a login that owns the table or belongs to its owner role' USING ERRCODE = 'insufficient_privilege';
  END IF;
  latest := extract(epoch FROM clock_timestamp()) - greatest(coalesce(retention_days, 90), 90)::bigint * 86400;
  INSERT INTO public.pattern_history_purges (transaction_id) VALUES (pg_current_xact_id());
  DELETE FROM public.pattern_events AS events WHERE extract(epoch FROM events.created_at) <= latest;
  GET DIAGNOSTICS removed = ROW_COUNT;
  DELETE FROM public.pattern_history_purges WHERE transaction_id = pg_current_xact_id();
  IF removed > 0 THEN
    PERFORM public.audit_append(event_id, '00000000-0000-4000-8000-000000000000'::uuid, 'system', 'audit.pattern_events.purge', 'success', NULL, NULL,
      NULL, NULL, trace_id, jsonb_build_object('retention', jsonb_build_object('events', removed)));
  END IF;
  RETURN removed;
END
$$;

REVOKE ALL ON FUNCTION public.audit_purge_pattern_events(integer, uuid, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.pattern_events_are_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  table_owner name;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT pg_get_userbyid(tables.relowner) INTO table_owner FROM pg_class AS tables WHERE tables.oid = 'public.pattern_events'::regclass;
    IF current_user = table_owner AND NOT pg_has_role(session_user, table_owner, 'MEMBER')
       AND EXISTS (SELECT 1 FROM public.pattern_history_purges AS purges WHERE purges.transaction_id = pg_current_xact_id_if_assigned())
       AND extract(epoch FROM OLD.created_at) <= extract(epoch FROM clock_timestamp()) - 90 * 86400 THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'pattern events are append-only' USING ERRCODE = '23514';
END
$$;
