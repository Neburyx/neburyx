-- Single-use links for joining and for recovery. Only the SHA-256 of a link's token is kept, so a copy of this table opens nothing. Rolled back by dropping the table: every outstanding link dies.
CREATE TABLE user_invites (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CONSTRAINT user_invites_purpose_known CHECK (purpose IN ('invite', 'password_reset', 'mfa_reset')),
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  login_name text,
  display_name text,
  email text,
  role text CONSTRAINT user_invites_role_known CHECK (role IN ('administrator', 'investigator', 'viewer')),
  token_hash bytea NOT NULL CONSTRAINT user_invites_token_is_a_hash CHECK (octet_length(token_hash) = 32),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT user_invites_token_unique UNIQUE (token_hash),
  CONSTRAINT user_invites_shape CHECK (CASE WHEN purpose = 'invite' THEN user_id IS NULL AND login_name IS NOT NULL AND display_name IS NOT NULL AND role IS NOT NULL ELSE user_id IS NOT NULL END)
);

CREATE UNIQUE INDEX user_invites_one_open_per_name ON user_invites (login_name) WHERE purpose = 'invite' AND used_at IS NULL AND revoked_at IS NULL;
