import { communityDecision, edgeRefSegmentOf, errorResponseSchema, searchResultSchema, type AggregateEdgeRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import type { Seams } from '../seams/seams.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { searchMappingOf, startSearchApp } from '../testing/search-app.js';

const mapping = searchMappingOf({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['id', 'code'], pii: ['nickname'] },
    { type: 'item', label: 'Item', stable_id: 'id' },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person', stable_id: 'knowId' },
    { type: 'USES', from: 'person', to: 'item', observed_at: 'seenAt' },
  ],
  derived: [{ id: 'mutual', from: 'person', to: 'person', via: ['KNOWS', 'person', 'KNOWS'], rule_version: 1 }],
  budgets: { max_page: 2 },
});

const person = (n: number) => plainNode(['Person'], { id: `p${String(n)}`, code: 'needle', nickname: 'Nick' }, `4:p:${String(n)}`);
const item = plainNode(['Item'], { id: 'i1' }, '4:i:1');
const rows = (found: readonly Record<string, unknown>[]): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [...found] });

function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId.startsWith('degree-preview')) return rows([Object.fromEntries([...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => [String(name), 0]))]);
  if (call.templateId === 'entity-load') return rows([{ n: person(1) }]);
  if (call.templateId === AGGREGATE_SAMPLE_ID) return rows([{ a: person(1), b: item, sample: [{ t: { $type: 'dateTime', value: '2026-01-01T10:00:00Z' } }] }]);
  if (call.templateId === AGGREGATE_SUMMARY_ID) return rows([{ members: 1, first: null, last: null }]);
  if (call.templateId === 'entity-search') return rows([person(1), person(2), person(3)].slice(0, call.rowLimit).map((n) => ({ n })));
  return rows([]);
}

/** What a signed-in person's decision on the source says; the version names the person's grants, the sensitive-properties grant and the masking. */
interface Access {
  readonly version: number;
  readonly masks: boolean;
  readonly mayReveal: boolean;
}
/** What the policy answers to the nth question of a request about the source. For a masked person the first is the masking floor's and the second the one the route plans from; for any other the first is the plan's. */
type Answers = (question: number) => Access;

const reveals = (version: number): Access => ({ version, masks: true, mayReveal: true });
const masks = (version: number): Access => ({ version, masks: true, mayReveal: false });
const open = (version: number): Access => ({ version, masks: false, mayReveal: false });
const always = (access: Access): Answers => () => access;
const from = (k: number, then: Access, before: Access): Answers => (question) => (question >= k ? then : before);

async function started(cached = false) {
  let asked = 0;
  let answers: Answers = always(open(1));
  const personOf = ({ version, masks: maskSensitive }: Access) => ({ ...communityDecision(), policyVersion: `investigator.g${String(version)}`, maskSensitive });
  const policy: Seams['policy'] = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve(personOf(answers(asked + 1))),
    decideSource: () => {
      const access = answers((asked += 1));
      const policyVersion = `investigator.g${String(access.version)}.s${access.mayReveal ? '1' : '0'}.m${access.masks ? '1' : '0'}`;
      return Promise.resolve({ ...personOf(access), policyVersion, sensitiveGrant: access.mayReveal, mayReveal: access.mayReveal });
    },
  };
  const app = await startSearchApp({ mapping, policy, respond: source, ...(cached ? { appOptions: { degreeVerdicts: NO_DEGREE_VERDICTS } } : {}) });
  const sent = async (send: Request, given: Answers) => {
    asked = 0;
    answers = given;
    const response = await send(app.app);
    return { response, questions: asked };
  };
  return { ...app, sent };
}

type App = Awaited<ReturnType<typeof startSearchApp>>['app'];
type Request = (app: App) => Promise<Awaited<ReturnType<App['inject']>>>;

const ref = { entityType: 'person', stableId: 'p1' };
const at = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
const AGGREGATE: AggregateEdgeRef = { sourceId: 'demo', aggregate: { type: 'USES', from: at('person', 'p1'), to: at('item', 'i1') } };
const post = (url: string, payload: object): Request => (app) => app.inject({ method: 'POST', url, payload });

