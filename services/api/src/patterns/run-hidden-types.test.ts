import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping();

function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId === 'pattern-count') return Promise.resolve({ status: 'rows', rows: [{ matches: 0, bounded: false, stopListed: false, supernodes: 0 }] });
  return Promise.resolve({ status: 'rows', rows: [] });
}

async function rig(hidden: Hidden) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source });
  let keys = 0;
  const run = (definition: Record<string, unknown>) =>
    app.app.inject({ method: 'POST', url: '/v1/patterns/run', headers: { 'idempotency-key': `a-key-of-a-pattern-run-${String((keys += 1))}` }, payload: { sourceId: 'demo', definition, anchor: { entityType: definition['anchorType'], stableId: 'p1' } } });
  const reads = () => app.executor.calls.filter((call) => call.templateId.startsWith('pattern'));
  return { ...app, run, reads };
}

const count = (cypher: string, pattern: RegExp): number => cypher.match(pattern)?.length ?? 0;
const answerOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];

const knows = { relationshipTypes: ['KNOWS'], direction: 'out', arrivesAt: 'person' };
const owns = { relationshipTypes: ['OWNS'], direction: 'out', arrivesAt: 'item' };
const PATTERNS: readonly (readonly [string, readonly Record<string, unknown>[]])[] = [
  ['one step', [owns]],
  ['two steps with a fan at each', [{ ...knows, fan: { atLeast: 2 } }, { ...owns, fan: { atLeast: 2 } }]],
  ['a cycle back to the anchor', [knows, knows, { ...knows, closesAtAnchor: true }]],
];

describe('pattern runs for a person a type is hidden from', () => {
  it.each(PATTERNS)('refuse a hidden label on the anchor and on every node read by %s', async (_name, steps) => {
    const restricted = await rig({ entityTypes: ['vault'] });
    await restricted.run({ anchorType: 'person', steps });
    const statements = restricted.reads().map((call) => call.cypher);
    expect(restricted.reads().map((call) => call.templateId)).toEqual(['pattern-count', 'pattern']);
    for (const cypher of statements) {
      expect(count(cypher, /AND NOT a:`Vault` WITH a ORDER BY/g), 'the condition on the anchor').toBe(1);
      const arrivals = [...cypher.matchAll(/->\((n\d):`\w+`\) WHERE (NOT n\d:`Vault`)?/g)];
      expect(arrivals.length).toBeGreaterThan(0);
      expect(arrivals.filter(([, node, condition]) => condition !== `NOT ${String(node)}:\`Vault\``)).toEqual([]);
      // the degree checks read to a node that may be seen
      expect(count(cypher, /->\(o\) WHERE NOT o:`Vault` RETURN 1 AS hit/g), 'the condition of the degree checks').toBe(count(cypher, /RETURN 1 AS hit/g));
      expect(cypher).not.toContain('->()');
    }
    await restricted.app.close();
  });

  it('writes no condition for a person nothing is hidden from', async () => {
    const free = await rig({});
    for (const [, steps] of PATTERNS) await free.run({ anchorType: 'person', steps });
    expect(free.reads().length).toBe(PATTERNS.length * 2);
    expect(free.reads().map((call) => call.cypher).join('\n')).not.toMatch(/NOT [an]\d?:`|\(o\)/);
    await free.app.close();
  });

  it.each([
    ['the anchor', { entityTypes: ['vault'] }, { anchorType: 'vault', steps: [{ ...owns, direction: 'in', arrivesAt: 'person' }] }, { anchorType: 'unheard_of', steps: [{ ...owns, direction: 'in', arrivesAt: 'person' }] }],
    ['a step’s entity type', { entityTypes: ['vault'] }, { anchorType: 'person', steps: [{ ...owns, arrivesAt: 'vault' }] }, { anchorType: 'person', steps: [{ ...owns, arrivesAt: 'unheard_of' }] }],
    ['a step’s relationship type', { relationshipTypes: ['KNOWS'] }, { anchorType: 'person', steps: [knows] }, { anchorType: 'person', steps: [{ ...knows, relationshipTypes: ['UNHEARD_OF'] }] }],
    ['a condition’s owner', { entityTypes: ['vault'] }, { anchorType: 'person', steps: [{ ...owns, arrivesAt: 'vault', conditions: [{ on: 'neighbor', property: 'id', op: 'eq', value: { kind: 'text', value: 'x' } }] }] }, { anchorType: 'person', steps: [{ ...owns, arrivesAt: 'unheard_of', conditions: [{ on: 'neighbor', property: 'id', op: 'eq', value: { kind: 'text', value: 'x' } }] }] }],
  ])('refuses a definition that names a restricted type as %s like one that names an unknown type, before anything is read', async (_name, hidden, restrictedDefinition, unknownDefinition) => {
    const restricted = await rig(hidden);
    const [asked, unknown] = [await restricted.run(restrictedDefinition), await restricted.run(unknownDefinition)];
    expect(answerOf(asked)).toEqual(answerOf(unknown));
    expect(answerOf(asked)).toEqual([400, 'INVALID_REQUEST']);
    expect(restricted.executor.calls.filter((call) => call.templateId !== 'schema-indexes')).toEqual([]);
    await restricted.app.close();
  });
});
