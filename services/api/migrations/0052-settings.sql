-- Settings an administrator changes in the console: one row for each change of a key, never updated, so earlier rows are the history. The value in force is the row of the highest
-- version; a key with no row has its default. Version 1 is that default, so the first change is version 2. Written in every edition that has sign-in.
--
-- Rollback note: migrations are forward-only. The previous image does not know this table and ignores it, so running it against this schema works; saved values then have no effect.
-- Going back further takes this migration out of the history (docs/audit-storage.md); the table stays, so the statements here can run again.
CREATE TABLE IF NOT EXISTS settings (
  key text NOT NULL,
  version integer NOT NULL CHECK (version >= 2),
  value jsonb NOT NULL,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  change_note text,
  PRIMARY KEY (key, version)
);

CREATE INDEX IF NOT EXISTS settings_updated_at ON settings (updated_at DESC, version DESC);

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
    WHERE tables.oid = 'public.settings'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.settings FROM %I', holder);
  END LOOP;
END
$$;
