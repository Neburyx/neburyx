import { useEffect, useRef, useState } from 'react';
import type { ThreadRetention, ThreadRetentionSetting } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { ConfirmDialog } from '../lifecycle/confirm-dialog.js';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { useRetentionChoice, UnsavedRetention } from './retention-choice.js';

export const THREAD_RULE_NAMES: Readonly<Record<ThreadRetention, string>> = { clear: 'Clear when the investigation closes', keep: 'Keep with the investigation' };

interface Props {
  readonly setting: ThreadRetentionSetting;
  readonly reload: () => void;
}

/** What a close does with the assistant's chats, who decides it, and the change of it. A change to clearing deletes what was kept, so it is asked for twice. */
export function ThreadRetentionRow({ setting: read, reload }: Props) {
  const client = useApiClient();
  /** The version the change to clearing was asked against, which is the one it is sent with. */
  const [confirming, setConfirming] = useState<number>();
  const asked = useRef(false);
  const list = useRef<HTMLSelectElement>(null);
  const { retention, unsaved, stale, saving, failed, busy, choose, discard, save } = useRetentionChoice({ read, valueOf: (held) => held.rule, put: (body) => client.putThreadRetention(body), reload });
  const { rule, origin, version, changeable } = retention;
  const shown = unsaved?.value ?? rule;

  // back to the list once the dialog is gone: until then the page behind it takes no focus
  useEffect(() => {
    if (confirming === undefined && asked.current) list.current?.focus();
    asked.current = confirming !== undefined;
  }, [confirming]);

  /** Every send goes through here. */
  function send(value: ThreadRetention) {
    if (busy.current || rule === null) return;
    if (value === 'clear' && rule === 'keep') setConfirming(version);
    else void save({ value, from: version });
  }

  return (
    <div className="ai-privacy-retention-row">
      {stale ? (
        <ChangedElsewhere
          className="ai-privacy-retention-conflict"
          text="Someone else changed the assistant thread retention since you opened it. Reload to see their value; your choice is kept below."
          onReload={() => (list.current?.focus(), reload())}
        />
      ) : null}
      {failed === undefined ? null : <FailureBox failure={failed.failure} prefix="Could not save the setting. " retry={{ name: RETRY_NAMES.saveSetting, run: () => send(failed.value) }} />}
      {rule === null || shown === null ? (
        <p role="alert" className="ai-privacy-reason">
          The saved assistant thread retention cannot be read, so no investigation can be closed or archived. It can be set in the deployment settings.
        </p>
      ) : (
        <>
          <div className="ai-privacy-retention">
            <label htmlFor="ai-retention-threads">Assistant threads</label>
            <select id="ai-retention-threads" ref={list} value={shown} disabled={!changeable} aria-busy={saving} aria-describedby={shown === 'keep' ? 'ai-retention-threads-applies' : undefined} data-unsaved={unsaved === undefined ? undefined : true} onChange={(event) => choose(event.target.value as ThreadRetention)}>
              {(Object.keys(THREAD_RULE_NAMES) as ThreadRetention[]).map((value) => (
                <option key={value} value={value}>
                  {THREAD_RULE_NAMES[value]}
                </option>
              ))}
            </select>
            <span role="status">{saving ? 'Saving…' : ''}</span>
          </div>
          {shown === 'keep' ? (
            <p id="ai-retention-threads-applies" className="ai-privacy-reason">
              Chats are kept only for investigations closed while this is chosen.
            </p>
          ) : null}
          {unsaved === undefined ? null : (
            <UnsavedRetention what="assistant thread retention" was={THREAD_RULE_NAMES[rule]} refused={unsaved.refused === true && !stale} blocked={stale || saving} list={list} save={() => send(unsaved.value)} discard={discard} />
          )}
          {origin !== 'deployment' ? null : (
            <p className="ai-privacy-reason">
              Set in the deployment settings
              {retention.savedUnreadable ? '. The value saved here cannot be read.' : retention.saved === null ? '' : `. Saved here: ${THREAD_RULE_NAMES[retention.saved]}, which applies when the deployment setting is removed.`}
            </p>
          )}
        </>
      )}
      {confirming === undefined ? null : (
        <ConfirmDialog
          title="Clear assistant chats at a close?"
          confirmLabel="Delete kept chats"
          busyLabel="Saving"
          busy={false}
          canConfirm
          initialFocus="cancel"
          onClose={() => setConfirming(undefined)}
          onConfirm={() => {
            setConfirming(undefined);
            void save({ value: 'clear', from: confirming });
          }}
        >
          <p>Chats kept for closed and archived investigations will be deleted now and cannot be restored.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
