-- What the list of evidence packs reads. An index on the person who made a pack, so the list of one person's packs is a range read in the order the list shows (newest first, ties by pack id); and the table of findings: a pack whose stored copy was found changed on a read or a download is recorded once here, so the list can say so without reading a file and without reading the audit log. A finding holds the pack id, the kind (only `damaged`) and the time, never a value of the pack. A row is written once and never changed or removed (a trigger refuses UPDATE and DELETE for every role, the owner included, and the rights to change, delete or truncate are taken from every role but the owner). There is no foreign key to evidence_packs: the retention purge removes a pack whatever its findings, and a finding of a removed pack is never listed. Rolled back by dropping the table, its function and the index: the findings are lost, the packs are not.
CREATE INDEX evidence_packs_by_person ON evidence_packs (created_by, created_at DESC, pack_id);

CREATE TABLE evidence_pack_findings (
  pack_id text NOT NULL CONSTRAINT evidence_pack_findings_pack_id_form CHECK (pack_id <> ''),
  kind text NOT NULL CONSTRAINT evidence_pack_findings_kind_form CHECK (kind = 'damaged'),
  found_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pack_id, kind)
);

CREATE FUNCTION evidence_pack_findings_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a finding about an evidence pack is never changed or removed' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER evidence_pack_findings_refuse_change
  BEFORE UPDATE OR DELETE ON evidence_pack_findings
  FOR EACH ROW
  EXECUTE FUNCTION evidence_pack_findings_refuse_change();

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
    WHERE tables.oid = 'public.evidence_pack_findings'::regclass AND granted.grantee <> tables.relowner
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.evidence_pack_findings FROM %I', holder);
  END LOOP;
END
$$;
