import { SETTING_KEYS, type AdminSetting, type AiStatusResponse, type SettingBlocker, type SettingKey } from '@neburyx/contracts';
import type { SavedSettings } from '../db/settings-repository.js';
import type { AiEnablement } from '../profile/ai-enablement.js';

type AiFeature = 'ask' | 'summary' | 'assistant';

const FEATURE_OF: Readonly<Record<SettingKey, AiFeature>> = {
  'features.ask': 'ask',
  'features.summary': 'summary',
  'features.assistant': 'assistant',
};

export interface SettingContext {
  /** What the environment says, which pins a feature it turns off. */
  readonly enablement: AiEnablement;
  /** What the extension can do with the environment alone, before any saved value. */
  readonly configured: AiStatusResponse;
  readonly saved: SavedSettings;
}

export function settingState(key: SettingKey, context: SettingContext): AdminSetting {
  const feature = FEATURE_OF[key];
  const saved = context.saved[key];
  const { providerConfigured } = context.enablement;
  // the environment's switches are read only where a provider key is set
  const pinned = providerConfigured && !context.enablement[feature];
  const configured = context.configured[feature].available;
  const on = !pinned && saved?.value !== false;
  const reason: SettingBlocker | null = pinned ? 'deployment' : !providerConfigured ? 'no-provider' : !configured ? 'not-configured' : on ? null : 'console';
  return {
    key,
    on,
    available: reason === null,
    reason,
    origin: pinned ? 'deployment' : saved === undefined ? 'default' : 'console',
    changeable: reason === null || reason === 'console',
    version: saved?.version ?? 1,
    saved: saved?.value ?? null,
  };
}

export function settingStates(context: SettingContext): AdminSetting[] {
  return SETTING_KEYS.map((key) => settingState(key, context));
}
