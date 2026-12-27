import { errorResponseSchema, templateRunResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping({
  derived: [{ id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'shared' }],
});

/** A count probe that finds nothing and a run that finds no anchor: the statements are what the tests read. */
function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId === 'linked-entities-count') return Promise.resolve({ status: 'rows', rows: [{ matches: 0, frontierBounded: false, supernodeSkipped: false }] });
  if (call.templateId === 'shared-attribute-count') return Promise.resolve({ status: 'rows', rows: [{ matches: 0, anchorBounded: false, skipped: false }] });
  return Promise.resolve({ status: 'rows', rows: [] });
}

async function rig(hidden: Hidden, used = mapping) {
  const app = await startSearchApp({ mapping: used, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source });
  let keys = 0;
  const run = (id: string, params: Record<string, unknown>) => app.app.inject({ method: 'POST', url: `/v1/templates/${id}/run`, headers: { 'idempotency-key': `a-key-of-a-test-run-${String((keys += 1))}` }, payload: { sourceId: 'demo', params: { ref: { entityType: 'person', stableId: 'p1' }, ...params } } });
  const statementOf = (templateId: string): string => app.executor.calls.find((call) => call.templateId === templateId)?.cypher ?? '';
  const reads = () => app.executor.calls.filter((call) => call.templateId.startsWith('linked-entities') || call.templateId.startsWith('shared-attribute'));
  return { ...app, run, statementOf, reads };
}

const count = (cypher: string, pattern: RegExp): number => cypher.match(pattern)?.length ?? 0;
const answerOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];

const LINKED = { targetType: 'item', via: ['KNOWS', 'OWNS'], direction: 'out', maxHops: 2 };
const SHARED = { attributeType: 'item', via: 'OWNS' };

describe('linked entities and shared attributes for a person a type is hidden from', () => {
  it('refuses a hidden label on every node of a linked-entities run and its count, the heavy-node checks included', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    await restricted.run('linked-entities', LINKED);
    const [counted, run] = [restricted.statementOf('linked-entities-count'), restricted.statementOf('linked-entities')];
    for (const cypher of [counted, run]) {
      expect(count(cypher, /AND NOT a:`Vault` WITH a ORDER BY/g), 'the condition on the anchor').toBe(1);
      // each first and second step refuses it in its own WHERE, before the cut that follows
      expect(count(cypher, /MATCH \(a\)-\[r:`\w+`\]->\(n:`\w+`\) WHERE n <> a AND NOT n:`Vault`/g), 'the condition on the first step').toBe(count(cypher, /MATCH \(a\)-\[r:/g));
      expect(count(cypher, /\(x:`Item`\) WHERE x <> a AND NOT x:`Vault`/g), 'the condition on the second step').toBe(count(cypher, /\[r2:/g));
      expect(count(cypher, /\(o\) WHERE NOT o:`Vault` WITH 1 AS hit LIMIT \$countCap \+ 1/g)).toBe(2);
      expect(cypher).not.toContain('->()');
    }
    await restricted.app.close();
  });

  it('refuses a hidden label on every node of a shared-attribute run and its count, the stop-list check included', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    await restricted.run('shared-attribute', SHARED);
    const [counted, run] = [restricted.statementOf('shared-attribute-count'), restricted.statementOf('shared-attribute')];
    for (const cypher of [counted, run]) {
      expect(cypher).toContain('AND NOT a:`Vault` WITH a ORDER BY');
      expect(cypher).toMatch(/WHERE \(coalesce\(.*shared.*\) AND NOT s:`Vault` WITH s LIMIT 1/);
      expect(cypher).toContain('(x:`Item`) WHERE NOT x:`Vault` AND ');
      expect(cypher).toContain('(b:`Person`) WHERE b <> a AND NOT b:`Vault`');
    }
    expect(counted).toContain('WHERE NOT y:`Vault` AND ');
    await restricted.app.close();
  });

  it('writes no condition for a person nothing is hidden from', async () => {
    const free = await rig({});
    await free.run('linked-entities', LINKED);
    await free.run('shared-attribute', SHARED);
    expect(free.reads().length).toBeGreaterThan(2);
    expect(free.reads().map((call) => call.cypher).join('\n')).not.toMatch(/NOT \w+:|\(o\)/);
    await free.app.close();
  });

  it.each([
    ['a preset of a restricted type', 'own-vault', {}, 'no-such-preset'],
    ['a restricted anchor type', 'shared-attribute', { ref: { entityType: 'vault', stableId: 'v1' }, ...SHARED }, 'shared-attribute'],
    ['a restricted target type', 'linked-entities', { ...LINKED, targetType: 'vault', via: ['OPENS'], maxHops: 1 }, 'linked-entities'],
    ['a restricted attribute type', 'shared-attribute', { attributeType: 'vault', via: 'OPENS' }, 'shared-attribute'],
  ])('answers %s as an undeclared one, and reads nothing', async (_name, id, params, undeclaredId) => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const undeclared = Object.fromEntries(Object.entries(params).map(([key, value]) => [key, key === 'targetType' || key === 'attributeType' ? 'unheard_of' : key === 'ref' ? { entityType: 'unheard_of', stableId: 'v1' } : value]));
    const answers = [await restricted.run(id, params), await restricted.run(undeclaredId, undeclared)];
    const [asked, unknown] = answers.map(answerOf);
    expect(asked).toEqual(unknown);
    expect(answers[0]?.statusCode).toBeGreaterThanOrEqual(400);
    expect(restricted.reads()).toEqual([]);
    await restricted.app.close();
  });

  it('answers a restricted relationship type as an undeclared one', async () => {
    const restricted = await rig({ relationshipTypes: ['KNOWS'] });
    const answers = [await restricted.run('linked-entities', LINKED), await restricted.run('linked-entities', { ...LINKED, via: ['UNHEARD_OF', 'OWNS'] })];
    expect(answers.map(answerOf)).toEqual([[400, 'INVALID_REQUEST'], [400, 'INVALID_REQUEST']]);
    expect(restricted.reads()).toEqual([]);
    await restricted.app.close();
  });
});

