-- The approval of one outside lookup: who may send it, for which investigation and source, until when, and whether it is still unused.
-- Identifiers and times only: never an element reference, a looked-up value, a request payload or a returned text. The subject reference, the destination,
-- the payload hash and the configuration fingerprint are in the signed token the person holds, so the row cannot say what was prepared. The row makes the token
-- single-use (the compare-and-set of its status) and works on any copy of the API and after a restart. A row goes with its investigation when that is purged;
-- the rows of a person that are used or expired are deleted when that person prepares another lookup; no timer runs. Written in every edition: a lookup is a
-- user action of the Community API and works with no AI code loaded.
--
-- Rollback note: migrations are forward-only. The previous image does not know this table and ignores it (the expand step), so running it against this schema
-- works. Removing the table is a later contract migration, after nothing writes it.
CREATE TABLE lookup_approvals (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  investigation_id uuid NOT NULL REFERENCES investigations (id) ON DELETE CASCADE,
  source_id text NOT NULL,
  status text NOT NULL CONSTRAINT lookup_approvals_status_known CHECK (status IN ('waiting', 'used')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX lookup_approvals_by_actor ON lookup_approvals (actor_id, created_at);
CREATE INDEX lookup_approvals_by_investigation ON lookup_approvals (investigation_id);
