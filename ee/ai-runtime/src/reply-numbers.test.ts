import { describe, expect, it } from 'vitest';
import { judgeSentences, type CheckedText } from './reply-checks.js';

/**
 * The behaviour of the reply checks on a number a sentence writes, one spec for the engine here and for any copy of it:
 *
 * 1. A decimal digit of any script (`\p{Nd}`: full-width `１２`, Arabic-Indic `١٢`, Devanagari `१२`, mathematical `𝟏𝟐`) is the ASCII digit it stands for. A sentence is judged as if it had written the ASCII digits.
 * 2. A number followed by a scale word is the number it states: `12 thousand` is 12000, `1.2 million` is 1200000, `1.2 billion` is 1200000000, `2 dozen` is 24. The scale words are hundred, thousand, million, billion, trillion and dozen.
 * 3. A cardinal in words is read with its scales: `four hundred` 400, `one hundred and five` 105, `twenty-five hundred` 2500, `one thousand two hundred` 1200, `two million` 2000000, `a hundred` 100, `a dozen` 12, `two dozen` 24, `zero` 0.
 *    `dozens`, `hundreds`, `thousands`, `millions` and `billions` state no size: no line holds them, so a sentence with one is judged as one with a number that no cited line holds.
 *    `none` is 0 only in four closed forms (see the rule of `none` below) and is no number anywhere else.
 * 4. The words from one to ten, alone, stay ordinary words unless a type of an element follows them; every other number in words is a number to verify, as the same number in digits is: it must be written by a cited line, and
 *    a count that is not known, or an estimate or a lower bound written without its phrase, removes the sentence with the reason count.
 * 5. Not numbers: a scale word with nothing before it (`Thousand Oaks`), an ordinal (`hundredth`, `fourth`), a word that holds a number word (`someone`, `anyone`, `stone`), an identifier (`W-1`).
 * 6. `a half million` is 500000, `a quarter million` 250000, `a score` 20 where nothing goes on from it (`a score of 85` and `a score is listed` are a rating and a noun), `nil` 0, and `a couple of hundred` and `a couple hundred` are a size no line states, as `a few hundred` is.
 * 7. A figure with a scale on a line (`members: 5 million`) is the scaled number alone; the bare number and the scaled one are both held only for a figure in a quoted title (`12 Thousand Club`). `4 thousand 2 hundred and 5` is 4205
 *    and `4 thousand 5` is 4005. The bare value of an inexact count in double quotes is judged like the same value without them.
 * The rows of the reading-rule defects (a ranking in words, a range with one end in words, the scale after a ranked figure, `none of these ...`) are in `reply-rule-defects.test.ts`.
 */
const element = (members: string): string => `p1 | "Payment" | title: "P" | id: "p1x" | members: ${members}`;
const held = (members: string, over: Partial<CheckedText> = {}): CheckedText => ({
  text: element(members),
  keys: new Map([['p1', true]]),
  lines: new Map([['p1', element(members)]]),
  inexactCounts: [],
  unknownCountKeys: new Set(),
  elementTypes: new Map([['p1', 'entity Payment']]),
  ...over,
});
const verdict = (text: string, text_: CheckedText): string => {
  const judged = judgeSentences([{ text, cites: ['p1'] }], text_);
  return judged.kept.length === 1 ? 'kept' : (judged.rejected[0]?.reason ?? '?');
};

