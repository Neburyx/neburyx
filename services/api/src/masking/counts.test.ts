import { communityDecision, errorResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { Seams } from '../seams/seams.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { postSearch, startSearchApp } from '../testing/search-app.js';

/** `holder` and `alias` are personal data; `code` and `batch` are not. */
const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['code', 'holder'], reference: ['batch', 'alias'], filterable: ['grade', 'holder'], sortable: ['grade', 'holder'], pii: ['holder', 'alias'] },
    { type: 'item', label: 'Item', stable_id: 'id', filterable: ['grade'] },
  ],
  relationships: [{ type: 'OWNS', from: 'person', to: 'item', evidence: ['recordId'] }],
  derived: [],
  patterns: [],
  style_rules: [],
  demo_case: undefined,
});

/** Masks by the decision on the source alone: nothing about the person says so, so the request's own flag stays off. */
const masksSource: Seams['policy'] = { ...restrictingPolicy({}), decideSource: () => Promise.resolve({ ...communityDecision(), maskSensitive: true }) };

async function rig(masked: boolean | Seams['policy']) {
  const app = await startSearchApp({ mapping, rows: [], ...(masked === false ? {} : { policy: masked === true ? maskingPolicy() : masked }) });
  const data = () => app.executor.calls.filter((call) => call.templateId !== 'schema-indexes');
  const asked = (templateId: string): string => JSON.stringify(data().filter((call) => call.templateId === templateId).map((call) => [call.cypher, call.parameters]));
  return { ...app, data, asked };
}

describe('the counts of a person the policy masks', () => {
  it('are made over no masked property, and over every other target as before', async () => {
    const [masked, free] = [await rig(true), await rig(false)];
    for (const app of [masked, free]) expect((await postSearch(app.app, { sourceId: 'demo', text: 'AB-1' })).statusCode).toBe(200);
    for (const template of ['search-facets', 'entity-search', 'entity-related']) {
      expect(masked.asked(template), template).not.toMatch(/holder|alias/);
    }
    expect(free.asked('search-facets')).toContain('holder');
    expect(free.asked('search-facets')).toContain('alias');
    expect(masked.asked('search-facets')).toContain('code');
    expect(masked.asked('search-facets')).toContain('batch');
    // no rule masks a relationship property, so the evidence is searched and counted as before
    expect(masked.asked('relationship-evidence')).toEqual(free.asked('relationship-evidence'));
    expect(masked.asked('relationship-evidence')).toContain('recordId');
    await Promise.all([masked.app.close(), free.app.close()]);
  });

  it.each([
    ['filtered', { filters: [{ on: 'neighbor', property: 'holder', op: 'eq', value: { kind: 'text', value: 'x' } }] }],
    ['ranked', { rank: { on: 'neighbor', property: 'holder', order: 'asc' } }],
    ['filtered and ranked', { filters: [{ on: 'neighbor', property: 'holder', op: 'eq', value: { kind: 'text', value: 'x' } }], rank: { on: 'neighbor', property: 'grade', order: 'asc' } }],
  ])('refuses an expansion %s by a masked property before any read, a count and a degree read included', async (_name, extra) => {
    const payload = { sourceId: 'demo', ref: { entityType: 'item', stableId: 'i1' }, neighborTypes: ['person'], ...extra };
    const masked = await rig(true);
    const response = await masked.app.inject({ method: 'POST', url: '/v1/graph/expand', payload });
    expect([response.statusCode, errorResponseSchema.parse(response.json()).error.code]).toEqual([400, 'INVALID_REQUEST']);
    expect(masked.data().map((call) => call.templateId)).toEqual([]);
    const free = await rig(false);
    await free.app.inject({ method: 'POST', url: '/v1/graph/expand', payload });
    expect(free.data().length).toBeGreaterThan(0);
    await Promise.all([masked.app.close(), free.app.close()]);
  });

  it('refuses it too when only the decision on the source masks, with the request asking for no masking', async () => {
    const masked = await rig(masksSource);
    const response = await masked.app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { sourceId: 'demo', ref: { entityType: 'item', stableId: 'i1' }, neighborTypes: ['person'], rank: { on: 'neighbor', property: 'holder', order: 'asc' }, mask: false } });
    expect([response.statusCode, errorResponseSchema.parse(response.json()).error.code]).toEqual([400, 'INVALID_REQUEST']);
    expect(masked.data()).toEqual([]);
    await masked.app.close();
  });
});
