import type { GraphNode } from '@neburyx/contracts';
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
import { FULL_MASK, maskValue } from './redact/mask.js';
import { ENTITY_LOAD_ID, entityLoadTemplate } from './templates/entity-load.js';

const BOUND = VALUE_BYTES_MINIMUM;
const OWNER = 'Ana Bea Cleo Dora';
const PERSON = {
  type: 'widget',
  label: 'Widget',
  stable_id: 'widgetId',
  title: '{gadgetName} {code}',
  pii: [{ property: 'gadgetName', class: 'name' }],
  filterable: ['note'],
  kinds: { note: 'text' },
};
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [PERSON], relationships: [] })), 'neburyx.yaml');
const source = (() => {
  const [found] = mapping.sources;
  if (found === undefined) throw new Error('no source');
  return found;
})();

async function read(properties: Record<string, unknown>, mask: boolean): Promise<GraphNode> {
  const node = plainNode(['Widget'], { widgetId: 'W-1', code: 'one', ...properties });
  const { gate } = harness({
    catalog: createTemplateCatalog({ templates: [entityLoadTemplate] }),
    executor: new TestExecutor(() => Promise.resolve(entityRows(node))),
    budgetsFor: () => ({ ...DEFAULT_BUDGETS, maxValueBytes: BOUND }),
    modelFor: () => normalizeModelOf(source),
    allowlistFor: () => allowlistFromMapping(source),
  });
  const indexes = { sourceId: 'demo', entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
  const page = await gate.run(gateRequest({ sourceId: 'demo', templateId: ENTITY_LOAD_ID, params: { entityType: 'widget', stableId: 'W-1' }, limit: 1, indexes, mask }));
  const [item] = page.items;
  const [found] = item !== undefined && isNormalizedItem(item) ? item.nodes : [];
  if (found === undefined) throw new Error('the read returned no node');
  return found;
}

describe('a masked title over the bound', () => {
  it('is the full mask and carries no cut fact, where the same title unmasked is cut and labelled', async () => {
    expect(Buffer.byteLength(`${maskValue(OWNER, 'name')} one`, 'utf8')).toBeGreaterThan(BOUND);
    const masked = await read({ gadgetName: OWNER, note: 'short' }, true);
    expect(masked.display.title).toBe(FULL_MASK);
    expect(masked.display.truncated).toBeUndefined();
    expect(JSON.stringify(masked)).not.toContain('truncated');
    const plain = await read({ gadgetName: OWNER, note: 'short' }, false);
    expect(plain.display.truncated).toEqual({ limit: BOUND });
  });

  it('keeps a masked title that fits, without a cut fact, and a masked value never carries one', async () => {
    const masked = await read({ gadgetName: 'Ana', note: 'a'.repeat(BOUND + 5) }, true);
    expect(masked.display.title).toBe(`${maskValue('Ana', 'name')} one`);
    expect(masked.display.truncated).toBeUndefined();
    expect(masked.properties.find((property) => property.key === 'gadgetName')).toMatchObject({ masked: true });
    expect(masked.properties.find((property) => property.key === 'gadgetName')).not.toHaveProperty('truncated');
    // an unmasked value over the bound keeps its label
    expect(masked.properties.find((property) => property.key === 'note')).toMatchObject({ masked: false, truncated: { limit: BOUND } });
  });
});
