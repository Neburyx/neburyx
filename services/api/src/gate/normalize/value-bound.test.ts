import { describe, expect, it } from 'vitest';
import { boundItems } from '../bound.js';
import type { Item } from '../types.js';
import { mappingOf, sourceWith } from '../../testing/gate-fixtures.js';
import { TEST_REFERENCE_KEYS } from '../../testing/gate.js';
import { context, plainNode, plainRelationship } from '../../testing/normalize-fixtures.js';
import { parsedPatternParams, patternMappingOf, step } from '../../testing/pattern-fixtures.js';
import { normalizeModelOf, normalizeRows, normalizeWithEvidence } from './index.js';
import { normalizeNode } from './node.js';
import { normalizePattern } from './pattern.js';
import { normalizeShortestPaths } from './shortest-paths.js';

/** An identifier (a stable ID of a type that is not keyed, an evidence reference, a time) over the bound is never cut: part of it would name another record. Each is left out, and none is counted as a cut value. */
const BOUND = 16;
const LONG = 'x'.repeat(BOUND + 1);
const AT_BOUND = 'y'.repeat(BOUND);
const bounded = (overrides: Parameters<typeof context>[0] = {}) => context({ maxValueBytes: BOUND, ...overrides });
const person = (id: string) => plainNode(['Person'], { personId: id });
const row = (...values: unknown[]) => ({ values });
/** A normalized result as the bound step takes it: an item of the page. */
const asItem = (value: object): Item => Object.fromEntries(Object.entries(value));

describe('a record whose stable ID is over the bound', () => {
  it('gets no reference: a search lists it as unreferenced with its own reason, counted under it, with a sentence of its own', () => {
    const result = normalizeRows(bounded(), [row(person(LONG)), row(person(AT_BOUND))]);
    expect(result.nodes.map((node) => node.ref.stableId)).toEqual([AT_BOUND]);
    expect(result.unreferenced).toEqual([expect.objectContaining({ entityType: 'person', reason: 'stable-id-over-bound' })]);
    expect(result.dropped['stable-id-over-bound']).toBe(1);
    expect(result.dropped['no-stable-id']).toBe(0);
    expect(result.warnings).toEqual(["1 row has a stable ID longer than the source's value bound, so it is listed and cannot be opened or added."]);
    // the hit shows its properties and title as values, which the bound step cuts and labels as any other; no reference is made of the stable ID
    const [shown] = boundItems([asItem(result)], BOUND).items;
    expect(JSON.stringify(shown)).not.toContain(LONG);
    expect(shown).toMatchObject({ unreferenced: [{ title: LONG.slice(0, BOUND), titleTruncated: { limit: BOUND } }] });
  });

  it('is left out of any other read and counted under its reason', () => {
    expect(normalizeNode(bounded(), person(LONG), 'person')).toEqual({ dropped: 'stable-id-over-bound' });
    expect(normalizeNode(bounded(), person(AT_BOUND), 'person')).toHaveProperty('node');
  });

  it('is read as before with no bound, as a system read is', () => {
    expect(normalizeNode(context(), person(LONG), 'person')).toHaveProperty('node');
  });

  it('keeps its token and is not left out when its type is keyed: the token stands for the value at a fixed length', () => {
    const keyed = normalizeModelOf(mappingOf(sourceWith('alpha', { entities: [{ type: 'phone', label: 'Handle', stable_id: 'phoneNumber', pii: [{ property: 'phoneNumber', class: 'phone' }] }], relationships: [] })).sources[0] ?? fail());
    const result = normalizeRows(bounded({ model: keyed, references: TEST_REFERENCE_KEYS }), [row(plainNode(['Handle'], { phoneNumber: `+1 ${'5'.repeat(BOUND * 2)}` }))]);
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]?.ref.stableId).not.toContain('5555');
    expect(result.dropped['stable-id-over-bound']).toBeUndefined();
  });
});