const FORMS: readonly (readonly [string, string])[] = [
  ['four hundred', '400'],
  ['four-hundred', '400'],
  ['one hundred and five', '105'],
  ['twenty-five hundred', '2500'],
  ['one thousand two hundred', '1200'],
  ['a hundred', '100'],
  ['12 thousand', '12000'],
  ['12,5 thousand'.replace(',5', '.5'), '12500'],
  ['two million', '2000000'],
  ['1.2 million', '1200000'],
  ['1.2 billion', '1200000000'],
  ['five thousand', '5000'],
  ['a dozen', '12'],
  ['two dozen', '24'],
  ['2 dozen', '24'],
  ['zero', '0'],
  ['a hundred thousand', '100000'],
  ['a thousand', '1000'],
  ['a thousand two hundred', '1200'],
  ['a hundred and five', '105'],
  ['one-hundred-and-five', '105'],
  ['one thousand and five', '1005'],
  ['twenty five', '25'],
  ['two trillion', '2000000000000'],
  ['half a million', '500000'],
  ['one and a half million', '1500000'],
  ['1 and a half million', '1500000'],
  ['4 thousand 2 hundred', '4200'],
  ['1 million 200 thousand', '1200000'],
  ['1 million 2 hundred thousand', '1200000'],
  ['1 million 2 thousand 3 hundred', '1002300'],
  ['2 thousand 5 hundred', '2500'],
  ['a million and a half', '1500000'],
  ['one hundred and five thousand', '105000'],
  ['two million one hundred and five thousand', '2105000'],
  ['4 hundred', '400'],
  ['5 hundred thousand', '500000'],
  ['12 hundred thousand', '1200000'],
  ['𝟏.𝟐 million', '1200000'],
  ['١٢٫٥ thousand', '12500'],
  ['١٬٢٠٠', '1200'],
  ['１，２００', '1200'],
  ['１２', '12'],
  ['١٢', '12'],
  ['१२', '12'],
  ['𝟏𝟐', '12'],
  ['１２ thousand', '12000'],
];

