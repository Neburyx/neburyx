import type { AuditEvent, AuditWriteOptions } from '@neburyx/contracts';
import type { AuditStore } from '../audit/store-sink.js';

export interface MemoryAuditStore extends AuditStore {
  readonly events: AuditEvent[];
  /** While set, every write rejects (as the store's sink does, with a fixed error) and nothing is kept. */
  failWrites: boolean;
  /** While set, the start-up probe fails. */
  failProbe: boolean;
}

/** A stand-in for the built-in audit store that keeps its events in memory, for a test that has no database. */
export function createMemoryAuditStore(): MemoryAuditStore {
  const store: MemoryAuditStore = {
    events: [],
    failWrites: false,
    failProbe: false,
    sink: {
      record(event: AuditEvent, _options?: AuditWriteOptions) {
        if (store.failWrites) return Promise.reject(new Error('the audit event could not be written'));
        store.events.push(event);
        return Promise.resolve();
      },
    },
    probe() {
      return store.failProbe ? Promise.reject(new Error('the audit store cannot take a write')) : Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
  return store;
}
