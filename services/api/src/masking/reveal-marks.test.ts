import { describe, expect, it } from 'vitest';
import { createRevealMarks, REVEAL_MARKS_LIFETIME_MS, REVEAL_MARKS_LIMIT } from './reveal-marks.js';

function counted(options: Parameters<typeof createRevealMarks>[0] = {}) {
  const marks = createRevealMarks(options);
  const stored: string[] = [];
  const once = (key: string | undefined) => marks.once(key, () => Promise.resolve(void stored.push(key ?? '')));
  return { marks, stored, once };
}

describe('the marks of the reveals on record', () => {
  it('writes once for a key, and each time without one', async () => {
    const { once, stored } = counted();
    for (const key of ['a', 'a', 'b', undefined, undefined, 'a']) await once(key);
    expect(stored).toEqual(['a', 'b', '', '']);
  });

  it('holds back every request of a key until its one write is done', async () => {
    const { marks } = counted();
    const writes: (() => void)[] = [];
    const store = () => new Promise<void>((resolve) => writes.push(resolve));
    let released = 0;
    const waiting = [marks.once('a', store), marks.once('a', store)].map((each) => each.then(() => (released += 1)));
    await Promise.resolve();
    expect(released).toBe(0);
    expect(writes).toHaveLength(1);
    writes[0]?.();
    await Promise.all(waiting);
    expect(released).toBe(2);
  });

  it('refuses every request that waited for a write that failed, and writes again for the next one', async () => {
    const { marks, once, stored } = counted();
    const fail = () => Promise.reject(new Error('the store refused the event'));
    const waiting = await Promise.allSettled([marks.once('a', fail), marks.once('a', () => Promise.resolve())]);
    expect(waiting.map((each) => each.status)).toEqual(['rejected', 'rejected']);
    await once('a');
    expect(stored).toEqual(['a']);
  });

  it('drops the oldest entry when full, which then writes again', async () => {
    const { once, stored } = counted({ limit: 2 });
    for (const key of ['a', 'b', 'c', 'b', 'c', 'a']) await once(key);
    expect(stored).toEqual(['a', 'b', 'c', 'a']);
  });

  it('writes again for a key once its time is over', async () => {
    let now = 0;
    const { once, stored } = counted({ clock: () => now, lifetimeMs: 100 });
    for (const at of [0, 99, 100, 150, 199, 200]) {
      now = at;
      await once('a');
    }
    expect(stored).toEqual(['a', 'a', 'a']);
  });

  it('holds 10,000 marks for 12 hours', () => {
    expect([REVEAL_MARKS_LIMIT, REVEAL_MARKS_LIFETIME_MS]).toEqual([10_000, 43_200_000]);
  });
});
