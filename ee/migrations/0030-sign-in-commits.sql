-- One row that every step of a sign-in writes, so that each costs one commit whether or not an account was counted.
-- Rolled back by dropping the table.
CREATE TABLE sign_in_commits (
  only_row boolean PRIMARY KEY DEFAULT true CONSTRAINT sign_in_commits_one_row CHECK (only_row),
  written bigint NOT NULL DEFAULT 0
);
