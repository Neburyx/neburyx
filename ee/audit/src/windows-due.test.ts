import { describe, expect, it } from 'vitest';
import { DEFAULT_WINDOW_MICROS, firstWindowStart, windowsDue } from './windows-due.js';

const MINUTE = 60_000_000n;
const WINDOW = DEFAULT_WINDOW_MICROS;
const START = 1797328800000000n;

describe('windowsDue', () => {
  it('returns the windows whose end is not after the instant, one after the other from the end of the last seal', () => {
    const due = windowsDue({ lastEndMicros: START, instantMicros: START + 16n * MINUTE, windowMicros: WINDOW, limit: 100 });
    expect(due).toEqual([
      { startMicros: START, endMicros: START + 5n * MINUTE },
      { startMicros: START + 5n * MINUTE, endMicros: START + 10n * MINUTE },
      { startMicros: START + 10n * MINUTE, endMicros: START + 15n * MINUTE },
    ]);
  });

  it('counts a window that ends at exactly the instant as due and one that ends a microsecond later as not', () => {
    expect(windowsDue({ lastEndMicros: START, instantMicros: START + WINDOW, windowMicros: WINDOW, limit: 10 })).toHaveLength(1);
    expect(windowsDue({ lastEndMicros: START, instantMicros: START + WINDOW - 1n, windowMicros: WINDOW, limit: 10 })).toHaveLength(0);
  });

  it('returns nothing when the instant is before the end of the last seal', () => {
    expect(windowsDue({ lastEndMicros: START + 10n * MINUTE, instantMicros: START, windowMicros: WINDOW, limit: 10 })).toEqual([]);
  });

  it('returns at most the limit', () => {
    const due = windowsDue({ lastEndMicros: START, instantMicros: START + 1000n * MINUTE, windowMicros: WINDOW, limit: 12 });
    expect(due).toHaveLength(12);
    expect(due[11]?.endMicros).toBe(START + 60n * MINUTE);
  });

  it('works with a window of one second', () => {
    const due = windowsDue({ lastEndMicros: START, instantMicros: START + 3_500_000n, windowMicros: 1_000_000n, limit: 10 });
    expect(due.map((window) => window.endMicros)).toEqual([START + 1_000_000n, START + 2_000_000n, START + 3_000_000n]);
  });

  it.each([0n, -1n])('refuses a window length of %s', (length) => {
    expect(() => windowsDue({ lastEndMicros: START, instantMicros: START, windowMicros: length, limit: 1 })).toThrow('the window length must be positive');
  });
});

describe('firstWindowStart', () => {
  it('is the start of the window that holds the time', () => {
    expect(firstWindowStart(START + 3n * MINUTE + 7n, WINDOW)).toBe(START);
    expect(firstWindowStart(START, WINDOW)).toBe(START);
    expect(firstWindowStart(START + WINDOW - 1n, WINDOW)).toBe(START);
    expect(firstWindowStart(START + WINDOW, WINDOW)).toBe(START + WINDOW);
  });
});
