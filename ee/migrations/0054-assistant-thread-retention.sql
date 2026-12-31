-- A close or an archive can keep the chats: the application says so for one investigation, for one transaction, by setting neburyx.keep_assistant_threads to its id. Every other path clears, a delete clears whatever the setting holds, and clearing now also empties the text of the model calls of the investigation's runs, as Clear chat does for one person's; the run and call rows, their counts and statuses stay. Waiting confirmations go and the clearing count moves either way. Rolled back by restoring the function of 0009 and dropping the index.
CREATE OR REPLACE FUNCTION assistant_clear_threads() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL) OR current_setting('neburyx.keep_assistant_threads', true) IS DISTINCT FROM NEW.id::text THEN
    INSERT INTO assistant_thread_clears (investigation_id, user_id, cleared_at)
      SELECT investigation_id, user_id, clock_timestamp() FROM assistant_threads WHERE investigation_id = NEW.id
      ON CONFLICT (investigation_id, user_id) DO UPDATE SET cleared_at = EXCLUDED.cleared_at;
    DELETE FROM assistant_threads WHERE investigation_id = NEW.id;
    UPDATE assistant_run_calls SET values_text = '', reply_text = NULL
      WHERE run_id IN (SELECT id FROM assistant_runs WHERE investigation_id = NEW.id);
  END IF;
  DELETE FROM assistant_pending_confirmations WHERE investigation_id = NEW.id;
  INSERT INTO assistant_investigation_epochs (investigation_id, epoch) VALUES (NEW.id, 1)
    ON CONFLICT (investigation_id) DO UPDATE SET epoch = assistant_investigation_epochs.epoch + 1;
  RETURN NEW;
END;
$$;

CREATE INDEX assistant_runs_by_investigation ON assistant_runs (investigation_id);
