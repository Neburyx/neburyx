import { degreePreviewSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { DEGREE_PREVIEW_CHEAP_ID } from '../gate/templates/degree-preview.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import type { PolicyProvider } from '../seams/seams.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', degree: [{ type: 'OWNS', direction: 'out', property: 'owned' }] },
    { type: 'member', label: 'Person', stable_id: 'memberId' },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person' },
    { type: 'OWNS', from: 'person', to: 'item' },
    { type: 'OWNS', from: 'person', to: 'vault' },
    { type: 'OPENS', from: 'person', to: 'vault' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
  ],
  demo_case: undefined,
});

/** Every count is over the cap, and nothing is found for an anchor whose label the statement refuses. */
function source(anchorLabels: readonly string[] = ['Person']) {
  return (call: ExecuteCall): Promise<ExecuteOutcome> => {
    const refused = anchorLabels.some((label) => call.cypher.includes(`NOT n:\`${label}\``));
    if (refused) return Promise.resolve({ status: 'rows', rows: [] });
    if (call.templateId === 'entity-load') return Promise.resolve({ status: 'rows', rows: [{ n: { $type: 'node', elementId: 'n1', labels: anchorLabels, properties: { id: 'p1' } } }] });
    const columns = [...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => String(name));
    const cap = Number(call.parameters['countCap']);
    return Promise.resolve({ status: 'rows', rows: [Object.fromEntries(columns.map((name) => [name, name.startsWith('p') ? cap * 7 : cap + 1]))] });
  };
}

async function rig(hidden: Hidden, options: { readonly anchorLabels?: readonly string[] } = {}) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source(options.anchorLabels) });
  const preview = (entityType = 'person') => app.app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref: { entityType, stableId: 'p1' } } });
  const statements = () => app.executor.calls.filter((call) => call.templateId.startsWith('degree-preview'));
  return { ...app, preview, statements };
}

const errorOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];
const pairsOf = (body: { byType: readonly { relationshipType: string; direction: string; neighborTypes: readonly string[] }[] }) => body.byType.map((entry) => [entry.relationshipType, entry.direction, [...entry.neighborTypes]]);

