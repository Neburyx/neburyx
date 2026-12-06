import { MAX_STABLE_ID_BYTES } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { boundItems } from '../bound.js';
import type { Item } from '../types.js';
import { mappingOf, sourceWith } from '../../testing/gate-fixtures.js';
import { TEST_REFERENCE_KEYS } from '../../testing/gate.js';
import { VALUE_BYTES_MINIMUM } from '../../mapping/budgets.js';
import { context, plainNode, plainRelationship } from '../../testing/normalize-fixtures.js';
import { parsedPatternParams, patternMappingOf, step } from '../../testing/pattern-fixtures.js';
import { normalizeModelOf, normalizeRows, normalizeWithEvidence } from './index.js';
import { normalizeNode } from './node.js';
import { normalizePattern } from './pattern.js';
import { normalizeShortestPaths } from './shortest-paths.js';

/**
 * An identifier (a stable ID of a type that is not keyed, an evidence reference) over the fixed cap of the product, whatever the source's value bound, is never cut: part of it would name another record. A time
 * over the value bound is never cut either. Each is left out, and none is counted as a cut value.
 */
const BOUND = 16;
const LONG = 'x'.repeat(BOUND + 1);
const AT_BOUND = 'y'.repeat(BOUND);
const OVER_CAP = 'x'.repeat(MAX_STABLE_ID_BYTES + 1);
const AT_CAP = 'y'.repeat(MAX_STABLE_ID_BYTES);
const bounded = (overrides: Parameters<typeof context>[0] = {}) => context({ maxValueBytes: BOUND, ...overrides });
const person = (id: string) => plainNode(['Person'], { personId: id });
const row = (...values: unknown[]) => ({ values });
const asItem = (value: object): Item => Object.fromEntries(Object.entries(value));

describe('a record whose stable ID is over the identifier cap', () => {
  it('gets no reference: a search lists it as unreferenced with its own reason, counted under it, with a sentence of its own', () => {
    const result = normalizeRows(bounded(), [row(person(OVER_CAP)), row(person(AT_CAP))]);
    expect(result.nodes.map((node) => node.ref.stableId)).toEqual([AT_CAP]);
    expect(result.unreferenced).toEqual([expect.objectContaining({ entityType: 'person', reason: 'stable-id-over-bound' })]);
    expect(result.dropped['stable-id-over-bound']).toBe(1);
    expect(result.dropped['no-stable-id']).toBe(0);
    expect(result.warnings).toEqual([`1 row has a stable ID longer than the product limit of ${MAX_STABLE_ID_BYTES} bytes, so it is listed and cannot be opened or added.`]);
    // the hit shows its properties and title as values, which the bound step cuts and labels as any other; no reference is made of the stable ID
    const [shown] = boundItems([asItem(result)], BOUND).items;
    expect(JSON.stringify(shown)).not.toContain(OVER_CAP);
    expect(shown).toMatchObject({ unreferenced: [{ title: OVER_CAP.slice(0, BOUND), titleTruncated: { limit: BOUND } }] });
  });

  it('is left out of any other read and counted under its reason', () => {
    expect(normalizeNode(bounded(), person(OVER_CAP), 'person')).toEqual({ dropped: 'stable-id-over-bound', entityType: 'person' });
    expect(normalizeNode(bounded(), person(AT_CAP), 'person')).toHaveProperty('node');
  });

  it('keeps its reference when the request itself named that ID (an echo of the caller), and loses it when only the source returned it', () => {
    expect(normalizeNode(bounded({ suppliedIds: new Set([OVER_CAP]) }), person(OVER_CAP), 'person')).toHaveProperty('node');
    expect(normalizeNode(bounded({ suppliedIds: new Set([AT_CAP]) }), person(OVER_CAP), 'person')).toEqual({ dropped: 'stable-id-over-bound', entityType: 'person' });
  });

  it('is left out with no value bound too, as a system read has none', () => {
    expect(normalizeNode(context(), person(OVER_CAP), 'person')).toEqual({ dropped: 'stable-id-over-bound', entityType: 'person' });
  });

  it('counts the cap in bytes, not characters', () => {
    expect(normalizeNode(bounded(), person('€'.repeat(Math.floor(MAX_STABLE_ID_BYTES / 3))), 'person')).toHaveProperty('node');
    expect(normalizeNode(bounded(), person('€'.repeat(Math.floor(MAX_STABLE_ID_BYTES / 3) + 1)), 'person')).toEqual({ dropped: 'stable-id-over-bound', entityType: 'person' });
  });

  it('keeps its reference when it is over the value bound but within the cap, at the lowest bound of 18 as at 16', () => {
    const uuidLike = '123e4567-e89b-12d3-a456-426614174000';
    for (const maxValueBytes of [VALUE_BYTES_MINIMUM, BOUND]) {
      const result = normalizeRows(context({ maxValueBytes }), [row(person(uuidLike))]);
      expect(result.nodes.map((node) => node.ref.stableId)).toEqual([uuidLike]);
      expect(result.dropped['stable-id-over-bound']).toBeUndefined();
    }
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

  it('takes the path of one with no usable stable ID when its stable ID is over the identifier cap: a flagged member of the aggregate', () => {
    const result = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: OVER_CAP }), b)]);
    expect(result.edges).toEqual([expect.objectContaining({ memberCount: { value: 1, quality: 'exact', scope: 'members' }, qualityFlags: ['no-stable-id'] })]);
    expect(result.edges[0]?.ref).toHaveProperty('aggregate');
    expect(JSON.stringify(result)).not.toContain(OVER_CAP);
  });

  it('shows an evidence reference over the cap as unreadable, never as a reference, and keys no carrier by it', () => {
    const result = normalizeWithEvidence(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', recordId: OVER_CAP }), b)]);
    expect(result.edges[0]?.evidenceRefs).toEqual([]);
    expect(result.evidence).toEqual([expect.objectContaining({ records: [{ property: 'recordId', unreadable: true }], carriers: {} })]);
    const kept = normalizeWithEvidence(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', recordId: AT_CAP }), b)]);
    expect(kept.edges[0]?.evidenceRefs).toEqual([AT_CAP]);
    expect(kept.evidence[0]?.carriers).toEqual({ [AT_CAP]: ['recordId'] });
  });

  it('leaves out a time over the bound', () => {
    const result = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', seenAt: LONG }), b)]);
    expect(result.edges[0]).not.toHaveProperty('observedAt');
    const kept = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: 'L-1', seenAt: AT_BOUND }), b)]);
    expect(kept.edges[0]?.observedAt).toBe(AT_BOUND);
  });

  it('counts none of these as a cut value: the only value cut is the stable ID the unreferenced hit shows as a property, cut and counted as any property is', () => {
    const result = normalizeRows(bounded(), [row(a, plainRelationship('KNOWS', a, b, { linkId: OVER_CAP, recordId: OVER_CAP, seenAt: LONG }), b), row(plainNode(['Gadget'], { gadgetId: OVER_CAP, title: 't', kind: 'k', madeOn: '1' }))]);
    expect(result.dropped['stable-id-over-bound']).toBe(1);
    const { items, cut } = boundItems([asItem(result)], BOUND);
    expect(cut).toBe(1);
    const [first] = items;
    expect(first !== undefined && 'unreferenced' in first ? first['unreferenced'] : undefined).toMatchObject([{ properties: expect.arrayContaining([{ key: 'gadgetId', value: OVER_CAP.slice(0, BOUND), dataClass: 'text', masked: false, truncated: { limit: BOUND } }]) }]);
  });
});