/** The requests that make more than one read, or answer from a kept read, each given the `mask` member it sends. */
const requestsOf = (mask: { readonly mask?: false }): readonly (readonly [string, Request])[] => [
  ['a degree preview', post('/v1/graph/preview-expansion', { sourceId: 'demo', ref, ...mask })],
  ['an expansion', post('/v1/graph/expand', { sourceId: 'demo', ref, neighborTypes: ['person'], relTypes: ['KNOWS'], ...mask })],
  ['the derived neighbors and the lookup of their anchor', post('/v1/graph/derived-neighbors', { sourceId: 'demo', ref, ...mask })],
  ['a read of references', post('/v1/graph/read-refs', { sourceId: 'demo', entities: [at('person', 'p1')], edges: [], aggregates: [AGGREGATE], derived: [], ...mask })],
  ['an aggregate relationship', (app) => app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(AGGREGATE))}${mask.mask === false ? '?mask=false' : ''}` })],
  ['a search', post('/v1/search/entities', { sourceId: 'demo', text: 'needle', ...mask })],
];

/** Answered only to a person who is not masked. */
const TYPEAHEAD: Request = post('/v1/search/entities', { sourceId: 'demo', text: 'needle', startsWith: true, mask: false });

const CHANGED = { code: 'CONFLICT', details: { reason: 'read-access-changed' } };

/** The request is answered while access stays, and refused as changed when the decision turns at any question after the one it planned from. */
async function refusedAfterThePlan(app: Awaited<ReturnType<typeof started>>, send: Request, before: Access, then: Access): Promise<void> {
  const usual = await app.sent(send, always(before));
  expect(usual.response.statusCode, usual.response.body).toBe(200);
  const plan = before.masks ? 2 : 1;
  expect(usual.questions).toBeGreaterThan(plan);
  for (let question = plan + 1; question <= usual.questions; question += 1) {
    const { response } = await app.sent(send, from(question, then, before));
    expect([response.statusCode, response.statusCode === 409 ? errorResponseSchema.parse(response.json()).error : response.body], `question ${String(question)}`).toMatchObject([409, CHANGED]);
  }
}

describe.each([
  ['the reveal right is withdrawn', { mask: false as const }, reveals(1), masks(1)],
  ['the policy version moves, so the reveal on record no longer holds', { mask: false as const }, reveals(1), reveals(2)],
  ['masking begins for a person who asked for nothing', {}, open(1), masks(2)],
])('%s after a request is planned', (_name, mask, before, then) => {
  it.each(requestsOf(mask))('refuses %s as changed', async (_request, send) => {
    const app = await started();
    await refusedAfterThePlan(app, send, before, then);
    await app.app.close();
  });
});

describe('the reveal right withdrawn after a search with its type-ahead group is planned', () => {
  it('refuses it as changed', async () => {
    const app = await started();
    await refusedAfterThePlan(app, TYPEAHEAD, reveals(1), masks(1));
    await app.app.close();
  });
});

describe('a reveal that begins to hold between the plan of a request and its reads', () => {
  it.each([...requestsOf({ mask: false }), ['a search with its type-ahead group', TYPEAHEAD] as const])('refuses %s as changed, though it was planned masked', async (_request, send) => {
    const app = await started();
    // the floor records the reveal under one version, the plan meets another, so it is masked, and the reads meet the first again
    const { response } = await app.sent(send, (question) => (question === 2 ? reveals(2) : reveals(1)));
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    await app.app.close();
  });
});

describe('a person whose access does not change', () => {
  it.each([...requestsOf({ mask: false }), ...requestsOf({})])('is answered %s, whether they may reveal or are only masked', async (_request, send) => {
    const app = await started();
    for (const decision of [reveals(1), masks(1)]) {
      const { response } = await app.sent(send, always(decision));
      expect(response.statusCode, response.body).toBe(200);
    }
    await app.app.close();
  });
});

describe('the next page of a search while the reveal changes', () => {
  it('is refused as changed at every question after the one it is planned from, and answered when nothing changes', async () => {
    const app = await started();
    const first = await app.sent(post('/v1/search/entities', { sourceId: 'demo', text: 'needle', mask: false }), always(reveals(1)));
    const cursor = searchResultSchema.parse(first.response.json()).exactNextCursor;
    if (cursor === undefined) throw new Error('there is no second page');
    await refusedAfterThePlan(app, post('/v1/search/entities/more', { sourceId: 'demo', text: 'needle', group: 'exact', cursor, mask: false }), reveals(1), masks(1));
    await app.app.close();
  });
});

describe('a degree preview answered from the cache while the reveal changes', () => {
  const preview = post('/v1/graph/preview-expansion', { sourceId: 'demo', ref, mask: false });
  const degreeReads = (calls: readonly ExecuteCall[]) => calls.filter((call) => call.templateId.startsWith('degree-preview')).length;

  async function primed() {
    const app = await started(true);
    for (const version of [1, 2]) await app.sent(preview, always(reveals(version)));
    return app;
  }

  it('is served again, with no read, while access stays', async () => {
    const app = await primed();
    const reads = degreeReads(app.executor.calls);
    const { response } = await app.sent(preview, always(reveals(1)));
    expect(response.statusCode, response.body).toBe(200);
    expect(degreeReads(app.executor.calls)).toBe(reads);
    await app.app.close();
  });

  it.each([
    // the third question is the cache's own, for the version the answer is kept under, and the fourth the one asked of a kept answer
    ['withdrawn before the kept answer is looked up', from(3, masks(1), reveals(1))],
    ['withdrawn after the kept answer is looked up', from(4, masks(1), reveals(1))],
    ['moved to another policy version', from(4, reveals(2), reveals(1))],
    ['planned masked and holding afterwards', (question: number) => (question === 2 ? reveals(2) : reveals(1))],
  ])('is refused as changed, with no read, when the reveal is %s', async (_name, answers) => {
    const app = await primed();
    const reads = degreeReads(app.executor.calls);
    const { response } = await app.sent(preview, answers);
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    expect(degreeReads(app.executor.calls)).toBe(reads);
    await app.app.close();
  });
});
