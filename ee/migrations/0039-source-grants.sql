-- The sources a person may read. A grant narrows a role and never widens it; a person with a role and no grant reads nothing.
-- Every insert, delete and change of a grant raises the grants version of its person by one (`users.grants_version`, a column of the application; this file updates a row of it and changes no table of the application), in the statement that makes it, so a change is seen by the next request and a version never comes back. A write that changes nothing raises nothing.
-- A source that leaves the mapping keeps its grants (the source row is marked removed, never deleted); they apply again if it returns. Nothing reads the table without an identity mode.
-- The function that raises the version runs with the rights of its owner (the migration role, which owns `users`) and a pinned search path, so a role that may write grants needs no right on `users`, and a role that holds that right gains nothing from it.
-- Rolling back: run `DELETE FROM source_grants` first, which raises the version of every person who held a grant (dropping the table fires no trigger, and a later upgrade would then give a new, empty set the version text of the old one), then drop the table, which takes its triggers, and the two functions. The grants versions of people stay as they were.
CREATE TABLE source_grants (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source_id text NOT NULL REFERENCES sources (id),
  view_sensitive boolean NOT NULL DEFAULT false,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, source_id)
);

CREATE INDEX source_grants_source_id ON source_grants (source_id);

CREATE FUNCTION source_grants_raise_version() RETURNS trigger SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.users SET grants_version = grants_version + 1 WHERE id = OLD.user_id;
    RETURN OLD;
  END IF;
  UPDATE public.users SET grants_version = grants_version + 1 WHERE id = NEW.user_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

REVOKE EXECUTE ON FUNCTION source_grants_raise_version() FROM PUBLIC;

CREATE TRIGGER source_grants_insert_delete AFTER INSERT OR DELETE ON source_grants
  FOR EACH ROW EXECUTE FUNCTION source_grants_raise_version();

CREATE TRIGGER source_grants_update AFTER UPDATE ON source_grants
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION source_grants_raise_version();

CREATE FUNCTION source_grants_keep_person() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'a grant stays with its person and its source' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER source_grants_key_fixed BEFORE UPDATE OF user_id, source_id ON source_grants
  FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.source_id IS DISTINCT FROM NEW.source_id) EXECUTE FUNCTION source_grants_keep_person();
