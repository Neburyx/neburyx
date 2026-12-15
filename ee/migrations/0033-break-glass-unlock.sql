-- When `neburyx admin break-glass unlock` last ran: the sign-in limits forget what was tried before it.
-- Rolling back drops the column: only the times of past unlocks are lost.
ALTER TABLE local_credentials ADD COLUMN throttle_cleared_at timestamptz;
