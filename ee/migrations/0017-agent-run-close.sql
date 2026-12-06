-- A run's record goes with the closing of its investigation: closing, archiving or deleting an investigation removes the rows of its agent runs, a run in progress included, with no expiry event (the owner of a run in progress finds its row gone at its next step or heartbeat and closes it). Rolled back by dropping the trigger and the function: the runs are then removed by their expiry only.
CREATE FUNCTION agent_runs_clear_on_close() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM agent_runs WHERE investigation_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER agent_runs_clear_on_close
  AFTER UPDATE OF status, deleted_at ON investigations
  FOR EACH ROW
  WHEN ((NEW.status IN ('closed', 'archived') AND OLD.status IS DISTINCT FROM NEW.status) OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL))
  EXECUTE FUNCTION agent_runs_clear_on_close();

CREATE INDEX agent_runs_by_expiry ON agent_runs (expires_at) WHERE expires_at IS NOT NULL;
