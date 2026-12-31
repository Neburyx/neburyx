-- The version of an account as the console edits it: the database raises it when a role or status really changes, so a host command and a sign-in through the identity provider raise it too.
--
-- Rollback note: migrations are forward-only. The previous image does not name the column and the database keeps it up to date, so running it against this schema works.
-- Going back further takes this migration out of the history (docs/audit-storage.md); the column stays, so the statements here can run again.
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_version integer NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION users_raise_account_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.account_version = OLD.account_version + 1;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS users_account_version ON users;
CREATE TRIGGER users_account_version BEFORE UPDATE ON users FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION users_raise_account_version();