describe('a pattern hop and a path step whose relationship stable ID is over the identifier cap', () => {
  it('omits the stable ID of the hop and keeps the match', () => {
    const model = normalizeModelOf(patternMappingOf().sources[0] ?? fail());
    const [anchor, match] = [plainNode(['Maker'], { makerId: 'A-1' }), plainNode(['Maker'], { makerId: 'N-1' })];
    const result = normalizePattern(bounded({ model, params: { ...parsedPatternParams([step()]) } }), [{ a: anchor, bounded: false, stopListed: false, heavy: [], x: match, mid: [], r1: plainRelationship('LINKS', anchor, match, { linkId: OVER_CAP }), hops: 1 }]);
    expect(result.matches).toEqual([expect.objectContaining({ match: expect.objectContaining({ stableId: 'N-1' }), relationships: [{ relationshipType: 'LINKS', from: expect.objectContaining({ stableId: 'A-1' }), to: expect.objectContaining({ stableId: 'N-1' }) }] })]);
    expect(JSON.stringify(result)).not.toContain(OVER_CAP);
  });

  it('omits the stable ID of the step and keeps the path', () => {
    const [a, b] = [person('p1'), person('p2')] as const;
    const knows = plainRelationship('KNOWS', a, b, { linkId: OVER_CAP });
    const result = normalizeShortestPaths(bounded({ params: { ends: [{ entityType: 'person' }, { entityType: 'person' }] } }), [{ a, b, p: { $type: 'path', start: a, segments: [{ relationship: knows, end: b }] } }]);
    expect(result.paths).toEqual([[{ from: expect.objectContaining({ stableId: 'p1' }), to: expect.objectContaining({ stableId: 'p2' }), relationshipType: 'KNOWS', evidenceRefs: [] }]]);
    expect(JSON.stringify(result)).not.toContain(OVER_CAP);
  });
});

function fail(): never {
  throw new Error('the mapping has no source');
}
