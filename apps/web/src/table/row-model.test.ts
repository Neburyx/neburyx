// @vitest-environment node
import type { Count, GraphEdge, SourceProfile } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { NOT_READ_FLAG, UNMAPPED_FLAG } from '../draft/unmapped.js';
import { elementKey } from '../state/keys.js';
import { aggregateOriginText as aggregateOrigin, derivedOriginText as derivedOrigin } from '@neburyx/contracts';
import { entityRows, relationshipRows, relationshipsOf } from './row-model.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';

/** The profile with the title of `type` built from the property `name`. */
function titled(profile: SourceProfile, type: string, name: string, more: Partial<SourceProfile['entityTypes'][number]> = {}): SourceProfile {
  return { ...profile, entityTypes: profile.entityTypes.map((entry) => (entry.type === type ? { ...entry, title: `{${name}}`, ...more } : entry)) };
}

describe.each(PACKS)('the entity rows of the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [firstKey = '', secondKey = ''] = first.keys;

  it('name the type as the profile does and list the key properties in its order, saying what is unavailable', () => {
    const subject = packNode('e1', first.type, [textProperty(secondKey, 'later'), textProperty(firstKey, 'sooner')]);
    const [row] = entityRows([subject], [], pack.profile);
    expect(row?.title).toEqual({ text: 'Title e1', masked: false });
    expect(row?.typeName).toBe(first.label);
    expect(row?.keyValues.slice(0, 2).map((value) => value.text)).toEqual(['sooner', 'later']);
    expect(row?.keyValues).toHaveLength(first.keys.length);
    expect(row?.keyValues.slice(2).every((value) => value.text === 'unavailable')).toBe(true);
    expect(row?.lastObserved).toBeUndefined();
  });

  it('take the latest observed time of the loaded relationships at either end, shown or not, and none when no relationship is dated', () => {
    const subject = packNode('e1', first.type);
    const other = packNode('e2', second.type);
    const undated = packNode('e3', second.type);
    const edges = [
      packEdge('r1', subject, other, '2026-01-02T03:04:05Z'),
      packEdge('r2', other, subject, '2026-03-04T05:06:07Z'),
      packEdge('r3', undated, packNode('gone', second.type)),
    ];
    const rows = entityRows([subject, undated], edges, pack.profile);
    expect(rows.map((row) => row.lastObserved)).toEqual([Date.parse('2026-03-04T05:06:07Z'), undefined]);
  });

  it('take the last observed time of an aggregate, not its first', () => {
    const subject = packNode('e1', first.type);
    const edge = { ...packEdge('r1', subject, packNode('e2', second.type)), observedFirst: '2026-01-01T00:00:00Z', observedLast: '2026-02-01T00:00:00Z' };
    expect(entityRows([subject], [edge], pack.profile)[0]?.lastObserved).toBe(Date.parse('2026-02-01T00:00:00Z'));
  });

  it('keep a masked value as the server wrote it and say it is masked, in the title only when its template names a masked property', () => {
    const masked = packNode('e1', first.type, [textProperty(firstKey, 'a••• b•••', true), textProperty(secondKey, 'plain')]);
    const [row] = entityRows([masked], [], titled(pack.profile, first.type, secondKey));
    expect(row?.keyValues[0]).toEqual({ text: 'a••• b•••', masked: true });
    expect(row?.keyValues[1]).toEqual({ text: 'plain', masked: false });
    expect(row?.title.masked).toBe(false);
    expect(entityRows([masked], [], titled(pack.profile, first.type, firstKey))[0]?.title.masked).toBe(true);
  });

  it('say nothing of a mask when the property the title names has no value, so no mask is in it', () => {
    const empty = packNode('e1', first.type, [textProperty(secondKey, '•••', true)]);
    expect(entityRows([empty], [], titled(pack.profile, first.type, firstKey))[0]?.title.masked).toBe(false);
  });

  it('say a fallback title is masked only for a keyed type whose stable ID is masked', () => {
    const fallback = { ...packNode('e1', first.type, [textProperty(firstKey, '•••', true)]), qualityFlags: ['title-incomplete' as const] };
    const keyed = (value: boolean) => titled(pack.profile, first.type, firstKey, { keyed: value, stableIdProperty: firstKey });
    expect(entityRows([fallback], [], keyed(false))[0]?.title.masked).toBe(false);
    expect(entityRows([fallback], [], keyed(true))[0]?.title.masked).toBe(true);
    const plain = { ...fallback, properties: [textProperty(firstKey, 'plain')] };
    expect(entityRows([plain], [], keyed(true))[0]?.title.masked).toBe(false);
  });

  it('show an entity the mapping no longer describes as the canvas shows it, with no key values', () => {
    const gone = { ...packNode('e9', 'retired-type'), qualityFlags: [UNMAPPED_FLAG] };
    const [row] = entityRows([gone], [], pack.profile);
    expect(row?.key).toBe(elementKey(gone.ref));
    expect(row?.title.text).toBe('Unmapped item');
    expect(row?.typeName).toBe('No longer mapped');
    expect(row?.keyValues).toEqual([]);
  });

  it('fall back to the raw type name when the profile does not list the type', () => {
    const [row] = entityRows([packNode('e1', 'unlisted-type')], [], pack.profile);
    expect(row?.typeName).toBe('unlisted-type');
  });
});

