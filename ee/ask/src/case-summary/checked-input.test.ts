import { judgeSentences, type CheckedText } from '@neburyx-kit/grounded-answers';
import { askRunResultSchema, type AskRunResult, type Count, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assembleResults, type ReadDone } from '../assistant/tool-answer.js';
import { descriptionsOf, typeLinesOf } from '../assistant/type-lines.js';
import { degreeResult, derivedRuleResult, expandResult, fileQueryResult, heavyResult, okResult, unknownCountResult } from '../testing/assistant-rig.js';
import { assembleText, type AssembledText } from './assemble.js';
import { viewCoverageOf } from './coverage.js';
import { checkedTextOf, evidenceOf } from './judge.js';

const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
const node = (stableId: string, title: string): GraphNode => ({ ref: ref(stableId), display: { title, type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edgeOf = (from: GraphNode, to: GraphNode, count: Count): GraphEdge => ({
  ref: { sourceId: 'demo', aggregate: { type: 'USES', from: from.ref, to: to.ref } },
  memberCount: count,
  from: from.ref,
  to: to.ref,
  type: 'USES',
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});
const ana = node('W-1', 'Ana Silva');
const bo = node('W-2', 'Bo Chen');
const cy = node('W-3', 'Cy Park');
const reading: SummaryReading = {
  nodes: [ana, bo, cy],
  edges: [edgeOf(ana, bo, { quality: 'lowerBound', value: 400, scope: 'aggregate:members' }), edgeOf(bo, cy, { quality: 'unknown', scope: 'aggregate:members' }), edgeOf(ana, cy, { quality: 'estimated', value: 12, scope: 'aggregate:members' })],
  unresolved: 0,
  omitted: false,
  notRetrieved: { quality: 'estimated', value: 1234, scope: 'coverage' },
  uncounted: 0,
};
const withCount = (base: AskRunResult, count: unknown): AskRunResult => {
  if (base.templateId !== 'shared-attribute' || base.result.status !== 'ok') throw new Error('fixture');
  return askRunResultSchema.parse({ ...base, result: { ...base.result, count } });
};
const fileQueryWith = (count: unknown): AskRunResult => {
  const base = fileQueryResult();
  if (base.templateId !== 'file-query') throw new Error('fixture');
  return askRunResultSchema.parse({ ...base, result: { ...base.result, count } });
};

const READS: readonly ReadDone[] = [
  { tool: 'shared', result: withCount(okResult(), { quality: 'exact', value: 148, scope: 'test' }) },
  { tool: 'expand', result: expandResult() },
  { tool: 'derived', result: derivedRuleResult({ quality: 'estimated', value: 9 }) },
  { tool: 'unknown', result: unknownCountResult() },
  { tool: 'file', result: fileQueryWith({ quality: 'lowerBound', value: 25, scope: 'rows' }) },
  { tool: 'file-unknown', result: fileQueryWith({ quality: 'unknown', scope: 'rows' }) },
  { tool: 'degree', result: degreeResult() },
  { tool: 'heavy', result: heavyResult() },
  { tool: 'nothing' },
  { tool: 'typology', typology: ['A fan-out moves money to many accounts.'] },
  { tool: 'notes', written: { sentences: [{ text: 'A note of the person.', citations: [] }], notRead: 0 } },
  { tool: 'partial', result: withCount(okResult(), { quality: 'lowerBound', value: 1, scope: 'test' }) },
];
// the reads that state no remainder: the application's own reads
const APPLICATION = ['s5', 's6', 's7', 's8', 's9', 's10', 's11'];

const view = assembleText(reading);
const offered = {
  entityTypes: [{ type: 'widget', label: 'Widget', displayName: 'Widget', description: 'A thing the shop sells.' }],
  relationshipTypes: [{ type: 'USES', description: 'One widget uses another.' }],
};
const built = assembleResults(READS, view, undefined, viewCoverageOf(reading));
const typeLines = typeLinesOf(offered as never, built.assembled, 'what is a widget', [], []);
const input = checkedTextOf(built.assembled, undefined, descriptionsOf(typeLines));

/** The checker input expected from the typed evidence: the keys, lines, read keys, description keys and listed elements as the assembly holds them, the unknown keys and inexact phrases from the counts and stated remainders, with the view's estimate in the spaced form the checks read. */
function before(assembled: AssembledText, readKeys: readonly string[]): { readonly keys: string[]; readonly lines: [string, string][]; readonly readKeys: string[]; readonly descriptionKeys: string[]; readonly unknown: string[]; readonly inexact: string[]; readonly readElements: [string, readonly string[]][] } {
  const sorted = <T>(list: Iterable<T>): T[] => [...list].sort();
  const stated = [...(assembled.statedRemainders ?? [])];
  return {
    keys: sorted([...assembled.keys.keys(), ...readKeys, ...typeLines.keys]),
    lines: sorted([...assembled.lines, ...typeLines.lines].map(([key, line]) => `${key}\u0000${line}`)).map((joined) => joined.split('\u0000') as [string, string]),
    readKeys: sorted(readKeys),
    descriptionKeys: sorted(typeLines.keys),
    unknown: sorted([...(assembled.counts ?? []).filter((count) => count.label.quality === 'unknown').map((count) => count.key), ...stated.filter(([, held]) => held.coverage.notRetrieved.quality === 'unknown').map(([key]) => key)]),
    inexact: sorted([
      ...(assembled.counts ?? []).flatMap((count) => (count.phrase === undefined || count.label.quality === 'unknown' ? [] : [`${count.phrase}|${count.label.value}`])),
      ...stated.flatMap(([key, held]) => {
        const phrase = held.phrases?.notRetrieved;
        const label = held.coverage.notRetrieved;
        return phrase === undefined || label.quality === 'unknown' ? [] : [`${key === 'c1' ? phrase.replace(/^~(?! )/u, '~ ') : phrase}|${label.value}`];
      }),
    ]),
    readElements: sorted([...(assembled.readElements ?? [])].map(([key, listed]) => [key, listed] as [string, readonly string[]])),
  };
}
const after = (checked: CheckedText) => ({
  keys: [...checked.keys.keys()].sort(),
  lines: [...checked.lines].map(([key, line]) => `${key}\u0000${line}`).sort().map((joined) => joined.split('\u0000') as [string, string]),
  readKeys: [...(checked.readKeys ?? [])].sort(),
  descriptionKeys: [...(checked.descriptionKeys ?? [])].sort(),
  unknown: [...checked.unknownCountKeys].sort(),
  // the view's estimate is the one value the product maps after the call: it is compared in the form the checks read
  inexact: checked.inexactCounts.map((item) => `${item.phrase}|${item.value}`).sort(),
  readElements: [...(checked.readElements ?? [])].map(([key, listed]) => [key, listed] as [string, readonly string[]]).sort(),
});

describe('the checker input, as the check reads it, for every kind of line the product writes', () => {
  it('equals the input the assembly gave before for the keys, lines, read keys, description keys, unknown-count keys, counts and listed elements', () => {
    const expected = before(built.assembled, built.readKeys);
    const actual = after(input);
    expect(actual.keys).toEqual(expected.keys);
    expect(actual.lines).toEqual(expected.lines);
    expect(actual.readKeys).toEqual(expected.readKeys);
    expect(actual.descriptionKeys).toEqual(expected.descriptionKeys);
    expect(actual.unknown).toEqual(expected.unknown);
    expect(actual.inexact).toEqual(expected.inexact);
    expect(actual.readElements).toEqual(expected.readElements);
  });

  it('holds a meaning line, a typology line, a coverage line and every read line as a key that is no element', () => {
    for (const key of ['c1', 't1', 'm1', 'm2', ...built.readKeys.filter((key) => key.startsWith('s'))]) expect(input.keys.get(key), key).toBe(true);
    expect(input.readKeys).toEqual(new Set(built.readKeys));
  });
});

describe('every read is held by the library, as a typed read or as an application read', () => {
  const evidence = evidenceOf(built.assembled, undefined, descriptionsOf(typeLines));

  it('types the reads that state a remainder and the coverage line, and states the others as application reads with no coverage', () => {
    expect((evidence.reads ?? []).map((read) => read.record.key)).toEqual(['c1', 's1', 's2', 's3', 's4', 's12']);
    expect((evidence.applicationReads ?? []).map((read) => read.key)).toEqual(APPLICATION);
    for (const read of evidence.applicationReads ?? []) expect(Object.keys(read).sort()).toEqual(['key', 'line', 'listed']);
  });

  it('keeps the key of every line in the library result, and carries the library remainders whole', () => {
    expect(input.readKeys).toEqual(new Set(['c1', 's1', 's2', 's3', 's4', ...APPLICATION, 's12', 't1']));
    expect([...(input.remainders?.keys() ?? [])].sort()).toEqual(['c1', 's1', 's12', 's2', 's3', 's4']);
    expect(input.remainders?.get('s12')).toEqual({ quality: 'lowerBound', value: 0, scope: 'not-retrieved', omitted: true });
    expect(input.omittedRemainders).toEqual(new Set(['s12']));
  });

  it("gives a file query's count to its line as the run states it: a lower bound with its phrase, an unknown one with no phrase, and an exact one nothing", () => {
    const counts = evidence.counts ?? [];
    const own = (key: string) => counts.filter((count) => count.key === key);
    expect(own('s5')).toEqual([{ key: 's5', label: { quality: 'lowerBound', value: 25, scope: 'rows' }, phrase: '≥ 25' }]);
    expect(own('s6')).toEqual([{ key: 's6', label: { quality: 'unknown', scope: 'rows' } }]);
    expect(input.unknownCountKeys.has('s6')).toBe(true);
    expect(input.inexactCounts.map((item) => item.phrase)).toContain('≥ 25');
    for (const key of ['s7', 's8', 's9', 's10', 's11']) expect(own(key)).toEqual([]);
  });

  it('states a read whose remainder is nil and whose count is not exact as an omitted remainder that keeps its quality, with no phrase and no exact zero', () => {
    const read = (evidence.reads ?? []).find((item) => item.record.key === 's12');
    expect(read?.phrases).toEqual({ notRetrievedOmitted: true });
    expect(read?.record.coverage.notRetrieved).toEqual({ quality: 'lowerBound', value: 0, scope: 'not-retrieved' });
    expect(input.unknownCountKeys.has('s12')).toBe(false);
    expect(input.inexactCounts.every((item) => item.value !== '0')).toBe(true);
  });

  it('refuses an application read that lists an element the text does not hold, and an omission on a read that is not nil', () => {
    const missing = { ...built.assembled, readElements: new Map([...(built.assembled.readElements ?? []), ['s9', ['r999']]]) };
    expect(() => checkedTextOf(missing, undefined, descriptionsOf(typeLines))).toThrow(/unresolved-reference \(s9, applicationReads\.\d+\.listed\.0\)/);
    const read = built.assembled.statedRemainders?.get('s1');
    if (read === undefined) throw new Error('fixture');
    const wrong = { ...built.assembled, statedRemainders: new Map([...(built.assembled.statedRemainders ?? []), ['s1', { ...read, phrases: { ...read.phrases, notRetrievedOmitted: true as const } }]]) };
    expect(() => checkedTextOf(wrong, undefined, descriptionsOf(typeLines))).toThrow(/unexpected-omission \(s1, reads\.\d+\.phrases\.notRetrievedOmitted\)/);
  });
});

describe('the library result is the input', () => {
  it('gives the view estimate in the form the checks read, and no other count', () => {
    const phrases = input.inexactCounts.map((item) => item.phrase);
    expect(phrases).toContain('~ 1,234');
    expect(phrases).not.toContain('~1,234');
  });

  it('crosses to a worker whole: the maps and sets are intact and give the same verdict as the original', () => {
    const copy = structuredClone(input);
    expect(copy.keys).toEqual(input.keys);
    expect(copy.readKeys).toEqual(input.readKeys);
    expect(copy.descriptionKeys).toEqual(input.descriptionKeys);
    expect(copy.unknownCountKeys).toEqual(input.unknownCountKeys);
    const sentences = [{ text: 'The view left ~ 1,234 not yet retrieved.', cites: ['c1'] }, { text: 'The view left ~1,234 not yet retrieved.', cites: ['c1'] }];
    expect(judgeSentences(sentences, copy)).toEqual(judgeSentences(sentences, input));
  });
});
