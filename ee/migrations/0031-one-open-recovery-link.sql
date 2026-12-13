-- One open recovery link per account: of two issued at once, the second ends the first. Rolled back by dropping the index.
CREATE UNIQUE INDEX user_invites_one_open_recovery ON user_invites (user_id) WHERE purpose <> 'invite' AND used_at IS NULL AND revoked_at IS NULL;
