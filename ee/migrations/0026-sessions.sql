-- Signed-in sessions, kept on the server so that one can be ended. The key is the SHA-256 of the token; the token itself is only in the browser's cookie, so a copy of this table signs nobody in. Rolled back by dropping the table: everyone is signed out.
CREATE TABLE sessions (
  id bytea PRIMARY KEY CONSTRAINT sessions_id_is_a_hash CHECK (octet_length(id) = 32),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX sessions_user_id ON sessions (user_id);
