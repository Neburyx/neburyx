import { createCheckRunner, type CheckRunner, type HeavyCheck } from '@neburyx-kit/grounded-answers';

/** Where a test's replacement checks are; the library's worker script loads them by this address. */
export const WORKER_CHECKS = new URL('./worker-checks.mjs', import.meta.url).href;

export interface WorkerRunner {
  readonly runner: CheckRunner;
  /** How many times a check ran in place, not in a worker thread. */
  readonly inline: () => number;
}

/**
 * The library's runner with its own worker script, made to put every check in a worker thread: a first run is measured slower than the threshold on a clock the test moves, and that is all the runner needs to send the next ones out.
 * `replace` names a check of `worker-checks.mjs` the worker runs in place of the real check: one that fails, or one that never answers.
 */
export async function workerRunner<Input, Output>(primer: { readonly check: HeavyCheck<Input, Output>; readonly input: Input }, replace?: 'fails' | 'never'): Promise<WorkerRunner> {
  let now = 0;
  let inline = 0;
  const runner = createCheckRunner({ thresholdMs: 1, clock: () => now });
  await runner.run({ ...primer.check, inline: (input) => ((now += 100), primer.check.inline(input)) }, primer.input, { timeoutMs: 10_000 });
  return {
    inline: () => inline,
    runner: {
      run: (check, input, limits) =>
        runner.run({ ...check, inline: (value) => (inline++, check.inline(value)), ...(replace === undefined ? {} : { module: { url: WORKER_CHECKS, exportName: replace } }) }, input, limits),
    },
  };
}
