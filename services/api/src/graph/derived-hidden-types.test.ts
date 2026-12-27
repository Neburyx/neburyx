import { derivedEdgeDetailSchema, derivedNeighborsResponseSchema, edgeRefSegmentOf, type DerivedEdgeRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createReadLog } from '../gate/read-log.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { account, chain, DERIVED_ENTITIES, DERIVED_RULE, DERIVED_STORED, pathOf, uses } from '../testing/derived-fixtures.js';
import { gateRequest } from '../testing/gate.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { baseSource } from '../testing/mapping.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { plainNode } from '../testing/normalize-fixtures.js';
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

  it('answer no rules and no error, and run nothing, when every rule goes through a restricted type', async () => {
    const restricted = await rig({ entityTypes: ['item'] });
    const derived = await restricted.derive();
    expect([derived.statusCode, restricted.statements('derived-rule-run')]).toEqual([200, []]);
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
    expect(support?.match(/WHERE b <> a AND NOT m1:`Vault` AND NOT b:`Vault`/g)).toHaveLength(1);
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

/** A rule whose types a person holds, and a type it does not go through that is hidden from them, so that only a node carrying that label as well can hide a support. */
const checkedMapping = mappingOf(
  baseSource({
    id: 'demo',
    entities: [...DERIVED_ENTITIES, { type: 'secret', label: 'Secret', stable_id: 'secretId' }],
    relationships: [...DERIVED_STORED, { type: 'OTHER', from: 'maker', to: 'maker' }],
    derived: [DERIVED_RULE],
  }),
);
const CHECKED_DECLARED = () => ({ entityTypes: new Set(['maker', 'tool', 'secret']), relationshipTypes: new Set(['USES_TOOL', 'OTHER']) });

async function checkedRig(hidden: Hidden, respond: (call: ExecuteCall) => Promise<ExecuteOutcome> = () => Promise.resolve({ status: 'rows', rows: [] })) {
  const app = await startSearchApp({ mapping: checkedMapping, declaredTypesOf: CHECKED_DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond });
  const end = (stableId: string) => ({ sourceId: 'demo', entityType: 'maker', stableId });
  const ref: DerivedEdgeRef = { sourceId: 'demo', derived: { ruleId: 'shared-tool', from: end('A-1'), to: end('A-2') } };
  const edge = () => app.app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(ref))}` });
  const derive = () => app.app.inject({ method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId: 'demo', ref: { entityType: 'maker', stableId: 'A-1' } } });
  const statement = (templateId = 'derived-edge-support') => app.executor.calls.find((call) => call.templateId === templateId)?.cypher.split('\n') ?? [];
  return { ...app, edge, derive, statement };
}

const withoutTrace = (body: string): string => body.replace(/"traceId":"[^"]*"/, '');
const rowsOf = (count: number) => (): Promise<ExecuteOutcome> => Promise.resolve<ExecuteOutcome>({ status: 'rows', rows: Array.from({ length: count }, (_unused, index) => chain('A-1', 'A-2', `D-${index + 1}`)) });
const withoutSecret = (statement: readonly string[]): string => statement.join('\n').replace(/ AND NOT \w+:`Secret`/g, '');

describe('the supports of a derived relationship for a person something is hidden from', () => {
  it('are read by the statement of anyone, with the hidden label refused on every node', async () => {
    const [restricted, free] = [await checkedRig({ entityTypes: ['secret'] }), await checkedRig({})];
    await restricted.edge();
    await free.edge();
    expect(restricted.statement().join('\n').match(/NOT (a|b|m1):`Secret`/g)).toEqual(['NOT a:`Secret`', 'NOT b:`Secret`', 'NOT m1:`Secret`', 'NOT b:`Secret`']);
    expect(withoutSecret(restricted.statement())).toBe(free.statement().join('\n'));
    for (const rig of [restricted, free]) await rig.app.close();
  });

  it('are read by the statement of anyone when only a relationship type the rule does not go through is hidden', async () => {
    const [restricted, free] = [await checkedRig({ relationshipTypes: ['OTHER'] }), await checkedRig({})];
    await restricted.edge();
    await free.edge();
    expect(restricted.statement()).toEqual(free.statement());
    for (const rig of [restricted, free]) await rig.app.close();
  });

  it('give the answer of a person nothing is hidden from for the same rows, and the body of every NOT_FOUND when there is no row', async () => {
    const [restricted, free] = [await checkedRig({ entityTypes: ['secret'] }, rowsOf(3)), await checkedRig({}, rowsOf(3))];
    const [seen, whole] = [await restricted.edge(), await free.edge()];
    expect(derivedEdgeDetailSchema.parse(seen.json())).toEqual(derivedEdgeDetailSchema.parse(whole.json()));
    expect(derivedEdgeDetailSchema.parse(seen.json()).supports.count).toMatchObject({ value: 3, quality: 'exact' });
    const [hidden, missing] = [await checkedRig({ entityTypes: ['secret'] }), await checkedRig({})];
    const [refused, gone] = [await hidden.edge(), await missing.edge()];
    expect([refused.statusCode, withoutTrace(refused.body)]).toEqual([404, withoutTrace(gone.body)]);
    expect(hidden.events.map((event) => [event.action, event.result])).toEqual(missing.events.map((event) => [event.action, event.result]));
    expect(hidden.lines.join('')).not.toContain('gate.hidden_record');
    for (const rig of [restricted, free, hidden, missing]) await rig.app.close();
  });

  it('answer past the cap as anyone is answered: the chains of the cap, a lower bound and a read logged as cut', async () => {
    const [restricted, free] = [await checkedRig({ entityTypes: ['secret'] }, rowsOf(26)), await checkedRig({}, rowsOf(26))];
    const [seen, whole] = [await restricted.edge(), await free.edge()];
    expect(derivedEdgeDetailSchema.parse(seen.json())).toEqual(derivedEdgeDetailSchema.parse(whole.json()));
    expect(derivedEdgeDetailSchema.parse(seen.json()).supports.count).toMatchObject({ value: 25, quality: 'lowerBound' });
    const end = (stableId: string) => ({ sourceId: 'demo', entityType: 'maker', stableId });
    const logged = async (rig: typeof restricted) => {
      const readLog = createReadLog();
      const page = await rig.gate.run(gateRequest({ sourceId: 'demo', templateId: 'derived-edge-support', params: { ruleId: 'shared-tool', ends: [end('A-1'), end('A-2')] }, limit: 25, readLog }));
      return [page.hasMore, readLog.entries().map((entry) => entry.partial)];
    };
    expect(await logged(restricted)).toEqual([true, [true]]);
    expect(await logged(free)).toEqual([true, [true]]);
    for (const rig of [restricted, free]) await rig.app.close();
  });

  it('are not found for anyone when no chain within the cap can be described, though one past it could be', async () => {
    const unnamed = (index: number) => {
      const [a, tool, b] = [account('A-1'), plainNode(['Tool'], {}), account('A-2')];
      return pathOf(a, [
        { relationship: uses(a, tool, `A-1-${index}`), end: tool },
        { relationship: uses(b, tool, `A-2-${index}`), end: b },
      ]);
    };
    const rows = () => Promise.resolve<ExecuteOutcome>({ status: 'rows', rows: [...Array.from({ length: 25 }, (_unused, index) => unnamed(index)), chain('A-1', 'A-2', 'D-1')] });
    const [restricted, free, none] = [await checkedRig({ entityTypes: ['secret'] }, rows), await checkedRig({}, rows), await checkedRig({})];
    const [seen, whole, gone] = [await restricted.edge(), await free.edge(), await none.edge()];
    expect([seen.statusCode, withoutTrace(seen.body)]).toEqual([404, withoutTrace(gone.body)]);
    expect([whole.statusCode, withoutTrace(whole.body)]).toEqual([404, withoutTrace(gone.body)]);
    for (const rig of [restricted, free, none]) await rig.app.close();
  });

  it('fail as any read does', async () => {
    const restricted = await checkedRig({ entityTypes: ['secret'] }, () => Promise.resolve({ status: 'timeout' }));
    const answer = await restricted.edge();
    expect(answerOf(answer)).toEqual([504, 'QUERY_TIMEOUT']);
    expect(restricted.events.map((event) => [event.action, event.result]).at(-1)).toEqual(['edge.derived_support', 'failed']);
    await restricted.app.close();
  });
});

describe('the ends of a derived rule for a person something is hidden from', () => {
  it('are listed by the statement of anyone, with the hidden label refused on every node, so the cap counts only what they can see', async () => {
    const [restricted, free] = [await checkedRig({ entityTypes: ['secret'] }), await checkedRig({})];
    await restricted.derive();
    await free.derive();
    expect(restricted.statement('derived-rule-run').join('\n').match(/NOT (a|b|m1):`Secret`/g)).toEqual(['NOT a:`Secret`', 'NOT m1:`Secret`', 'NOT b:`Secret`', 'NOT m1:`Secret`', 'NOT b:`Secret`']);
    expect(withoutSecret(restricted.statement('derived-rule-run'))).toBe(free.statement('derived-rule-run').join('\n'));
    for (const rig of [restricted, free]) await rig.app.close();
  });

  it('refuse a decision that changed after the request was planned, so no answer is of a view it was not planned for', async () => {
    let decisions = 0;
    const policy = restrictingPolicy({});
    const decide = policy.decideSource;
    if (decide === undefined) throw new Error('the test policy decides for a source');
    const changing: typeof policy = { ...policy, decideSource: async (request) => ({ ...(await decide(request)), restrictedEntityTypes: (decisions += 1) === 1 ? [] : ['secret'] }) };
    const app = await startSearchApp({ mapping: checkedMapping, declaredTypesOf: CHECKED_DECLARED, policy: changing, respond: rowsOf(1) });
    const response = await app.app.inject({ method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId: 'demo', ref: { entityType: 'maker', stableId: 'A-1' } } });
    expect(answerOf(response)).toEqual([409, 'CONFLICT']);
    expect(app.executor.calls.filter((call) => call.templateId === 'derived-rule-run')).toEqual([]);
    await app.app.close();
  });

  it('keep the derived edge of an end the statement lists', async () => {
    const [restricted, free] = [await checkedRig({ entityTypes: ['secret'] }, rowsOf(1)), await checkedRig({}, rowsOf(1))];
    const [seen, whole] = [await restricted.derive(), await free.derive()];
    const [first] = derivedNeighborsResponseSchema.parse(seen.json()).results;
    const [other] = derivedNeighborsResponseSchema.parse(whole.json()).results;
    expect([first?.nodes, first?.edges]).toEqual([other?.nodes, other?.edges]);
    expect(first?.edges.filter((edge) => edge.semantics === 'derived')).toHaveLength(1);
    await restricted.app.close();
    await free.app.close();
  });

  it('are read with a failure and an audit event as any read is', async () => {
    const restricted = await checkedRig({ entityTypes: ['secret'] }, () => Promise.resolve({ status: 'timeout' }));
    expect(answerOf(await restricted.derive())).toEqual([504, 'QUERY_TIMEOUT']);
    expect(restricted.events.map((event) => [event.action, event.result]).at(-1)).toEqual(['entity.derived_rule_run', 'failed']);
    await restricted.app.close();
  });
});

describe('the count of a derived rule for a person something is hidden from', () => {
  const countsOf = async (hidden: Hidden, respond: (call: ExecuteCall) => Promise<ExecuteOutcome>) => {
    const app = await checkedRig(hidden, respond);
    const answer = derivedNeighborsResponseSchema.parse((await app.derive()).json());
    await app.app.close();
    return answer;
  };

  it('is labelled as anyone’s: exact when the read was not cut, a lower bound of the cap when it was', async () => {
    const ends = (count: number) => (): Promise<ExecuteOutcome> => Promise.resolve<ExecuteOutcome>({ status: 'rows', rows: Array.from({ length: count }, (_unused, index) => chain('A-1', `B-${index + 1}`, `D-${index + 1}`)) });
    for (const hidden of [{ entityTypes: ['secret'] }, {}]) {
      expect((await countsOf(hidden, ends(25))).results[0]?.count).toEqual({ value: 25, quality: 'exact', scope: 'derived:neighbors' });
      expect((await countsOf(hidden, ends(26))).results[0]?.count).toEqual({ value: 25, quality: 'lowerBound', scope: 'derived:neighbors' });
    }
  });

  it('is an exact 0 when no end is listed, as for anyone', async () => {
    const none = () => Promise.resolve<ExecuteOutcome>({ status: 'rows', rows: [] });
    // an entity with no listed end is read, so that one that is not there is not found; the scripted source holds none
    const rows = (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === 'entity-load' ? Promise.resolve({ status: 'rows', rows: [{ n: account('A-1') }] }) : none());
    for (const hidden of [{ entityTypes: ['secret'] }, {}]) {
      expect((await countsOf(hidden, rows)).results[0]?.count).toEqual({ value: 0, quality: 'exact', scope: 'derived:neighbors' });
    }
  });
});
