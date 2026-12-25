-- The type rules last recorded, by source: what a mapping file is compared with. A source with no row has none.
-- No reference to the table of sources: rules can be recorded before the first start, and stay when a source leaves the file.
-- Forward-only: one new table, which the previous image neither writes nor reads.
-- Safe to run twice: the rollback script of docs/audit-storage.md takes it out of the history and leaves the table and its rows.
CREATE TABLE IF NOT EXISTS public.recorded_type_rules (
  source_id text PRIMARY KEY,
  rules jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object')
);
