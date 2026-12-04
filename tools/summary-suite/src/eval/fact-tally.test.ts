import { describe, expect, it } from 'vitest';
import { jsonOf, textOf, type Report, type ViewReport } from './report.js';

const view = (id: string, found: readonly string[], missed: readonly string[], status: ViewReport['status'] = 'ok'): ViewReport => ({
  id,
  kind: 'demo',
  status,
  calls: 1,
  factsFound: found,
  factsMissed: missed,
  claimsMade: [],
  sentencesWritten: 0,
  sentencesKept: 0,
  sentencesRemoved: 0,
  checked: true,
  keysStripped: 0,
  keysRemoved: 0,
  namesKept: [],
  verdictInTitle: 0,
  forReview: [],
  wronglyRemoved: [],
  slipped: [],
  tokens: { known: true, input: 0, output: 0 },
  milliseconds: 1,
});

const reportOf = (views: readonly ViewReport[]): Report => ({
  mode: 'stub',
  model: 'm',
  instructionsSha256: 'a'.repeat(64),
  budget: 0,
  usage: { calls: 0, inputTokens: 0, outputTokens: 0, failed: 0 } as Report['usage'],
  budgetSpent: false,
  views,
});

const totalsOf = (views: readonly ViewReport[]): { factsFound: number; factsExpected: number } => (JSON.parse(jsonOf(reportOf(views))) as { totals: { factsFound: number; factsExpected: number } }).totals;

describe('the tally of facts', () => {
  it('adds the facts found and the facts expected of the views that ran', () => {
    expect(totalsOf([view('a', ['f1', 'f2'], ['f3']), view('b', ['f1'], [])])).toMatchObject({ factsFound: 3, factsExpected: 4 });
  });

  it('leaves out a view that did not run, whatever its lists hold', () => {
    expect(totalsOf([view('a', ['f1'], ['f2']), view('b', ['f9'], ['f8'], 'not run')])).toMatchObject({ factsFound: 1, factsExpected: 2 });
  });

  it('counts a fact missed as expected and not found, as when its sentence was removed', () => {
    expect(totalsOf([view('a', [], ['f1', 'f2'])])).toMatchObject({ factsFound: 0, factsExpected: 2 });
  });

  it('counts a fact listed twice twice, as the lists were summed before', () => {
    expect(totalsOf([view('a', ['f1', 'f1'], [])])).toMatchObject({ factsFound: 2, factsExpected: 2 });
  });

  it('prints 0/0 when no fact is expected, never a rate', () => {
    expect(totalsOf([])).toMatchObject({ factsFound: 0, factsExpected: 0 });
    expect(textOf(reportOf([])).join('\n')).toContain('facts 0/0');
    expect(textOf(reportOf([view('a', [], [])])).join('\n')).toContain('facts 0/0');
  });
});