describe('the degree preview of a person a type is hidden from', () => {
  it('writes the condition into the anchor lookup and nowhere inside a mapped name that holds the text it follows', async () => {
    const named = hiddenMapping({ entities: [{ type: 'person', label: 'Held WITH n Person', stable_id: 'id' }, { type: 'vault', label: 'Vault', stable_id: 'id' }], relationships: [{ type: 'KNOWS', from: 'person', to: 'person' }], derived: [], patterns: [], style_rules: [], demo_case: undefined });
    const declared = () => ({ entityTypes: new Set(['person', 'vault']), relationshipTypes: new Set(['KNOWS']) });
    const app = await startSearchApp({ mapping: named, declaredTypesOf: declared, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }), respond: source(['Held WITH n Person']) });
    await app.app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' } } });
    const [{ cypher } = { cypher: '' }] = app.executor.calls.filter((call) => call.templateId.startsWith('degree-preview'));
    expect(cypher).toContain('MATCH (n:`Held WITH n Person`) USING INDEX SEEK n:`Held WITH n Person`(`id`) WHERE n.`id` IN [$stableId, $stableInteger] AND NOT n:`Vault` WITH n ORDER BY elementId(n)');
    await app.app.close();
  });

  it('counts the pairs of the narrowed view, each bounded and refusing a hidden label on the far node', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const response = await restricted.preview();
    expect(response.statusCode, response.body).toBe(200);
    expect(pairsOf(response.json())).toEqual([['KNOWS', 'out', ['person']], ['KNOWS', 'in', ['person']], ['OWNS', 'out', ['item']]]);
    const [{ cypher } = { cypher: '' }] = restricted.statements();
    expect(cypher.match(/CALL \{[^}]*\}/g)).toEqual([
      expect.stringContaining('MATCH (n)-[:`KNOWS`]->(m) WHERE NOT m:`Vault` WITH 1 AS hit LIMIT $countCap + 1'),
      expect.stringContaining('MATCH (n)<-[:`KNOWS`]-(m) WHERE NOT m:`Vault` WITH 1 AS hit LIMIT $countCap + 1'),
      expect.stringContaining('MATCH (n)-[:`OWNS`]->(m) WHERE NOT m:`Vault` WITH 1 AS hit LIMIT $countCap + 1'),
    ]);
    expect(cypher).toContain('AND NOT n:`Vault` WITH n ORDER BY elementId(n)');
    await restricted.app.close();
  });

  it('takes no number from a degree property, which counts what is hidden too', async () => {
    const [restricted, free] = [await rig({ entityTypes: ['vault'] }), await rig({})];
    const [seen, whole] = [(await restricted.preview()).json(), (await free.preview()).json()];
    expect(restricted.statements().map((call) => call.cypher).join()).not.toContain('owned');
    expect(seen.byType.map((entry: { count: { quality: string } }) => entry.count.quality)).toEqual(['lowerBound', 'lowerBound', 'lowerBound']);
    expect(whole.byType.map((entry: { count: { quality: string } }) => entry.count.quality)).toContain('estimated');
    expect(free.statements().map((call) => call.cypher).join()).not.toContain('NOT n:');
    await Promise.all([restricted.app.close(), free.app.close()]);
  });

  it('answers NOT_FOUND for a hidden anchor, also one that carries a visible label', async () => {
    const restricted = await rig({ entityTypes: ['vault'] }, { anchorLabels: ['Person', 'Vault'] });
    expect(errorOf(await restricted.preview())).toEqual([404, 'NOT_FOUND']);
    expect(errorOf(await restricted.preview('vault'))).toEqual([404, 'NOT_FOUND']);
    await restricted.app.close();
  });

  it('answers a type left with no pair as a type the mapping gives no relationship', async () => {
    const restricted = await rig({ relationshipTypes: ['KNOWS', 'OWNS', 'OPENS'] });
    const bare = await startSearchApp({ mapping: hiddenMapping({ relationships: [], derived: [], patterns: [], demo_case: undefined, style_rules: [] }), respond: source() });
    const unrestricted = await bare.app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' } } });
    const seen = await restricted.preview();
    expect(seen.statusCode, seen.body).toBe(200);
    expect(seen.json()).toEqual(unrestricted.json());
    expect(restricted.statements()).toEqual([]);
    await Promise.all([restricted.app.close(), bare.app.close()]);
  });

  it.each([{ entityTypes: ['vault'] }, { relationshipTypes: ['OPENS'] }])('never runs the cheap form, and the gate refuses a request for it before execution (%o)', async (hidden) => {
    const restricted = await rig(hidden);
    await restricted.preview();
    expect(restricted.statements().map((call) => call.templateId)).toEqual(['degree-preview-bounded']);
    const ran = restricted.executor.calls.length;
    await expect(restricted.gate.run({ traceId: 't', principal: LOCAL_IDENTITY.principal, sourceId: 'demo', templateId: DEGREE_PREVIEW_CHEAP_ID, params: { entityType: 'person', stableId: 'p1' }, limit: 1, mask: false })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(restricted.executor.calls.slice(ran).filter((call) => call.templateId.startsWith('degree-preview'))).toEqual([]);
    await restricted.app.close();
  });
});

/** A source that counts `of(cap)` for every pair; a degree property, where a statement reads one, holds a number far over it. */
function counting(of: (cap: number) => number) {
  return (call: ExecuteCall): Promise<ExecuteOutcome> => {
    const columns = [...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => String(name));
    const cap = Number(call.parameters['countCap'] ?? 0);
    return Promise.resolve({ status: 'rows', rows: [Object.fromEntries(columns.map((name) => [name, name.startsWith('p') ? 4182 : of(cap)]))] });
  };
}

