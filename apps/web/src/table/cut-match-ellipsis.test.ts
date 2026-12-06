import { describe, expect, it } from 'vitest';
import { holdsSearchWord } from './filter-match.js';
import type { CellReading } from './filter-model.js';

describe('matching on a cut start', () => {
  const cell = { cut: true, limit: 1024, text: 'Dear claims…' } as unknown as CellReading;

  it('never matches the "…" the web adds, and still matches the kept text', () => {
    expect(holdsSearchWord('…', cell)).toBe(false);
    expect(holdsSearchWord('claims…', cell)).toBe(false);
    expect(holdsSearchWord('claims', cell)).toBe(true);
  });
});
