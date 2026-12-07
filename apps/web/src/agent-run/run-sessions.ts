import type { ApiClient } from '../api/client.js';
import { createRunSession, type RunMemory, type RunSession, type Timers } from './run-session.js';

/** Where a run ID is kept between reloads of the page: the browser's session storage, or a stand-in in a test. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STORAGE_PREFIX = 'neburyx.agent-run';
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The key of the run ID of one person and one investigation, so a run is never shown to another person or on another investigation. */
export const runMemoryKey = (principalId: string, investigationId: string): string => `${STORAGE_PREFIX}:${encodeURIComponent(principalId)}:${encodeURIComponent(investigationId)}`;

/** The run ID kept for one person and one investigation; anything stored that is not a run ID is dropped. A storage that refuses is treated as empty: a reload then shows the ready view. */
export function storedRunMemory(storage: KeyValueStorage, principalId: string, investigationId: string): RunMemory {
  const key = runMemoryKey(principalId, investigationId);
  return {
    read() {
      try {
        const value = storage.getItem(key);
        return value !== null && RUN_ID.test(value) ? value : undefined;
      } catch {
        return undefined;
      }
    },
    write(runId) {
      try {
        storage.setItem(key, runId);
      } catch {
        // a storage that is full or refused keeps nothing; the run is still followed until the page is left
      }
    },
    clear() {
      try {
        storage.removeItem(key);
      } catch {
        // nothing was kept
      }
    },
  };
}

export interface RunSessions {
  /** The session of this person and investigation, made when first asked for. Asking for another drops the one before: its polls stop and its remembered run goes. */
  sessionFor(principalId: string, investigationId: string): RunSession;
  /** The session of this person and investigation if it is the one held; makes nothing and drops nothing. */
  heldFor(principalId: string, investigationId: string): RunSession | undefined;
  /** Called each time the session held changes. */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export interface RunSessionsOptions {
  readonly client: ApiClient;
  readonly storage: KeyValueStorage;
  readonly timers: Timers;
  readonly newKey: () => string;
}

/** The one run session of the page: one person, one investigation at a time. */
export function createRunSessions(options: RunSessionsOptions): RunSessions {
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  let held: { readonly principalId: string; readonly investigationId: string; readonly session: RunSession; readonly memory: RunMemory } | undefined;
  return {
    sessionFor(principalId, investigationId) {
      if (held !== undefined && held.principalId === principalId && held.investigationId === investigationId) return held.session;
      if (held !== undefined) {
        held.session.dispose();
        held.memory.clear();
      }
      const memory = storedRunMemory(options.storage, principalId, investigationId);
      const session = createRunSession({ client: options.client, investigationId, memory, timers: options.timers, newKey: options.newKey });
      held = { principalId, investigationId, session, memory };
      session.open();
      changed();
      return session;
    },
    heldFor: (principalId, investigationId) => (held !== undefined && held.principalId === principalId && held.investigationId === investigationId ? held.session : undefined),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      held?.session.dispose();
      held = undefined;
      changed();
    },
  };
}
