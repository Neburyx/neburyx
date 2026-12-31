import { useRef } from 'react';
import type { DayRetentionKey, DayRetentionSetting } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { useRetentionChoice, UnsavedRetention } from './retention-choice.js';

export const daysOf = (days: number): string => (days === 1 ? '1 day' : `${days} days`);

export interface DayRetentionWords {
  readonly key: DayRetentionKey;
  readonly id: string;
  readonly label: string;
  /** What is changed, as a sentence names it. */
  readonly what: string;
  /** The values the list offers, besides the one in force. */
  readonly choices: readonly number[];
  readonly applies: string;
  readonly unreadable: string;
}

export const EXPORT_WORDS: DayRetentionWords = {
  key: 'retention.exports_days',
  id: 'ai-retention-exports',
  label: 'Exports',
  what: 'export retention',
  choices: [1, 7, 14, 30, 90, 365],
  applies: 'Applies to exports made from now on.',
  unreadable: 'The saved export retention cannot be read, so no export is made. It can be set in the mapping file.',
};

export const DELETED_WORDS: DayRetentionWords = {
  key: 'retention.deleted_investigations_days',
  id: 'ai-retention-deleted',
  label: 'Deleted investigations',
  what: 'deleted investigation retention',
  choices: [7, 14, 30, 60, 90, 180, 365],
  applies: 'Applies to deletions made from now on, of investigations and of saved patterns.',
  unreadable: 'The saved deleted investigation retention cannot be read, so nothing is deleted. It can be set in the mapping file.',
};

interface Props {
  readonly words: DayRetentionWords;
  readonly setting: DayRetentionSetting;
  readonly reload: () => void;
}

/** How long something is kept, who decides it, and the change of it. Nothing already made or deleted changes, so no change is asked for twice. */
export function DayRetentionRow({ words, setting: read, reload }: Props) {
  const client = useApiClient();
  const list = useRef<HTMLSelectElement>(null);
  const { retention, unsaved, stale, saving, failed, choose, discard, save } = useRetentionChoice({ read, valueOf: (held) => held.days, put: (body) => client.putDayRetention(words.key, body), reload });
  const { days, origin, version, changeable } = retention;
  const shown = unsaved?.value ?? days;
  return (
    <div className="ai-privacy-retention-row">
      {stale ? (
        <ChangedElsewhere
          className="ai-privacy-retention-conflict"
          text={`Someone else changed the ${words.what} since you opened it. Reload to see their value; your choice is kept below.`}
          onReload={() => (list.current?.focus(), reload())}
        />
      ) : null}
      {failed === undefined ? null : <FailureBox failure={failed.failure} prefix="Could not save the setting. " retry={{ name: RETRY_NAMES.saveSetting, run: () => void save({ value: failed.value, from: version }) }} />}
      {days === null || shown === null ? (
        <p role="alert" className="ai-privacy-reason">
          {words.unreadable}
        </p>
      ) : (
        <>
          <div className="ai-privacy-retention">
            <label htmlFor={words.id}>{words.label}</label>
            <select id={words.id} ref={list} value={shown} disabled={!changeable} aria-busy={saving} aria-describedby={`${words.id}-applies`} data-unsaved={unsaved === undefined ? undefined : true} onChange={(event) => choose(Number(event.target.value))}>
              {[...new Set([...words.choices, days, shown])]
                .sort((a, b) => a - b)
                .map((value) => (
                  <option key={value} value={value}>
                    {daysOf(value)}
                  </option>
                ))}
            </select>
            <span role="status">{saving ? 'Saving…' : ''}</span>
          </div>
          <p id={`${words.id}-applies`} className="ai-privacy-reason">
            {words.applies}
          </p>
          {unsaved === undefined ? null : (
            <UnsavedRetention what={words.what} was={daysOf(days)} refused={unsaved.refused === true && !stale} blocked={stale || saving} list={list} save={() => void save({ value: unsaved.value, from: version })} discard={discard} />
          )}
          {origin !== 'deployment' ? null : (
            <p className="ai-privacy-reason">
              Set in the deployment settings
              {retention.savedUnreadable ? '. The value saved here cannot be read.' : retention.saved === null ? '' : `. Saved here: ${daysOf(retention.saved)}, which applies when the deployment setting is removed.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
