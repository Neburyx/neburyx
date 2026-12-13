-- The secrets of local accounts, kept apart from users so that ordinary reads of people never touch them.
-- Rolling back drops the table: every local account then needs a new password and authenticator.
CREATE TABLE local_credentials (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  totp_secret bytea NOT NULL,
  totp_enrolled_at timestamptz,
  totp_last_step bigint,
  failed_attempts integer NOT NULL DEFAULT 0 CONSTRAINT local_credentials_attempts_not_negative CHECK (failed_attempts >= 0),
  locked_until timestamptz,
  password_changed_at timestamptz NOT NULL,
  credential_version integer NOT NULL DEFAULT 1
);
