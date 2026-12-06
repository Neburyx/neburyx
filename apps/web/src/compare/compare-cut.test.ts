// @vitest-environment node
import type { GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { isQuiet, propertyCell, statusOf, type Cell } from './compare-model.js';
import { columnText } from './compare-copy-text.js';

const text = (value: unknown, masked = false): GraphProperty => ({ key: 'note', value, dataClass: 'text', masked });
const cut = (value: unknown, limit = 1024, masked = false): GraphProperty => ({ ...text(value, masked), truncated: { limit } });

describe('comparing a cut value', () => {
  it('reads a cut value as a start that is never compared, and a left-out value the same', () => {
    expect(propertyCell(cut('Dear'))).toMatchObject({ kind: 'cut', text: 'Dear…' });
    expect(propertyCell(cut(undefined, 2048))).toMatchObject({ kind: 'cut', text: 'Left out · over 2,048 bytes', leftOut: true });
  });

  it('is never "same" or "differs", even against a whole value of the same start or an equal cut value', () => {
    const a = propertyCell(cut('Dear'));
    const b = propertyCell(cut('Dear'));
    const whole = propertyCell(text('Dear…'));
    expect(statusOf([a, b])).toBe('cannot');
    expect(statusOf([a, whole])).toBe('cannot');
    expect(statusOf([whole, whole])).toBe('same');
    expect(isQuiet({ id: 'x', label: 'note', cells: [a, b], status: 'cannot', includesMasked: false })).toBe(false);
  });

  it('keeps a masked value masked, with no cut wording', () => {
    const masked: Cell = propertyCell(cut('J•••', 1024, true));
    expect(masked.kind).toBe('masked');
  });

  it('copies a cut value with its marker', () => {
    const cells = [propertyCell(cut('Dear')), propertyCell(text('x'))];
    const row = { id: 'p', label: 'note', cells, status: statusOf(cells), includesMasked: false };
    expect(columnText({ title: 'T', caption: 'c' } as never, 0, [row], false)).toContain('note: Dear… [cut at 1,024 bytes]');
  });
});
