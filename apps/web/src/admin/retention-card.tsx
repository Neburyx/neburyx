import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MIN_AUDIT_RETENTION_DAYS, type AuditRetentionSetting } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { ConfirmDialog } from '../lifecycle/confirm-dialog.js';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { useRetentionChoice, UnsavedRetention } from './retention-choice.js';

/** 90 and 180 days, then 1, 2, 3, 5 and 7 years. */
const CHOICES = [90, 180, 365, 730, 1095, 1825, 2555];
const DAY_MS = 86_400_000;

const daysOf = (days: number): string => `${days} days`;
const optionOf = (days: number): string => `${daysOf(days)} (minimum ${MIN_AUDIT_RETENTION_DAYS})`;

/** The day before which the next daily run can reach with this retention, in UTC: that run is up to a day away, and the day is named whole. The later of the server's time and this machine's, so a slow clock here names no earlier day. */
const cutOff = (days: number, asOf: string): string =>
  new Date(Math.max(Date.parse(asOf), Date.now()) + (2 - days) * DAY_MS).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

interface Props {
  readonly retention: AuditRetentionSetting;
  readonly reload: () => void;
  /** The other rows of the card. */
  readonly children?: ReactNode;
}

/** How long audit events are kept, who decides it, and the change of it. A shorter value is asked for twice, against the value it would replace. */
export function RetentionCard({ retention: read, reload, children }: Props) {
  const client = useApiClient();
  /** A shorter value being asked about, with the version it was asked against, which is the one it is sent with. */
  const [confirming, setConfirming] = useState<{ readonly value: number; readonly from: number }>();
  const asked = useRef(false);
  const select = useRef<HTMLSelectElement>(null);
  const { retention, unsaved, stale, saving, failed, busy, choose, discard, save } = useRetentionChoice({ read, valueOf: (held) => held.days, put: (body) => client.putAuditRetention(body), reload });
  const { days, origin, version, changeable } = retention;

  // back to the list once the dialog is gone: until then the page behind it takes no focus
  useEffect(() => {
    if (confirming === undefined && asked.current) select.current?.focus();
    asked.current = confirming !== undefined;
  }, [confirming]);

  /** Every send goes through here: what is shorter than the value in force on the version being sent is confirmed first. */
  function send(value: number) {
    if (busy.current || days === null) return;
    if (value < days) setConfirming({ value, from: version });
    else void save({ value, from: version });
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
            <select id="ai-retention-days" ref={select} value={shown} disabled={!changeable} aria-busy={saving} data-unsaved={unsaved === undefined ? undefined : true} onChange={(event) => choose(Number(event.target.value))}>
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
            <UnsavedRetention what="audit retention" was={daysOf(days)} refused={unsaved.refused === true && !stale} blocked={stale || saving} list={select} save={() => send(unsaved.value)} discard={discard} />
          )}
          {origin !== 'deployment' ? null : (
            <p className="ai-privacy-reason">
              Set in the deployment settings
              {retention.savedUnreadable ? '. The value saved here cannot be read.' : retention.saved === null ? '' : `. Saved here: ${daysOf(retention.saved)}, which applies when the deployment setting is removed.`}
            </p>
          )}
        </>
      )}
      {children}
      {confirming === undefined ? null : (
        <ConfirmDialog
          title={`Keep audit events for ${daysOf(confirming.value)}?`}
          confirmLabel="Shorten retention"
          busyLabel="Saving"
          busy={false}
          canConfirm
          initialFocus="cancel"
          onClose={() => setConfirming(undefined)}
          onConfirm={() => {
            setConfirming(undefined);
            void save(confirming);
          }}
        >
          <p>
            From the next daily run, audit events and saved-pattern history from before {cutOff(confirming.value, retention.asOf)} can be removed and cannot be brought back. Audit events are removed by whole months, after a month ends.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
