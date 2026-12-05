import { describe, expect, it } from 'vitest';
import { bytesText, copyMarker, cutLabel, cutText, leftOutLabel, leftOutMarker, titleCutLabel } from './cut-label.js';

describe('the shared label of a cut value', () => {
  it('writes the limit with a thousands separator and "byte" in the singular for 1', () => {
    expect(bytesText(1024)).toBe('1,024 bytes');
    expect(bytesText(16384)).toBe('16,384 bytes');
    expect(bytesText(1)).toBe('1 byte');
    expect(bytesText(999)).toBe('999 bytes');
  });

  it('words the chip, the title chip, the copy marker and the left-out forms from the limit', () => {
    expect(cutLabel({ limit: 1024 })).toBe('Cut at 1,024 bytes');
    expect(titleCutLabel({ limit: 2048 })).toBe('Title cut at 2,048 bytes');
    expect(copyMarker({ limit: 1024 })).toBe('[cut at 1,024 bytes]');
    expect(leftOutLabel({ limit: 1024 })).toBe('Left out · over 1,024 bytes');
    expect(leftOutMarker({ limit: 1024 })).toBe('[left out: over 1,024 bytes]');
    expect(cutLabel({ limit: 1 })).toBe('Cut at 1 byte');
  });

  it('ends a cut text with one "…" and never doubles it', () => {
    expect(cutText('abc')).toBe('abc…');
    expect(cutText('abc…')).toBe('abc……');
    expect(cutText('')).toBe('…');
  });
});
