-- How many patterns of the pack's list the plan considered in a run, kept with the run's shell so that a run whose record was cleared can still list the patterns it never reached. A count only; a row written before this column has none, and lists no pattern it did not reach. Rolled back by dropping the column.
ALTER TABLE agent_runs ADD COLUMN patterns_considered integer;
