import type { GraphNode, UnreferencedHit } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { VALUE_BYTES_MINIMUM } from '../mapping/budgets.js';
import { parseMapping } from '../mapping/load.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { gateRequest, harness, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { onlineIndexesOf } from '../testing/search-fixtures.js';
import { allowlistFromMapping } from './allowlist.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import { createTemplateCatalog } from './catalog.js';
import { isNormalizedItem } from './normalize/index.js';
import { normalizeModelOf } from './normalize/model.js';
import { boundItems } from './bound.js';
import { redactResult } from './redact/index.js';
import { FULL_MASK, maskValue } from './redact/mask.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { redactContext } from '../testing/normalize-fixtures.js';
import { firstSource } from '../testing/mapping.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { normalizeRows } from './normalize/index.js';
import { ENTITY_LOAD_ID, entityLoadTemplate } from './templates/entity-load.js';

const BOUND = VALUE_BYTES_MINIMUM;

/** Two vocabularies: the flag is the same on each, and nothing of the code names either. */
const packs = [
  { type: 'widget', label: 'Widget', key: 'widgetId', secret: 'gadgetName', plain: 'code', other: 'note' },
  { type: 'parcel', label: 'Parcel', key: 'parcelId', secret: 'holder', plain: 'tag', other: 'remark' },
] as const;
type Pack = (typeof packs)[number];

const entityOf = (pack: Pack, title: string, pii: readonly string[]) => ({ type: pack.type, label: pack.label, stable_id: pack.key, title, pii: pii.map((property) => ({ property, class: 'name' })), filterable: [pack.other], kinds: { [pack.other]: 'text' } });

async function read(pack: Pack, entity: ReturnType<typeof entityOf>, properties: Record<string, unknown>, mask: boolean, stableId = 'W-1'): Promise<{ readonly nodes: readonly GraphNode[]; readonly unreferenced: readonly UnreferencedHit[] }> {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [entity], relationships: [] })), 'neburyx.yaml');
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('no source');
  const node = plainNode([pack.label], { [pack.key]: stableId, ...properties });
  const { gate } = harness({
    catalog: createTemplateCatalog({ templates: [entityLoadTemplate] }),
    executor: new TestExecutor(() => Promise.resolve(entityRows(node))),
    budgetsFor: () => ({ ...DEFAULT_BUDGETS, maxValueBytes: BOUND }),
    modelFor: () => normalizeModelOf(source),
    allowlistFor: () => allowlistFromMapping(source),
  });
  const indexes = { sourceId: 'demo', entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
  const page = await gate.run(gateRequest({ sourceId: 'demo', templateId: ENTITY_LOAD_ID, params: { entityType: pack.type, stableId }, limit: 1, indexes, mask }));
  const [item] = page.items;
  if (item === undefined || !isNormalizedItem(item)) throw new Error('the read returned no result');
  return { nodes: item.nodes, unreferenced: item.unreferenced };
}

