import { BroadcastChannel } from 'node:worker_threads';

/** Where a replacement check tells the test thread that it has begun; the name is `CHECK_STARTED_CHANNEL` of `worker-runner.ts`. */
const started = new BroadcastChannel('neburyx-test-check-started');

/** Checks a test puts in place of the real one to see how a worker that fails or never answers is told: loaded by the library's worker script. */
export function fails() {
  started.postMessage('fails');
  started.close();
  throw new Error('the check failed');
}

export function never() {
  started.postMessage('never');
  started.close();
  for (;;);
}
