import type { GraphEdge, GraphNode, GraphProperty, UnreferencedHit } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { VALUE_BYTES_MINIMUM } from '../mapping/budgets.js';
import { boundItems, cutText, READ_KINDS } from './bound.js';
import { isNormalizedItem, type Normalized } from './normalize/index.js';
import { FULL_MASK, maskValue } from './redact/mask.js';
import type { Item } from './types.js';

const BOUND = 32;
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const property = (key: string, value: unknown, dataClass: GraphProperty['dataClass'], extra: Partial<GraphProperty> = {}): GraphProperty => ({ key, value, dataClass, masked: false, ...extra });
const nodeOf = (properties: GraphProperty[], title = 'Widget W-1'): GraphNode => ({
  ref: { sourceId: 'alpha', entityType: 'widget', stableId: 'W-1' },
  display: { title, type: 'widget' },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const edgeOf = (properties: GraphProperty[]): GraphEdge => ({
  ref: { sourceId: 'alpha', type: 'MADE_FROM', from: 'widget', to: 'widget', stableId: 'L-1' },
  from: nodeOf([]).ref,
  to: { ...nodeOf([]).ref, stableId: 'W-2' },
  type: 'MADE_FROM',
  direction: 'from-to',
  semantics: 'stored',
  properties,
  evidenceRefs: [],
  qualityFlags: [],
});
const resultOf = (parts: Partial<Normalized>): Item & Normalized => ({ nodes: [], unreferenced: [], edges: [], dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 }, warnings: [], ...parts });

function boundOne(properties: GraphProperty[], limit = BOUND): { readonly node: GraphNode | undefined; readonly cut: number } {
  const { items, cut } = boundItems([resultOf({ nodes: [nodeOf(properties)] })], limit);
  const [item] = items;
  return { node: item !== undefined && isNormalizedItem(item) ? item.nodes[0] : undefined, cut };
}

const onlyProperty = (properties: GraphProperty[], limit = BOUND): GraphProperty | undefined => boundOne(properties, limit).node?.properties[0];

describe('a text value at the edge of the bound', () => {
  it('cuts a text one byte over the bound to the bound, with the label', () => {
    expect(onlyProperty([property('note', 'a'.repeat(BOUND + 1), 'text')])).toEqual(property('note', 'a'.repeat(BOUND), 'text', { truncated: { limit: BOUND } }));
  });

  it('returns a text of exactly the bound whole, with no label', () => {
    const whole = property('note', 'a'.repeat(BOUND), 'text');
    expect(onlyProperty([whole])).toBe(whole);
  });

  it('cuts before a two-byte and a three-byte character that straddle the bound, never inside one', () => {
    expect(onlyProperty([property('note', `${'a'.repeat(BOUND - 1)}é`, 'text')])?.value).toBe('a'.repeat(BOUND - 1));
    expect(onlyProperty([property('note', `${'a'.repeat(BOUND - 2)}語`, 'text')])?.value).toBe('a'.repeat(BOUND - 2));
    expect(onlyProperty([property('note', '語'.repeat(BOUND), 'text')])?.value).toBe('語'.repeat(Math.floor(BOUND / 3)));
  });

  it('cuts before a surrogate pair that straddles the bound, never between its halves', () => {
    const cut = onlyProperty([property('note', `${'a'.repeat(BOUND - 2)}😀tail`, 'text')]);
    expect(cut?.value).toBe('a'.repeat(BOUND - 2));
    expect(cut?.truncated).toEqual({ limit: BOUND });
    for (const offset of [1, 2, 3]) {
      const text = String(cutText(`${'a'.repeat(BOUND - offset)}😀😀`, BOUND));
      expect(LONE_SURROGATE.test(text), `offset ${offset}`).toBe(false);
      expect(bytes(text)).toBeLessThanOrEqual(BOUND);
    }
  });

  it('keeps a surrogate pair that ends exactly at the bound', () => {
    const whole = property('note', `${'a'.repeat(BOUND - 4)}😀`, 'text');
    expect(bytes(String(whole.value))).toBe(BOUND);
    expect(onlyProperty([whole])).toBe(whole);
  });

  it('cuts a long text to the longest start that fits', () => {
    const cut = onlyProperty([property('note', 'synthetic text '.repeat(1000), 'text')]);
    expect(cut?.value).toBe('synthetic text '.repeat(1000).slice(0, BOUND));
    expect(cut?.truncated).toEqual({ limit: BOUND });
  });
});

describe('a value of another class over the bound', () => {
  it.each([
    ['number', property('figure', '9'.repeat(BOUND), 'number')],
    ['dateTime', property('seenAt', `2026-03-01T12:00:00.123456789+01:00[${'Zone/'.repeat(4)}]`, 'dateTime')],
    ['date', property('day', '1'.repeat(BOUND + 1), 'date')],
    ['duration', property('took', `P${'1'.repeat(BOUND)}D`, 'duration')],
    ['point', property('spot', { $type: 'point', srid: 4979, x: 12.123456789, y: 55.123456789, z: 10.5 }, 'point')],
    ['list', property('tags', ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'], 'list')],
    ['other', property('extra', { nested: { note: 'synthetic' }, more: [1, 2, 3] }, 'other')],
  ])('leaves out a %s value whole, with the label, and no part of it', (_name, over) => {
    expect(onlyProperty([over])).toEqual({ key: over.key, dataClass: over.dataClass, masked: false, truncated: { limit: BOUND } });
  });

  it('measures a number read as text by its compact JSON, as any value that is not text', () => {
    const atBound = property('figure', '9'.repeat(BOUND - 2), 'number');
    expect(onlyProperty([atBound])).toBe(atBound);
    expect(onlyProperty([property('figure', '9'.repeat(BOUND - 1), 'number')])).toEqual({ key: 'figure', dataClass: 'number', masked: false, truncated: { limit: BOUND } });
  });

  it('measures a value that is not text by its compact JSON, so a list of exactly the bound is returned whole', () => {
    const list = property('tags', ['a'.repeat(BOUND - 4)], 'list');
    expect(bytes(JSON.stringify(list.value))).toBe(BOUND);
    expect(onlyProperty([list])).toBe(list);
    expect(onlyProperty([property('tags', ['a'.repeat(BOUND - 3)], 'list')])).toEqual({ key: 'tags', dataClass: 'list', masked: false, truncated: { limit: BOUND } });
  });

  it('labels nothing that has no value, and a boolean never', () => {
    const empty: GraphProperty = { key: 'gone', dataClass: 'unknown', masked: false };
    const flag = property('flag', true, 'boolean');
    expect(boundOne([empty, flag], VALUE_BYTES_MINIMUM)).toMatchObject({ cut: 0, node: { properties: [empty, flag] } });
  });
});

describe('a masked value over the bound', () => {
  it('keeps the mask of the whole value, never cut and never labelled', () => {
    const email = `${'a'.repeat(BOUND * 2)}@example.test`;
    const masked = property('contact', maskValue(email, 'email'), 'email', { masked: true, maskedBy: 'request' });
    expect(bytes(String(masked.value))).toBeLessThanOrEqual(BOUND);
    expect(boundOne([masked])).toMatchObject({ cut: 0, node: { properties: [masked] } });
  });

  it('shows a mask longer than the bound as the full mask, with no label', () => {
    const name = Array.from({ length: 8 }, (_unused, index) => `Name${index}`).join(' ');
    const mask = maskValue(name, 'name');
    expect(bytes(mask)).toBeGreaterThan(BOUND);
    const { node, cut } = boundOne([property('holder', mask, 'name', { masked: true, maskedBy: 'request' })]);
    expect(node?.properties[0]).toEqual(property('holder', FULL_MASK, 'name', { masked: true, maskedBy: 'request' }));
    expect(cut).toBe(0);
  });

  it('fits the full mask at the smallest bound a mapping may set', () => {
    const mask = maskValue(`${'a'.repeat(BOUND)}@example.test`, 'email');
    expect(bytes(mask)).toBeGreaterThan(VALUE_BYTES_MINIMUM);
    expect(onlyProperty([property('contact', mask, 'email', { masked: true, maskedBy: 'request' })], VALUE_BYTES_MINIMUM)).toEqual(property('contact', FULL_MASK, 'email', { masked: true, maskedBy: 'request' }));
  });
});

describe('a title over the bound', () => {
  it('cuts a node title as its own text and labels the display, leaving the properties as they are', () => {
    const properties = [property('first', 'f'.repeat(BOUND - 4), 'text'), property('second', 's'.repeat(BOUND - 4), 'text')];
    const title = `${'f'.repeat(BOUND - 4)} ${'s'.repeat(BOUND - 4)}`;
    const { items, cut } = boundItems([resultOf({ nodes: [nodeOf(properties, title)] })], BOUND);
    expect(items[0]?.['nodes']).toEqual([{ ...nodeOf(properties, title.slice(0, BOUND)), display: { title: title.slice(0, BOUND), type: 'widget', truncated: { limit: BOUND } } }]);
    expect(cut).toBe(1);
  });

  it('cuts the title of an unreferenced hit and labels the hit', () => {
    const hit: UnreferencedHit = { entityType: 'widget', title: `${'t'.repeat(BOUND - 1)}😀`, properties: [property('note', 'n', 'text')], reason: 'no-stable-id' };
    const { items, cut } = boundItems([resultOf({ unreferenced: [hit] })], BOUND);
    expect(items[0]?.['unreferenced']).toEqual([{ ...hit, title: 't'.repeat(BOUND - 1), titleTruncated: { limit: BOUND } }]);
    expect(cut).toBe(1);
  });

  it('returns a hit whose title is at the bound as it is', () => {
    const hit: UnreferencedHit = { entityType: 'widget', title: 't'.repeat(BOUND), properties: [], reason: 'no-stable-id' };
    expect(boundItems([resultOf({ unreferenced: [hit] })], BOUND).items[0]?.['unreferenced']).toEqual([hit]);
  });
});

describe('an edge property over the bound', () => {
  it('is cut or left out and labelled as a node property is', () => {
    const edge = edgeOf([property('memo', 'm'.repeat(BOUND * 3), 'text'), property('codes', Array.from({ length: BOUND }, (_unused, index) => index), 'list'), property('kind', 'short', 'text')]);
    const { items, cut } = boundItems([resultOf({ edges: [edge] })], BOUND);
    expect(items[0]?.['edges']).toEqual([
      edgeOf([property('memo', 'm'.repeat(BOUND), 'text', { truncated: { limit: BOUND } }), { key: 'codes', dataClass: 'list', masked: false, truncated: { limit: BOUND } }, property('kind', 'short', 'text')]),
    ]);
    expect(cut).toBe(2);
  });
});

describe('the bound step over a page', () => {
  it('returns every item, node, edge and hit with nothing over the bound as the same object, with no label', () => {
    const node = nodeOf([property('note', 'a'.repeat(BOUND), 'text'), property('figure', '12', 'number')]);
    const edge = edgeOf([property('memo', 'short', 'text')]);
    const result = resultOf({ nodes: [node], edges: [edge], unreferenced: [{ entityType: 'widget', title: 'widget', properties: [], reason: 'no-stable-id' }] });
    const other = { title: 'x'.repeat(BOUND * 4) };
    const { items, cut } = boundItems([result, other], BOUND);
    expect(items[0]).toBe(result);
    expect(items[1]).toBe(other);
    expect(cut).toBe(0);
    expect(JSON.stringify(items)).not.toContain('truncated');
  });

  it('counts each value and title it cut or left out, over every item of the page, and no masked value', () => {
    const over = 'o'.repeat(BOUND + 1);
    const first = resultOf({ nodes: [nodeOf([property('note', over, 'text'), property('tags', [over], 'list'), property('holder', FULL_MASK.repeat(3), 'name', { masked: true, maskedBy: 'request' })], over)] });
    const second = resultOf({ edges: [edgeOf([property('memo', over, 'text')])], unreferenced: [{ entityType: 'widget', title: over, properties: [property('note', over, 'text')], reason: 'no-stable-id' }] });
    expect(boundItems([first, second], BOUND).cut).toBe(6);
  });
});

describe('values that could break a cut', () => {
  it('cuts one repeated multi-byte character to whole characters, at any bound from one byte up, and never to a negative length', () => {
    for (const limit of [1, 2, 3, 4, 5, BOUND]) {
      const text = cutText('語'.repeat(BOUND * 4), limit);
      expect(text).toBe('語'.repeat(Math.floor(limit / 3)));
      expect(bytes(text)).toBeLessThanOrEqual(limit);
    }
    expect(cutText('😀'.repeat(BOUND), 3)).toBe('');
  });

  it('leaves out a deeply nested map over the bound whole, with the label, without a crash', () => {
    let nested: unknown = 'leaf';
    for (let depth = 0; depth < 1000; depth += 1) nested = { inner: nested };
    expect(onlyProperty([property('extra', nested, 'other')])).toEqual({ key: 'extra', dataClass: 'other', masked: false, truncated: { limit: BOUND } });
  });

  it('returns an empty string as it is, with no label', () => {
    const empty = property('note', '', 'text');
    expect(onlyProperty([empty])).toBe(empty);
    expect(boundOne([empty], VALUE_BYTES_MINIMUM).cut).toBe(0);
  });
});

describe('the members of an aggregate sample', () => {
  it('are bounded as properties are, each member on its own, and counted', () => {
    const over = property('memo', 'm'.repeat(BOUND + 1), 'text');
    const short = property('memo', 'short', 'text');
    const sample = { order: 'source-order' as const, rows: [{ properties: [over] }, { properties: [short] }] };
    const { items, cut, walked } = boundItems([{ ...resultOf({}), aggregateSample: sample }], BOUND);
    expect(items[0]).toMatchObject({ aggregateSample: { order: 'source-order', rows: [{ properties: [{ ...over, value: 'm'.repeat(BOUND), truncated: { limit: BOUND } }] }, { properties: [short] }] } });
    expect(cut).toBe(1);
    expect(walked.has('aggregate-sample members')).toBe(true);
  });
});

describe('the kinds of item the step walks', () => {
  it('are named in the list the per-read figure takes its kinds from, and each one the step cuts is met over a page that holds it', () => {
    const page = [
      resultOf({ nodes: [nodeOf([property('note', 'n', 'text')])], unreferenced: [{ entityType: 'widget', title: 'w', properties: [property('note', 'n', 'text')], reason: 'no-stable-id' }] }),
      { ...resultOf({}), aggregateSample: { order: 'source-order' as const, rows: [{ properties: [property('memo', 'm', 'text')] }] } },
    ];
    const { walked } = boundItems(page, BOUND);
    const cutKinds = Object.entries(READ_KINDS).filter(([, keptBy]) => keptBy === 'cut').map(([kind]) => kind);
    expect([...walked].sort()).toEqual([...cutKinds].sort());
  });
});