describe('a number a sentence writes is read whatever its form, as the same number in ASCII digits is', () => {
  for (const [form, value] of FORMS) {
    describe(`${form} is ${value}`, () => {
      const sentence = `The members figure is ${form}.`;
      const phrase = (sign: string): string => `${sign} ${value} (${sign === '≥' ? 'lower bound' : 'estimated'})`;
      it('exact: is kept when a cited line holds that value, and removed when it holds another', () => {
        expect(verdict(sentence, held(value))).toBe('kept');
        expect(verdict(sentence, held(String(Number(value) + 1)))).toBe('number');
      });
      it('lower bound: is removed without the phrase of the count, and kept with it', () => {
        const lower = held(phrase('≥'), { inexactCounts: [{ phrase: phrase('≥'), value }] });
        expect(verdict(sentence, lower)).toBe('count');
        expect(verdict(`There are ${phrase('≥')} members.`, lower)).toBe('kept');
        // a copy of the phrase does not excuse the value written bare beside it, whatever its form
        expect(verdict(`There are ${phrase('≥')} members, the figure is ${form}.`, lower)).toBe('count');
        expect(verdict(`The figure is ${form}, there are ${phrase('≥')} members.`, lower)).toBe('count');
      });
      it('estimated: is removed without the phrase of the count, and kept with it', () => {
        const estimated = held(phrase('~'), { inexactCounts: [{ phrase: phrase('~'), value }] });
        expect(verdict(sentence, estimated)).toBe('count');
        expect(verdict(`There are ${phrase('~')} members.`, estimated)).toBe('kept');
        // a copy of the phrase does not excuse the value written bare beside it, whatever its form
        expect(verdict(`There are ${phrase('~')} members, the figure is ${form}.`, estimated)).toBe('count');
        expect(verdict(`The figure is ${form}, there are ${phrase('~')} members.`, estimated)).toBe('count');
      });
      it('unknown: is removed with the reason count', () => {
        expect(verdict(sentence, held('not known', { unknownCountKeys: new Set(['p1']) }))).toBe('count');
      });
    });
  }

  it('reads the same number in digits the same way, so that a form is no weaker than the digits', () => {
    const lower = held('≥ 400 (lower bound)', { inexactCounts: [{ phrase: '≥ 400 (lower bound)', value: '400' }] });
    expect(verdict('The members figure is 400.', lower)).toBe('count');
    expect(verdict('The members figure is four hundred.', lower)).toBe('count');
    expect(verdict('The members figure is ４００.', lower)).toBe('count');
    expect(verdict('The members figure is 0.4 thousand.', lower)).toBe('count');
  });

  it('removes a quantity of no stated size under every label, whatever a cited line holds', () => {
    for (const quantity of ['dozens', 'hundreds', 'thousands', 'millions', 'billions']) {
      expect(verdict(`The members figure is ${quantity}.`, held('24'))).toBe('number');
      expect(verdict(`Dozens of members are listed, ${quantity} in all.`, held('24'))).toBe('number');
      expect(verdict(`The members figure is ${quantity}.`, held('not known', { unknownCountKeys: new Set(['p1']) }))).toBe('count');
    }
  });

  describe('the rule of none: it is the number 0 in four closed forms and no number anywhere else; form 1 only where a cited count is not known, an estimate or a lower bound', () => {
    const unknown = held('not known', { unknownCountKeys: new Set(['p1']) });
    const lower = held('≥ 0 (lower bound)', { inexactCounts: [{ phrase: '≥ 0 (lower bound)', value: '0' }] });
    const estimated = held('~0 (estimated)', { inexactCounts: [{ phrase: '~0 (estimated)', value: '0' }] });
    const labelled = [unknown, lower, estimated];
    const exact = [held('0'), held('5')];

    describe('form 1: none of the/these/those/its/their/his/her <noun> (a noun, not a number word: none of these three is no number) is 0 only with a cited count that is not known, an estimate or a lower bound, and a quantifier with every cited count exact or absent', () => {
      const ROWS = ['None of the filters apply.', 'none of these filters apply.', 'None of those filters apply.', 'The payment shows that none of its filters are set.', 'The payment shows that none of their filters are set.', 'The payment shows that none of his filters are set.', 'The payment shows that none of her filters are set.'];
      for (const row of ROWS) {
        it(`${row} is removed for its number under unknown, lowerBound and estimated, and is no number under an exact count`, () => {
          for (const label of labelled) expect(verdict(row, label)).toBe('count');
          for (const label of exact) expect(['number', 'count']).not.toContain(verdict(row, label));
        });
      }
      it('None of the filters apply. is treated exactly like 0 of the filters apply. under unknown, estimated and lowerBound', () => {
        for (const label of labelled) expect(verdict('None of the filters apply.', label)).toBe(verdict('0 of the filters apply.', label));
      });
      it('None of these three share a filter. says of a counted set that it does not, and holds no number', () => {
        for (const label of [...labelled, ...exact]) expect(['number', 'count']).not.toContain(verdict('None of these three share a filter.', label));
      });
      it('None of the widgets is hidden. is kept under an exact count and where no count is cited', () => {
        const bare: CheckedText = { text: 'n1: Widget W', keys: new Map([['n1', true]]), lines: new Map([['n1', 'n1: Widget W']]), inexactCounts: [], unknownCountKeys: new Set() };
        for (const label of exact) expect(['number', 'count']).not.toContain(verdict('None of the widgets is hidden.', label));
        expect(judgeSentences([{ text: 'None of the widgets is hidden.', cites: ['n1'] }], bare).kept).toHaveLength(1);
      });
    });

    describe('forms 2 to 4 are always 0: there is/are/was/were none; found/returned/matched/has/have/had none; none was/were/is/are found/linked/connected/returned/matched/shared', () => {
      const ROWS = [
        'There is none.',
        'There are none.',
        'There was none.',
        'There were none.',
        'The search found none.',
        'The search returned none.',
        'The search matched none.',
        'The payment has none.',
        'The payments have none.',
        'The payment had none.',
        'None was found.',
        'None were linked.',
        'None is connected.',
        'None are returned.',
        'None were matched.',
        'None are shared.',
      ];
      for (const row of ROWS) {
        it(`${row} is removed for its number under unknown, lowerBound and estimated, or when no cited line holds 0, and not removed for it when a cited line holds 0`, () => {
          for (const label of labelled) expect(verdict(row, label)).toBe('count');
          expect(['number', 'count']).not.toContain(verdict(row, held('0')));
          expect(verdict(row, held('5'))).toBe('number');
        });
      }
    });

    describe('is no number: none yet, none specified, none alone as a value or a label, set to none, nonetheless, and none in quoted text', () => {
      for (const row of ['Status: none', 'The status is set to none.', 'The payment is listed, nonetheless.', 'The payment is listed, none yet.', 'The payment is listed, none specified.', 'The payment is none.', 'The payment is described as "none of the filters".']) {
        it(`${row} holds no number`, () => {
          for (const label of labelled) expect(verdict(row, label)).not.toBe('count');
        });
      }
    });
  });

  it('keeps the number a cited line writes in words or in scale words, as it does a number in digits', () => {
    const line = 'p1 | "Payment" | title: "Four Hundred Club" | id: "p1x" | members: 1';
    const titled = held('1', { text: line, lines: new Map([['p1', line]]), elementNames: new Map([['p1', ['Four Hundred Club']]]) });
    expect(verdict('The title is Four Hundred Club.', titled)).toBe('kept');
    expect(verdict('The title is Five Hundred Club.', titled)).toBe('number');
  });
});

