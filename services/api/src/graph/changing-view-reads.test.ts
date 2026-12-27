import { communityDecision, errorResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import type { Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', filterable: ['since'], sortable: ['since'], pii: ['since'] },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
    { type: 'note', label: 'Note', stable_id: 'id' },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person' },
    { type: 'OWNS', from: 'person', to: 'item' },
    { type: 'OPENS', from: 'person', to: 'vault' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
  ],
  derived: [],
  patterns: [],
  style_rules: [],
  demo_case: undefined,
});
const declaredTypesOf: DeclaredTypesOf = () => ({ entityTypes: new Set(['person', 'item', 'vault', 'note']), relationshipTypes: new Set(['KNOWS', 'OWNS', 'OPENS', 'KEPT_IN']) });
const rows = (found: readonly Record<string, unknown>[]): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [...found] });

/** A source that finds the anchor, counts nothing over the cap and reads no match. */
function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId.startsWith('degree-preview')) return rows([Object.fromEntries([...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => [String(name), 0]))]);
  if (call.templateId === 'entity-load') return rows([{ n: { $type: 'node', elementId: 'n1', labels: [call.cypher.includes('`Note`') ? 'Note' : 'Person'], properties: { id: 'p1' } } }]);
  if (call.templateId === 'expand-count') return rows([{ total: 0 }]);
  if (call.templateId === 'linked-entities-count') return rows([{ matches: 0, frontierBounded: false, supernodeSkipped: false }]);
  if (call.templateId === 'shared-attribute-count') return rows([{ matches: 0, anchorBounded: false, skipped: false }]);
  if (call.templateId === 'pattern-count') return rows([{ matches: 0, bounded: false, stopListed: false, supernodes: 0 }]);
  if (call.templateId === 'shortest-paths-count') return rows([{ toFound: true, fromDegree: 0, toDegree: 0 }]);
  return rows([]);
}

type App = Awaited<ReturnType<typeof startSearchApp>>;
type Sent = Awaited<ReturnType<App['app']['inject']>>;

const ref = { entityType: 'person', stableId: 'p1' };
const expansion = { sourceId: 'demo', ref, neighborTypes: ['person'], relTypes: ['KNOWS'] };
const ranked = { ...expansion, rank: { on: 'neighbor', property: 'since', order: 'asc' } };
const filtered = { ...expansion, filters: [{ on: 'neighbor', property: 'since', op: 'eq', value: { kind: 'text', value: 'x' } }] };
let keys = 0;
const keyed = () => ({ 'idempotency-key': `a-key-of-a-changing-run-${String((keys += 1))}` });