describe.each(packs)('the masked flag of the gate on $type', (pack) => {
  const titled = entityOf(pack, `{${pack.secret}} {${pack.plain}}`, [pack.secret]);
  const unmaskedTitle = entityOf(pack, `{${pack.plain}}`, [pack.secret]);

  it('tells a node whose title the mask built, and gives it no cut fact', async () => {
    const [node] = (await read(pack, titled, { [pack.secret]: 'Ana Bea', [pack.plain]: 'one' }, true)).nodes;
    expect(node?.display.masked).toBe(true);
    expect(node?.display).not.toHaveProperty('truncated');
  });

  it('tells nothing of a node when masking is off', async () => {
    const [node] = (await read(pack, titled, { [pack.secret]: 'Ana Bea', [pack.plain]: 'one' }, false)).nodes;
    expect(node?.display).not.toHaveProperty('masked');
  });

  it('tells nothing of a node whose title the mask did not build, even when one of its properties is masked', async () => {
    const [node] = (await read(pack, unmaskedTitle, { [pack.secret]: 'Ana Bea', [pack.plain]: 'one' }, true)).nodes;
    expect(node?.display).not.toHaveProperty('masked');
    expect(node?.properties.find((property) => property.key === pack.secret)).toMatchObject({ masked: true });
  });

  it('tells nothing of a node that kept its fallback title because a value was missing, and its type is not keyed', async () => {
    const [node] = (await read(pack, titled, { [pack.plain]: 'one' }, true)).nodes;
    expect(node?.qualityFlags).toContain('title-incomplete');
    expect(node?.display).not.toHaveProperty('masked');
  });

  it('gives the full mask, the flag and no cut fact to a title the mask built over the bound, also when the mask equals the unmasked text', async () => {
    const same = 'A••• B••• C•••';
    expect(maskValue(same, 'name')).toBe(same);
    const [node] = (await read(pack, entityOf(pack, `{${pack.secret}} {${pack.plain}}`, [pack.secret]), { [pack.secret]: same, [pack.plain]: 'one' }, true)).nodes;
    expect(Buffer.byteLength(`${same} one`, 'utf8')).toBeGreaterThan(BOUND);
    expect(node?.display.title).toBe(FULL_MASK);
    expect(node?.display.masked).toBe(true);
    expect(node?.display).not.toHaveProperty('truncated');
  });

  it('tells a keyed node whose fallback title holds its masked stable ID, and over the bound the full mask and no cut fact', () => {
    const keyed = firstSource(
      mappingOf(
        sourceWith('alpha', {
          entities: [{ type: pack.type, label: pack.label, stable_id: pack.key, title: `{${pack.secret}}`, search: [pack.other], pii: [{ property: pack.key, class: 'email' }, { property: pack.secret, class: 'name' }] }],
          relationships: [],
        }),
      ),
    );
    const model = normalizeModelOf(keyed);
    const incomplete = normalizeRows({ sourceId: 'the-request', hasMore: false, model, references: TEST_REFERENCE_KEYS }, [{ n: plainNode([pack.label], { [pack.key]: 'ana.silva.long@example.test' }) }]);
    const base = redactContext(model, true);
    const [node] = redactResult(incomplete, { ...base, budgets: { ...base.budgets, maxValueBytes: BOUND } }).nodes;
    expect(node?.qualityFlags).toContain('title-incomplete');
    expect(node?.display.masked).toBe(true);
    expect(node?.display.title).toBe(FULL_MASK);
    expect(node?.display).not.toHaveProperty('truncated');
  });

  it('keeps the cut label and sets no flag on a title the mask did not build, over the bound', async () => {
    const [node] = (await read(pack, unmaskedTitle, { [pack.secret]: 'Ana', [pack.plain]: 'p'.repeat(BOUND + 4) }, true)).nodes;
    expect(node?.display.truncated).toEqual({ limit: BOUND });
    expect(node?.display).not.toHaveProperty('masked');
  });

  const property = (key: string, value: string, masked = false) => ({ key, value, dataClass: 'text' as const, masked });
  const hitOf = (title: string, properties: UnreferencedHit['properties'], extra: Partial<UnreferencedHit> = {}): UnreferencedHit => ({ entityType: pack.type, title, properties: [...properties], reason: 'stable-id-over-bound', ...extra });
  const redactedHit = (entity: ReturnType<typeof entityOf>, hit: UnreferencedHit, mask: boolean): UnreferencedHit | undefined => {
    const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [entity], relationships: [] })), 'neburyx.yaml');
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('no source');
    const model = normalizeModelOf(source);
    const base = redactContext(model, mask);
    const result = redactResult({ nodes: [], unreferenced: [hit], edges: [], dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 }, warnings: [] }, { ...base, budgets: { ...base.budgets, maxValueBytes: BOUND } });
    return result.unreferenced[0];
  };

  it('tells a hit whose title the mask built, and takes its cut fact away', () => {
    const hit = redactedHit(titled, hitOf('Ana Bea one', [property(pack.secret, 'Ana Bea'), property(pack.plain, 'one')], { titleTruncated: { limit: BOUND } }), true);
    expect(hit?.masked).toBe(true);
    expect(hit).not.toHaveProperty('titleTruncated');
  });

  it('gives a hit whose title the mask built over the bound, and equal to its unmasked text, the full mask and the flag, and no cut fact', () => {
    const same = 'A••• B••• C•••';
    const hit = redactedHit(titled, hitOf(`${same} one`, [property(pack.secret, same), property(pack.plain, 'one')], { titleTruncated: { limit: BOUND } }), true);
    expect(hit?.title).toBe(FULL_MASK);
    expect(hit?.masked).toBe(true);
    expect(hit).not.toHaveProperty('titleTruncated');
  });

  it('tells a hit whose title the mask did not build but every property it shows is masked', () => {
    const constant = entityOf(pack, 'A fixed title that is long', [pack.secret]);
    const hit = redactedHit(constant, hitOf('A fixed title that is long', [property(pack.secret, 'Ana Bea')]), true);
    expect(hit?.properties.every((shown) => shown.masked)).toBe(true);
    expect(hit?.masked).toBe(true);
  });

  it('gives a hit masked through its properties alone, with a title over the bound, the full mask and no cut fact after the bound stage', () => {
    const constant = entityOf(pack, 'A fixed title that is long', [pack.secret]);
    const redacted = redactedHit(constant, hitOf('t'.repeat(BOUND + 4), [property(pack.secret, 'Ana Bea')]), true);
    expect(redacted?.masked).toBe(true);
    const [item] = boundItems([{ nodes: [], unreferenced: redacted === undefined ? [] : [redacted], edges: [], dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 }, warnings: [] }], BOUND).items;
    const [hit] = item !== undefined && isNormalizedItem(item) ? item.unreferenced : [];
    expect(hit?.title).toBe(FULL_MASK);
    expect(hit).not.toHaveProperty('titleTruncated');
  });

  it('gives a hit whose type has no entity the flag false, with masking on', () => {
    const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [titled], relationships: [] })), 'neburyx.yaml');
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('no source');
    const base = redactContext(normalizeModelOf(source), true);
    const stray: UnreferencedHit = { entityType: 'not-in-the-mapping', title: 't', properties: [], reason: 'stable-id-over-bound' };
    const result = redactResult({ nodes: [], unreferenced: [stray], edges: [], dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 }, warnings: [] }, base);
    expect(result.unreferenced[0]?.masked).toBe(false);
  });

  it('says a hit with one unmasked property and a title the mask did not build, and a hit when masking is off, are not masked', () => {
    const mixed = redactedHit(unmaskedTitle, hitOf('one', [property(pack.secret, 'Ana Bea'), property(pack.plain, 'one')]), true);
    expect(mixed?.properties.some((shown) => !shown.masked)).toBe(true);
    expect(mixed?.masked).toBe(false);
    const off = redactedHit(titled, hitOf('Ana Bea one', [property(pack.secret, 'Ana Bea'), property(pack.plain, 'one')]), false);
    expect(off?.masked).toBe(false);
  });

  it('says a hit with no properties and a title the mask did not build is not masked', () => {
    expect(redactedHit(unmaskedTitle, hitOf('one', []), true)?.masked).toBe(false);
  });

  it('adds no value to the answer for a masked node: the flag is the only addition, and nothing of the unmasked values is in it', async () => {
    const on = await read(pack, titled, { [pack.secret]: 'Ana Bea', [pack.plain]: 'one' }, true);
    expect(JSON.stringify(on)).not.toContain('Ana');
    expect(JSON.stringify(on)).not.toContain('Bea');
    expect(Object.keys(on.nodes[0]?.display ?? {}).sort()).toEqual(['masked', 'title', 'type']);
  });
});
