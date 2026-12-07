import { describe, expect, it } from 'vitest';
import { anchorAfterPoll, durationText, shownElapsedMs } from './run-elapsed.js';

describe('the elapsed time shown', () => {
  it('never goes backwards when a poll answers lower than the display, and holds until the server catches up', () => {
    const first = anchorAfterPoll(undefined, 5000, 0, true, 60000);
    const lower = anchorAfterPoll(first, 5200, 900, true, 60000);
    expect(lower).toEqual({ ms: 5900, atMs: 900, held: true });
    expect(shownElapsedMs(lower, 1500, true, 60000)).toBe(5900);
    expect(anchorAfterPoll(lower, 6100, 1900, true, 60000)).toEqual({ ms: 6100, atMs: 1900, held: false });
  });

  it('advances by the local clock only while the run is running, and never past the limit', () => {
    const anchor = { ms: 59000, atMs: 0, held: false };
    expect(shownElapsedMs(anchor, 500, false, 60000)).toBe(59000);
    expect(shownElapsedMs(anchor, 500, true, 60000)).toBe(59500);
    expect(shownElapsedMs(anchor, 5000, true, 60000)).toBe(60000);
    expect(shownElapsedMs({ ms: 61000, atMs: 0, held: false }, 5000, true, 60000)).toBe(61000);
  });

  it('writes minutes and seconds as the frames do', () => {
    expect(durationText(42000)).toBe('0:42');
    expect(durationText(300000)).toBe('5:00');
    expect(durationText(-5)).toBe('0:00');
  });
});
