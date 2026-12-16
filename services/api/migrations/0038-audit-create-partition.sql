-- The function the worker job calls to make the partition of a month before events arrive in it. It checks the month, then hands the work to the owner-only helper of the partition migration.
-- It refuses a date that is not the first of a month, and a month more than six months ahead of the current UTC month, so a wrong call cannot make a long run of empty partitions.
CREATE FUNCTION public.audit_create_partition(month date) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_month date := (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC'))::date;
BEGIN
  IF month IS NULL OR month <> date_trunc('month', month)::date THEN
    RAISE EXCEPTION 'an audit partition starts on the first day of a month' USING ERRCODE = '22023';
  END IF;
  IF month > current_month + interval '6 months' THEN
    RAISE EXCEPTION 'an audit partition is made at most six months ahead' USING ERRCODE = '22023';
  END IF;
  PERFORM public.audit_partition_ensure(month);
END
$$;

REVOKE ALL ON FUNCTION public.audit_create_partition(date) FROM PUBLIC;
