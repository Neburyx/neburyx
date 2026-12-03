/** Checks a test puts in place of the real one to see how a worker that fails or never answers is told: loaded by the library's worker script. */
export function fails() {
  throw new Error('the check failed');
}

export function never() {
  for (;;);
}
