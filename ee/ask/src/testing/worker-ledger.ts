import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Worker } from 'node:worker_threads';

const WORKER_CREATED_CHANNEL = 'worker_threads';

export interface WorkerLedger {
  /** Worker threads alive now, by the events of their creation and their exit. */
  readonly live: () => number;
  /** The most worker threads alive at once since the ledger was made. */
  readonly peak: () => number;
  /** Settles when at least `count` worker threads are alive at once. */
  readonly whenLive: (count: number) => Promise<void>;
  /** Settles when no worker thread is alive. */
  readonly whenIdle: () => Promise<void>;
  readonly stop: () => void;
}

const isWorker = (value: unknown): value is Worker => typeof value === 'object' && value !== null && 'threadId' in value && 'once' in value && typeof value.once === 'function';

/** Counts the worker threads the process starts and ends from the events Node publishes for them, so a test waits on a thread's creation or exit and never samples a count or sleeps. */
export function workerLedger(): WorkerLedger {
  let live = 0;
  let peak = 0;
  const waiting: { readonly count: number; readonly resolve: () => void }[] = [];
  const settle = (): void => {
    for (const entry of waiting.filter((held) => (held.count === 0 ? live === 0 : live >= held.count))) {
      waiting.splice(waiting.indexOf(entry), 1);
      entry.resolve();
    }
  };
  const onCreated = (message: unknown): void => {
    if (typeof message !== 'object' || message === null || !('worker' in message) || !isWorker(message.worker)) return;
    live += 1;
    peak = Math.max(peak, live);
    message.worker.once('exit', () => {
      live -= 1;
      settle();
    });
    settle();
  };
  subscribe(WORKER_CREATED_CHANNEL, onCreated);
  const until = (count: number): Promise<void> => (count === 0 ? live === 0 : live >= count) ? Promise.resolve() : new Promise<void>((resolve) => void waiting.push({ count, resolve }));
  return { live: () => live, peak: () => peak, whenLive: until, whenIdle: () => until(0), stop: () => unsubscribe(WORKER_CREATED_CHANNEL, onCreated) };
}
