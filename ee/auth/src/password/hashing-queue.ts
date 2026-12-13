export interface HashingLimits {
  readonly atOnce: number;
  readonly waiting: number;
  readonly waitMs: number;
}

/** @public read by the test of the limits */
export const HASHING_LIMITS: HashingLimits = { atOnce: 4, waiting: 16, waitMs: 5000 };

/** @public what a caller of the queue is answered */
export type Queued<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: 'busy' | 'cancelled' };

export interface HashingQueue {
  /** Runs the work when it has one of the places; it is not started when too many wait, the wait ends or the caller has gone. */
  run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<Queued<T>>;
}

type Turn = 'go' | 'busy' | 'cancelled';

export function createHashingQueue(limits: HashingLimits = HASHING_LIMITS): HashingQueue {
  let running = 0;
  const waiting: Array<() => void> = [];

  const release = (): void => {
    const next = waiting.shift();
    // a place handed to the next in line stays taken
    if (next === undefined) running -= 1;
    else next();
  };

  const turn = (signal?: AbortSignal): Promise<Turn> => {
    if (signal?.aborted === true) return Promise.resolve('cancelled');
    if (running < limits.atOnce) {
      running += 1;
      return Promise.resolve('go');
    }
    if (waiting.length >= limits.waiting) return Promise.resolve('busy');
    return new Promise((resolve) => {
      const leave = (outcome: Turn): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(outcome);
      };
      const start = (): void => leave('go');
      const giveUp = (outcome: Turn): void => {
        waiting.splice(waiting.indexOf(start), 1);
        leave(outcome);
      };
      const cancel = (): void => giveUp('cancelled');
      const timer = setTimeout(() => giveUp('busy'), limits.waitMs);
      signal?.addEventListener('abort', cancel, { once: true });
      waiting.push(start);
    });
  };

  return {
    async run(work, signal) {
      const outcome = await turn(signal);
      if (outcome !== 'go') return { ok: false, reason: outcome };
      try {
        return { ok: true, value: await work() };
      } finally {
        release();
      }
    },
  };
}
