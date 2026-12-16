-- The seals of the audit log (the sealer that writes them is a later feature) and the one function that adds an audit event.
-- The function sets the time of the event from the database clock and refuses a row that is not after the latest sealed window, so the application can neither choose its own time nor write into a sealed window.

CREATE TABLE public.audit_seals (
  seq bigint PRIMARY KEY,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  event_count integer NOT NULL,
  events_hash bytea NOT NULL,
  prev_seal_hash bytea NOT NULL,
  seal_hash bytea NOT NULL,
  signature bytea,
  sealed_at timestamptz NOT NULL
);

-- The default privileges give a new table write rights; a seal is added and read, never changed or removed.
DO $$
DECLARE
  holder name;
BEGIN
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_seals'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_seals FROM %I', holder);
  END LOOP;
END
$$;

-- The key of the advisory lock that an append takes shared and the sealer takes exclusively.
CREATE FUNCTION public.audit_lock_key() RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT 4761028530191741::bigint $$;

CREATE FUNCTION public.audit_append(
  event_id uuid,
  event_actor_id uuid,
  event_actor_role text,
  event_action text,
  event_result text,
  event_source_id text,
  event_investigation_id uuid,
  event_resource_type text,
  event_resource_ref text,
  event_trace_id text,
  event_detail jsonb
) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '200ms'
AS $$
DECLARE
  appended timestamptz;
  sealed timestamptz;
BEGIN
  -- the lock comes before the clock is read: a row that waited behind the sealer is stamped after the sealer's time
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(public.audit_lock_key());
  appended := pg_catalog.clock_timestamp();
  SELECT window_end INTO sealed FROM public.audit_seals ORDER BY seq DESC LIMIT 1;
  IF sealed IS NOT NULL AND appended <= sealed THEN
    RAISE EXCEPTION 'the audit event was refused: the clock is not after the last seal' USING ERRCODE = 'AU001';
  END IF;
  INSERT INTO public.audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  VALUES (event_id, appended, event_actor_id, event_actor_role, event_action, event_result, event_source_id, event_investigation_id, event_resource_type, event_resource_ref, event_trace_id, event_detail);
  RETURN appended;
END
$$;
REVOKE ALL ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM PUBLIC;
