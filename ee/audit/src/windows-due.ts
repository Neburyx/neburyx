export const DEFAULT_WINDOW_MICROS = 300_000_000n;

export interface SealWindow {
  readonly startMicros: bigint;
  readonly endMicros: bigint;
}

export interface WindowsDueInput {
  readonly lastEndMicros: bigint;
  readonly instantMicros: bigint;
  readonly windowMicros: bigint;
  readonly limit: number;
}

function checkLength(windowMicros: bigint): void {
  if (windowMicros <= 0n) {
    throw new RangeError('the window length must be positive');
  }
}

export function firstWindowStart(timeMicros: bigint, windowMicros: bigint): bigint {
  checkLength(windowMicros);
  return timeMicros - (timeMicros % windowMicros);
}

/** The windows after the last seal that have ended by the instant (a window that ends at the instant has), at most `limit`, in order. */
export function windowsDue({ lastEndMicros, instantMicros, windowMicros, limit }: WindowsDueInput): readonly SealWindow[] {
  checkLength(windowMicros);
  const due: SealWindow[] = [];
  let start = lastEndMicros;
  while (due.length < limit && start + windowMicros <= instantMicros) {
    due.push({ startMicros: start, endMicros: start + windowMicros });
    start += windowMicros;
  }
  return due;
}