describe('what is no number is read as none', () => {
  const titled = (title: string, members = 'not known'): CheckedText => {
    const line = `p1 | "Payment" | title: "${title}" | id: "p1x" | members: ${members}`;
    return held(members, { text: line, lines: new Map([['p1', line]]), ...(members === 'not known' ? { unknownCountKeys: new Set(['p1']) } : {}) });
  };
  const unknown = titled('P');
  const wide = held('1');
  it('a word that holds a number word', () => {
    for (const text of ['The payment was listed by someone.', 'The payment may be read by anyone.', 'The stone payment is listed.', 'One of the payments is listed.', 'The payment is one of the accounts.']) expect(verdict(text, unknown)).toBe('kept');
  });
  it('an ordinal', () => {
    for (const text of ['The hundredth payment is listed.', 'The thousandth payment is listed.', 'The fourth payment is listed.', 'The twentieth payment is listed.']) expect(verdict(text, unknown)).toBe('kept');
  });
  it('a scale word with nothing before it, as in a name', () => {
    expect(verdict('Thousand Oaks Ltd is listed.', titled('Thousand Oaks Ltd'))).toBe('kept');
    expect(verdict('The Million Dollar Fund is listed.', titled('The Million Dollar Fund'))).toBe('kept');
  });
  it('a quoted title, which the name check judges', () => {
    expect(verdict('"Four Hundred Club" is listed.', titled('Four Hundred Club'))).toBe('kept');
  });
  it('a hundred percent is the number 100, as 100 percent is', () => {
    expect(verdict('The payment is a hundred percent sure.', wide)).toBe('number');
    expect(verdict('The payment is 100 percent sure.', wide)).toBe('number');
    expect(verdict('The payment is a hundred percent sure.', held('100'))).toBe('kept');
  });
});

