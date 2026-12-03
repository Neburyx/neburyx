import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { BroadcastChannel, type Worker } from 'node:worker_threads';
import { createCheckRunner, type CheckRunner, type HeavyCheck } from '@neburyx-kit/grounded-answers';
import { vi } from 'vitest';

/** Where a test's replacement checks are; the library's worker script loads them by this address. */
const WORKER_CHECKS = new URL('./worker-checks.mjs', import.meta.url).href;

/** Named in `worker-checks.mjs`, whose checks tell the test thread here that they have begun. */
const CHECK_STARTED_CHANNEL = 'neburyx-test-check-started';

/** Node publishes every worker thread it creates on this channel. */
const WORKER_CREATED_CHANNEL = 'worker_threads';

type Replacement = 'fails' | 'never';

export interface WorkerRunner {
  readonly runner: CheckRunner;
  /** How many times a check ran in place, not in a worker thread. */
  readonly inline: () => number;
  /** Settles when a replacement check has begun in a worker thread. */
  readonly started: Promise<void>;
  /** The worker threads started since the runner was made. */
  readonly workers: WorkerWatch;
}

interface ObservedWorker {
  /** Settles when the thread is running its script. */
  readonly online: Promise<void>;
  /** Settles when the thread has sent its first message: a check came to its end there. */
  readonly answered: Promise<void>;
  /** Settles when the thread has ended, however it ended. */
  readonly exited: Promise<void>;
}

export interface WorkerWatch {
  readonly observed: readonly ObservedWorker[];
  stop(): void;
}

const watches: WorkerWatch[] = [];

/** Ends every watch still open: a test calls it after each case, so that a later worker thread carries the listeners of this case's watch no longer. */
export function stopWorkerWatches(): void {
  for (const watch of watches.splice(0)) watch.stop();
}

/** Records every worker thread the process starts from now until `stop`. */
export function watchWorkers(release: () => void = () => undefined): WorkerWatch {
  const observed: ObservedWorker[] = [];
  const onCreated = (message: unknown): void => {
    if (typeof message !== 'object' || message === null || !('worker' in message)) return;
    const { worker } = message;
    if (!isWorker(worker)) return;
    observed.push({
      online: new Promise<void>((resolve) => worker.once('online', () => resolve())),
      answered: new Promise<void>((resolve) => worker.once('message', () => resolve())),
      exited: new Promise<void>((resolve) => worker.once('exit', () => resolve())),
    });
  };
  subscribe(WORKER_CREATED_CHANNEL, onCreated);
  const watch: WorkerWatch = { observed, stop: () => {
      unsubscribe(WORKER_CREATED_CHANNEL, onCreated);
      release();
    },
  };
  watches.push(watch);
  return watch;
}

const isWorker = (value: unknown): value is Worker => typeof value === 'object' && value !== null && 'threadId' in value && 'once' in value && typeof value.once === 'function';

/** A clock that is `stepMs` later at every read, so that any check measures `stepMs` and nothing else; returns what puts the real clock back. */
export function tickingClock(stepMs: number): () => void {
  let now = 0;
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => (now += stepMs));
  return () => spy.mockRestore();
}

/**
 * The library's runner with its own worker script, made to put every check in a worker thread: a first run is measured slower than the threshold on a clock the test moves, and a worker's own run, always over a threshold of zero, keeps every later check out there. Two workers may run at once, whatever the machine.
 * `replace` names a check of `worker-checks.mjs` the worker runs in place of the real check, or, given a function, which one for the call of that number (from 0): one that fails, or one that never answers.
 */
export async function workerRunner<Input, Output>(primer: { readonly check: HeavyCheck<Input, Output>; readonly input: Input }, replace?: Replacement | ((call: number) => Replacement | undefined)): Promise<WorkerRunner> {
  let now = 0;
  let inline = 0;
  let calls = 0;
  const runner = createCheckRunner({ thresholdMs: 0, maxWorkers: 2, clock: () => now });
  await runner.run({ ...primer.check, inline: (input) => ((now += 100), primer.check.inline(input)) }, primer.input, { timeoutMs: 10_000 });
  const channel = new BroadcastChannel(CHECK_STARTED_CHANNEL);
  channel.unref();
  const started = new Promise<void>((resolve) => {
    channel.onmessage = () => resolve();
  });
  const workers = watchWorkers(() => channel.close());
  const replacementOf = (call: number): Replacement | undefined => (typeof replace === 'function' ? replace(call) : replace);
  return {
    inline: () => inline,
    started,
    workers,
    runner: {
      run: (check, input, limits) => {
        const replacement = replacementOf(calls++);
        return runner.run({ ...check, inline: (value) => (inline++, check.inline(value)), ...(replacement === undefined ? {} : { module: { url: WORKER_CHECKS, exportName: replacement } }) }, input, limits);
      },
    },
  };
}
