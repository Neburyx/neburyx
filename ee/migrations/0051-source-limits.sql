-- The saved limits of each source. Every save inserts a new version and the current limits are the highest one; the history of a source is its rows. Nothing reads the table without an identity mode, and a saved value only ever narrows what the mapping file and the product ceiling allow.
-- A row is never changed or removed: the rights to change, delete or truncate are taken from every role but the owner.
-- Going back with the script of docs/audit-storage.md keeps the table, so this adds only what is missing. Dropping the table by hand loses the saved limits and leaves the mapping file and the defaults.
CREATE TABLE IF NOT EXISTS source_limits (
  source_id text NOT NULL REFERENCES sources (id),
  version integer NOT NULL CONSTRAINT source_limits_version_form CHECK (version > 0),
  max_page integer NOT NULL CONSTRAINT source_limits_max_page_form CHECK (max_page > 0),
  max_hops integer NOT NULL CONSTRAINT source_limits_max_hops_form CHECK (max_hops > 0),
  timeout_ms integer NOT NULL CONSTRAINT source_limits_timeout_form CHECK (timeout_ms > 0),
  path_results_cap integer NOT NULL CONSTRAINT source_limits_path_results_form CHECK (path_results_cap > 0),
  user_concurrency integer NOT NULL CONSTRAINT source_limits_user_concurrency_form CHECK (user_concurrency > 0),
  source_concurrency integer NOT NULL CONSTRAINT source_limits_source_concurrency_form CHECK (source_concurrency > 0),
  queue_wait_ms integer NOT NULL CONSTRAINT source_limits_queue_wait_form CHECK (queue_wait_ms >= 0),
  heavy_op_threshold integer NOT NULL CONSTRAINT source_limits_heavy_op_form CHECK (heavy_op_threshold >= 0),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  change_note text,
  PRIMARY KEY (source_id, version)
);

-- The migration cannot name the application role, so it takes the rights that change or remove a row from every role but the owner.
DO $$
DECLARE
  holder name;
BEGIN
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_class AS tables
    CROSS JOIN LATERAL aclexplode(tables.relacl) AS granted
    JOIN pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.source_limits'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.source_limits FROM %I', holder);
  END LOOP;
END
$$;