/** A check that found every degree count of the source cheap. */
const ALL_CHEAP = { isCheap: () => true, revisionOf: () => 1 };

interface Counted {
  readonly count: { readonly value?: number; readonly quality: string; readonly observedAt?: string };
}
interface Preview {
  readonly total: Counted['count'];
  readonly byType: readonly Counted[];
  readonly byNeighborType: readonly (Counted & { readonly entityType: string })[];
}

async function previewOfCounts(hidden: Hidden, of: (cap: number) => number, options: { readonly mask?: boolean; readonly policy?: PolicyProvider } = {}) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: options.policy ?? restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: counting(of), appOptions: { degreeVerdicts: ALL_CHEAP } });
  const response = await app.app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref: { entityType: 'person', stableId: 'p1' }, ...(options.mask === true ? { mask: true } : {}) } });
  await app.app.close();
  expect(response.statusCode, response.body).toBe(200);
  const calls = app.executor.calls.filter((call) => call.templateId.startsWith('degree-preview'));
  return { preview: degreePreviewSchema.parse(response.json()), templates: calls.map((call) => call.templateId), cap: Number(calls[0]?.parameters['countCap'] ?? 0) };
}

const HIDDEN: readonly Hidden[] = [{ entityTypes: ['vault'] }, { relationshipTypes: ['OPENS'] }];

describe('the form and the quality of the counts of a person a type is hidden from', () => {
  it.each([false, true])('runs the cheap form for a person nothing is hidden from, where a check found it cheap (masked: %s)', async (mask) => {
    expect((await previewOfCounts({}, () => 7, { mask })).templates).toEqual(['degree-preview-cheap']);
  });

  it('runs it too for a person the policy masks and nothing is hidden from', async () => {
    expect((await previewOfCounts({}, () => 7, { policy: maskingPolicy() })).templates).toEqual(['degree-preview-cheap']);
  });

  it.each(HIDDEN)('runs the bounded form whatever a check found, masked or not (%o)', async (hidden) => {
    for (const mask of [false, true]) expect((await previewOfCounts(hidden, () => 7, { mask })).templates).toEqual(['degree-preview-bounded']);
  });

  it.each(HIDDEN)('counts zero, one under the cap and the cap as exact, and one more as at least the cap, with no estimate or date (%o)', async (hidden) => {
    const { cap } = await previewOfCounts(hidden, () => 0);
    expect(cap).toBeGreaterThan(1);
    for (const [found, value, quality] of [[0, 0, 'exact'], [cap - 1, cap - 1, 'exact'], [cap, cap, 'exact'], [cap + 1, cap, 'lowerBound']] as const) {
      const { preview } = await previewOfCounts(hidden, () => found);
      expect(preview.byType.map((entry) => [entry.count.value, entry.count.quality])).toEqual(preview.byType.map(() => [value, quality]));
      expect([preview.total.value, preview.total.quality]).toEqual([value * preview.byType.length, quality]);
      expect(JSON.stringify(preview)).not.toMatch(/estimated|observedAt|4182/);
    }
  });

  it('leaves the count of a neighbor type unknown where its pair has several permitted neighbor types', async () => {
    const { preview } = await previewOfCounts({ relationshipTypes: ['OPENS'] }, () => 3);
    const by = new Map(preview.byNeighborType.map((entry) => [entry.entityType, entry.count]));
    expect([by.get('item')?.quality, by.get('vault')?.quality, by.get('person')?.quality]).toEqual(['unknown', 'unknown', 'exact']);
    expect(by.get('item')?.value).toBeUndefined();
    const narrowed = (await previewOfCounts({ entityTypes: ['vault'] }, () => 3)).preview;
    expect(narrowed.byNeighborType.find((entry) => entry.entityType === 'item')?.count).toMatchObject({ value: 3, quality: 'exact' });
  });
});
