import { describe, expect, it } from 'vitest';
import { barLayout, LEAST_NAME } from './bar-names.js';

// the sentence, one way with a name, and one control without, 20 apart
const drill = (room: number, name: number) => barLayout(room, { fixed: 200, name }, [{ fixed: 130, name }], [140], 20);

describe('how a bar of names shares its width', () => {
  it('takes a second line only when a name would get less than the least width and does not fit whole', () => {
    expect(drill(510 + 2 * LEAST_NAME, 300).lines).toBe(1);
    expect(drill(509 + 2 * LEAST_NAME, 300).lines).toBe(2);
    expect(drill(610, 50)).toEqual({ lines: 1, names: [50, 50] });
    expect(drill(609, 50).lines).toBe(2);
  });

  it('shares what is left between the names, and gives each all it asks where there is room', () => {
    expect(drill(910, 300)).toEqual({ lines: 1, names: [200, 200] });
    expect(drill(1400, 300)).toEqual({ lines: 1, names: [300, 300] });
  });

  it('gives each text its own line’s room on two lines, never below nothing', () => {
    expect(drill(600, 300)).toEqual({ lines: 2, names: [300, 300] });
    expect(drill(400, 300)).toEqual({ lines: 2, names: [200, 110] });
    expect(drill(100, 300)).toEqual({ lines: 2, names: [0, 0] });
  });

  it('keeps one name and its control together the same way', () => {
    const gone = (room: number) => barLayout(room, { fixed: 400, name: 300 }, [], [60], 20);
    expect(gone(600)).toEqual({ lines: 1, names: [120] });
    expect(gone(599)).toEqual({ lines: 2, names: [199] });
  });
});
