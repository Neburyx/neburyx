-- When a team made in the application was created, and the form of its name that two such teams may not share. The application
-- writes both; a team of the identity provider has neither. A team stored before this has no date and no key.
-- Safe to run twice: the script that goes back to an older release keeps the columns and the index.
ALTER TABLE teams ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS name_key text;
CREATE UNIQUE INDEX IF NOT EXISTS teams_local_name_key ON teams (name_key) WHERE origin = 'local';