describe('a relationship whose identifiers are over the bound', () => {
  const [a, b] = [person('p1'), person('p2')] as const;

  it('takes the path of one with no usable stable ID when its stable ID is over the bound: a flagged member of the aggregate', () => {
    const result = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: LONG }), b)]);
    expect(result.edges).toEqual([expect.objectContaining({ memberCount: { value: 1, quality: 'exact', scope: 'members' }, qualityFlags: ['no-stable-id'] })]);
    expect(result.edges[0]?.ref).toHaveProperty('aggregate');
    expect(JSON.stringify(result)).not.toContain(LONG);
  });

  it('shows an evidence reference over the bound as unreadable, never as a reference, and keys no carrier by it', () => {
    const result = normalizeWithEvidence(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', recordId: LONG }), b)]);
    expect(result.edges[0]?.evidenceRefs).toEqual([]);
    expect(result.evidence).toEqual([expect.objectContaining({ records: [{ property: 'recordId', unreadable: true }], carriers: {} })]);
    const kept = normalizeWithEvidence(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', recordId: AT_BOUND }), b)]);
    expect(kept.edges[0]?.evidenceRefs).toEqual([AT_BOUND]);
    expect(kept.evidence[0]?.carriers).toEqual({ [AT_BOUND]: ['recordId'] });
  });

  it('leaves out a time over the bound', () => {
    const result = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', seenAt: LONG }), b)]);
    expect(result.edges[0]).not.toHaveProperty('observedAt');
    const kept = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', seenAt: AT_BOUND }), b)]);
    expect(kept.edges[0]?.observedAt).toBe(AT_BOUND);
  });

  it('counts none of these as a cut value: the only value cut is the stable ID the unreferenced hit shows as a property, cut and counted as any property is', () => {
    const result = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: LONG, recordId: LONG, seenAt: LONG }), b), row(plainNode(['Gadget'], { gadgetId: LONG, title: 't', kind: 'k', madeOn: '1' }))]);
    expect(result.dropped['stable-id-over-bound']).toBe(1);
    const { items, cut } = boundItems([asItem(result)], BOUND);
    expect(cut).toBe(1);
    const [first] = items;
    expect(first !== undefined && 'unreferenced' in first ? first['unreferenced'] : undefined).toMatchObject([{ properties: expect.arrayContaining([{ key: 'gadgetId', value: LONG.slice(0, BOUND), dataClass: 'text', masked: false, truncated: { limit: BOUND } }]) }]);
  });
});

describe('a pattern hop and a path step whose relationship stable ID is over the bound', () => {
  it('omits the stable ID of the hop and keeps the match', () => {
    const model = normalizeModelOf(patternMappingOf().sources[0] ?? fail());
    const [anchor, match] = [plainNode(['Maker'], { makerId: 'A-1' }), plainNode(['Maker'], { makerId: 'N-1' })];
    const result = normalizePattern(bounded({ model, params: { ...parsedPatternParams([step()]) } }), [{ a: anchor, bounded: false, stopListed: false, heavy: [], x: match, mid: [], r1: plainRelationship('LINKS', anchor, match, { linkId: LONG }), hops: 1 }]);
    expect(result.matches).toEqual([expect.objectContaining({ match: expect.objectContaining({ stableId: 'N-1' }), relationships: [{ relationshipType: 'LINKS', from: expect.objectContaining({ stableId: 'A-1' }), to: expect.objectContaining({ stableId: 'N-1' }) }] })]);
    expect(JSON.stringify(result)).not.toContain(LONG);
  });

  it('omits the stable ID of the step and keeps the path', () => {
    const [a, b] = [person('p1'), person('p2')] as const;
    const knows = plainRelationship('KNOWS', a, b, { linkId: LONG });
    const result = normalizeShortestPaths(bounded({ params: { ends: [{ entityType: 'person' }, { entityType: 'person' }] } }), [{ a, b, p: { $type: 'path', start: a, segments: [{ relationship: knows, end: b }] } }]);
    expect(result.paths).toEqual([[{ from: expect.objectContaining({ stableId: 'p1' }), to: expect.objectContaining({ stableId: 'p2' }), relationshipType: 'KNOWS', evidenceRefs: [] }]]);
    expect(JSON.stringify(result)).not.toContain(LONG);
  });
});

function fail(): never {
  throw new Error('the mapping has no source');
}
