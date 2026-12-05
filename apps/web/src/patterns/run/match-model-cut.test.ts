import { describe, expect, it } from 'vitest';
import { patternRunOkSchema, type ElementRef, type GraphNode } from '@neburyx/contracts';
import { node, ref as nodeRef } from '../../state/test-data.js';
import { cutMatchCount, detailsOf, pathOf } from './match-model.js';

const ref = (stableId: string): ElementRef => ({ sourceId: 'a', entityType: 'kind-a', stableId });
const held = (id: string, display: Partial<GraphNode['display']>, properties: GraphNode['properties'] = []): GraphNode => ({ ...node('a', id), ref: nodeRef('a', 'kind-a', id), display: { title: `Title ${id}`, type: 'kind-a', ...display }, properties });
const answerOf = (nodes: GraphNode[], matches: string[]) =>
  patternRunOkSchema.parse({
    status: 'ok',
    templateVersion: '1',
    count: { value: matches.length, quality: 'exact', scope: 'matches' },
    matches: matches.map((id) => ({ match: ref(id), hops: 1, through: [], relationships: [{ relationshipType: 'r', from: ref('s'), to: ref(id) }] })),
    nodes,
    edges: [],
    notices: [],
    warnings: [],
  });
const prop = (key: string, value: unknown, extra: object = {}) => ({ key, value, dataClass: 'text' as const, masked: false, ...extra });

describe('a pattern match that holds a cut value', () => {
  const answer = answerOf([held('m1', { truncated: { limit: 1024 } }, [prop('note', 'Dear', { truncated: { limit: 1024 } }), prop('blob', undefined, { truncated: { limit: 2048 } })]), held('m2', {})], ['m1', 'm2']);
  const [first, second] = answer.matches;
  if (first === undefined || second === undefined) throw new Error('no matches');

  it('shows a cut title ending in "…" with its limit, and a whole title as before', () => {
    expect(pathOf(first, answer, false).filter((part) => part.kind === 'entity').at(-1)).toMatchObject({ text: 'Title m1…', titleCut: { limit: 1024 } });
    expect(pathOf(second, answer, false).filter((part) => part.kind === 'entity').at(-1)).toMatchObject({ text: 'Title m2', gap: false });
    expect(pathOf(second, answer, false).some((part) => part.kind === 'entity' && part.titleCut !== undefined)).toBe(false);
  });

  it('shows a cut property as its start with the limit, and a left-out one with no text, never empty', () => {
    const { shown } = detailsOf(first, answer, false, () => [], () => []);
    expect(shown).toEqual([
      { label: 'note', value: 'Dear…', cut: { limit: 1024 } },
      { label: 'blob', value: '', cut: { limit: 2048 }, leftOut: true },
    ]);
  });

  it('counts the matches held that have a cut value, and a masked cut value counts for none', () => {
    expect(cutMatchCount(answer, false, () => [], () => [])).toBe(1);
    expect(cutMatchCount(answerOf([held('m1', {}, [prop('note', 'J•••', { masked: true, truncated: { limit: 1024 } })])], ['m1']), false, () => [], () => [])).toBe(0);
    const personalOnly = answerOf([held('m1', {}, [prop('note', 'Dear', { truncated: { limit: 1024 } })])], ['m1']);
    expect(cutMatchCount(personalOnly, false, () => ['note'], () => [])).toBe(1);
    expect(cutMatchCount(personalOnly, true, () => ['note'], () => [])).toBe(0);
  });
});
