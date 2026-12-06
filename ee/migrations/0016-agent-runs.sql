-- The record of an agent run: who started it, on which investigation and source, the policy, mask and mapping version it was bound to, its state and cause, the limits in force, what it used, and the owner and lease that keep one process in charge of it. Identifiers, enums, versions, times and counts only: never an entity value, a property value, a title, a question or a free text. The steps column holds the authorized element references of the steps; the step summary holds one entry per step key of the plan, in order, with a state and an optional count. A run is removed with its investigation. One run in progress (running or waiting) per person, enforced by the unique index below. Rolled back by dropping the table: only short-lived run rows are lost, never audit events.
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  investigation_id uuid NOT NULL REFERENCES investigations (id) ON DELETE CASCADE,
  source_id text NOT NULL,
  mask boolean NOT NULL,
  policy_version text NOT NULL,
  mapping_version text NOT NULL,
  plan_version text NOT NULL,
  state text NOT NULL CONSTRAINT agent_runs_state_known CHECK (state IN ('running', 'waiting', 'finished', 'found-nothing', 'cancelled', 'failed', 'limit-reached')),
  cause text CONSTRAINT agent_runs_cause_known CHECK (cause IS NULL OR cause IN ('cancelled-by-user', 'access-lost', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size')),
  closing_state text CONSTRAINT agent_runs_closing_state_known CHECK (closing_state IS NULL OR closing_state IN ('finished', 'found-nothing', 'cancelled', 'failed', 'limit-reached')),
  closing_cause text CONSTRAINT agent_runs_closing_cause_known CHECK (closing_cause IS NULL OR closing_cause IN ('cancelled-by-user', 'access-lost', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size')),
  limit_reads integer NOT NULL CHECK (limit_reads > 0),
  limit_time_ms integer NOT NULL CHECK (limit_time_ms > 0),
  limit_steps integer NOT NULL CHECK (limit_steps > 0),
  limit_rows integer NOT NULL CHECK (limit_rows > 0),
  limit_references integer NOT NULL CHECK (limit_references > 0),
  usage_reads integer NOT NULL DEFAULT 0 CHECK (usage_reads >= 0),
  usage_steps integer NOT NULL DEFAULT 0 CHECK (usage_steps >= 0),
  usage_rows integer NOT NULL DEFAULT 0 CHECK (usage_rows >= 0),
  usage_refused_steps integer NOT NULL DEFAULT 0 CHECK (usage_refused_steps >= 0),
  usage_model_calls integer NOT NULL DEFAULT 0 CHECK (usage_model_calls >= 0),
  completed_calls integer NOT NULL DEFAULT 0 CHECK (completed_calls >= 0),
  released boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  ended_at timestamptz,
  expires_at timestamptz,
  owner_id text,
  lease_until timestamptz,
  cancel_requested boolean NOT NULL DEFAULT false,
  wait_started_at timestamptz,
  wait_expires_at timestamptz,
  waited_ms bigint NOT NULL DEFAULT 0 CHECK (waited_ms >= 0),
  wait_decision text CONSTRAINT agent_runs_wait_decision_known CHECK (wait_decision IS NULL OR wait_decision IN ('confirm', 'decline', 'lapse', 'cancel')),
  step_summary jsonb NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  leads jsonb,
  close_logged boolean NOT NULL DEFAULT false,
  expiry_logged boolean NOT NULL DEFAULT false,
  expiry_claim_until timestamptz
);

CREATE UNIQUE INDEX agent_runs_one_in_progress_per_person ON agent_runs (user_id) WHERE state IN ('running', 'waiting');
CREATE INDEX agent_runs_by_investigation ON agent_runs (investigation_id);
CREATE INDEX agent_runs_by_lease ON agent_runs (lease_until) WHERE state IN ('running', 'waiting') OR released = false;

-- What survives the removal of a run's row: its ID and the time its grace is counted from (a run in progress: when its lease last held; an ended run: its end and one lease of 15 seconds, the anchor the verifier uses), nothing else, so a start with no closing event can still be judged (a row with neither time leaves the removal itself, so the grace never starts before it) against the lease and the audit grace after the row is gone. Written by the trigger for every removal (expiry, a closed or deleted investigation, a row never released) and pruned after thirty days.
CREATE TABLE agent_run_tombstones (
  run_id uuid PRIMARY KEY,
  last_held_at timestamptz NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_run_tombstones_by_removal ON agent_run_tombstones (removed_at);

CREATE FUNCTION agent_runs_leave_tombstone() RETURNS trigger AS $$
BEGIN
  INSERT INTO agent_run_tombstones (run_id, last_held_at) VALUES (OLD.id, COALESCE(CASE WHEN OLD.state IN ('running', 'waiting') THEN OLD.lease_until ELSE COALESCE(OLD.ended_at, OLD.lease_until) + interval '15 seconds' END, now())) ON CONFLICT (run_id) DO NOTHING;
  DELETE FROM agent_run_tombstones WHERE removed_at < now() - interval '30 days';
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER agent_runs_tombstone BEFORE DELETE ON agent_runs FOR EACH ROW EXECUTE FUNCTION agent_runs_leave_tombstone();
