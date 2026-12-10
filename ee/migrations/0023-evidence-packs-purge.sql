-- Retention purge: the one way a stored pack record is removed. The trigger lets a DELETE through only when it runs as the table owner through evidence_packs_purge, for a login that is not the owner or a member of the owner role, and a success event `evidence.pack.purge` for that pack was written in the same transaction. evidence_packs_claim locks an expired row and changes nothing, so the application login (INSERT and SELECT only) can hold the row through its file check and audit write. Both functions are granted to the application role by `neburyx migrate`, not here, because the role name is not known to a migration.
-- Forward-only: a purged record cannot be recovered by reversing this schema.
-- The lookup in the trigger is keyed by pack so it does not scan the purge history.
CREATE INDEX IF NOT EXISTS audit_events_purge_pack ON public.audit_events (resource_ref) WHERE action = 'evidence.pack.purge';
CREATE OR REPLACE FUNCTION public.evidence_packs_refuse_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  table_owner name;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT pg_catalog.pg_get_userbyid(tables.relowner) INTO table_owner FROM pg_catalog.pg_class AS tables WHERE tables.oid = 'public.evidence_packs'::pg_catalog.regclass;
    IF current_user = table_owner AND NOT pg_catalog.pg_has_role(session_user, table_owner, 'MEMBER') THEN
      IF EXISTS (
        SELECT 1 FROM public.audit_events AS events
        WHERE events.action = 'evidence.pack.purge' AND events.result = 'success' AND events.resource_type = 'evidence_pack'
          AND events.resource_ref = OLD.pack_id AND events.source_id = OLD.source_id
          AND events.xmin::pg_catalog.text::pg_catalog.int8 = pg_catalog.txid_current() % 4294967296
      ) THEN
        RETURN OLD;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'a stored evidence pack is never changed or removed' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE FUNCTION public.evidence_packs_refuse_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'a stored evidence pack is never changed or removed' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER evidence_packs_refuse_truncate
  BEFORE TRUNCATE ON public.evidence_packs
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.evidence_packs_refuse_truncate();

CREATE FUNCTION public.evidence_packs_claim(claimed_pack_id pg_catalog.text, cutoff pg_catalog.timestamptz) RETURNS SETOF public.evidence_packs
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF pg_catalog.pg_has_role(session_user, current_user, 'MEMBER') THEN
    RAISE EXCEPTION 'the retention purge cannot run for a login that owns the evidence table or belongs to its owner role' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT * FROM public.evidence_packs AS packs WHERE packs.pack_id = claimed_pack_id AND packs.created_at < cutoff FOR UPDATE SKIP LOCKED;
END;
$$;

CREATE FUNCTION public.evidence_packs_purge(purged_pack_id pg_catalog.text, cutoff pg_catalog.timestamptz) RETURNS SETOF public.evidence_packs
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF pg_catalog.pg_has_role(session_user, current_user, 'MEMBER') THEN
    RAISE EXCEPTION 'the retention purge cannot run for a login that owns the evidence table or belongs to its owner role' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY WITH removed AS (DELETE FROM public.evidence_packs AS packs WHERE packs.pack_id = purged_pack_id AND packs.created_at < cutoff RETURNING packs.*) SELECT * FROM removed;
END;
$$;

REVOKE ALL ON FUNCTION public.evidence_packs_claim(pg_catalog.text, pg_catalog.timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.evidence_packs_purge(pg_catalog.text, pg_catalog.timestamptz) FROM PUBLIC;
