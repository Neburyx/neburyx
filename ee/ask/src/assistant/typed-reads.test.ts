import { checkedTextOf as libraryCheckedTextOf } from '@neburyx-kit/grounded-answers';
import { askRunResultSchema, type AskRunResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { AssembledText, TypedRemainder } from '../case-summary/assemble.js';
import { CheckedTextRefused, checkedTextOf, evidenceOf } from '../case-summary/judge.js';
import { derivedRuleResult, expandResult, fileQueryResult, heavyResult, okResult, unknownCountResult } from '../testing/assistant-rig.js';
import { remainderOf } from './coverage.js';
import { assembleResults } from './tool-answer.js';

const asShared = (count: unknown): AskRunResult => {
  const base = okResult();
  if (base.templateId !== 'shared-attribute' || base.result.status !== 'ok') throw new Error('fixture');
  return askRunResultSchema.parse({ ...base, result: { ...base.result, count } });
};
const linkedWith = (count: unknown): AskRunResult => {
  const base = okResult();
  if (base.templateId !== 'shared-attribute' || base.result.status !== 'ok') throw new Error('fixture');
  const [match] = base.result.matchIds;
  return askRunResultSchema.parse({ templateId: 'linked-entities', result: { ...base.result, templateId: 'linked-entities', count, links: [{ match, hops: 1 }] } });
};
const patternWith = (count: unknown): AskRunResult => {
  const base = okResult();
  if (base.templateId !== 'shared-attribute' || base.result.status !== 'ok') throw new Error('fixture');
  const [match] = base.result.matchIds;
  const { status, templateVersion, nodes, edges, notices, warnings } = base.result;
  return askRunResultSchema.parse({ templateId: 'saved-pattern', result: { status, templateVersion, count, matches: [{ match, hops: 1, through: [], relationships: [{ relationshipType: null, from: null, to: null }] }], nodes, edges, notices, warnings } });
};
const templateSavedWith = (count: unknown): AskRunResult => {
  const base = asShared(count);
  if (base.templateId !== 'shared-attribute') throw new Error('fixture');
  return askRunResultSchema.parse({ templateId: 'saved-pattern', result: base.result });
};
const expandPartial = (): AskRunResult => expandResult(true);

const KINDS: readonly (readonly [string, (count: unknown) => AskRunResult])[] = [
  ['shared-attribute', asShared],
  ['linked-entities', linkedWith],
  ['saved-pattern with matches', patternWith],
  ['saved-pattern with match ids', templateSavedWith],
];
const exact = (value: number) => ({ quality: 'exact', value, scope: 'test' });

const assembledOf = (...results: readonly AskRunResult[]): AssembledText => assembleResults(results.map((result) => ({ tool: 'read', result }))).assembled;
const refusedWith = (action: () => unknown): CheckedTextRefused => {
  try {
    action();
  } catch (error) {
    if (error instanceof CheckedTextRefused) return error;
    throw error;
  }
  throw new Error('the evidence was not refused');
};
const readOf = (assembled: AssembledText, key = 's1'): TypedRemainder => {
  const remainder = assembled.statedRemainders?.get(key);
  if (remainder === undefined) throw new Error('no typed read');
  return remainder;
};
const phrases = (list: readonly { readonly phrase: string; readonly value: string }[]): string[] => list.map((item) => `${item.phrase}|${item.value}`).sort();

describe('the remainder of a read of matches: by kind, from the one count the result states', () => {
  describe.each(KINDS)('%s', (_name, make) => {
    it('is the matches shown and the count less them, with the quality of the count, and 0 uncounted because the one count is of the whole result', () => {
      expect(remainderOf(make(exact(148)))).toEqual({ coverage: { scope: 'page', retrieved: { quality: 'exact', value: 1, scope: 'page' }, notRetrieved: { quality: 'exact', value: 147, scope: 'not-retrieved' }, uncounted: 0 } });
    });
    it('writes the sign and the figure the line writes for an estimate and for a lower bound', () => {
      expect(remainderOf(make({ quality: 'estimated', value: 40, scope: 'test' }))?.phrases).toEqual({ notRetrieved: '~ 39' });
      expect(remainderOf(make({ quality: 'lowerBound', value: 1001, scope: 'test' }))?.phrases).toEqual({ notRetrieved: '≥ 1,000' });
    });
    it('is an exact zero when the count is exact and everything is shown, with no phrase', () => {
      expect(remainderOf(make(exact(1)))?.coverage.notRetrieved).toEqual({ quality: 'exact', value: 0, scope: 'not-retrieved' });
      expect(remainderOf(make(exact(1)))?.phrases).toBeUndefined();
    });
    it('is not given a 0 uncounted when the count is not known: no shown match has a counted remainder', () => {
      expect(remainderOf(make({ quality: 'unknown', scope: 'test' }))?.coverage).toEqual({ scope: 'page', retrieved: { quality: 'exact', value: 1, scope: 'page' }, notRetrieved: { quality: 'unknown', scope: 'not-retrieved' }, uncounted: 1 });
    });
    it('states an omitted remainder when the count is not exact and nothing is left to retrieve: the quality is kept, no exact zero, no phrase', () => {
      for (const quality of ['lowerBound', 'estimated'] as const) {
        const held = remainderOf(make({ quality, value: 1, scope: 'test' }));
        expect(held?.coverage.notRetrieved).toEqual({ quality, value: 0, scope: 'not-retrieved' });
        expect(held?.coverage.uncounted).toBe(0);
        expect(held?.phrases).toEqual({ notRetrievedOmitted: true });
      }
      expect(readOf(assembledOf(make({ quality: 'lowerBound', value: 1, scope: 'test' }))).phrases?.notRetrieved).toBeUndefined();
    });
    it('never goes below zero when the count is less than what is shown', () => {
      expect(remainderOf(make(exact(0)))?.coverage.notRetrieved).toEqual({ quality: 'exact', value: 0, scope: 'not-retrieved' });
    });
  });

  it('an expansion: its anchor is no match, and a read with no page left is an exact zero because no page has more', () => {
    expect(remainderOf(expandResult())).toEqual({ coverage: { scope: 'page', retrieved: { quality: 'exact', value: 2, scope: 'page' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 } });
  });

  it('an expansion with a page that has more keeps its lower bound with no remainder: the remainder is omitted, never an exact zero', () => {
    expect(remainderOf(expandPartial())?.coverage.notRetrieved).toEqual({ quality: 'lowerBound', value: 0, scope: 'not-retrieved' });
    expect(remainderOf(expandPartial())?.phrases).toEqual({ notRetrievedOmitted: true });
  });

  it('a derived rule run: the ends of every rule, each counted by its own rule; an anchor listed by a rule is no match', () => {
    expect(remainderOf(derivedRuleResult())).toEqual({ coverage: { scope: 'page', retrieved: { quality: 'exact', value: 3, scope: 'page' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 } });
    expect(remainderOf(derivedRuleResult({ quality: 'exact', value: 5 }))?.coverage.notRetrieved).toEqual({ quality: 'exact', value: 4, scope: 'not-retrieved' });
    expect(remainderOf(derivedRuleResult({ quality: 'lowerBound', value: 5 }))?.coverage.notRetrieved).toEqual({ quality: 'lowerBound', value: 4, scope: 'not-retrieved' });
  });

  it('a derived rule run in which one rule does not know its count: unknown, with the ends shown uncounted', () => {
    expect(remainderOf(derivedRuleResult({ quality: 'unknown' }))?.coverage).toMatchObject({ notRetrieved: { quality: 'unknown' }, uncounted: 3 });
  });

  it('states no remainder for a file query, a heavy stop or a read that found nothing', () => {
    expect(remainderOf(fileQueryResult())).toBeUndefined();
    expect(remainderOf(heavyResult())).toBeUndefined();
  });
});

function readOfAssembled(result: AskRunResult): TypedRemainder | undefined {
  return assembledOf(result).statedRemainders?.get('s1');
}

describe('the typed reads the library takes', () => {
  const cases: readonly (readonly [string, AskRunResult])[] = [
    ['an exact count with a remainder', asShared(exact(148))],
    ['an estimated count', asShared({ quality: 'estimated', value: 40, scope: 'test' })],
    ['a lower bound with a remainder', asShared({ quality: 'lowerBound', value: 1500, scope: 'test' })],
    ['an unknown count', unknownCountResult()],
    ['an exact zero remainder', asShared(exact(1))],
    ['an expansion', expandResult()],
    ['a derived rule run', derivedRuleResult({ quality: 'estimated', value: 9 })],
    ['a linked-entities read', linkedWith(exact(3))],
    ['a saved pattern', patternWith(exact(3))],
  ];
  it.each(cases)('accepts %s, and holds for the s line what the assembly holds', (_name, result) => {
    const assembled = assembledOf(result);
    expect(readOfAssembled(result)).toBeDefined();
    const built = libraryCheckedTextOf(evidenceOf(assembled));
    if (!built.ok) throw new Error(JSON.stringify(built.failure));
    expect(built.value.lines.get('s1')).toBe(assembled.lines.get('s1'));
    expect(built.value.readElements?.get('s1')).toEqual(assembled.readElements?.get('s1'));
    expect([...built.value.unknownCountKeys].sort()).toEqual([...assembled.unknownCountKeys].sort());
    expect(phrases(built.value.inexactCounts)).toEqual(phrases(assembled.inexactCounts));
    expect(built.value.readKeys).toContain('s1');
  });

  it('holds, for several reads, the same unknown keys, phrases and elements as the assembly', () => {
    const assembled = assembledOf(asShared({ quality: 'lowerBound', value: 1500, scope: 'test' }), expandResult(), unknownCountResult(), fileQueryResult());
    const built = libraryCheckedTextOf(evidenceOf(assembled));
    if (!built.ok) throw new Error(JSON.stringify(built.failure));
    // the file query states no remainder: it is not a typed read, and its unknown count or phrase is the assembly's
    const typed = new Set(assembled.statedRemainders?.keys());
    expect([...typed]).toEqual(['s1', 's2', 's3']);
    expect([...built.value.unknownCountKeys].sort()).toEqual(['s3']);
    expect(phrases(built.value.inexactCounts)).toEqual(phrases(assembled.inexactCounts.filter((item) => item.phrase.startsWith('≥ 1,4'))));
    for (const key of typed) expect(built.value.readElements?.get(key)).toEqual(assembled.readElements?.get(key));
  });

  it('the checker input keeps what the assembly holds, with no verdict input changed', () => {
    const assembled = assembledOf(asShared({ quality: 'estimated', value: 40, scope: 'test' }));
    const checked = checkedTextOf(assembled);
    expect(checked.inexactCounts).toEqual(assembled.inexactCounts);
    expect(checked.readElements).toEqual(assembled.readElements);
    expect(checked.lines).toEqual(assembled.lines);
  });

  it('never makes a remainder a standalone count: no count has the scope of a remainder or the key of a read', () => {
    const assembled = assembledOf(asShared(exact(148)), expandResult(), derivedRuleResult());
    const evidence = evidenceOf(assembled);
    expect(evidence.reads?.length).toBe(3);
    for (const count of evidence.counts ?? []) {
      expect(count.label.scope).not.toBe('not-retrieved');
      expect(count.key).not.toMatch(/^[sc]\d+$/u);
    }
  });

  it('adds no read: the reads of the evidence are exactly the reads of the turn that state a remainder', () => {
    const assembled = assembledOf(asShared(exact(148)), fileQueryResult());
    expect(evidenceOf(assembled).reads?.map((read) => read.record.key)).toEqual(['s1']);
  });
});

describe('malformed reads are refused with the problem and the place', () => {
  const assembled = assembledOf(asShared({ quality: 'estimated', value: 40, scope: 'test' }));
  const remainder = readOf(assembled);
  const withRemainder = (change: TypedRemainder): AssembledText => ({ ...assembled, statedRemainders: new Map([['s1', change]]) });
  const covered = (coverage: Partial<Record<string, unknown>>): TypedRemainder => ({ ...remainder, coverage: { ...remainder.coverage, ...coverage } as TypedRemainder['coverage'] });

  const cases: readonly (readonly [string, AssembledText, string])[] = [
    ['a coverage whose scope is neither input nor page', withRemainder(covered({ scope: 'whole' })), 'reads.0.record.coverage.scope'],
    ['a retrieved scope that differs from the coverage scope', withRemainder(covered({ retrieved: { quality: 'exact', value: 1, scope: 'input' } })), 'retrieved-scope-mismatch (reads.0.record.coverage.retrieved.scope)'],
    ['a not-retrieved scope other than not-retrieved', withRemainder(covered({ notRetrieved: { quality: 'estimated', value: 39, scope: 'page' } })), 'not-retrieved-scope-mismatch (reads.0.record.coverage.notRetrieved.scope)'],
    ['an inexact label with a missing phrase', withRemainder({ coverage: remainder.coverage }), 'missing-phrase (s1, reads.0.phrases.notRetrieved)'],
    ['a phrase that is not on its line', withRemainder({ ...remainder, phrases: { notRetrieved: '~ 38' } }), 'phrase-not-on-line (s1, reads.0.phrases.notRetrieved)'],
    ['a listed element the text does not hold', { ...assembled, readElements: new Map([['s1', ['r9']]]) }, 'unresolved-reference (s1, reads.0.record.listed.0)'],
  ];
  it.each(cases)('%s', (_name, broken, message) => {
    expect(refusedWith(() => checkedTextOf(broken)).message).toContain(message);
  });

  it('accepts the same read when it is well formed', () => {
    expect(() => checkedTextOf(assembled)).not.toThrow();
  });
});