describe('the heavy-operation stop of a person a type is hidden from', () => {
  /** A count probe that answers `matches`, or fails, and a run that finds no anchor. */
  async function probed(matches: number | 'fails') {
    const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => {
      if (!call.templateId.endsWith('-count')) return Promise.resolve({ status: 'rows', rows: [] });
      if (matches === 'fails') return Promise.resolve({ status: 'unavailable', reason: 'unreachable' });
      return Promise.resolve({ status: 'rows', rows: [{ matches, frontierBounded: false, supernodeSkipped: false, anchorBounded: false, skipped: false }] });
    };
    const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }), respond });
    const run = async (id: string, params: Record<string, unknown>) => app.app.inject({ method: 'POST', url: `/v1/templates/${id}/run`, headers: { 'idempotency-key': `a-key-of-a-test-run-${id}` }, payload: { sourceId: 'demo', params: { ref: { entityType: 'person', stableId: 'p1' }, ...params } } });
    const statements = () => app.executor.calls.map((call) => call.templateId).filter((templateId) => templateId.startsWith('linked-entities') || templateId.startsWith('shared-attribute'));
    return { ...app, run, statements };
  }

  it.each([['linked-entities', LINKED], ['shared-attribute', SHARED]] as const)('runs a %s read at the threshold of permitted matches and stops it at one more', async (id, params) => {
    const at = await probed(500);
    // the threshold is not passed: the read runs, and finds no anchor
    expect(errorResponseSchema.parse((await at.run(id, params)).json()).error.code).toBe('NOT_FOUND');
    expect(at.statements()).toEqual([`${id}-count`, id]);
    const over = await probed(501);
    expect(templateRunResponseSchema.parse((await over.run(id, params)).json())).toMatchObject({ status: 'heavy', threshold: 500, estimate: { value: 500, quality: 'lowerBound' } });
    expect(over.statements()).toEqual([`${id}-count`]);
    await Promise.all([at.app.close(), over.app.close()]);
  });

  it.each([['linked-entities', LINKED], ['shared-attribute', SHARED]] as const)('ends a %s request whose probe fails, with no run', async (id, params) => {
    const failed = await probed('fails');
    expect(errorResponseSchema.parse((await failed.run(id, params)).json()).error.code).toBe('SOURCE_UNAVAILABLE');
    expect(failed.statements()).toEqual([`${id}-count`]);
    await failed.app.close();
  });
});

/** `ownerTally` is where the customer keeps what an item is owned by, hidden items included, and the derived rule stops on it too. */
const degreeStopMapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id' },
    { type: 'item', label: 'Item', stable_id: 'id', degree: [{ type: 'OWNS', direction: 'in', property: 'ownerTally' }] },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person' },
    { type: 'OWNS', from: 'person', to: 'item' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
  ],
  derived: [{ id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'ownerTally' }],
  patterns: [],
  demo_case: undefined,
});

describe('a stop list kept in a precomputed degree property', () => {
  it.each([
    ['linked entities', 'linked-entities', LINKED],
    ['shared attributes', 'shared-attribute', SHARED],
  ])('is read by no statement of %s for a person a type is hidden from', async (_name, id, params) => {
    const [restricted, free] = [await rig({ entityTypes: ['vault'] }, degreeStopMapping), await rig({}, degreeStopMapping)];
    for (const app of [restricted, free]) {
      await app.run(id, params);
      expect(app.reads().length).toBeGreaterThan(0);
    }
    expect(restricted.reads().map((call) => call.cypher).join('\n')).not.toContain('ownerTally');
    expect(free.reads().map((call) => call.cypher).join('\n')).toContain('ownerTally');
    await Promise.all([restricted.app.close(), free.app.close()]);
  });
});
