-- What was hidden from the person when a run started, the names of entity and relationship types, so that a reader from whom more is hidden since is refused. A row written before this column has none, and is refused to a reader with anything hidden until it expires.
-- Rollback (by hand): drop the column and delete this file's row of kysely_migration_ee.
-- Safe to run twice: the rollback script of docs/audit-storage.md takes it out of the history and leaves the column.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS hidden_types jsonb;
