import { describe, expect, it } from 'vitest';
import { judgeSentences, type CheckedText, type RankedProperty } from './reply-checks.js';

/**
 * The rows of the reading-rule defects P1 to P6 (the review of the numbers rule): each sentence with the verdict the product gave before the fix (`today`) and the verdict it must give (`should`).
 * A row whose two differ flips on purpose with the fix; a row whose two are the same is a control that keeps what already held. A port of the rules to another engine reads the same rows.
 * `kept` is a kept sentence; any other verdict is the reason it is removed.
 */
type Verdict = 'kept' | 'number' | 'count' | 'comparison' | 'citation';
interface Row {
  readonly defect: string;
  readonly text: string;
  readonly today: Verdict;
  readonly should: Verdict;
}

const NAMES = ['Item T-1', 'Item T-2'];
/** Two elements with a figure each (n1 is Item T-1, n2 is Item T-2), the figure ranked. */
const figures = (first: string, second: string): CheckedText => {
  const values = [first, second];
  const keys = ['n1', 'n2'];
  const lines = new Map<string, string>(keys.map((key, index) => [key, `${key} | "widget" | title: "${NAMES[index]}" | id: "${key}x" | figure: ${values[index]}`]));
  return {
    text: [...lines.values()].join('\n'),
    keys: new Map(keys.map((key) => [key, true])),
    lines,
    inexactCounts: [],
    unknownCountKeys: new Set(),
    elementTypes: new Map(keys.map((key) => [key, 'entity widget'])),
    elementNames: new Map(keys.map((key, index) => [key, [NAMES[index] ?? '', `${key}x`]])),
    propertyKeys: new Map(keys.map((key) => [key, ['figure']])),
    rankedValues: new Map<string, readonly RankedProperty[]>(keys.map((key, index) => [key, [{ key: 'figure', dataClass: 'number', value: values[index] ?? '' }]])),
  };
};
/** One element whose line holds a members figure as written. */
const member = (members: string, over: Partial<CheckedText> = {}): CheckedText => {
  const line = `p1 | "Payment" | title: "P" | id: "p1x" | members: ${members}`;
  return { text: line, keys: new Map([['p1', true]]), lines: new Map([['p1', line]]), inexactCounts: [], unknownCountKeys: new Set(), elementTypes: new Map([['p1', 'entity Payment']]), ...over };
};

const verdictOf = (text: string, input: CheckedText, cites: readonly string[]): Verdict => {
  const judged = judgeSentences([{ text, cites: [...cites] }], input);
  return judged.kept.length === 1 ? 'kept' : ((judged.rejected[0]?.reason ?? '?') as Verdict);
};
const run = (rows: readonly Row[], input: CheckedText, cites: readonly string[]): void => {
  it.each(rows.map((row) => [`${row.defect}${row.today === row.should ? ' (control)' : ' (flips)'}: ${row.text}`, row] as const))('%s', (_title, row) => {
    // NBX_ROWS_TODAY=1 asserts the `today` column instead, to confirm it against the engine before the fix
    expect(verdictOf(row.text, input, cites)).toBe(process.env['NBX_ROWS_TODAY'] === undefined ? row.should : row.today);
  });
};
const BOTH = ['n1', 'n2'];

describe('P1: a range with one end in words and the other in digits is checked at both ends', () => {
  run(
    [
      { defect: 'P1', text: 'The figure ranges between 3 and nine.', today: 'kept', should: 'comparison' },
      { defect: 'P1', text: 'The figure ranges between 3 and seven.', today: 'kept', should: 'kept' },
      { defect: 'P1', text: 'The figure ranges between 3 and 7.', today: 'kept', should: 'kept' },
    ],
    figures('3', '7'),
    BOTH,
  );
  run(
    [
      { defect: 'P1', text: 'The figure ranges between five thousand and 4200.', today: 'kept', should: 'comparison' },
      { defect: 'P1', text: 'The figure ranges between 5000 and 4200.', today: 'comparison', should: 'comparison' },
    ],
    figures('4200', '5000'),
    BOTH,
  );
});

