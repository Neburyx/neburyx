import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const observed = { observed_at: 'seenOn', filterable: ['seenOn'], sortable: ['seenOn'] };
const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', filterable: ['grade'], sortable: ['grade'] },
    { type: 'member', label: 'Person', stable_id: 'memberId' },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person', ...observed },
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId', ...observed },
    { type: 'OWNS', from: 'person', to: 'vault', ...observed },
    { type: 'KEPT_IN', from: 'item', to: 'vault', ...observed },
    { type: 'OPENS', from: 'person', to: 'vault', ...observed },
  ],
  demo_case: undefined,
});

/** A source that holds no relationship, and no node for the person the read is anchored at, unless the statement may see the label it carries. */
function source(anchorLabels: readonly string[] = ['Person']) {
  return (call: ExecuteCall): Promise<ExecuteOutcome> => {
    const hidden = anchorLabels.some((label) => call.cypher.includes(`NOT a:\`${label}\``) || call.cypher.includes(`NOT n:\`${label}\``));
    if (call.templateId === 'entity-load') return Promise.resolve({ status: 'rows', rows: hidden ? [] : [{ n: { $type: 'node', elementId: 'n1', labels: anchorLabels, properties: { id: 'p1' } } }] });
    return Promise.resolve({ status: 'rows', rows: [] });
  };
}

async function rig(hidden: Hidden, anchorLabels?: readonly string[]) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source(anchorLabels) });
  const expand = (extra: Record<string, unknown> = {}) => app.app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' }, neighborTypes: ['person'], ...extra } });
  const statements = () => app.executor.calls.filter((call) => call.templateId.startsWith('expand-'));
  return { ...app, expand, statements };
}

const count = (cypher: string, pattern: RegExp): number => cypher.match(pattern)?.length ?? 0;
const errorOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];

const PAGES: readonly (readonly [string, Record<string, unknown>])[] = [
  ['a page', { neighborTypes: ['person', 'item'] }],
  ['a filtered page', { filters: [{ on: 'neighbor', property: 'grade', op: 'eq', value: { kind: 'text', value: 'x' } }] }],
  ['a page ranked by the neighbor', { rank: { on: 'neighbor', property: 'grade', order: 'asc' } }],
  ['a page in a window', { window: { from: '2026-01-01', to: '2026-01-31' } }],
];

describe('expansion by a person a type is hidden from', () => {
  it.each(PAGES)('refuses a hidden label on the anchor and on every neighbor of %s, before its order and limit', async (_name, extra) => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const response = await restricted.expand(extra);
    expect(response.statusCode, response.body).toBe(200);
    const statements = restricted.statements();
    expect(statements.length).toBeGreaterThan(0);
    for (const { cypher } of statements) {
      expect(count(cypher, /AND NOT a:`Vault`/g), 'the condition on the anchor').toBe(count(cypher, /MATCH \(a:`/g));
      expect(count(cypher, /NOT m:`Vault`/g), 'the condition on every neighbor').toBe(count(cypher, /MATCH \(a\)<?-\[r:/g));
      // the condition stands before the first order or limit of its branch
      for (const branch of cypher.split('UNION ALL')) {
        const from = branch.indexOf('MATCH (a)');
        const cut = branch.indexOf('ORDER BY', from);
        if (from !== -1) expect(branch.indexOf('NOT m:`Vault`', from)).toBeLessThan(cut === -1 ? branch.length : cut);
      }
      expect(cypher).not.toMatch(/\(m:`Vault`\)/);
    }
    await restricted.app.close();
  });

  it('writes no condition for a person nothing is hidden from', async () => {
    const free = await rig({});
    expect((await free.expand({ neighborTypes: ['person', 'item'] })).statusCode).toBe(200);
    expect(free.statements().map((call) => call.cypher).join('\n')).not.toContain('NOT a:');
    await free.app.close();
  });

  it('keeps the page and count bounds', async () => {
    const [restricted, free] = [await rig({ entityTypes: ['vault'] }), await rig({})];
    await restricted.expand({ limit: 3 });
    await free.expand({ limit: 3 });
    const bounds = (calls: readonly ExecuteCall[]) => calls.map((call) => [call.parameters['limit'], call.rowLimit, count(call.cypher, /LIMIT \$limit \+ 1/g)]);
    expect(bounds(restricted.statements())).toEqual(bounds(free.statements()));
    await Promise.all([restricted.app.close(), free.app.close()]);
  });

  it.each([
    ['a restricted neighbor type', { neighborTypes: ['vault'] }, { neighborTypes: ['unheard_of'] }],
    ['a restricted anchor type', { ref: { entityType: 'vault', stableId: 'p1' } }, { ref: { entityType: 'unheard_of', stableId: 'p1' } }],
    ['a relationship type that only reaches a restricted type', { relTypes: ['OPENS'] }, { relTypes: ['UNHEARD_OF'] }],
  ])('answers %s as an undeclared one, and reads nothing', async (_name, restrictedRequest, undeclaredRequest) => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const [asked, undeclared] = [await restricted.expand(restrictedRequest), await restricted.expand(undeclaredRequest)];
    expect(errorOf(asked)).toEqual(errorOf(undeclared));
    expect(asked.statusCode).toBeGreaterThanOrEqual(400);
    expect(restricted.statements()).toEqual([]);
    await restricted.app.close();
  });

  it('answers a restricted relationship type as an undeclared one', async () => {
    const restricted = await rig({ relationshipTypes: ['KNOWS'] });
    const answers = [await restricted.expand({ relTypes: ['KNOWS'] }), await restricted.expand({ relTypes: ['UNHEARD_OF'] })];
    expect(answers.map(errorOf)).toEqual([[400, 'INVALID_REQUEST'], [400, 'INVALID_REQUEST']]);
    await restricted.app.close();
  });

  it('answers NOT_FOUND for an anchor that carries a visible and a hidden label', async () => {
    const restricted = await rig({ entityTypes: ['vault'] }, ['Person', 'Vault']);
    expect(errorOf(await restricted.expand())).toEqual([404, 'NOT_FOUND']);
    await restricted.app.close();
  });

  it('answers a type left with no declaration as a type the mapping gives no relationship', async () => {
    const restricted = await rig({ relationshipTypes: ['KNOWS', 'OWNS', 'OPENS'] });
    const bare = await startSearchApp({ mapping: hiddenMapping({ relationships: [], derived: [], patterns: [], demo_case: undefined, style_rules: [] }), respond: source() });
    const unrestricted = await bare.app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' }, neighborTypes: ['person'] } });
    expect(errorOf(await restricted.expand())).toEqual(errorOf(unrestricted));
    await Promise.all([restricted.app.close(), bare.app.close()]);
  });
});
