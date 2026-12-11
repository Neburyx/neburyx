-- What a pack is bound to, recorded with it: the identity of the source it was read from, the policy version text it was captured under, and the hash of the whole stored file (signature and container included). A stored pack is served only while the source and the policy version are those, and only when the file still hashes to this value.
-- The three columns are NULL only for a row made before this migration; a new row always holds all three. The row made before is the one withheld: it is never served, because it cannot be shown to be whole or to be of the source as it is now. The trigger of 0022 and 0023 is unchanged, so no row is ever updated: the columns are written by the INSERT.
ALTER TABLE evidence_packs
  ADD COLUMN source_identity_hash text CONSTRAINT evidence_packs_source_identity_form CHECK (source_identity_hash IS NULL OR source_identity_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN policy_version text CONSTRAINT evidence_packs_policy_version_form CHECK (policy_version IS NULL OR policy_version <> ''),
  ADD COLUMN zip_sha256 text CONSTRAINT evidence_packs_zip_sha256_form CHECK (zip_sha256 IS NULL OR zip_sha256 ~ '^[0-9a-f]{64}$');