describe('P2: a ranked figure in words with a wrong value is removed, a share of a group or a noun phrase that is not the figure is not', () => {
  run(
    [
      { defect: 'P2', text: 'Item T-2 has nine, the largest figure.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has nine — the largest figure.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: "Nine is Item T-2's largest figure.", today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Nine is easily the largest figure, at Item T-2.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has nine (the largest figure).', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Nine is the largest figure, at Item T-2.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Across two reviews Item T-2 has nine, the largest figure.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'With nine, Item T-2 has the largest figure.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, the nine.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, at the nine mark.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, all nine.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, another nine.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, nine of all.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, nine of a kind.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, seven.', today: 'comparison', should: 'comparison' },
    ],
    figures('3', '7'),
    BOTH,
  );
  run(
    [
      { defect: 'P2', text: 'Item T-2 has the largest figure, the four thousand two hundred.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, four thousand two hundred of the items.', today: 'kept', should: 'comparison' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, five thousand.', today: 'comparison', should: 'comparison' },
    ],
    figures('4200', '5000'),
    BOTH,
  );
});

describe('controls: what a fix must not take away', () => {
  run(
    [
      { defect: 'P2', text: 'Among the two, Item T-2 has the largest figure.', today: 'kept', should: 'kept' },
      { defect: 'P2', text: 'Of the two widgets, Item T-2 has the largest figure.', today: 'kept', should: 'kept' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, one of two cited.', today: 'kept', should: 'kept' },
      { defect: 'P2', text: 'Item T-2 has the largest figure, ahead of the other one.', today: 'kept', should: 'kept' },
    ],
    figures('3', '7'),
    BOTH,
  );
  // review round 1: nouns and idioms the fixes must leave alone
  // stated limits: a figure that goes on to its ranking word through a clause of its own is not read (`Nine is, at Item T-2, the largest figure.`)
  run(['Nine is, at Item T-2, the largest figure.', 'Nine is the figure that is largest, at Item T-2.'].map((text) => ({ defect: 'P2', text, today: 'kept', should: 'kept' }) as const), figures('3', '7'), BOTH);
  run(
    [
      'Two are cited: Item T-2 shows the largest figure.',
      'Two are cited - Item T-2 shows the largest figure.',
      'Two are cited, with Item T-2 showing the largest figure.',
      'Two are cited, of which Item T-2 shows the largest figure.',
      'Two were reviewed, then Item T-2 showed the largest figure.',
      'Three are listed here and Item T-2 holds the largest figure.',
      'Of the widgets, two are cited and Item T-2 shows the largest figure.',
      'The two are close, Item T-2 being the largest figure.',
    ].map((text) => ({ defect: 'P2', text, today: 'kept', should: 'kept' }) as const),
    figures('3', '7'),
    BOTH,
  );
  run(
    ['Two were cited; Item T-2 has the largest figure.', 'Two are cited, and Item T-2 has the largest figure.', 'Three were reviewed, and Item T-2 has the largest figure.', 'The two are cited; Item T-2 has the largest figure.'].map(
      (text) => ({ defect: 'P2', text, today: 'kept', should: 'kept' }) as const,
    ),
    figures('3', '7'),
    BOTH,
  );
  run(['There is a score.', 'There is a score, as shown.'].map((text) => ({ defect: 'P4', text, today: 'kept', should: 'kept' }) as const), member('3'), ['p1']);
  run(
    ['The account has a score.', 'Each member was given a score.', 'The model gave it a score.', 'The payment has a score, shown in the list.'].map((text) => ({ defect: 'P4', text, today: 'kept', should: 'kept' }) as const),
    member('3'),
    ['p1'],
  );
  run([{ defect: 'P4', text: 'Each payment carries a score.', today: 'kept', should: 'kept' }], member('not known', { unknownCountKeys: new Set(['p1']) }), ['p1']);
  run([{ defect: 'P4', text: 'The members figure is one and a quarter million.', today: 'kept', should: 'kept' }], member('1250000'), ['p1']);
  run([{ defect: 'P4', text: 'The members figure is two and a quarter million.', today: 'kept', should: 'kept' }], member('2250000'), ['p1']);
  run(
    ['For one, Item T-2 has the largest figure.', 'As one, Item T-2 has the largest figure.', 'Of two, Item T-2 has the largest figure.', 'Among two, Item T-2 has the largest figure.', 'Item T-2, one, has the largest figure.', 'Item T-2, the one, has the largest figure.', 'Only one, Item T-2, has the largest figure.'].map(
      (text) => ({ defect: 'P2', text, today: 'kept', should: 'kept' }) as const,
    ),
    figures('3', '7'),
    BOTH,
  );
  run([{ defect: 'P4', text: 'The account has a score of 85.', today: 'kept', should: 'kept' }], member('85'), ['p1']);
  run([{ defect: 'P4', text: 'The account has a score of 85.', today: 'number', should: 'number' }], member('86'), ['p1']);
  run([{ defect: 'P4', text: 'A score is listed for 85 members.', today: 'kept', should: 'kept' }], member('85'), ['p1']);
});

describe('P3: a line with a scaled figure states the scaled figure, not the bare one', () => {
  run([{ defect: 'P3', text: 'The members figure is 5.', today: 'kept', should: 'number' }, { defect: 'P3', text: 'The members figure is 5 million.', today: 'kept', should: 'kept' }, { defect: 'P3', text: 'The members figure is 5000000.', today: 'kept', should: 'kept' }], member('5 million'), ['p1']);
  run([{ defect: 'P3', text: 'The members figure is 1.2.', today: 'kept', should: 'number' }, { defect: 'P3', text: 'The members figure is 1.2 million.', today: 'kept', should: 'kept' }], member('1.2 million'), ['p1']);
  run([{ defect: 'P3', text: 'The member 12 Thousand Club is listed.', today: 'kept', should: 'kept' }], member('12 Thousand Club'), ['p1']);
});

describe('P5: the bare value of an inexact count in straight double quotes is judged like the same value in curly quotes', () => {
  const lowerBound = member('≥ 400 (lower bound)', { inexactCounts: [{ phrase: '≥ 400', value: '400' }] });
  run(
    [
      { defect: 'P5', text: 'There are "400" members.', today: 'kept', should: 'count' },
      { defect: 'P5', text: 'The members figure is "400".', today: 'kept', should: 'count' },
      { defect: 'P5', text: 'The members figure is “400”.', today: 'count', should: 'count' },
      { defect: 'P5', text: 'The members figure is ≥ 400.', today: 'kept', should: 'kept' },
    ],
    lowerBound,
    ['p1'],
  );
  // a quoted number that a cited line holds as a text value is that text, not the count
  run([{ defect: 'P5', text: 'The label is "400".', today: 'kept', should: 'kept' }], member('≥ 400 (lower bound) | label: "400"', { inexactCounts: [{ phrase: '≥ 400', value: '400' }] }), ['p1']);
});

describe('P4: a half million, a quarter million, a couple of hundred, a score and nil are read as numbers', () => {
  const unknown = member('not known', { unknownCountKeys: new Set(['p1']) });
  const three = member('3');
  const rows = (verdict: Verdict): Row[] => [
    { defect: 'P4', text: 'The members figure is a half million.', today: 'kept', should: verdict },
    { defect: 'P4', text: 'The members figure is a quarter million.', today: 'kept', should: verdict },
    { defect: 'P4', text: 'The members figure is a couple of hundred.', today: 'kept', should: verdict },
    { defect: 'P4', text: 'The members figure is a couple hundred.', today: 'kept', should: verdict },
    { defect: 'P4', text: 'The members figure is a score.', today: 'kept', should: verdict },
    { defect: 'P4', text: 'The members figure is nil.', today: 'kept', should: verdict },
  ];
  describe('under an unknown count', () => run(rows('count'), unknown, ['p1']));
  describe('on a line that holds 3', () => run(rows('number'), three, ['p1']));
  describe('the forms already read are removed the same way', () =>
    run([{ defect: 'P4', text: 'The members figure is a few dozen.', today: 'count', should: 'count' }, { defect: 'P4', text: 'The members figure is several thousand.', today: 'count', should: 'count' }], unknown, ['p1']));
  describe('a half million, a quarter million and a score stated by a line are kept', () => {
    run([{ defect: 'P4', text: 'The members figure is a half million.', today: 'kept', should: 'kept' }], member('500000'), ['p1']);
    run([{ defect: 'P4', text: 'The members figure is a quarter million.', today: 'kept', should: 'kept' }], member('250000'), ['p1']);
    run([{ defect: 'P4', text: 'The members figure is a score.', today: 'kept', should: 'kept' }], member('20'), ['p1']);
  });
});

describe('P7: the quantifier forms of none are tested before the closed forms that make it zero', () => {
  const exact = member('5');
  run(
    [
      { defect: 'P7', text: 'None of the filters apply.', today: 'kept', should: 'kept' },
      // `has none` is also the absence clause of the citation check (a sentence that says an element has none, cited to a line that shows a value): the number check no longer removes it, the citation check still does
      { defect: 'P7', text: 'The search has none of the filters.', today: 'number', should: 'citation' },
      { defect: 'P7', text: 'The search found none of the filters.', today: 'number', should: 'kept' },
      { defect: 'P7', text: 'There are none of the filters.', today: 'number', should: 'kept' },
      { defect: 'P7', text: 'There is none other than P.', today: 'number', should: 'kept' },
      { defect: 'P7', text: 'The search found none of them.', today: 'number', should: 'kept' },
      { defect: 'P7', text: 'The search found none of these.', today: 'number', should: 'kept' },
      // `none of the 5` names a set of 5, which the number check reads as any other figure: the line holds 5
      { defect: 'P7', text: 'The search found none of the 5.', today: 'number', should: 'kept' },
      { defect: 'P7', text: 'The search found none.', today: 'number', should: 'number' },
      { defect: 'P7', text: 'There are none.', today: 'number', should: 'number' },
      { defect: 'P7', text: 'None were found.', today: 'number', should: 'number' },
    ],
    exact,
    ['p1'],
  );
  // under an estimated zero, an exact zero stated of a set is a count the check cannot hold, whatever follows `none of`
  run(
    ['The search found none of the 5.', 'There were none of the five.', 'The search found none of the dozen filters.'].map((text) => ({ defect: 'P7', text, today: 'count', should: 'count' }) as const),
    member('~0 (estimated), 5 shown', { inexactCounts: [{ phrase: '~0', value: '0' }] }),
    ['p1'],
  );
  // under a count that is not known, `none of the filters` is zero in every form
  run(
    [
      { defect: 'P7', text: 'The search found none of the filters.', today: 'count', should: 'count' },
      { defect: 'P7', text: 'The search has none of the filters.', today: 'count', should: 'count' },
    ],
    member('not known', { unknownCountKeys: new Set(['p1']) }),
    ['p1'],
  );
});

describe('P6: a ranking reads a scale after digits as a range does, none is not a number, and a figure split into scales is one number', () => {
  run([{ defect: 'P6', text: 'Item T-2 has the largest figure, 5 thousand.', today: 'comparison', should: 'kept' }], figures('4200', '5000'), BOTH);
  run([{ defect: 'P6', text: 'Item T-1 has the smallest figure, 4.2 thousand.', today: 'comparison', should: 'kept' }], figures('4200', '5000'), BOTH);
  run([{ defect: 'P6', text: 'Item T-1 has the smallest figure, 4.3 thousand.', today: 'number', should: 'number' }], figures('4200', '5000'), BOTH);
  // `none of these ...` states no zero when a number word follows (`twenty-five`, `the dozen`, `the hundred`), and the number it does state is the one a line holds
  const estimatedZero = (shown: string): CheckedText => member(`~0 (estimated), ${shown} shown`, { inexactCounts: [{ phrase: '~0', value: '0' }] });
  run([{ defect: 'P6', text: 'None of these twenty-five share a filter.', today: 'count', should: 'comparison' }], estimatedZero('25'), ['p1']);
  run([{ defect: 'P6', text: 'None of the dozen share a filter.', today: 'count', should: 'comparison' }], estimatedZero('12'), ['p1']);
  run([{ defect: 'P6', text: 'None of the hundred share a filter.', today: 'count', should: 'comparison' }], estimatedZero('100'), ['p1']);
  run([{ defect: 'P6', text: 'None of these three share a filter.', today: 'comparison', should: 'comparison' }], estimatedZero('7'), ['p1']);
  run([{ defect: 'P6', text: 'None of these twenty-five share a filter.', today: 'count', should: 'number' }], estimatedZero('7'), ['p1']);
  run([{ defect: 'P6', text: 'None of the filters share a name.', today: 'count', should: 'count' }], estimatedZero('7'), ['p1']);
  run([{ defect: 'P6', text: 'There are none.', today: 'number', should: 'kept' }], member('none'), ['p1']);
  run([{ defect: 'P6', text: '4 thousand 2 hundred and 5 members.', today: 'number', should: 'kept' }], member('4205'), ['p1']);
  run([{ defect: 'P6', text: '4 thousand 5 members.', today: 'number', should: 'kept' }], member('4005'), ['p1']);
  run([{ defect: 'P6', text: '4 thousand 5 members.', today: 'number', should: 'number' }], member('4205'), ['p1']);
});

describe('the cost of the ranking checks stays bounded on a long word before the ranking word', () => {
  it.each(['Nine is {w}, the largest figure.', 'Nine is {w} - the largest figure.', 'Item T-2 has nine {w} (the largest figure).'])('judges %s within a second', (template) => {
    const text = template.replace('{w}', 'a'.repeat(3800 - template.length));
    const started = performance.now();
    verdictOf(text, figures('3', '7'), BOTH);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
