import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StatementCheckCaseError, judgeSentences, lengthLimitCheck, runStatementCheckContract, type CheckedText, type RemovalReason, type Sentence, type StatementCheck } from '@neburyx-kit/grounded-answers';
import { describe, expect, it } from 'vitest';

const TEXT: CheckedText = {
  text: 'n1: Basket A (id a1)\nn2: Basket B (id b2)',
  keys: new Map([['n1', 'entity'], ['n2', 'entity']]),
  lines: new Map([['n1', 'Basket A (id a1)'], ['n2', 'Basket B (id b2)']]),
  inexactCounts: [],
  unknownCountKeys: new Set(),
};

interface Expectation {
  readonly name: string;
  readonly sentence: Sentence;
  readonly expected: 'kept' | RemovalReason;
}

/** The sentences and the verdicts a reader of the checked text expects, written here and not taken from the package. */
const EXPECTATIONS: readonly Expectation[] = [
  { name: 'a sentence that cites a key that was sent and names only what the text holds', sentence: { text: 'Basket A is listed.', cites: ['n1'] }, expected: 'kept' },
  { name: 'a sentence that cites a key that was not sent', sentence: { text: 'Basket A is listed.', cites: ['n9'] }, expected: 'citation' },
  { name: 'a sentence with a number that no cited line holds', sentence: { text: 'Basket A has 4821 rows.', cites: ['n1'] }, expected: 'number' },
  { name: 'a sentence that states a verdict', sentence: { text: 'Basket B is guilty.', cites: ['n2'] }, expected: 'verdict' },
];

/** The names of the expectations the installed judge does not meet, with the reason it gave; never the text of a sentence. */
function unmet(expectations: readonly Expectation[], checks: readonly StatementCheck[] = []): string[] {
  return expectations.flatMap((each) => {
    const judged = judgeSentences([each.sentence], TEXT, { statementChecks: checks });
    const got = judged.rejected[0]?.reason ?? (judged.kept.length === 1 ? 'kept' : 'neither');
    return got === each.expected ? [] : [`${each.name}: expected ${each.expected}, got ${got}`];
  });
}

/** Runs the shipped contract and returns the number of cases; a failure is reported by the name of the case only, never the error or its cause, which can hold the text of a sentence. */
function runContract(check: StatementCheck): number {
  try {
    return runStatementCheckContract(check);
  } catch (error) {
    throw new Error(error instanceof StatementCheckCaseError ? `the statement-check contract: case ${JSON.stringify(error.caseName)} is not met` : 'the statement-check contract: a case is not met');
  }
}

describe('the statement-check contract of the pinned grounded-answers', () => {
  it('runs its cases against the sample check of the package and runs at least one', () => {
    expect(runContract(lengthLimitCheck(30))).toBeGreaterThan(0);
  });

  it('cannot run without a check', () => {
    expect(() => runContract(undefined as never)).toThrow();
  });

  it('is reported by case name only, when a check throws an error that holds the text of a sentence', () => {
    const leaking: StatementCheck = { name: 'leaking', reason: 'citation', refuses: (sentence) => { throw new Error(`refused: ${sentence.text}`); } };
    let report = '';
    try {
      runContract(leaking);
    } catch (error) {
      report = error instanceof Error ? error.message : '';
    }
    expect(report).toMatch(/^the statement-check contract: case "[^"]+" is not met$/u);
    expect(report).not.toContain('refused:');
    expect(report).not.toMatch(/Basket/u);
  });
});

describe('the installed judge, on sentences with expected verdicts written here', () => {
  it('keeps and removes each sentence exactly as expected, with the reason of the first check that refused it', () => {
    expect(unmet(EXPECTATIONS)).toEqual([]);
  });

  it('is not vacuous: a wrong expectation is reported by its name, without the sentence', () => {
    const wrong: Expectation[] = [{ ...EXPECTATIONS[0], expected: 'verdict' } as Expectation];
    const lines = unmet(wrong);
    expect(lines).toEqual([`${EXPECTATIONS[0]?.name ?? ''}: expected verdict, got kept`]);
    expect(lines.join('\n')).not.toContain('Basket A is listed');
  });

  it('applies a check of the host to a sentence the built-in checks kept, and removes it with the check\'s reason', () => {
    expect(unmet([{ ...EXPECTATIONS[0], expected: 'citation' } as Expectation], [lengthLimitCheck(5)])).toEqual([]);
  });
});

describe('the folder of the suites', () => {
  it('holds no copy of the claim suites that belong to the product', () => {
    const names = readdirSync(fileURLToPath(new URL('.', import.meta.url)));
    expect(names.filter((name) => /claim/iu.test(name))).toEqual([]);
  });
});
