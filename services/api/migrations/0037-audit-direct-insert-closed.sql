-- From here an event is added only through audit_append: the right to insert straight into the audit table is taken from every role but the owner, so the application cannot choose the time of an event or write into a sealed window.
-- A partition made by audit_partition_ensure carries no write right to begin with.
DO $$
DECLARE
  holder name;
BEGIN
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.audit_events'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.audit_events FROM %I', holder);
  END LOOP;
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_catalog.pg_class AS tables
    JOIN pg_catalog.pg_inherits AS parts ON parts.inhrelid = tables.oid AND parts.inhparent = 'public.audit_events'::regclass
    CROSS JOIN LATERAL pg_catalog.aclexplode(tables.relacl) AS granted
    JOIN pg_catalog.pg_roles AS roles ON roles.oid = granted.grantee
    WHERE granted.grantee <> tables.relowner AND granted.privilege_type <> 'SELECT'
  LOOP
    RAISE EXCEPTION 'a partition of the audit table gives % a right to write', holder;
  END LOOP;
END
$$;