describe.each(PACKS)('the relationship rows of the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const a = packNode('e1', first.type);
  const b = packNode('e2', second.type);
  const stored = packEdge('r1', a, b, '2026-01-02T03:04:05Z');
  const aggregate = (count: Count): GraphEdge => ({
    ...stored,
    ref: { sourceId: 'a', aggregate: { type: 'link-b', from: a.ref, to: b.ref } },
    type: 'link-b',
    memberCount: count,
    observedFirst: '2026-01-01T00:00:00Z',
    observedLast: '2026-02-01T00:00:00Z',
  });
  const derived: GraphEdge = { ...stored, ref: { sourceId: 'a', derived: { ruleId: 'rule-1', from: a.ref, to: b.ref } }, semantics: 'derived', derivation: { ruleId: 'rule-1', ruleVersion: 2, supportingEdgeRefs: [] }, observedAt: undefined };

  it('name each relationship by its type, its ends by their titles, where it comes from and when it was last observed', () => {
    const rows = relationshipRows([stored, aggregate({ value: 42, quality: 'exact', scope: 'x' }), derived], [a, b], pack.profile);
    expect(rows.map((row) => [row.name, row.from.text, row.to.text, row.origin])).toEqual([
      ['link-a', 'Title e1', 'Title e2', 'Stored'],
      ['link-b', 'Title e1', 'Title e2', 'Aggregate · 42 members · exact'],
      ['link-a', 'Title e1', 'Title e2', 'Rule-derived · rule-1 v2'],
    ]);
    expect(rows.map((row) => row.lastObserved)).toEqual([Date.parse('2026-01-02T03:04:05Z'), Date.parse('2026-02-01T00:00:00Z'), undefined]);
  });

  it('say an origin that is not stated, and name a relationship the mapping no longer describes', () => {
    expect(relationshipRows([{ ...stored, semantics: 'unknown' }], [a, b], pack.profile)[0]?.origin).toBe('Origin not stated');
    expect(relationshipRows([{ ...stored, qualityFlags: [UNMAPPED_FLAG] }], [a, b], pack.profile)[0]).toMatchObject({ name: 'Unmapped relationship', origin: 'Origin not stated' });
    expect(relationshipRows([{ ...stored, qualityFlags: [NOT_READ_FLAG] }], [a, b], pack.profile)[0]).toMatchObject({ name: 'Saved relationship', origin: 'Origin not stated' });
  });

  it('keep a masked end as the server wrote its title, and say it is masked', () => {
    const [key = ''] = first.keys;
    const secret = { ...packNode('e1', first.type, [textProperty(key, '•••', true)]), display: { title: 'a••• b•••', type: first.type } };
    expect(relationshipRows([stored], [secret, b], titled(pack.profile, first.type, key))[0]?.from).toEqual({ text: 'a••• b•••', masked: true });
  });
});

describe.each(PACKS)('the relationships of one entity in the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const one = packNode('e1', first.type);
  const two = packNode('e2', second.type);
  const three = packNode('e3', second.type);
  const out = packEdge('r1', one, two);
  const apart = packEdge('r2', two, three);
  const into = packEdge('r3', three, one);
  const loop = packEdge('r4', one, one);
  const together: GraphEdge = { ...packEdge('r5', one, two), ref: { sourceId: 'a', aggregate: { type: 'link-b', from: one.ref, to: two.ref } }, memberCount: { value: 3, quality: 'exact', scope: 'x' } };
  const rows = relationshipRows([out, apart, into, loop, together], [one, two, three], pack.profile);

  it('carry the item at each end', () => {
    expect(rows.map((row) => [row.fromKey, row.toKey])).toEqual([out, apart, into, loop, together].map((edge) => [elementKey(edge.from), elementKey(edge.to)]));
  });

  it('are those with it at either end, in their order, an aggregate among them and one to itself once', () => {
    expect(relationshipsOf(rows, elementKey(one.ref))).toEqual([rows[0], rows[2], rows[3], rows[4]]);
  });

  it('are none for an entity at no end', () => {
    expect(relationshipsOf(rows, elementKey(packNode('e4', first.type).ref))).toEqual([]);
  });
});

describe('the origin of an aggregate', () => {
  it('carries the quality of its count and gives no number when it is unknown', () => {
    expect([
      aggregateOrigin({ value: 1200, quality: 'exact', scope: 'x' }),
      aggregateOrigin({ value: 30, quality: 'estimated', scope: 'x' }),
      aggregateOrigin({ value: 30, quality: 'lowerBound', scope: 'x' }),
      aggregateOrigin({ quality: 'unknown', scope: 'x' }),
    ]).toEqual(['Aggregate · 1,200 members · exact', 'Aggregate · ~ 30 members (estimated)', 'Aggregate · ≥ 30 members · lower bound', 'Aggregate · members']);
  });

  it('says one member as one', () => {
    expect([
      aggregateOrigin({ value: 1, quality: 'exact', scope: 'x' }),
      aggregateOrigin({ value: 1, quality: 'estimated', scope: 'x' }),
      aggregateOrigin({ value: 1, quality: 'lowerBound', scope: 'x' }),
    ]).toEqual(['Aggregate · 1 member · exact', 'Aggregate · ~ 1 member (estimated)', 'Aggregate · ≥ 1 member · lower bound']);
  });

  it('of a derived relationship names its rule and version, and only the origin when it has none', () => {
    expect(derivedOrigin({ ruleId: 'rule-1', ruleVersion: 3 })).toBe('Rule-derived · rule-1 v3');
    expect(derivedOrigin(undefined)).toBe('Rule-derived');
  });
});
