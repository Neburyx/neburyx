import { useRef, useState } from 'react';
import { MIN_AUDIT_RETENTION_DAYS, type AuditRetentionSetting } from '@neburyx/contracts';
import { isServerFailure, type ApiFailure } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { ConfirmDialog } from '../lifecycle/confirm-dialog.js';
import { useShellData } from '../shell/shell-data.js';
import { ChangedElsewhere } from './changed-elsewhere.js';

/** 90 and 180 days, then 1, 2, 3, 5 and 7 years. */
const CHOICES = [90, 180, 365, 730, 1095, 1825, 2555];
const DAY_MS = 86_400_000;

const daysOf = (days: number): string => `${days} days`;
const optionOf = (days: number): string => `${daysOf(days)} (minimum ${MIN_AUDIT_RETENTION_DAYS})`;

/** The day a removal of this retention reaches back to, in UTC. */
const cutOff = (days: number, now: number): string => new Date(now - days * DAY_MS).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

interface Choice {
  readonly value: number;
  /** The version it was chosen on: a newer one in the answer means the newest has been read. */
  readonly from: number;
}

interface Props {
  readonly retention: AuditRetentionSetting;
  readonly reload: () => void;
}

/** How long audit events are kept, who decides it, and the change of it. A shorter value is asked for twice, against the value it would replace. */
export function RetentionCard({ retention: read, reload }: Props) {
  const client = useApiClient();
  const { refuseAdminRead } = useShellData();
  const [saved, setSaved] = useState<AuditRetentionSetting>();
  const [choice, setChoice] = useState<Choice>();
  const [confirming, setConfirming] = useState<number>();
  const [failed, setFailed] = useState<{ readonly value: number; readonly failure: ApiFailure }>();
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const select = useRef<HTMLSelectElement>(null);
  // what a save answered stands until a read of the settings holds it or something newer
  const retention = saved !== undefined && saved.version > read.version ? saved : read;
  const { days, origin, version, changeable } = retention;
  // a choice that the newest version already holds, or that can no longer be saved, is gone
  const unsaved = choice !== undefined && changeable && !(version > choice.from && days === choice.value) ? choice : undefined;
  if (choice !== undefined && unsaved === undefined) setChoice(undefined);
  const stale = unsaved !== undefined && version <= unsaved.from;

  async function save(value: number) {
    // one save at a time: a second one while it runs sends nothing
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailed(undefined);
    const result = await client.putAuditRetention({ value, expectedVersion: version });
    busy.current = false;
    setSaving(false);
    if (result.ok) {
      setSaved(result.value);
      setChoice(undefined);
      reload();
      return;
    }
    const { failure } = result;
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
    else if (isServerFailure(failure) && failure.code === 'CONFLICT' && failure.details?.reason === undefined) setChoice({ value, from: version });
    else {
      setFailed({ value, failure });
      // the change may have been made or refused for something that is different now
      reload();
    }
  }

  /** Every send goes through here: what is shorter than the value in force on the version being sent is confirmed first. */
  function send(value: number) {
    if (busy.current || days === null) return;
    if (value < days) setConfirming(value);
    else void save(value);
  }

  // the control pressed leaves the page, so the focus goes to the list
  const focusList = () => select.current?.focus();
  const shown = unsaved?.value ?? days;
  return (
    <section className="ai-privacy-card" aria-labelledby="ai-retention-title">
      {stale ? (
        <ChangedElsewhere
          className="ai-privacy-retention-conflict"
          text="Someone else changed the audit retention since you opened it. Reload to see their value; your choice is kept below."
          onReload={() => (focusList(), reload())}
        />
      ) : null}
      <h2 id="ai-retention-title">Retention</h2>
      {failed === undefined ? null : <FailureBox failure={failed.failure} prefix="Could not save the setting. " retry={{ name: RETRY_NAMES.saveSetting, run: () => send(failed.value) }} />}
      {days === null || shown === null ? (
        <p role="alert" className="ai-privacy-reason">
          The saved audit retention cannot be read, so nothing is removed by age. It can be set in the deployment settings.
        </p>
      ) : (
        <>
          <div className="ai-privacy-retention">
            <label htmlFor="ai-retention-days">Audit events</label>
            <select id="ai-retention-days" ref={select} value={shown} disabled={!changeable} aria-busy={saving} data-unsaved={unsaved === undefined ? undefined : true} onChange={(event) => send(Number(event.target.value))}>
              {[...new Set([...CHOICES, days, shown])]
                .sort((a, b) => a - b)
                .map((value) => (
                  <option key={value} value={value}>
                    {optionOf(value)}
                  </option>
                ))}
            </select>
            <span role="status">{saving ? 'Saving…' : ''}</span>
          </div>
          {unsaved === undefined ? null : (
            <>
              <p className="ai-privacy-reason">Your unsaved value · was {daysOf(days)}</p>
              <div className="ai-privacy-actions">
                <button type="button" className="primary" aria-disabled={stale || saving} onClick={() => (stale ? undefined : (focusList(), send(unsaved.value)))}>
                  Save changes
                </button>
                <button type="button" className="secondary" onClick={() => (focusList(), setChoice(undefined))}>
                  Discard
                </button>
              </div>
            </>
          )}
          {origin !== 'deployment' ? null : (
            <p className="ai-privacy-reason">
              Set in the deployment settings
              {retention.savedUnreadable ? '. The value saved here cannot be read.' : retention.saved === null ? '' : `. Saved here: ${daysOf(retention.saved)}, which applies when the deployment setting is removed.`}
            </p>
          )}
        </>
      )}
      {confirming === undefined ? null : (
        <ConfirmDialog
          title={`Keep audit events for ${daysOf(confirming)}?`}
          confirmLabel="Shorten retention"
          busyLabel="Saving"
          busy={false}
          canConfirm
          initialFocus="cancel"
          onClose={() => setConfirming(undefined)}
          onConfirm={() => {
            setConfirming(undefined);
            focusList();
            void save(confirming);
          }}
        >
          <p>
            Audit events and saved-pattern history from before {cutOff(confirming, Date.now())} are removed from the next daily run and cannot be brought back. Audit events are removed by whole months, after a month ends.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
