import type { AiFeature } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { SettingsStore } from '../db/settings-repository.js';
import { FEATURE_OF } from './state.js';

/** Why a feature the environment leaves on is off now: the console turned it off, or what the console saved cannot be read. */
export type SwitchedOff = 'ai-off' | 'settings-unavailable';

/** What the console says of the features now: read on every call and kept nowhere, so a change holds from the next look on every copy of the application. */
export type SwitchLook = (features: readonly AiFeature[]) => Promise<SwitchedOff | undefined>;

export function createSwitchLook(store: Pick<SettingsStore, 'readSettings'>, logger: Pick<FastifyBaseLogger, 'warn'>): SwitchLook {
  return async (features) => {
    let saved;
    try {
      saved = await store.readSettings();
    } catch (error) {
      logger.warn({ event: 'settings.unreadable', cause: error instanceof Error ? error.name : 'unknown' }, 'the saved settings could not be read, so the feature is refused');
      return 'settings-unavailable';
    }
    const off = Object.entries(saved).some(([key, setting]) => setting.value === false && features.includes(FEATURE_OF[key as keyof typeof FEATURE_OF]));
    return off ? 'ai-off' : undefined;
  };
}
