-- The policy version of a person: it rises by one whenever their role changes, in the statement that changes it, and never falls.
-- A person made by an insert starts at 1. Nothing reads the column without an identity mode.
-- Rolling back drops the trigger, its function and the column: the counter restarts at 1 when the migration runs again.
ALTER TABLE users ADD COLUMN policy_version bigint NOT NULL DEFAULT 1;

CREATE FUNCTION users_raise_policy_version() RETURNS trigger AS $$
BEGIN
  NEW.policy_version := OLD.policy_version + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_policy_version BEFORE UPDATE ON users
  FOR EACH ROW WHEN (OLD.role IS DISTINCT FROM NEW.role) EXECUTE FUNCTION users_raise_policy_version();
