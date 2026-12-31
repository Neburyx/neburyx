import type { SettingKey } from '@neburyx/contracts';

/** The words for a console setting, on its page and in the audit log. */
export const SETTING_NAMES: Readonly<Record<SettingKey, string>> = {
  'features.ask': 'Ask',
  'features.summary': 'AI case summary',
  'features.assistant': 'Investigation assistant',
};
