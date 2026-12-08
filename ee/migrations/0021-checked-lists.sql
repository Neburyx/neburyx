-- A saved checked list: one per person per investigation, the copy of a run's list that its investigator chose to keep. Identifiers, the five bindings it was saved under (the run's policy, mask, mapping and plan versions and the source identity of the investigation), and a closed document of check IDs, versions, labels, states, reasons, labelled figures and element keys: never a title, a property value or a free text. A row is never changed: a new save of the same person deletes their earlier row and inserts the new one, and the row is removed with its investigation. The run is named by its ID only, since the run's row expires and the list does not. Rolled back by dropping the table and the function: the saved lists are lost, the audit events of their saves are not.
CREATE TABLE checked_lists (
  id uuid PRIMARY KEY,
  investigation_id uuid NOT NULL REFERENCES investigations (id) ON DELETE CASCADE,
  source_id text NOT NULL,
  saved_by uuid NOT NULL REFERENCES users (id),
  run_id uuid NOT NULL,
  policy_version text NOT NULL,
  mask boolean NOT NULL,
  mapping_version text NOT NULL,
  plan_version text NOT NULL,
  source_identity_hash text NOT NULL,
  document jsonb NOT NULL,
  content_hash text NOT NULL CONSTRAINT checked_lists_content_hash_form CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CONSTRAINT checked_lists_version_one CHECK (version = 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX checked_lists_one_per_saver ON checked_lists (investigation_id, saved_by);

CREATE FUNCTION checked_lists_refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a saved checked list is never changed' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER checked_lists_refuse_update
  BEFORE UPDATE ON checked_lists
  FOR EACH ROW
  EXECUTE FUNCTION checked_lists_refuse_update();
