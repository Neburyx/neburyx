-- The policy version of the person's decision on the source that a turn of the assistant's thread was made under, so that a read after that decision changed does not take the turn as current. Null on a row written before this file, and for a turn whose decision could not be asked; for a signed-in person such a turn is not current.
-- Rollback (by hand, before any later file depends on it): ALTER TABLE assistant_turns DROP COLUMN policy_version; no other table is touched. The previous image does not name the column and runs on a database that has it.
ALTER TABLE assistant_turns
  ADD COLUMN policy_version text CONSTRAINT assistant_turns_policy_version_short CHECK (policy_version IS NULL OR char_length(policy_version) <= 200);
