import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping();

/** No path between two ends that exist; no first end at all when its statement refuses the label it carries. */
function source(endLabels: readonly string[]) {
  return (call: ExecuteCall): Promise<ExecuteOutcome> => {
    const refused = endLabels.some((label) => call.cypher.includes(`NOT a:\`${label}\``));
    if (refused) return Promise.resolve({ status: 'rows', rows: [] });
    if (call.templateId === 'shortest-paths-count') return Promise.resolve({ status: 'rows', rows: [{ toFound: true, fromDegree: 0, toDegree: 0 }] });
    const node = (id: string) => ({ $type: 'node', elementId: id, labels: endLabels, properties: { id } });
    return Promise.resolve({ status: 'rows', rows: [{ a: node('p1'), b: node('p2'), p: null }] });
  };
}

async function rig(hidden: Hidden, endLabels: readonly string[] = ['Person']) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source(endLabels) });
  const find = (extra: Record<string, unknown> = {}) => app.app.inject({ method: 'POST', url: '/v1/graph/paths', payload: { sourceId: 'demo', from: { entityType: 'person', stableId: 'p1' }, to: { entityType: 'person', stableId: 'p2' }, relTypes: ['KNOWS', 'OWNS'], maxHops: 3, limit: 5, ...extra } });
  const statements = () => app.executor.calls.filter((call) => call.templateId.startsWith('shortest-paths'));
  return { ...app, find, statements };
}

const count = (cypher: string, text: string): number => cypher.split(text).length - 1;
const errorOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];

describe('shortest paths for a person a type is hidden from', () => {
  it('refuses a hidden label on each end before the choice among duplicates and on every node of the search', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const response = await restricted.find();
    expect(response.statusCode, response.body).toBe(200);
    const run = restricted.statements().find((call) => call.templateId === 'shortest-paths')?.cypher ?? '';
    expect(run).toContain('AND NOT a:`Vault` WITH a ORDER BY elementId(a) LIMIT 1');
    expect(run).toContain('AND NOT b:`Vault` WITH a, b ORDER BY elementId(b) LIMIT 1');
    expect(run).toContain('*1..3]-(b)) WHERE all(x IN nodes(p) WHERE NOT x:`Vault`)');
    await restricted.app.close();
  });

  it('counts the ends of the heavy probe to nodes that may be seen only', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    await restricted.find();
    const probe = restricted.statements().find((call) => call.templateId === 'shortest-paths-count')?.cypher ?? '';
    expect(count(probe, 'NOT a:`Vault`'), 'the condition on the first end').toBe(1);
    expect(count(probe, 'NOT b:`Vault`'), 'the condition on the other end').toBe(1);
    expect(count(probe, '-(m) WHERE NOT m:`Vault` WITH r LIMIT $countCap + 1'), 'the condition on the nodes counted').toBe(2);
    await restricted.app.close();
  });

  it.each([[250, 250], [251, 250]])('searches at the threshold of permitted relationships at the two ends and stops at one more (%i + %i)', async (fromDegree, toDegree) => {
    const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }), respond: (call) => Promise.resolve(call.templateId === 'shortest-paths-count' ? { status: 'rows', rows: [{ toFound: true, fromDegree, toDegree }] } : { status: 'rows', rows: [] }) });
    const response = await app.app.inject({ method: 'POST', url: '/v1/graph/paths', payload: { sourceId: 'demo', from: { entityType: 'person', stableId: 'p1' }, to: { entityType: 'person', stableId: 'p2' }, relTypes: ['KNOWS', 'OWNS'], maxHops: 3, limit: 5 } });
    const run = app.executor.calls.some((call) => call.templateId === 'shortest-paths');
    if (fromDegree + toDegree > 500) {
      expect(response.json()).toMatchObject({ status: 'heavy', estimate: { value: 500, quality: 'lowerBound' } });
      expect(run).toBe(false);
    } else expect(run).toBe(true);
    await app.app.close();
  });

  it('writes no condition for a person nothing is hidden from', async () => {
    const free = await rig({});
    expect((await free.find()).statusCode).toBe(200);
    const all = free.statements().map((call) => call.cypher).join('\n');
    expect(all).not.toMatch(/NOT \w+:|all\(/);
    expect(all).not.toContain('(m)');
    await free.app.close();
  });

  it.each([
    ['an end of a hidden type', { to: { entityType: 'vault', stableId: 'v1' } }, ['Person']],
    ['an end that carries a visible and a hidden label', {}, ['Person', 'Vault']],
  ])('answers %s as a missing one', async (_name, extra, labels) => {
    const restricted = await rig({ entityTypes: ['vault'] }, labels);
    expect(errorOf(await restricted.find(extra))).toEqual([404, 'NOT_FOUND']);
    await restricted.app.close();
  });

  it('traverses no restricted relationship type and answers a request for one as for an undeclared one', async () => {
    const restricted = await rig({ relationshipTypes: ['OWNS'] });
    const answers = [await restricted.find(), await restricted.find({ relTypes: ['KNOWS', 'UNHEARD_OF'] })];
    expect(answers.map(errorOf)).toEqual([[400, 'INVALID_REQUEST'], [400, 'INVALID_REQUEST']]);
    expect(restricted.statements()).toEqual([]);
    expect((await restricted.find({ relTypes: ['KNOWS'] })).statusCode).toBe(200);
    expect(restricted.statements().map((call) => call.cypher).join('\n')).not.toContain('OWNS');
    await restricted.app.close();
  });

  it('keeps the hop, result and count caps', async () => {
    const [restricted, free] = [await rig({ entityTypes: ['vault'] }), await rig({})];
    await restricted.find();
    await free.find();
    const bounds = (calls: readonly ExecuteCall[]) => calls.map((call) => [call.parameters['limit'], call.parameters['countCap'], call.rowLimit]);
    expect(bounds(restricted.statements())).toEqual(bounds(free.statements()));
    expect(errorOf(await restricted.find({ maxHops: 99 }))).toEqual(errorOf(await free.find({ maxHops: 99 })));
    await Promise.all([restricted.app.close(), free.app.close()]);
  });
});
