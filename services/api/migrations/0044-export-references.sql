-- What an export's file holds, as references only (no value), so that a later download by a person something is hidden from can be checked against what they may see now.
-- Forward-only: one nullable column with no default and no backfill. A row without it (an older row, or one the previous release wrote) holds no references, which is never read as a file that holds nothing: an empty list is a value of its own.
-- Safe to run twice: the rollback script of docs/audit-storage.md takes it out of the history and leaves the column.
ALTER TABLE public.exports ADD COLUMN IF NOT EXISTS held_references jsonb;
