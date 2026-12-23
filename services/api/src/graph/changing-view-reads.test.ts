import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', sortable: ['since'] },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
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
const rows = (found: readonly Record<string, unknown>[]): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [...found] });

/** A source that finds the anchor, counts nothing over the cap and reads no match. */
function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId.startsWith('degree-preview')) return rows([Object.fromEntries([...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => [String(name), 0]))]);
  if (call.templateId === 'entity-load') return rows([{ n: { $type: 'node', elementId: 'n1', labels: ['Person'], properties: { id: 'p1' } } }]);
  if (call.templateId === 'linked-entities-count') return rows([{ matches: 0, frontierBounded: false, supernodeSkipped: false }]);
  if (call.templateId === 'shared-attribute-count') return rows([{ matches: 0, anchorBounded: false, skipped: false }]);
  if (call.templateId === 'pattern-count') return rows([{ matches: 0, bounded: false, stopListed: false, supernodes: 0 }]);
  if (call.templateId === 'shortest-paths-count') return rows([{ toFound: true, fromDegree: 0, toDegree: 0 }]);
  return rows([]);
}

type App = Awaited<ReturnType<typeof startSearchApp>>;
type Sent = Awaited<ReturnType<App['app']['inject']>>;

const ref = { entityType: 'person', stableId: 'p1' };
let keys = 0;
const keyed = () => ({ 'idempotency-key': `a-key-of-a-changing-run-${String((keys += 1))}` });

/** Each request that plans its statements from a view, with the statements it sends and the places where a later decision can refuse it: each gate read, and the ranking’s degree preview, which compares its own view first. */
const REQUESTS: readonly (readonly [string, number, number, (app: App) => Promise<Sent>])[] = [
  ['a degree preview', 1, 1, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: 'demo', ref } })],
  ['a ranked expansion and its ranking’s degree read', 2, 3, ({ app }) => app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { sourceId: 'demo', ref, neighborTypes: ['person'], relTypes: ['KNOWS'], rank: { on: 'neighbor', property: 'since', order: 'asc' } } })],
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
  const started = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy, respond: source });
  // the anchor lookup of an expansion that found nothing is a read of its own and is planned from no view, so it is not among the statements
  const sent = async (send: (app: App) => Promise<Sent>, changeAt = Number.POSITIVE_INFINITY) => {
    asked = 0;
    from = changeAt;
    const before = started.executor.calls.length;
    const answer = await send(started);
    const statements = started.executor.calls.slice(before).filter((call) => !call.templateId.startsWith('schema-') && call.templateId !== 'entity-load').map((call) => call.cypher);
    return { answer, statements, questions: asked };
  };
  return { ...started, sent };
}

const VAULT: Hidden = { entityTypes: ['vault'] };
const CHANGED = { code: 'CONFLICT', details: { reason: 'read-access-changed' } };

describe.each([
  ['a restriction that begins', {}, VAULT],
  ['a restriction that ends', VAULT, {}],
] as const)('%s between a view and the reads planned from it', (_name, first, then) => {
  it.each(REQUESTS)('refuses %s as changed at every later decision, and mixes no statement of the two views', async (_request, sends, refusals, send) => {
    const started = await turning(first, then);
    const [before, after] = [await turning(first, first), await turning(then, then)];
    const [planned, changed] = [await before.sent(send), await after.sent(send)];
    // a source with no rows answers a run as not found, after its reads
    expect([200, 404], planned.answer.body).toContain(planned.answer.statusCode);
    expect(planned.statements).toHaveLength(sends);
    expect(planned.statements).not.toEqual(changed.statements);
    let refused = 0;
    for (let question = 1; question <= planned.questions; question += 1) {
      const { answer, statements } = await started.sent(send, question);
      if (answer.statusCode === 409) {
        refused += 1;
        expect(answer.json<{ error: unknown }>().error).toMatchObject(CHANGED);
        expect(planned.statements).toEqual(expect.arrayContaining(statements));
      } else {
        expect([planned.statements, changed.statements]).toContainEqual(statements);
      }
    }
    expect(refused).toBe(refusals);
    await Promise.all([started.app.close(), before.app.close(), after.app.close()]);
  });
});
