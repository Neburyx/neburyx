-- The record of each stored evidence pack. The zip itself is kept by the store (a file in the store folder); this row holds the pack id, the investigation and source it was made from, who made it and when, its size, the sha256 of its SHA256SUMS (the pack hash, kept outside the pack) and the name of its file in the store folder. A row is written once and never changed or removed: a trigger refuses UPDATE and DELETE for every role, the owner included, and the rights to change, delete or truncate are taken from every role but the owner. There is no foreign key to investigations or users: a pack is a record kept on purpose and outlives the investigation it came from, so deleting an investigation must not reach it. The purge of the retention setting replaces the trigger function with one that allows DELETE only inside its own function. Rolled back by dropping the table and the function: the records are lost, the files in the store folder are not.
CREATE TABLE evidence_packs (
  pack_id text PRIMARY KEY CONSTRAINT evidence_packs_pack_id_form CHECK (pack_id <> ''),
  investigation_id text NOT NULL,
  source_id text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  size_bytes bigint NOT NULL CONSTRAINT evidence_packs_size_form CHECK (size_bytes >= 0),
  sha256 text NOT NULL CONSTRAINT evidence_packs_sha256_form CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL CONSTRAINT evidence_packs_storage_key_form CHECK (storage_key <> '' AND storage_key !~ '^/')
);

CREATE INDEX evidence_packs_by_investigation ON evidence_packs (investigation_id, created_at DESC, pack_id);
CREATE INDEX evidence_packs_by_time ON evidence_packs (created_at DESC, pack_id);

CREATE FUNCTION evidence_packs_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a stored evidence pack is never changed or removed' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER evidence_packs_refuse_change
  BEFORE UPDATE OR DELETE ON evidence_packs
  FOR EACH ROW
  EXECUTE FUNCTION evidence_packs_refuse_change();

-- The migration cannot name the application role, so it takes the rights that change or remove a row from every role but the owner.
DO $$
DECLARE
  holder name;
BEGIN
  FOR holder IN
    SELECT DISTINCT roles.rolname
    FROM pg_class AS tables
    CROSS JOIN LATERAL aclexplode(tables.relacl) AS granted
    JOIN pg_roles AS roles ON roles.oid = granted.grantee
    WHERE tables.oid = 'public.evidence_packs'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.evidence_packs FROM %I', holder);
  END LOOP;
END
$$;
