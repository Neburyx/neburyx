import type { ExtensionTask } from '@neburyx/contracts';
import type { SessionStore } from './store.js';

/** Once a day, at an hour with little traffic. */
const DAILY = '23 3 * * *';

export function sessionCleanupTask(store: Pick<SessionStore, 'deleteDead'>): ExtensionTask {
  return {
    name: 'delete-dead-sessions',
    schedule: DAILY,
    run: async () => {
      await store.deleteDead();
    },
  };
}
