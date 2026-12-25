import { derivedEdgeDetailSchema, derivedNeighborsResponseSchema, edgeRefSegmentOf, type DerivedEdgeRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createReadLog } from '../gate/read-log.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { account, chain, DERIVED_ENTITIES, DERIVED_RULE, DERIVED_STORED } from '../testing/derived-fixtures.js';
import { gateRequest } from '../testing/gate.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { baseSource } from '../testing/mapping.js';
import { mappingOf } from '../testing/gate-fixtures.js';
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
    expect(run?.match(/WHERE b <> a AND NOT m1:`Vault` AND NOT b:`Vault`/g)).toHaveLength(1);
    expect(support).toContain('AND NOT a:`Vault` WITH a ORDER BY');
    expect(support).toContain('AND NOT b:`Vault` WITH a, b ORDER BY');
    expect(support).toContain('any(n IN nodes(p) WHERE n:`Vault`)');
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
const CHAIN = '(a)-[:`USES_TOOL`]-(m1:`Tool`)-[:`USES_TOOL`]-(b:`Maker`)';
const SUPPORTS = `CALL { WITH a, b CALL { WITH a, b MATCH ${CHAIN} WHERE b <> a AND coalesce(coalesce(m1.\`isCommon\`), false) <> true RETURN DISTINCT m1 LIMIT $limit + 1 } CALL { WITH a, b, m1 OPTIONAL MATCH p = ${CHAIN} RETURN p LIMIT 1 } RETURN count(*) AS tuples, collect(p) AS paths }`;
const JUDGED = 'WITH paths WHERE tuples <= $limit AND size(paths) = tuples AND none(p IN paths WHERE any(n IN nodes(p) WHERE n:';

describe('the supports of a derived relationship for a person something is hidden from', () => {
  it('are read without the hidden labels, at most one over the cap, and answer only when all can be seen', async () => {
    const restricted = await checkedRig({ entityTypes: ['secret'] });
    await restricted.edge();
    expect(restricted.statement().slice(2)).toEqual([SUPPORTS, `${JUDGED}\`Secret\`))`, 'UNWIND paths AS p', 'RETURN p']);
    await restricted.app.close();
  });

  it('are still bounded by the cap when only a relationship type is hidden', async () => {
    const restricted = await checkedRig({ relationshipTypes: ['OTHER'] });
    await restricted.edge();
    expect(restricted.statement().slice(2, 4)).toEqual([SUPPORTS, `${JUDGED.slice(0, -2)}false))`]);
    await restricted.app.close();
  });

  it('give the answer of a person nothing is hidden from when the check passes, and the body of every NOT_FOUND when it gives no row', async () => {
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

  it('refuse a read that gives more rows than the cap, before a row is used or the read is logged', async () => {
    const [restricted, free] = [await checkedRig({ entityTypes: ['secret'] }, rowsOf(26)), await checkedRig({}, rowsOf(26))];
    expect(answerOf(await restricted.edge())).toEqual([500, 'INTERNAL_ERROR']);
    const end = (stableId: string) => ({ sourceId: 'demo', entityType: 'maker', stableId });
    const readLog = createReadLog();
    await expect(restricted.gate.run(gateRequest({ sourceId: 'demo', templateId: 'derived-edge-support', params: { ruleId: 'shared-tool', ends: [end('A-1'), end('A-2')] }, limit: 25, readLog }))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(readLog.entries()).toEqual([]);
    // a person nothing is hidden from reads one over the cap to learn that the read was cut
    expect(derivedEdgeDetailSchema.parse((await free.edge()).json()).supports.count).toMatchObject({ value: 25, quality: 'lowerBound' });
    for (const rig of [restricted, free]) await rig.app.close();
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
  it('are listed from the supports judged, each once those can all be seen, with no limit before that', async () => {
    const restricted = await checkedRig({ entityTypes: ['secret'] });
    await restricted.derive();
    expect(restricted.statement('derived-rule-run').slice(1)).toEqual([
      `CALL { WITH a CALL { WITH a MATCH ${CHAIN} WHERE b <> a AND NOT m1:\`Secret\` AND NOT b:\`Secret\` AND coalesce(coalesce(m1.\`isCommon\`), false) <> true RETURN DISTINCT b }`,
      'CALL { WITH b MATCH (c:`Maker`) USING INDEX SEEK c:`Maker`(`makerId`) WHERE c.`makerId` IN [toStringOrNull(b.`makerId`), CASE WHEN toStringOrNull(toIntegerOrNull(toStringOrNull(b.`makerId`))) = toStringOrNull(b.`makerId`) THEN toIntegerOrNull(toStringOrNull(b.`makerId`)) END] AND NOT c:`Secret` RETURN c ORDER BY elementId(c) LIMIT 1 }',
      'WITH a, b, c WHERE c = b',
      SUPPORTS,
      `${JUDGED}\`Secret\`)) AND size(paths) > 0`,
      'RETURN head(paths) AS p LIMIT $limit + 1 }',
      'RETURN p',
    ]);
    await restricted.app.close();
  });

  it('refuse a decision that changed after the request was planned, so a narrowed list is never called exact', async () => {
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

  it('keep the derived edge of an end the statement established', async () => {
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
  const countsOf = async (hidden: Hidden, rows: () => Promise<ExecuteOutcome>) => {
    const app = await checkedRig(hidden, rows);
    const answer = derivedNeighborsResponseSchema.parse((await app.derive()).json());
    await app.app.close();
    return answer;
  };

  it('is a lower bound of the ends listed, and never exact', async () => {
    expect((await countsOf({ entityTypes: ['secret'] }, rowsOf(1))).results[0]?.count).toEqual({ value: 1, quality: 'lowerBound', scope: 'derived:neighbors' });
    expect((await countsOf({}, rowsOf(1))).results[0]?.count).toEqual({ value: 1, quality: 'exact', scope: 'derived:neighbors' });
  });

  it('has no number when no end is listed', async () => {
    const none = () => Promise.resolve<ExecuteOutcome>({ status: 'rows', rows: [] });
    // an entity with no listed end is read, so that one that is not there is not found; the scripted source holds none
    const rows = (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === 'entity-load' ? Promise.resolve({ status: 'rows', rows: [{ n: account('A-1') }] }) : none());
    expect((await countsOf({ entityTypes: ['secret'] }, rows as () => Promise<ExecuteOutcome>)).results[0]?.count).toEqual({ quality: 'unknown', scope: 'derived:neighbors' });
    expect((await countsOf({}, rows as () => Promise<ExecuteOutcome>)).results[0]?.count).toEqual({ value: 0, quality: 'exact', scope: 'derived:neighbors' });
  });
});
