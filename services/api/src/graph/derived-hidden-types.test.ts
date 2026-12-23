import { derivedNeighborsResponseSchema, edgeRefSegmentOf, type DerivedEdgeRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping();

/** No chain from any anchor; the anchor itself is there unless its statement refuses the label it carries. */
function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId !== 'entity-load') return Promise.resolve({ status: 'rows', rows: [] });
  return Promise.resolve({ status: 'rows', rows: [{ n: { $type: 'node', elementId: 'n1', labels: ['Person'], properties: { id: 'p1' } } }] });
}

async function rig(hidden: Hidden) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source });
  const derive = () => app.app.inject({ method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' } } });
  const edge = (ruleId: string) => {
    const person = { sourceId: 'demo', entityType: 'person', stableId: 'p1' };
    const ref: DerivedEdgeRef = { sourceId: 'demo', derived: { ruleId, from: person, to: { ...person, stableId: 'p2' } } };
    return app.app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(ref))}` });
  };
  const statements = (templateId: string) => app.executor.calls.filter((call) => call.templateId === templateId).map((call) => call.cypher);
  return { ...app, derive, edge, statements };
}

const answerOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];
const rulesOf = (response: { json: () => unknown }): readonly string[] => derivedNeighborsResponseSchema.parse(response.json()).results.map((result) => result.ruleId);

describe('derived rules for a person a type is hidden from', () => {
  it('answer as if the mapping did not declare a rule that goes through a restricted type', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const derived = await restricted.derive();
    expect(rulesOf(derived)).toEqual(['through-item']);
    expect(restricted.statements('derived-rule-run')).toHaveLength(1);
    expect(answerOf(await restricted.edge('through-vault'))).toEqual(answerOf(await restricted.edge('unheard-of')));
    expect(restricted.statements('derived-edge-support')).toEqual([]);
    await restricted.app.close();
  });

  it('give no result and run nothing when every rule goes through a restricted type', async () => {
    const restricted = await rig({ entityTypes: ['item'] });
    const derived = await restricted.derive();
    expect([derived.statusCode, rulesOf(derived)]).toEqual([200, []]);
    expect(restricted.statements('derived-rule-run')).toEqual([]);
    await restricted.app.close();
  });

  it('refuse a hidden label on every node of the chain, in the run and in the support read', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    await restricted.derive();
    await restricted.edge('through-item');
    const [[run], [support]] = [restricted.statements('derived-rule-run'), restricted.statements('derived-edge-support')];
    expect(run).toContain('AND NOT a:`Vault` WITH a ORDER BY');
    expect(run?.match(/WHERE b <> a AND NOT m1:`Vault` AND NOT b:`Vault`/g)).toHaveLength(2);
    expect(support).toContain('AND NOT a:`Vault` WITH a ORDER BY');
    expect(support).toContain('AND NOT b:`Vault` WITH a, b ORDER BY');
    expect(support).toContain('WHERE b <> a AND NOT m1:`Vault` AND NOT b:`Vault`');
    await restricted.app.close();
  });

  it('write no condition for a person nothing is hidden from', async () => {
    const free = await rig({});
    await free.derive();
    await free.edge('through-item');
    const statements = [...free.statements('derived-rule-run'), ...free.statements('derived-edge-support')];
    expect(statements).toHaveLength(3);
    expect(statements.join('\n')).not.toMatch(/NOT (a|b|m\d):`/);
    await free.app.close();
  });
});
