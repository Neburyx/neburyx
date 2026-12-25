import type { AuditEvent, AuditWriteOptions } from '@neburyx/contracts';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import type { AuditStore } from '../audit/store-sink.js';

export interface MemoryAuditStore extends AuditStore {
  /** Writes refused while `failWrites` was set. */
  refused: number;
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
    refused: 0,
    failProbe: false,
    sink: checkedAuditSink({
      record(event: AuditEvent, _options?: AuditWriteOptions) {
        if (store.failWrites) {
          store.refused += 1;
          return Promise.reject(new Error('the audit event could not be written'));
        }
        store.events.push(event);
        return Promise.resolve();
      },
    }),
    get ordinary() {
      return store.sink;
    },
    counts: () => ({ written: store.events.length, failed: store.refused, dropped: 0, queued: 0 }),
    counters: () => ({ written: store.events.length, refused: store.refused, saturated: 0, timedOut: 0, lateAcknowledged: 0, unknownCommit: 0, outstanding: 0, batches: 0 }),
    closeAdmission: () => undefined,
    probe() {
      return store.failProbe ? Promise.reject(new Error('the audit store cannot take a write')) : Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
  return store;
}
