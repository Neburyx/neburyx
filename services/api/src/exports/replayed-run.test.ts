import { PATTERN_UNAVAILABLE_CODES, type ElementRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { elementsOfStoredRun } from './replayed-run.js';

const widget = (stableId: string): ElementRef => ({ sourceId: 'demo', entityType: 'widget', stableId });
const link = { sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'widget', stableId: 'L-1' };
const node = (stableId: string) => ({ ref: widget(stableId), display: { title: stableId, type: 'Widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edge = { ref: link, from: widget('W-1'), to: widget('W-2'), type: 'MADE_FROM', direction: 'from-to' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] };
const unknown = { quality: 'unknown' as const, scope: 'matches' };
const pattern = { status: 'ok' as const, templateVersion: '1', count: unknown, matches: [{ match: widget('W-3'), hops: 2, through: [null], relationships: [{ relationshipType: 'MADE_FROM', from: widget('W-4'), to: null }, { relationshipType: null, from: null, to: widget('W-5') }] }], nodes: [node('W-1')], edges: [edge], notices: [{ code: 'supernodesSkipped' as const, entities: [widget('W-6')] }], warnings: [] };
const template = { status: 'ok' as const, templateId: 'linked-entities', templateVersion: '1', count: unknown, matchIds: [widget('W-7')], links: [{ match: widget('W-7'), hops: 2 as const, through: widget('W-8') }], nodes: [], edges: [], notices: [], warnings: [] };
const ids = (response: unknown) => elementsOfStoredRun(response)?.entities.map((ref) => ref.stableId);

describe('what a stored answer of a run names', () => {
  it('is every element of a pattern answer: nodes, both ends of relationships, matches, the path to each and the entities of a notice', () => {
    expect(ids(pattern)).toEqual(expect.arrayContaining(['W-1', 'W-2', 'W-3', 'W-4', 'W-5', 'W-6']));
    expect(elementsOfStoredRun(pattern)?.relationships).toEqual([link]);
  });

  it('is every match of a template answer and what it was reached through', () => {
    expect(ids(template)).toEqual(expect.arrayContaining(['W-7', 'W-8']));
  });

  it('allows a count that is of the matches the answer lists', () => {
    expect(ids({ ...pattern, count: { value: 1, quality: 'exact', scope: 'matches' } })).toContain('W-3');
    expect(ids({ ...template, count: { value: 1, quality: 'lowerBound', scope: 'matches' } })).toContain('W-7');
  });

  it('is nothing for a pattern that was unavailable', () => {
    expect(elementsOfStoredRun({ status: 'unavailable', reasons: [{ code: PATTERN_UNAVAILABLE_CODES[0] }] })).toEqual({ entities: [], relationships: [] });
  });

  it.each([
    ['counts more matches than it lists', { ...pattern, count: { value: 2, quality: 'exact', scope: 'matches' } }],
    ['counts more template matches than it lists', { ...template, count: { value: 2, quality: 'lowerBound', scope: 'matches' } }],
    ['states a count of rows left out', { ...pattern, warnings: ['1 row was left out.'] }],
    ['states the members of an aggregate', { ...pattern, edges: [{ ...edge, memberCount: { value: 3, quality: 'exact', scope: 'aggregate:members' } }] }],
    ['is a heavy stop, which states an estimate', { status: 'heavy', templateVersion: '1', estimate: { value: 10, quality: 'lowerBound', scope: 'matches' }, threshold: 10, continueLimit: 10, notices: [], warnings: [] }],
    ['is not an answer of a run', { data: 1 }],
  ])('cannot be checked when the answer %s', (_name, response) => {
    expect(elementsOfStoredRun(response)).toBeUndefined();
  });
});