/** Each request that plans its statements from a view, with the statements it sends and the places where a later decision can refuse it: each gate read, the ranking’s degree preview, which compares its own view first, and the access check of an entity lookup, after which its read is refused. */
const REQUESTS: readonly (readonly [string, number, number, (app: App) => Promise<Sent>])[] = [
  ['a degree preview', 1, 1, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref } })],
  ['a degree preview of a type with nothing to count, which reads the entity', 1, 2, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref: { entityType: 'note', stableId: 'p1' } } })],
  ['a ranked expansion, its ranking’s degree read and the lookup of its anchor', 3, 5, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/expand', payload: ranked })],
  ['a filtered expansion, the lookup of its anchor and its count', 3, 4, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/expand', payload: filtered })],
  ['a linked-entities run and its estimate', 2, 2, ({ app }) => app.inject({ method: 'POST', url: '/v1/templates/linked-entities/run', headers: keyed(), payload: { sourceId: 'demo', params: { ref, targetType: 'item', via: ['OWNS'], maxHops: 1 } } })],
  ['a shared-attribute run and its estimate', 2, 2, ({ app }) => app.inject({ method: 'POST', url: '/v1/templates/shared-attribute/run', headers: keyed(), payload: { sourceId: 'demo', params: { ref, attributeType: 'item', via: 'OWNS' } } })],
  ['a pattern run and its estimate', 2, 2, ({ app }) => app.inject({ method: 'POST', url: '/v1/patterns/run', headers: keyed(), payload: { sourceId: 'demo', anchor: ref, definition: { anchorType: 'person', steps: [{ relationshipTypes: ['KNOWS'], direction: 'out', arrivesAt: 'person' }] } } })],
  ['a path search and its estimate', 2, 2, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/paths', payload: { sourceId: 'demo', from: ref, to: { ...ref, stableId: 'p2' }, relTypes: ['KNOWS'], maxHops: 2, limit: 5 } })],
];

/** An application whose policy answers `first` to the questions of a request before the `from`-th, and `then` from it on. */
async function turning(first: Hidden, then: Hidden) {
  let asked = 0;
  let from = Number.POSITIVE_INFINITY;
  const policy = restrictingPolicy({
    get [LOCAL_IDENTITY.principal.id](): Hidden {
      asked += 1;
      return asked >= from ? then : first;
    },
  });
  const started = await startSearchApp({ mapping, declaredTypesOf, policy, respond: source });
  const sent = async (send: (app: App) => Promise<Sent>, changeAt = Number.POSITIVE_INFINITY) => {
    asked = 0;
    from = changeAt;
    const before = started.executor.calls.length;
    const answer = await send(started);
    const statements = started.executor.calls.slice(before).filter((call) => !call.templateId.startsWith('schema-')).map((call) => call.cypher);
    return { answer, statements, calls: started.executor.calls.slice(before).map((call) => call.templateId), questions: asked };
  };
  return { ...started, sent };
}

const VAULT: Hidden = { entityTypes: ['vault'] };
const CHANGED = { code: 'CONFLICT', details: { reason: 'read-access-changed' } };

/** At every question of the request, it is either refused as changed or sends the statements of one view and no other. */
async function heldToOneView(first: Hidden, then: Hidden, sends: number, refusals: number, send: (app: App) => Promise<Sent>): Promise<void> {
  const started = await turning(first, then);
  const [before, after] = [await turning(first, first), await turning(then, then)];
  const [planned, changed] = [await before.sent(send), await after.sent(send)];
  // a source with no rows answers a run as not found, after its reads
  expect([200, 404], planned.answer.body).toContain(planned.answer.statusCode);
  expect(planned.statements).toHaveLength(sends);
  expect(planned.statements).not.toEqual(changed.statements);
  let refused = 0;
  for (let question = 1; question <= planned.questions; question += 1) {
    const { answer, statements, calls } = await started.sent(send, question);
    if (answer.statusCode === 409) {
      // refused before the first read, the source is asked nothing at all
      if (statements.length === 0) expect(calls, String(question)).toEqual([]);
      refused += 1;
      expect(refusalOf(answer)).toMatchObject(CHANGED);
      expect(planned.statements).toEqual(expect.arrayContaining(statements));
    } else {
      expect([planned.statements, changed.statements]).toContainEqual(statements);
    }
  }
  expect(refused, 'the decisions that refuse as changed').toBe(refusals);
  await Promise.all([started.app.close(), before.app.close(), after.app.close()]);
}

describe('a restriction that begins between a view and the reads planned from it', () => {
  it.each(REQUESTS)('refuses %s as changed at every later decision, and mixes no statement of the two views', async (_request, sends, refusals, send) => {
    await heldToOneView({}, VAULT, sends, refusals, send);
  });
});

describe('a restriction that ends between a view and the reads planned from it', () => {
  it.each(REQUESTS)('refuses %s as changed at every later decision, and mixes no statement of the two views', async (_request, sends, refusals, send) => {
    await heldToOneView(VAULT, {}, sends, refusals, send);
  });
});

/** An application whose decision on the source is `first` for the questions of a request before the `from`-th, and `then` from it on. */
async function deciding(first: object, then: object) {
  let asked = 0;
  let from = Number.POSITIVE_INFINITY;
  const policy: Seams['policy'] = {
    ...restrictingPolicy({}),
    decideSource: () => {
      asked += 1;
      return Promise.resolve({ ...communityDecision(), ...(asked >= from ? then : first) });
    },
  };
  const started = await startSearchApp({ mapping, declaredTypesOf, policy, respond: source });
  const sent = async (payload: object, changeAt = Number.POSITIVE_INFINITY, url = '/v1/graph/expand') => {
    asked = 0;
    from = changeAt;
    const before = started.executor.calls.length;
    const answer = await started.app.inject({ method: 'POST', url, payload });
    return { answer, calls: started.executor.calls.slice(before).map((call) => call.templateId), questions: asked };
  };
  return { ...started, sent };
}

const refusalOf = (answer: Sent) => errorResponseSchema.parse(answer.json()).error;

describe('access to the source withdrawn while an expansion is answered', () => {
  it('answers no page at any later decision, the count after a filtered page included', async () => {
    const app = await deciding({}, { allowed: false, reason: 'no-grant' });
    const planned = await app.sent(filtered);
    expect(planned.answer.statusCode).toBe(200);
    expect(planned.calls).toContain('expand-count');
    for (let question = 1; question <= planned.questions; question += 1) {
      const { answer, calls } = await app.sent(filtered, question);
      expect([answer.statusCode, answer.statusCode === 200 ? answer.body : refusalOf(answer).code], String(question)).toEqual([404, 'NOT_FOUND']);
      expect(calls, String(question)).not.toContain('expand-count');
      if (question === 1) expect(calls).toEqual([]);
    }
    await app.app.close();
  });
});

describe('access to the source withdrawn after the check in front of a request', () => {
  it.each([
    ['a degree preview', '/v1/graph/preview-expansion', { sourceId: 'demo', ref }],
    ['a path search', '/v1/graph/paths', { sourceId: 'demo', from: ref, to: { ...ref, stableId: 'p2' }, relTypes: ['KNOWS'], maxHops: 2, limit: 5 }],
  ] as const)('answers %s as not found, with nothing read', async (_request, url, payload) => {
    const app = await deciding({}, { allowed: false, reason: 'no-grant' });
    const { answer, calls } = await app.sent(payload, 2, url);
    expect([answer.statusCode, answer.statusCode === 200 ? answer.body : refusalOf(answer).code]).toEqual([404, 'NOT_FOUND']);
    expect(calls).toEqual([]);
    await app.app.close();
  });
});

describe('masking that changes between the plan of a ranked expansion by a personal property and its reads', () => {
  it('refuses it as changed when the masking it was planned with is lifted, with nothing read at all', async () => {
    const app = await deciding({ maskSensitive: true }, {});
    const { answer, calls } = await app.sent(ranked, 2);
    expect(refusalOf(answer)).toMatchObject(CHANGED);
    expect(calls).toEqual([]);
    await app.app.close();
  });

  it('refuses it as changed at every later decision when masking begins, with no degree read once it has', async () => {
    const app = await deciding({}, { maskSensitive: true });
    const planned = await app.sent(ranked);
    expect(planned.answer.statusCode).toBe(200);
    for (let question = 2; question <= planned.questions; question += 1) {
      const { answer, calls } = await app.sent(ranked, question);
      expect(refusalOf(answer), String(question)).toMatchObject(CHANGED);
      // the degree is read at the third question and the ranking at the fourth: a change before a read stops it and every later one
      if (question <= 3) expect(calls, String(question)).toEqual([]);
      else expect(calls.filter((templateId) => !templateId.startsWith('schema-')).length, String(question)).toBeLessThanOrEqual(question - 3);
    }
    await app.app.close();
  });
});

describe('a person who may reveal and has not asked to', () => {
  it('is answered an expansion and a degree preview, both masked', async () => {
    const both = { maskSensitive: true, mayReveal: true };
    const app = await deciding(both, both);
    const { answer } = await app.sent(expansion);
    expect(answer.statusCode, answer.body).toBe(200);
    const preview = await app.app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref } });
    expect(preview.statusCode, preview.body).toBe(200);
    await app.app.close();
  });
});
