import { checkedTextOf as libraryCheckedTextOf } from '@neburyx-kit/grounded-answers';
import { describe, expect, it } from 'vitest';
import { assembleResults } from '../assistant/tool-answer.js';
import { viewCoverageOf } from './coverage.js';
import { CheckedTextRefused, checkedTextOf, evidenceOf } from './judge.js';
import { judgeSentences } from './checks.js';

const reading = (notRetrieved: { quality: string; value?: number }, extra: object = {}) =>
  ({ nodes: [{ ref: { entityType: 'widget' } }, { ref: { entityType: 'widget' } }, { ref: { entityType: 'gadget' } }], edges: [], unresolved: 0, omitted: false, notRetrieved: { ...notRetrieved, scope: 'test' }, uncounted: 0, ...extra }) as never;

describe('the coverage line of the view', () => {
  it('counts the entities by type, by the name the mapping gives, and the relationships, and says what is not yet retrieved', () => {
    const covered = viewCoverageOf(reading({ quality: 'exact', value: 0 }), new Map([['widget', 'Widgets']]));
    expect(covered.text).toBe('3 entities shown (exact), by type: 1 gadget (exact), 2 Widgets (exact) · 0 relationships shown (exact) · 0 not yet retrieved (exact)');
    expect(covered.inexact).toBeUndefined();
  });

  it('gives the figure of an inexact count with the phrase a sentence must copy, and an unknown one as unknown', () => {
    expect(viewCoverageOf(reading({ quality: 'lowerBound', value: 109 }), undefined).inexact).toEqual({ phrase: '≥ 109', value: '109' });
    expect(viewCoverageOf(reading({ quality: 'estimated', value: 1200 })).inexact).toEqual({ phrase: '~ 1,200', value: '1200' });
    expect(viewCoverageOf(reading({ quality: 'unknown' })).inexact).toBe('unknown');
  });

  it('adds the references that could not be read, and the note that access may hide items', () => {
    const text = viewCoverageOf(reading({ quality: 'exact', value: 0 }, { unresolved: 2 }) as never).text;
    expect(text).toContain('2 references could not be read');
  });
});

const covered = (notRetrieved: { quality: string; value?: number }, extra: object = {}) => viewCoverageOf(reading(notRetrieved, extra));
const evidenceOfView = (notRetrieved: { quality: string; value?: number }, extra: object = {}) => assembleResults([], undefined, undefined, covered(notRetrieved, extra)).assembled;
const refusedWith = (action: () => unknown): CheckedTextRefused => {
  try {
    action();
  } catch (error) {
    if (error instanceof CheckedTextRefused) return error;
    throw error;
  }
  throw new Error('the evidence was not refused');
};

describe('the coverage line of the view as a typed coverage record', () => {
  it('counts the entities it shows, in the scope input, and states the reading\'s own remainder and uncounted entities, scope not-retrieved', () => {
    expect(covered({ quality: 'exact', value: 5 }, { uncounted: 0 }).remainder).toEqual({ coverage: { scope: 'input', retrieved: { quality: 'exact', value: 3, scope: 'input' }, notRetrieved: { quality: 'exact', value: 5, scope: 'not-retrieved' }, uncounted: 0 } });
    expect(covered({ quality: 'unknown' }, { uncounted: 4 }).remainder.coverage).toMatchObject({ notRetrieved: { quality: 'unknown', scope: 'not-retrieved' }, uncounted: 4 });
  });

  it('takes the phrase from the rendered line: no space after the tilde of an estimate, the sign and a space for a lower bound', () => {
    expect(covered({ quality: 'estimated', value: 1234 }).remainder.phrases).toEqual({ notRetrieved: '~1,234' });
    expect(covered({ quality: 'lowerBound', value: 1234 }, { uncounted: 2 }).remainder.phrases).toEqual({ notRetrieved: '≥ 1,234' });
    expect(covered({ quality: 'exact', value: 1234 }).remainder.phrases).toBeUndefined();
    expect(covered({ quality: 'unknown' }).remainder.phrases).toBeUndefined();
  });

  it.each([
    ['an exact count', { quality: 'exact', value: 5 }],
    ['an estimated count', { quality: 'estimated', value: 1234 }],
    ['a lower bound with entities not counted', { quality: 'lowerBound', value: 109 }],
    ['a lower bound of nothing', { quality: 'lowerBound', value: 0 }],
    ['an unknown count', { quality: 'unknown' }],
  ])('is accepted by the library, which holds the line and the unknown key as the assembly does: %s', (_name, count) => {
    const assembled = evidenceOfView(count, { uncounted: 3 });
    const built = libraryCheckedTextOf(evidenceOf(assembled));
    if (!built.ok) throw new Error(JSON.stringify(built.failure));
    expect(built.value.lines.get('c1')).toBe(assembled.lines.get('c1'));
    expect([...built.value.unknownCountKeys].sort()).toEqual([...assembled.unknownCountKeys].sort());
    expect(built.value.readKeys).toContain('c1');
    // the library holds the phrase as the line writes it; the checks still read the assembly's, which spaces an estimate
    const spaced = (phrase: string): string => phrase.replace(/^~(?! )/u, '~ ');
    expect(built.value.inexactCounts.map((item) => `${spaced(item.phrase)}|${item.value}`)).toEqual(assembled.inexactCounts.map((item) => `${item.phrase}|${item.value}`));
  });

  it('keeps the spaced estimate and the unspaced one now that the remainder backs the figure, and removes a figure it does not back for the count', () => {
    const assembled = evidenceOfView({ quality: 'estimated', value: 1234 });
    const checked = { ...checkedTextOf(assembled), readKeys: new Set(['c1']) };
    expect(judgeSentences([{ text: 'The view left ~ 1,234 not yet retrieved.', cites: ['c1'] }], checked).kept).toHaveLength(1);
    expect(judgeSentences([{ text: 'The view left ~1,234 not yet retrieved.', cites: ['c1'] }], checked).kept).toHaveLength(1);
    const removed = judgeSentences([{ text: 'The view left ~ 1,000 not yet retrieved.', cites: ['c1'] }], checked);
    expect(removed.kept).toHaveLength(0);
    expect(removed.rejected.map((item) => item.reason)).toEqual(['count']);
  });

  it('is refused when malformed: a scope that is not input or page, a scope that differs, a missing phrase, a phrase not on its line', () => {
    const assembled = evidenceOfView({ quality: 'estimated', value: 1234 });
    const record = assembled.statedRemainders?.get('c1');
    if (record === undefined) throw new Error('no record');
    const withRecord = (change: typeof record) => ({ ...assembled, statedRemainders: new Map([['c1', change]]) });
    expect(refusedWith(() => checkedTextOf(withRecord({ ...record, coverage: { ...record.coverage, scope: 'whole' } as never }))).message).toContain('reads.0.record.coverage.scope');
    expect(refusedWith(() => checkedTextOf(withRecord({ ...record, coverage: { ...record.coverage, scope: 'page' } }))).message).toContain('retrieved-scope-mismatch (reads.0.record.coverage.retrieved.scope)');
    expect(refusedWith(() => checkedTextOf(withRecord({ coverage: record.coverage }))).message).toContain('missing-phrase (c1, reads.0.phrases.notRetrieved)');
    expect(refusedWith(() => checkedTextOf(withRecord({ ...record, phrases: { notRetrieved: '~ 1,234' } }))).message).toContain('phrase-not-on-line (c1, reads.0.phrases.notRetrieved)');
  });
});
