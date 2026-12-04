import type { GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { normalizeModelOf } from './normalize/model.js';
import { noDrops } from './normalize/drops.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { gateRequest, harness, SOURCE_A, testCatalog, testTemplate, TestExecutor } from '../testing/gate.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import type { TemplateDefinition } from './catalog.js';
import { defaultCatalogTemplates } from './default-catalog.js';
import type { Item, Row } from './types.js';

/**
 * A read of the product's own system templates is not bounded: each returns names, counts and flags, never a node, a relationship or a property value, so there is nothing to cut. The catalog test below holds every
 * `scope: 'system'` template to that, over rows that carry nodes, relationships and values, so a later system template that returns one is not silently exempt.
 */
const CANARY = `canary-${'v'.repeat(64)}`;
const source = mappingOf(sourceWith('alpha')).sources[0];
if (source === undefined) throw new Error('the mapping has no source');
const model = normalizeModelOf(source);
const person = plainNode(['Person'], { id: CANARY, name: CANARY });
/** Rows that hold a node, a relationship and a list of nodes, each carrying values of the source, beside the columns the system templates read. */
const ROWS: readonly Row[] = [{ n: person, r: plainRelationship('KNOWS', person, person, { note: CANARY }), nodes: [person], name: 'Neo4j Kernel', version: '5.26.0', edition: 'enterprise', outgoing: 1, incoming: 1 }];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a system template must never return: a node, a relationship or a property value, at any depth; empty when its items hold none. */
function valuesIn(items: unknown, path = '$'): string[] {
  if (Array.isArray(items)) return items.flatMap((entry, index) => valuesIn(entry, `${path}[${index}]`));
  if (typeof items === 'string') return items.includes(CANARY) ? [`${path}: a value of the source`] : [];
  if (!isRecord(items)) return [];
  const found: string[] = [];
  for (const key of ['nodes', 'edges', 'properties', 'unreferenced']) if (Array.isArray(items[key]) && items[key].length > 0) found.push(`${path}.${key}`);
  if ('aggregateSample' in items) found.push(`${path}.aggregateSample`);
  for (const [key, entry] of Object.entries(items)) found.push(...valuesIn(entry, `${path}.${key}`));
  return found;
}

function systemItemsOf(definition: TemplateDefinition): readonly Item[] {
  try {
    return definition.normalize(ROWS, null, { sourceId: 'alpha', hasMore: false, model, limit: 5, countCap: 5 });
  } catch {
    // a normalizer that refuses the rows returns nothing at all
    return [];
  }
}

describe('every system template of the catalog', () => {
  const system = defaultCatalogTemplates().filter((definition) => definition.scope === 'system');

  it('is listed by the catalog, so a system template added later is held to the rule without a row to write', () => {
    expect(system.map((definition) => definition.id).sort()).toEqual(['capabilities', 'connectivity', 'degree-probe', 'privileges', 'schema-draft-constraints', 'schema-draft-indexes', 'schema-draft-tokens', 'schema-indexes', 'schema-tokens', 'stable-id-duplicates'].sort());
  });

  it.each(system.map((definition) => [definition.id, definition] as const))('%s returns no node, relationship or property value over rows that hold them', (_id, definition) => {
    expect(valuesIn(systemItemsOf(definition))).toEqual([]);
  });

  it('fails for a system template that returns a node, a relationship or a value', () => {
    const node = { ref: { sourceId: 'alpha', entityType: 'person', stableId: 'p-1' }, display: { title: 'p', type: 'person' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
    expect(valuesIn([{ nodes: [node], edges: [], dropped: noDrops() }])).toEqual(['$[0].nodes']);
    expect(valuesIn([{ edges: [{}] }])).toEqual(['$[0].edges']);
    expect(valuesIn([{ name: CANARY }])).toEqual(['$[0].name: a value of the source']);
    expect(valuesIn([{ properties: [] }, { tokens: ['Person'] }, { unreadable: { properties: 'object' } }])).toEqual([]);
  });
});

describe('a read through the system runner', () => {
  const BOUND = 32;
  const long = 'l'.repeat(BOUND * 4);
  const shown: GraphNode = { ref: { sourceId: SOURCE_A, entityType: 'person', stableId: 'p-1' }, display: { title: long, type: 'person' }, properties: [{ key: 'note', value: long, dataClass: 'text', masked: false }], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
  const template = (scope: 'system' | 'user') => testTemplate({ scope, normalize: (): readonly Item[] => [{ nodes: [shown], unreferenced: [], edges: [], dropped: noDrops(), warnings: [] }] });
  const rig = (scope: 'system' | 'user') => harness({ catalog: testCatalog([template(scope)]), executor: new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [{ title: 'x' }] })), budgetsFor: () => ({ ...DEFAULT_BUDGETS, maxValueBytes: BOUND }) });

  it('cuts nothing, even an item that holds a value over the bound', async () => {
    const page = await rig('system').system.run({ traceId: 't', sourceId: SOURCE_A, templateId: 'test-read', params: { key: 'k' }, limit: 5 });
    expect(page.items).toEqual([expect.objectContaining({ nodes: [shown] })]);
    expect(JSON.stringify(page.items)).not.toContain('truncated');
  });

  it('refuses a template that is not a system template, so nothing of it is returned uncut', async () => {
    await expect(rig('user').system.run({ traceId: 't', sourceId: SOURCE_A, templateId: 'test-read', params: { key: 'k' }, limit: 5 })).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
  });

  it('while the same item read for a person is cut and labelled', async () => {
    const page = await rig('user').gate.run(gateRequest({ sourceId: SOURCE_A, templateId: 'test-read', params: { key: 'k' }, limit: 5 }));
    expect(JSON.stringify(page.items)).toContain(`"truncated":{"limit":${BOUND}}`);
    expect(JSON.stringify(page.items)).not.toContain(long);
  });
});
