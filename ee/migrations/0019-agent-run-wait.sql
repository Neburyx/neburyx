-- Which wait a run is in and what its waiting step is, so that any copy can describe and decide it: the wait's own ID, the step's key, the tool the call reads through, the pattern's position, the declared maximum and the charged reads left when the wait began. Identifiers and counts only, never a value; set when a wait is entered and cleared when it is left or the run ends. Rolled back by dropping the six columns.
ALTER TABLE agent_runs
  ADD COLUMN wait_id text,
  ADD COLUMN wait_step_key text,
  ADD COLUMN wait_tool text,
  ADD COLUMN wait_position integer,
  ADD COLUMN wait_max_reads integer,
  ADD COLUMN wait_reads_left integer;
