import type { GraphNode, GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { VALUE_BYTES_CEILING, VALUE_BYTES_DEFAULT, VALUE_BYTES_MINIMUM } from '../mapping/budgets.js';
import { parseMapping } from '../mapping/load.js';
import type { SourceModel } from '../mapping/model.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { gateRequest, harness, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { onlineIndexesOf } from '../testing/search-fixtures.js';
import { allowlistFromMapping } from './allowlist.js';
import { budgetsFrom } from './assemble.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import { createTemplateCatalog } from './catalog.js';
import { isNormalizedItem } from './normalize/index.js';
import { normalizeModelOf } from './normalize/model.js';
import { FULL_MASK, maskValue } from './redact/mask.js';
import { ENTITY_LOAD_ID, entityLoadTemplate } from './templates/entity-load.js';

const BOUND = 32;
const LONG_NOTE = 'synthetic note '.repeat(3);
const OWNER = 'Ana Bea Cleo Dora Edda Fay';
const CONTACT = `${'reader.'.repeat(8)}x@example.test`;
const PHONE = `+44 ${'20 7946 '.repeat(6)}0958`;

const WIDGET = {
  type: 'widget',
  label: 'Widget',
  stable_id: 'widgetId',
  title: '{name} {code}',
  pii: [
    { property: 'gadgetName', class: 'name' },
    { property: 'contact', class: 'email' },
    { property: 'phone', class: 'phone' },
  ],
  filterable: ['note', 'score'],
  kinds: { note: 'text', score: 'number' },
  display: { key_properties: ['seenAt', 'spot', 'tags', 'extra', 'flag'] },
};
const RULES = [
  { id: 'long-note', label: 'Long note', applies_to: 'widget', when: { property: 'note', op: 'eq', value: LONG_NOTE }, effect: { badge: 'amber' } },
  { id: 'large-score', label: 'Large score', applies_to: 'widget', when: { property: 'score', op: 'gt', value: 100 }, effect: { color: 'red' } },
];
const sourceOf = (id: string, budgets: Record<string, unknown> = {}) => baseSource({ id, entities: [WIDGET], relationships: [], style_rules: RULES, budgets });
const mapping = parseMapping(fileOf(sourceOf('demo'), sourceOf('narrow', { max_value_bytes: VALUE_BYTES_MINIMUM })), 'neburyx.yaml');
const sources = new Map(mapping.sources.map((source) => [source.id, source]));
const sourceNamed = (id: string): SourceModel => {
  const found = sources.get(id);
  if (found === undefined) throw new Error(`no source ${id}`);
  return found;
};

const SHORT = { widgetId: 'W-1', name: 'Widget', code: 'one', flag: true };
const widget = (properties: Record<string, unknown>) => plainNode(['Widget'], { ...SHORT, ...properties });

function read(node: Record<string, unknown>, options: { readonly bound?: number; readonly mask?: boolean; readonly sourceId?: string } = {}): Promise<GraphNode> {
  const sourceId = options.sourceId ?? 'demo';
  const source = sourceNamed(sourceId);
  const executor = new TestExecutor(() => Promise.resolve(entityRows(node)));
  const { gate } = harness({
    catalog: createTemplateCatalog({ templates: [entityLoadTemplate] }),
    executor,
    budgetsFor: (id) => (options.bound === undefined ? budgetsFrom(sourceNamed(id)) : { ...DEFAULT_BUDGETS, maxValueBytes: options.bound }),
    modelFor: (id) => normalizeModelOf(sourceNamed(id)),
    allowlistFor: (id) => allowlistFromMapping(sourceNamed(id)),
  });
  const indexes = { sourceId, entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
  return gate.run(gateRequest({ sourceId, templateId: ENTITY_LOAD_ID, params: { entityType: 'widget', stableId: 'W-1' }, limit: 1, indexes, mask: options.mask ?? false })).then((page) => {
    const [item] = page.items;
    const [found] = item !== undefined && isNormalizedItem(item) ? item.nodes : [];
    if (found === undefined) throw new Error('the read returned no node');
    return found;
  });
}

const propertyOf = (node: GraphNode, key: string): GraphProperty | undefined => node.properties.find((property) => property.key === key);
const omitted = (key: string, dataClass: GraphProperty['dataClass']): GraphProperty => ({ key, dataClass, masked: false, truncated: { limit: BOUND } });

describe('a value over the bound read through the entity load', () => {
  it('cuts a text to the longest start that fits, labels it, and leaves every other property as without the bound', async () => {
    const node = widget({ note: `${'a'.repeat(BOUND - 2)}😀${LONG_NOTE}` });
    const bounded = await read(node, { bound: BOUND });
    const unbounded = await read(node, { bound: VALUE_BYTES_CEILING });
    expect(propertyOf(bounded, 'note')).toEqual({ key: 'note', value: 'a'.repeat(BOUND - 2), dataClass: 'text', masked: false, truncated: { limit: BOUND } });
    const others = (shown: GraphNode) => JSON.stringify(shown.properties.filter((property) => property.key !== 'note'));
    expect(others(bounded)).toBe(others(unbounded));
    expect(JSON.stringify(unbounded)).not.toContain('truncated');
  });

  it('leaves out a number, a date and time, a point, a list and a map over the bound whole, each with the label', async () => {
    const bounded = await read(
      widget({
        score: { $type: 'integer', value: '9'.repeat(BOUND + 8) },
        seenAt: { $type: 'dateTime', value: '2026-03-01T12:00:00.123456789+01:00[Zone/Zone/Zone]' },
        spot: { $type: 'point', srid: 4979, x: 12.123456789, y: 55.123456789, z: 10.5 },
        tags: ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'],
        extra: { nested: { note: 'synthetic' }, more: [1, 2, 3] },
      }),
      { bound: BOUND },
    );
    expect(['score', 'seenAt', 'spot', 'tags', 'extra'].map((key) => propertyOf(bounded, key))).toEqual([
      omitted('score', 'number'),
      omitted('seenAt', 'dateTime'),
      omitted('spot', 'point'),
      omitted('tags', 'list'),
      omitted('extra', 'other'),
    ]);
    expect(propertyOf(bounded, 'flag')).toEqual({ key: 'flag', value: true, dataClass: 'boolean', masked: false });
  });

  it('returns a node whose every value is under the bound exactly as before, with no label', async () => {
    const node = widget({ note: 'short note', tags: ['a', 'b'] });
    const shown = await read(node);
    expect(JSON.stringify(shown)).toBe(
      JSON.stringify({
        ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' },
        display: { title: 'Widget one', type: 'widget' },
        properties: [
          { key: 'widgetId', value: 'W-1', dataClass: 'text', masked: false },
          { key: 'name', value: 'Widget', dataClass: 'text', masked: false },
          { key: 'code', value: 'one', dataClass: 'text', masked: false },
          { key: 'note', value: 'short note', dataClass: 'text', masked: false },
          { key: 'seenAt', dataClass: 'unknown', masked: false },
          { key: 'spot', dataClass: 'unknown', masked: false },
          { key: 'tags', value: ['a', 'b'], dataClass: 'list', masked: false },
          { key: 'extra', dataClass: 'unknown', masked: false },
          { key: 'flag', value: true, dataClass: 'boolean', masked: false },
        ],
        qualityFlags: ['missing-property'],
        provenanceRefs: [],
        authorization: { canInspect: true, canExport: true },
      }),
    );
    expect(JSON.stringify(await read(node, { bound: VALUE_BYTES_MINIMUM }))).toBe(JSON.stringify(shown));
  });
});

describe('a masked value over the bound', () => {
  it('shows the mask of the whole value, never a cut prefix and never a label, and the full mask for a mask longer than the bound', async () => {
    const shown = await read(widget({ gadgetName: OWNER, contact: CONTACT, phone: PHONE }), { bound: BOUND, mask: true });
    expect(Buffer.byteLength(maskValue(OWNER, 'name'), 'utf8')).toBeGreaterThan(BOUND);
    expect(['gadgetName', 'contact', 'phone'].map((key) => propertyOf(shown, key))).toEqual([
      { key: 'gadgetName', value: FULL_MASK, dataClass: 'name', masked: true, maskedBy: 'request' },
      { key: 'contact', value: maskValue(CONTACT, 'email'), dataClass: 'email', masked: true, maskedBy: 'request' },
      { key: 'phone', value: maskValue(PHONE, 'phone'), dataClass: 'phone', masked: true, maskedBy: 'request' },
    ]);
    const text = JSON.stringify(shown);
    for (const whole of [OWNER, CONTACT, PHONE]) expect(text).not.toContain(whole.slice(0, 6));
  });

  it('shows the same values cut as text when the request does not ask for masking', async () => {
    const shown = await read(widget({ contact: CONTACT }), { bound: BOUND });
    expect(propertyOf(shown, 'contact')).toEqual({ key: 'contact', value: CONTACT.slice(0, BOUND), dataClass: 'text', masked: false, truncated: { limit: BOUND } });
  });
});

describe('a title over the bound', () => {
  it('is cut as its own text and labelled on the display, while the values it is made from stay whole', async () => {
    const name = 'n'.repeat(BOUND - 8);
    const code = 'c'.repeat(BOUND - 8);
    const shown = await read(widget({ name, code }), { bound: BOUND });
    expect(shown.display).toEqual({ title: `${name} ${code}`.slice(0, BOUND), type: 'widget', truncated: { limit: BOUND } });
    expect([propertyOf(shown, 'name'), propertyOf(shown, 'code')]).toEqual([
      { key: 'name', value: name, dataClass: 'text', masked: false },
      { key: 'code', value: code, dataClass: 'text', masked: false },
    ]);
  });
});

describe('a style rule on a value over the bound', () => {
  it('is decided on the whole value, and the result carries only the cut or omitted value', async () => {
    const shown = await read(widget({ note: LONG_NOTE, score: { $type: 'integer', value: '9'.repeat(BOUND + 8) } }), { bound: BOUND });
    expect(shown.display.styleRules).toEqual(['long-note', 'large-score']);
    expect(propertyOf(shown, 'note')).toEqual({ key: 'note', value: LONG_NOTE.slice(0, BOUND), dataClass: 'text', masked: false, truncated: { limit: BOUND } });
    expect(propertyOf(shown, 'score')).toEqual(omitted('score', 'number'));
    expect(JSON.stringify(shown)).not.toContain(LONG_NOTE);
  });
});

describe('the bound of each source', () => {
  it('is the one its own budgets set, and the default where they set none', async () => {
    const node = widget({ note: LONG_NOTE });
    expect(budgetsFrom(sourceNamed('demo')).maxValueBytes).toBe(VALUE_BYTES_DEFAULT);
    expect(propertyOf(await read(node, { sourceId: 'demo' }), 'note')).toEqual({ key: 'note', value: LONG_NOTE, dataClass: 'text', masked: false });
    expect(propertyOf(await read(node, { sourceId: 'narrow' }), 'note')).toEqual({ key: 'note', value: LONG_NOTE.slice(0, VALUE_BYTES_MINIMUM), dataClass: 'text', masked: false, truncated: { limit: VALUE_BYTES_MINIMUM } });
  });
});
