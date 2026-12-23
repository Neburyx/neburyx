import { errorResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { postSearch, startSearchApp } from '../testing/search-app.js';

/** `owned` is a number the customer keeps of what a person owns, hidden items included, and `ownedAt` when; the mapping searches, references, filters and ranks by both. */
const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['id', 'owned', 'ownedAt'], reference: ['owned', 'batchRef'], filterable: ['owned', 'ownedAt', 'state'], sortable: ['owned', 'ownedAt', 'state'], degree: [{ type: 'OWNS', direction: 'out', property: 'owned', observed_at: 'ownedAt' }] },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
  ],
  relationships: [{ type: 'OWNS', from: 'person', to: 'item' }, { type: 'KEPT_IN', from: 'item', to: 'vault' }],
  derived: [],
  patterns: [],
  demo_case: undefined,
});

async function rig(hidden: Hidden) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), rows: [] });
  /** What every statement asked of the source, its text and its parameters. */
  const asked = (): string => JSON.stringify(app.executor.calls.filter((call) => call.templateId !== 'schema-indexes').map((call) => [call.cypher, call.parameters]));
  return { ...app, asked };
}

const HIDDEN = { entityTypes: ['vault'] };
// anchored at an item, so that the neighbor whose properties are filtered or ranked is the person
const expand = { sourceId: 'demo', ref: { entityType: 'item', stableId: 'i1' }, neighborTypes: ['person'] };

describe('search, type-ahead and filtering by a person a type is hidden from, over a precomputed degree', () => {
  it.each([
    ['a search', { text: '4182' }],
    ['a type-ahead', { text: '4182', typeahead: true }],
  ])('targets no degree property in %s, its related records and facets included', async (_name, body) => {
    const [restricted, free] = [await rig(HIDDEN), await rig({})];
    for (const app of [restricted, free]) expect((await postSearch(app.app, { sourceId: 'demo', ...body })).statusCode).toBe(200);
    expect(restricted.asked()).not.toContain('owned');
    expect(restricted.asked()).toContain('4182');
    expect(free.asked()).toContain('ownedAt');
    expect(free.asked()).toContain('owned');
    await Promise.all([restricted.app.close(), free.app.close()]);
  });

  const filtered = (property: string) => ({ filters: [{ on: 'neighbor', property, op: 'eq', value: { kind: 'text', value: '4182' } }] });
  const ranked = (property: string) => ({ rank: { on: 'neighbor', property, order: 'desc' } });

  it.each([
    ['filtered by the degree', filtered, 'owned'],
    ['ranked by the degree', ranked, 'owned'],
    ['filtered by its date', filtered, 'ownedAt'],
    ['ranked by its date', ranked, 'ownedAt'],
  ])('refuses an expansion %s as by a property the mapping does not list, before any read', async (_name, extra, degreeProperty) => {
    const restricted = await rig(HIDDEN);
    const answer = async (property: string) => {
      const response = await restricted.app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { ...expand, ...extra(property) } });
      return [response.statusCode, errorResponseSchema.safeParse(response.json()).data?.error.code];
    };
    expect(await answer(degreeProperty)).toEqual([400, 'INVALID_REQUEST']);
    expect(await answer('unheardOf')).toEqual([400, 'INVALID_REQUEST']);
    expect(restricted.executor.calls).toEqual([]);
    const free = await rig({});
    await free.app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { ...expand, ...extra(degreeProperty) } });
    expect(free.asked()).toContain(degreeProperty);
    await Promise.all([restricted.app.close(), free.app.close()]);
  });
});
