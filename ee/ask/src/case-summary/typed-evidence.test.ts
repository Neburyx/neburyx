import { checkedTextOf as libraryCheckedTextOf, type HostDescription } from '@neburyx-kit/grounded-answers';
import type { Count, GraphEdge, GraphNode, SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assembleResults } from '../assistant/tool-answer.js';
import { fileQueryResult, lowerBoundResult } from '../testing/assistant-rig.js';
import { descriptionsOf, typeLinesOf } from '../assistant/type-lines.js';
import { assembleText, countPhrase, type AssembledText } from './assemble.js';
import { CheckedTextRefused, checkedTextOf, evidenceOf } from './judge.js';

const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
const node = (stableId: string, title: string): GraphNode => ({ ref: ref(stableId), display: { title, type: 'widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const reading = (nodes: GraphNode[], edges: GraphEdge[] = []): SummaryReading => ({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 });
const edgeOf = (from: GraphNode, to: GraphNode, count?: Count): GraphEdge => ({
  ref: { sourceId: 'demo', aggregate: { type: 'USES', from: from.ref, to: to.ref } },
  ...(count === undefined ? {} : { memberCount: count }),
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
const COUNTS: Record<string, Count> = {
  exact: { quality: 'exact', value: 7, scope: 'aggregate:members' },
  estimated: { quality: 'estimated', value: 12, scope: 'aggregate:members', observedAt: '2026-01-05T00:00:00Z' },
  lowerBound: { quality: 'lowerBound', value: 400, scope: 'aggregate:members' },
  unknown: { quality: 'unknown', scope: 'aggregate:members' },
};
const withCount = (count?: Count): AssembledText => assembleText(reading([ana, bo], [edgeOf(ana, bo, count)]));
const refusedWith = (action: () => unknown): CheckedTextRefused => {
  try {
    action();
  } catch (error) {
    if (error instanceof CheckedTextRefused) return error;
    throw error;
  }
  throw new Error('the evidence was not refused');
};
/** The assembled text with one field replaced, as a malformed piece would reach the builder. */
const altered = (assembled: AssembledText, change: Partial<AssembledText>): AssembledText => ({ ...assembled, ...change });

describe('a member count as typed evidence', () => {
  it.each(Object.entries(COUNTS))('a %s count is a count of its line, with the label of the count and the phrase of the line only when it is not exact', (quality, count) => {
    const assembled = withCount(count);
    const counts = evidenceOf(assembled).counts ?? [];
    expect(counts).toHaveLength(1);
    const [held] = counts;
    expect(held?.key).toBe('e1');
    expect(held?.label.quality).toBe(count.quality);
    expect(held?.label.scope).toBe('aggregate:members');
    if (quality === 'estimated' || quality === 'lowerBound') expect(held?.phrase).toBe(countPhrase(count));
    else expect(held?.phrase).toBeUndefined();
    expect(libraryCheckedTextOf(evidenceOf(assembled)).ok).toBe(true);
  });

  it('carries the figure of an estimate without the time it was observed, which the checks never read, and no value for an unknown count', () => {
    expect(evidenceOf(withCount(COUNTS.estimated)).counts?.[0]?.label).toEqual({ quality: 'estimated', value: 12, scope: 'aggregate:members' });
    expect(evidenceOf(withCount(COUNTS.unknown)).counts?.[0]?.label).toEqual({ quality: 'unknown', scope: 'aggregate:members' });
  });

  it('adds no count for a relationship line that states none', () => {
    expect(evidenceOf(withCount()).counts ?? []).toEqual([]);
  });

  it('follows the rendering of the line: the phrase is the one the line writes', () => {
    const assembled = withCount(COUNTS.lowerBound);
    expect(assembled.lines.get('e1')).toContain(evidenceOf(assembled).counts?.[0]?.phrase ?? 'absent');
  });

  it('gives the library the counts of the lines: an unknown key and the inexact phrases, for the element lines', () => {
    const assembled = assembleText(reading([ana, bo, cy], [edgeOf(ana, bo, COUNTS.lowerBound), edgeOf(bo, cy, COUNTS.unknown), edgeOf(ana, cy, COUNTS.estimated)]));
    const built = libraryCheckedTextOf(evidenceOf(assembled));
    if (!built.ok) throw new Error('refused');
    const counts = assembled.counts ?? [];
    expect([...built.value.unknownCountKeys].sort()).toEqual(counts.filter((count) => count.label.quality === 'unknown').map((count) => count.key));
    const phrases = (list: readonly { readonly phrase: string; readonly value: string }[]): string[] => list.map((item) => `${item.phrase}|${item.value}`).sort();
    expect(phrases(built.value.inexactCounts)).toEqual(phrases(counts.flatMap((count) => (count.phrase === undefined || count.label.quality === 'unknown' ? [] : [{ phrase: count.phrase, value: String(count.label.value) }]))));
    expect(built.value.inexactCounts).toHaveLength(2);
    expect(built.value.lines.get('e1')).toBe(assembled.lines.get('e1'));
  });

  it('keeps the checker input as it was: the count never reaches a field that counts relationships', () => {
    const assembled = withCount(COUNTS.estimated);
    const checked = checkedTextOf(assembled);
    expect(checked.inexactCounts).toEqual([{ phrase: '~12 (estimated)', value: '12' }]);
    expect([...checked.unknownCountKeys]).toEqual([]);
  });
});

describe('malformed counts are refused with the problem and the place', () => {
  const assembled = withCount(COUNTS.estimated);
  const [count] = assembled.counts ?? [];
  if (count === undefined) throw new Error('no count');
  const cases: readonly (readonly [string, Partial<AssembledText>, string])[] = [
    ['an inexact count with no phrase', { counts: [{ key: 'e1', label: count.label }] }, 'missing-phrase (e1, counts.0.phrase)'],
    ['a phrase that is not on its line', { counts: [{ ...count, phrase: '~99 (estimated)' }] }, 'phrase-not-on-line (e1, counts.0.phrase)'],
    ['a phrase without the value', { counts: [{ ...count, label: { quality: 'estimated', value: 13, scope: 'aggregate:members' } }] }, 'phrase-without-value (e1, counts.0.phrase)'],
    ['a count whose key names no line', { counts: [{ ...count, key: 'e9' }] }, 'unresolved-line (e9, counts.0.key)'],
    ['an exact count that carries a phrase', { counts: [{ key: 'e1', label: { quality: 'exact', value: 12, scope: 'aggregate:members' }, phrase: '~12 (estimated)' }] }, 'unexpected-phrase (e1, counts.0.phrase)'],
    ['an unknown count that carries a phrase', { counts: [{ key: 'e1', label: { quality: 'unknown', scope: 'aggregate:members' }, phrase: 'not known' }] }, 'unexpected-phrase (e1, counts.0.phrase)'],
  ];
  it.each(cases)('%s', (_name, change, message) => {
    const refused = refusedWith(() => checkedTextOf(altered(assembled, change)));
    expect(refused.message).toContain(message);
    expect(refused.message).not.toContain('observedAt');
  });

  it('accepts the same count when it is well formed, with the same verdict input', () => {
    expect(() => checkedTextOf(assembled)).not.toThrow();
  });
});

describe('a remainder is no standalone count', () => {
  it('puts no count of the scope of a remainder, and none on the key of a typed read or a coverage line, while the counts of lines that are no typed read stay', () => {
    const { assembled } = assembleResults([{ tool: 'shared', result: lowerBoundResult() }, { tool: 'file', result: fileQueryResult() }], withCount(COUNTS.estimated));
    const evidence = evidenceOf(assembled);
    const typed = new Set((evidence.reads ?? []).map((read) => read.record.key));
    expect(typed.size).toBeGreaterThan(0);
    expect(evidence.counts?.length).toBeGreaterThan(0);
    for (const count of evidence.counts ?? []) {
      expect(count.label.scope).not.toBe('not-retrieved');
      expect(typed.has(count.key)).toBe(false);
    }
    expect((evidence.counts ?? []).map((count) => count.key)).toContain('e1');
  });
});

describe('typology lines as typed evidence', () => {
  const reads = [{ tool: 'typology', typology: ['A fan-out moves money to many accounts.', 'A cycle returns money to its source.'] }];
  const built = assembleResults(reads).assembled;

  it('are the lines the product renders, each with its key', () => {
    expect(built.typology).toEqual([
      { key: 't1', line: 't1: A fan-out moves money to many accounts.' },
      { key: 't2', line: 't2: A cycle returns money to its source.' },
    ]);
    for (const entry of built.typology ?? []) expect(built.lines.get(entry.key)).toBe(entry.line);
  });

  it('are accepted by the library, which keeps them as lines that are no element', () => {
    const result = libraryCheckedTextOf(evidenceOf(built));
    if (!result.ok) throw new Error('refused');
    expect([...result.value.readKeys ?? []]).toEqual(['s1', 't1', 't2']);
    expect(result.value.lines.get('t2')).toBe(built.lines.get('t2'));
  });

  it('are refused for a wrong-kind key and for a duplicate key', () => {
    expect(refusedWith(() => checkedTextOf(altered(built, { typology: [{ key: 'x1', line: 'x1: a' }] }))).message).toContain('wrong-key-kind (x1, typology.0.key)');
    expect(refusedWith(() => checkedTextOf(altered(built, { typology: [{ key: 't1', line: 't1: a' }, { key: 't1', line: 't1: b' }] }))).message).toContain('duplicate-key (t1, typology.1.key)');
  });
});

describe('descriptions as typed evidence', () => {
  const described = assembleText(reading([ana, bo]));
  const offered = {
    entityTypes: [{ type: 'widget', label: 'Widget', displayName: 'Widget', description: 'A thing the shop sells.' }],
    relationshipTypes: [{ type: 'USES', description: 'One widget uses another.' }],
  };
  const typeLines = typeLinesOf(offered as never, withCount(COUNTS.exact), 'what is a widget', [], []);

  it('are the meaning lines with their key, their line and the identifier their entry holds', () => {
    const descriptions = descriptionsOf(typeLines);
    expect(descriptions.map((entry) => entry.id)).toEqual(['entity:Widget', 'relationship:USES']);
    for (const entry of descriptions) expect(typeLines.lines.get(entry.key)).toBe(entry.line);
    expect(libraryCheckedTextOf({ ...evidenceOf(described), descriptions }).ok).toBe(true);
  });

  it('give the checker input the keys, lines and description keys of the meaning lines', () => {
    const checked = checkedTextOf(described, undefined, descriptionsOf(typeLines));
    expect([...checked.descriptionKeys ?? []].sort()).toEqual([...typeLines.keys].sort());
    for (const [key, line] of typeLines.lines) {
      expect(checked.keys.get(key)).toBe(true);
      expect(checked.lines.get(key)).toBe(line);
    }
  });

  it('refuse two descriptions with one identifier', () => {
    const [first] = descriptionsOf(typeLines);
    if (first === undefined) throw new Error('no description');
    const twice: HostDescription[] = [first, { ...first, key: 'm9', line: 'm9: another' }];
    expect(refusedWith(() => checkedTextOf(described, undefined, twice)).message).toContain('ambiguous-description (entity:Widget, descriptions.1.id)');
  });
});
