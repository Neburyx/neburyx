-- Whether a stored refusal was recorded as one of access, and what its event named (action, resource and the event's fixed detail, no value), so a repeated request records it again.
-- Forward-only: two nullable columns with no default and no backfill. An older row has neither, and the previous image neither writes nor reads them.
-- Safe to run twice: the rollback script of docs/audit-storage.md takes it out of the history and leaves the columns.
ALTER TABLE public.export_idempotency ADD COLUMN IF NOT EXISTS refusal_access boolean;
ALTER TABLE public.export_idempotency ADD COLUMN IF NOT EXISTS refusal_event jsonb;
