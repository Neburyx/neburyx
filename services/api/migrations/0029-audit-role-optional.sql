-- An actor with no role is recorded with none, never as the system. Rows already written stay as they are: audit history is not rewritten.
-- Forward-only, and the previous image keeps working: it never writes a null here.
ALTER TABLE audit_events ALTER COLUMN actor_role DROP NOT NULL;
