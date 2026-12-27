-- A run whose check of its person could not be made ends with a cause of its own, `access-unchecked`, which the two columns of causes take from this file on.
-- Rollback (by hand, before any later file depends on it): set `access-unchecked` in either column to `store`, then add both constraints again without it. The previous image reads a row with that cause as one it does not know.
ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_cause_known,
  DROP CONSTRAINT IF EXISTS agent_runs_closing_cause_known,
  ADD CONSTRAINT agent_runs_cause_known CHECK (cause IS NULL OR cause IN ('cancelled-by-user', 'access-lost', 'access-unchecked', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size')),
  ADD CONSTRAINT agent_runs_closing_cause_known CHECK (closing_cause IS NULL OR closing_cause IN ('cancelled-by-user', 'access-lost', 'access-unchecked', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size'));
