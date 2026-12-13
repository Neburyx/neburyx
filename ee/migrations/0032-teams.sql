-- Teams and who is in them. A team of the identity provider is one of its groups, keyed by the group's name exactly as the token holds it; a team is a share target and grants no access to anything. Rolled back by dropping both tables: the next sign-in of each person makes theirs again.
CREATE TABLE teams (
  id uuid PRIMARY KEY,
  origin text NOT NULL CONSTRAINT teams_origin_known CHECK (origin IN ('sso', 'local')),
  external_group_id text CONSTRAINT teams_external_group_unique UNIQUE,
  name text NOT NULL,
  synced_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT teams_group_of_sso_only CHECK ((origin = 'sso') = (external_group_id IS NOT NULL))
);

CREATE TABLE team_members (
  team_id uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  synced_at timestamptz,
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX team_members_user_id ON team_members (user_id);
