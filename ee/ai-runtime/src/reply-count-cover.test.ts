import { describe, expect, it } from 'vitest';
import { judgeSentences, type CheckedText } from './reply-checks.js';

/** A phrase that labels an inexact count excuses the value only where the sentence writes the value inside the phrase: every other standalone mention of the value, in digits or in words, removes the sentence with the reason count. */
const line = (members: string): string => `p1 | "Payment" | title: "P" | id: "p1x" | members: ${members}, 7 shown`;
const held = (phrase: string): CheckedText => ({
  text: line(phrase),
  keys: new Map([['p1', true]]),
  lines: new Map([['p1', line(phrase)]]),
  inexactCounts: [{ phrase, value: '400' }],
  unknownCountKeys: new Set(),
  elementTypes: new Map([['p1', 'entity Payment']]),
});
const verdict = (text: string, over: CheckedText): string => {
  const judged = judgeSentences([{ text, cites: ['p1'] }], over);
  return judged.kept.length === 1 ? 'kept' : (judged.rejected[0]?.reason ?? '?');
};

describe.each([
  { label: 'lowerBound' as const, phrase: 'at least 400' },
  { label: 'estimated' as const, phrase: 'about 400' },
  { label: 'lowerBound' as const, phrase: '≥ 400' },
  { label: 'estimated' as const, phrase: '~ 400' },
])('the phrase of a $label count covers the value only where it is written inside the phrase ($phrase)', ({ label, phrase }) => {
  const over = held(phrase);
  const removed = [
    `The account has 400 rows, ${phrase} in all.`,
    `The account has ${phrase} rows, 400 in all.`,
    `The account has 400 rows, ${phrase} in all, 400 in total.`,
    `The account has ${phrase} rows, ${phrase} in all, and 400 more.`,
    `The account has four hundred rows, ${phrase} in all.`,
    `The account has ${phrase} rows, four hundred in all.`,
    `The account has 0.4 thousand rows, ${phrase} in all.`,
    `The account has ${phrase} rows, 4 hundred in all.`,
    `The account has ${phrase}, 400, in all.`,
  ];
  const kept = [`The account has ${phrase} rows.`, `The account has ${phrase} rows, ${phrase} in all.`, `The account has ${phrase} rows, 7 shown.`, `The account has ${phrase}, 7 shown.`, `The account has ${phrase}, and 7 shown.`];
  it.each(removed)('removes: %s', (text) => {
    expect(verdict(text, over)).toBe('count');
  });
  it.each(kept)('keeps: %s', (text) => {
    expect(verdict(text, over)).toBe('kept');
  });
});