describe('a number that runs on, joins or breaks the order is read whole, and the words that lead to an ordinal are no number', () => {
  const lower = (value: string, extra = ''): CheckedText => held(`≥ ${value} (lower bound)${extra}`, { inexactCounts: [{ phrase: `≥ ${value} (lower bound)`, value }] });
  it('reads every scale a number carries, so that a lower bound cannot be stated as a smaller number that a line also holds', () => {
    expect(verdict('The members figure is a hundred thousand.', lower('100000', ' | page: 100'))).toBe('count');
    expect(verdict('The members figure is 5 hundred thousand.', lower('500000', ' | page: 500'))).toBe('count');
    expect(verdict('The members figure is a hundred and five.', held('100'))).toBe('number');
    expect(verdict('The members figure is 12 hundred thousand.', held('1200'))).toBe('number');
  });
  it('reads a digit outside the first plane with its scale and its point as it reads the ASCII digit', () => {
    expect(verdict('The members figure is 𝟏.𝟐 million.', held('1.2'))).toBe('number');
    expect(verdict('The members figure is 𝟏.𝟐 million.', lower('1200000', ' | rate: 1.2'))).toBe('count');
    expect(verdict('The members figure is ١٬٢٠٠.', lower('1200', ' | page: 1 | part: 200'))).toBe('count');
  });
  it('reads a word that holds digits as an identifier, not as a number, in any script', () => {
    expect(verdict('The members figure is 𝟏𝟐abc.', held('not known', { unknownCountKeys: new Set(['p1']) }))).not.toBe('count');
  });
  it('reads the forms joined by hyphens', () => {
    const unknown = held('not known', { unknownCountKeys: new Set(['p1']) });
    for (const text of ['The members figure is one-hundred-and-five.', 'A twenty-five-member ring is listed.', 'The members figure is twenty-five-strong.']) expect(verdict(text, unknown)).toBe('count');
  });
  it('ends a number at an and that joins two numbers, and before a group that breaks the order of the scales', () => {
    expect(verdict('The members figure is between one hundred and two hundred.', held('102'))).toBe('number');
    // a range written in words is read as two numbers, and the range itself is not verified
    expect(verdict('The members figure is between one hundred and two hundred.', held('100 | page: 200'))).toBe('comparison');
    expect(verdict('The members figure is one thousand and two thousand.', held('1002'))).toBe('number');
    expect(verdict('The members figure is one thousand one million.', held('1001'))).toBe('number');
  });
  it('holds a quantity of no stated size to be no value of a cited line, whatever the line says', () => {
    expect(verdict('The members figure is hundreds.', held('hundreds of rows'))).toBe('number');
    expect(verdict('The members figure is dozens.', held('dozens'))).toBe('number');
  });
  it('reads no ordinal as a number, nor the number words that form one with it', () => {
    const unknown = held('not known', { unknownCountKeys: new Set(['p1']) });
    for (const text of ['The one hundred twenty-first payment is listed.', 'The one hundred and fifth payment is listed.', 'The twenty-one hundredth payment is listed.', 'The two thousand and twentieth payment is listed.']) expect(verdict(text, unknown)).toBe('kept');
  });
  it('reads a number before an ordinal that a hyphen joins to another word, as it would before any word', () => {
    const unknown = held('not known', { unknownCountKeys: new Set(['p1']) });
    for (const text of ['The payment has twelve second-degree links.', 'The payment has forty-five second-degree links.', 'The payment has twenty third-party links.', 'The payment has a hundred first-time payers.', 'The payment has eleven second degree links.']) expect(verdict(text, unknown)).toBe('count');
    for (const text of ['The payment is listed one second.', 'The payment is a second time listed.', 'The first twelve members are listed.']) expect(verdict(text, unknown)).not.toBe('kept-impossible');
    expect(verdict('The first twelve members are listed.', unknown)).toBe('count');
    expect(verdict('The payment is listed twenty seconds.', unknown)).toBe('count');
    expect(verdict('The payment is a second time listed.', unknown)).toBe('kept');
  });
  it('ends a number before a scale that does not go down, and reads one hundred and five thousand whole', () => {
    expect(verdict('The members figure is one hundred and five thousand.', lower('105000', ' | a: 100 | b: 5000'))).toBe('count');
    expect(verdict('The members figure is one hundred and five thousand.', held('105000'))).toBe('kept');
    expect(verdict('The members figure is one hundred and two hundred.', held('102'))).toBe('number');
  });
  it('reads a quantifier before a scale as a size no line states: several thousand, a few hundred, many million', () => {
    const unknown = held('not known', { unknownCountKeys: new Set(['p1']) });
    for (const text of ['The members figure is several thousand.', 'The members figure is a few hundred.', 'The members figure is some million.', 'The members figure is many thousand.']) {
      expect(verdict(text, unknown)).toBe('count');
      expect(verdict(text, held('1000'))).toBe('number');
    }
  });
  it('keeps the sign of a figure with a half: -1 and a half million is -1500000', () => {
    expect(verdict('The members figure is -1 and a half million.', held('-1500000'))).toBe('kept');
    expect(verdict('The members figure is -1 and a half million.', held('-1000000'))).toBe('number');
    expect(verdict('The members figure is -1 and a half million.', lower('-1500000'))).toBe('count');
  });
  it('reads a number of a line with its scale and without, as a title that holds it may be restated either way', () => {
    const line = 'p1 | "Payment" | title: "12 Thousand Club" | id: "p1x" | members: 1';
    const titled = held('1', { text: line, lines: new Map([['p1', line]]), elementNames: new Map([['p1', ['12 Thousand Club']]]) });
    expect(verdict('The title is 12 Thousand Club.', titled)).toBe('kept');
    expect(verdict('The members figure is 12000.', titled)).toBe('kept');
  });
});

describe('the cost of reading numbers stays bounded on a long text', () => {
  it('reads a sentence of nearly the longest length, made of number words, digits of other scripts and none, within a second and reaches the number check', () => {
    const sentences = [
      `${'one hundred and twenty-five thousand and 1.2 million, '.repeat(70)}`,
      `${'dozens ٣٤ 𝟏.𝟐 million, '.repeat(150)}`,
      `${'there are none of the filters, none were found, '.repeat(75)}`,
      `${'a a half a hundred-and-and-one-one '.repeat(110)}`,
    ];
    for (const sentence of sentences) {
      expect(sentence.length).toBeLessThan(4000);
      const started = performance.now();
      expect(['number', 'count']).toContain(verdict(sentence, held('1')));
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });
});
