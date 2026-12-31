import type { DayRetentionSetting } from '@neburyx/contracts';

const daysOf = (days: number): string => (days === 1 ? '1 day' : `${days} days`);

export interface DayRetentionWords {
  readonly id: string;
  readonly label: string;
  /** The values the list offers, besides the one in force. */
  readonly choices: readonly number[];
  readonly unreadable: string;
}

export const EXPORT_WORDS: DayRetentionWords = {
  id: 'ai-retention-exports',
  label: 'Exports',
  choices: [1, 7, 14, 30, 90, 365],
  unreadable: 'The saved export retention cannot be read, so no export is made. It can be set in the mapping file.',
};

/** How long export files are kept and who decides it. */
export function DayRetentionRow({ words, setting }: { readonly words: DayRetentionWords; readonly setting: DayRetentionSetting }) {
  const { days, origin, changeable } = setting;
  if (days === null) {
    return (
      <p role="alert" className="ai-privacy-reason">
        {words.unreadable}
      </p>
    );
  }
  return (
    <>
      <div className="ai-privacy-retention">
        <label htmlFor={words.id}>{words.label}</label>
        <select id={words.id} value={days} disabled={!changeable} onChange={() => undefined}>
          {[...new Set([...words.choices, days])]
            .sort((a, b) => a - b)
            .map((value) => (
              <option key={value} value={value}>
                {daysOf(value)}
              </option>
            ))}
        </select>
      </div>
      {origin !== 'deployment' ? null : (
        <p className="ai-privacy-reason">
          Set in the deployment settings
          {setting.savedUnreadable ? '. The value saved here cannot be read.' : setting.saved === null ? '' : `. Saved here: ${daysOf(setting.saved)}, which applies when the deployment setting is removed.`}
        </p>
      )}
    </>
  );
}
