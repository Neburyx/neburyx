-- A close or an archive can keep the chats: the application says so for one investigation, for one transaction, by setting neburyx.keep_assistant_threads to its id. Every other path clears, a delete clears whatever the setting holds, and clearing now also empties the text of the model calls of the investigation's runs, as Clear chat does for one person's; the run and call rows, their counts and statuses stay. Waiting confirmations go and the clearing count moves either way. A close that keeps marks the investigation, so that the application can remove what was kept once the rule says clear; what was closed before this migration has no mark and is left to the retention of run records. Going back with the script of docs/audit-storage.md keeps all of it and takes this migration out of the history, so this adds only what is missing. Dropping it by hand means restoring the function of 0009 and dropping the two functions, the table and the index.
CREATE TABLE IF NOT EXISTS assistant_kept_investigations (
  investigation_id uuid PRIMARY KEY REFERENCES investigations (id) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION assistant_clear_threads() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL) OR current_setting('neburyx.keep_assistant_threads', true) IS DISTINCT FROM NEW.id::text THEN
    INSERT INTO assistant_thread_clears (investigation_id, user_id, cleared_at)
      SELECT investigation_id, user_id, clock_timestamp() FROM assistant_threads WHERE investigation_id = NEW.id
      ON CONFLICT (investigation_id, user_id) DO UPDATE SET cleared_at = EXCLUDED.cleared_at;
    DELETE FROM assistant_threads WHERE investigation_id = NEW.id;
    UPDATE assistant_run_calls SET values_text = '', reply_text = NULL
      WHERE run_id IN (SELECT id FROM assistant_runs WHERE investigation_id = NEW.id);
    DELETE FROM assistant_kept_investigations WHERE investigation_id = NEW.id;
  ELSE
    INSERT INTO assistant_kept_investigations (investigation_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  DELETE FROM assistant_pending_confirmations WHERE investigation_id = NEW.id;
  INSERT INTO assistant_investigation_epochs (investigation_id, epoch) VALUES (NEW.id, 1)
    ON CONFLICT (investigation_id) DO UPDATE SET epoch = assistant_investigation_epochs.epoch + 1;
  RETURN NEW;
END;
$$;

CREATE INDEX IF NOT EXISTS assistant_runs_by_investigation ON assistant_runs (investigation_id);

-- The closed and archived investigations for which something kept is still stored.
CREATE OR REPLACE FUNCTION assistant_waiting_kept_chats() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT k.investigation_id FROM assistant_kept_investigations k
    JOIN investigations i ON i.id = k.investigation_id
   WHERE i.status <> 'open'
     AND (EXISTS (SELECT 1 FROM assistant_threads t WHERE t.investigation_id = k.investigation_id)
       OR EXISTS (SELECT 1 FROM assistant_runs r JOIN assistant_run_calls c ON c.run_id = r.id
                   WHERE r.investigation_id = k.investigation_id AND (c.values_text <> '' OR c.reply_text IS NOT NULL)))
$$;

-- Removes what was kept of at most `batch` investigations, as a close under the clearing rule would have, and answers for how many something was removed. The caller holds the exclusive lock of the rule and has read in the same transaction that it clears.
CREATE OR REPLACE FUNCTION assistant_remove_kept_chats(batch integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  threads integer;
  calls integer;
  removed integer := 0;
BEGIN
  FOR target IN
    -- the row lock holds off a reopening, and the status is read again under it
    SELECT i.id FROM investigations i
     WHERE i.id IN (SELECT assistant_waiting_kept_chats()) AND i.status <> 'open'
     ORDER BY i.id LIMIT batch FOR UPDATE OF i
  LOOP
    INSERT INTO assistant_thread_clears (investigation_id, user_id, cleared_at)
      SELECT investigation_id, user_id, clock_timestamp() FROM assistant_threads WHERE investigation_id = target
      ON CONFLICT (investigation_id, user_id) DO UPDATE SET cleared_at = EXCLUDED.cleared_at;
    DELETE FROM assistant_threads WHERE investigation_id = target;
    GET DIAGNOSTICS threads = ROW_COUNT;
    UPDATE assistant_run_calls SET values_text = '', reply_text = NULL
      WHERE run_id IN (SELECT id FROM assistant_runs WHERE investigation_id = target) AND (values_text <> '' OR reply_text IS NOT NULL);
    GET DIAGNOSTICS calls = ROW_COUNT;
    DELETE FROM assistant_kept_investigations WHERE investigation_id = target;
    IF threads + calls > 0 THEN
      INSERT INTO assistant_investigation_epochs (investigation_id, epoch) VALUES (target, 1)
        ON CONFLICT (investigation_id) DO UPDATE SET epoch = assistant_investigation_epochs.epoch + 1;
      removed := removed + 1;
    END IF;
  END LOOP;
  RETURN removed;
END;
$$;
