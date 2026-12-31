import type { SettingBlocker } from '@neburyx/contracts';

export { SETTING_NAMES } from '@neburyx/contracts';

export const BLOCKERS: Readonly<Record<SettingBlocker, string>> = {
  deployment: 'Turned off in the deployment settings',
  'no-provider': 'No model provider is configured',
  'not-configured': 'Not fully set up in the deployment settings',
  console: 'Turned off here',
};
