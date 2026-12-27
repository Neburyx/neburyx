import { AsyncLocalStorage } from 'node:async_hooks';
import { communityDecision, coverageResponseSchema, edgeRefSegmentOf, errorResponseSchema, searchResultSchema, type AggregateEdgeRef } from '@neburyx/contracts';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import { makeToken } from '../reference/token.js';
import type { Seams } from '../seams/seams.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { searchMappingOf, startSearchApp, type SearchAppOptions } from '../testing/search-app.js';

const mapping = searchMappingOf({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['id', 'code', 'nickname'], reference: ['nickname', 'alias'], pii: ['nickname'] },
    { type: 'item', label: 'Item', stable_id: 'id' },
    // its stable ID is personal data, so its title is read a second time, masked
    { type: 'holder', label: 'Holder', stable_id: 'holderRef', pii: ['holderRef'] },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person', stable_id: 'knowId' },
    { type: 'USES', from: 'person', to: 'item', observed_at: 'seenAt' },
  ],
  derived: [{ id: 'mutual', from: 'person', to: 'person', via: ['KNOWS', 'person', 'KNOWS'], rule_version: 1 }],
  budgets: { max_page: 2 },
});

const person = (n: number) => plainNode(['Person'], { id: `p${String(n)}`, code: 'needle', nickname: 'needle', alias: 'needle' }, `4:p:${String(n)}`);
const holder = plainNode(['Holder'], { holderRef: 'h1' }, '4:h:1');
const item = plainNode(['Item'], { id: 'i1' }, '4:i:1');
const rows = (found: readonly Record<string, unknown>[]): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [...found] });

function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId.startsWith('degree-preview')) return rows([Object.fromEntries([...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => [String(name), 0]))]);
  if (call.templateId === 'entity-load') return rows([{ n: call.parameters['stableId'] === 'h1' ? holder : person(1) }]);
  if (call.templateId === AGGREGATE_SAMPLE_ID) return rows([{ a: person(1), b: item, sample: [{ t: { $type: 'dateTime', value: '2026-01-01T10:00:00Z' } }] }]);
  if (call.templateId === AGGREGATE_SUMMARY_ID) return rows([{ members: 1, first: null, last: null }]);
  const page = (from: number) => [person(from), person(from + 1), person(from + 2)].slice(0, call.rowLimit);
  if (call.templateId === 'entity-search') return rows(page(1).map((n) => ({ n })));
  if (call.templateId === 'entity-related') return rows(page(4).map((n) => ({ n })));
  if (call.templateId === 'entity-search-prefix') return rows(page(7).map((n) => ({ n, matched: 'needle', entityTypes: ['person'] })));
  return rows([]);
}

/** What a signed-in person's decision on the source says; the version names the person's grants, the sensitive-properties grant and the masking. */
interface Access {
  readonly version: number;
  readonly masks: boolean;
  readonly mayReveal: boolean;
  /** What the decision on the person says of masking, when it is not what the one on the source says. */
  readonly personMasks?: boolean;
  /** The entity types the decision on the source hides. */
  readonly hides?: readonly string[];
}
/** What the policy answers to the nth question of a request about the source. For a masked person the first is the masking floor's and the second the one the route plans from; for any other the first is the plan's. */
type Answers = (question: number) => Access;

const reveals = (version: number): Access => ({ version, masks: true, mayReveal: true });
const masks = (version: number): Access => ({ version, masks: true, mayReveal: false });
const open = (version: number): Access => ({ version, masks: false, mayReveal: false });
/** Masked on this source and by no decision on the person, so the masking floor leaves the request as it was sent. */
const sourceOnly = (version: number): Access => ({ version, masks: true, mayReveal: false, personMasks: false });
const always = (access: Access): Answers => () => access;
const from = (k: number, then: Access, before: Access): Answers => (question) => (question >= k ? then : before);
const only = (k: number, then: Access, before: Access): Answers => (question) => (question === k ? then : before);

const declaredTypesOf = () => ({ entityTypes: new Set(['person', 'item', 'holder']), relationshipTypes: new Set(['KNOWS', 'USES']) });

async function started(cached = false) {
  let asked = 0;
  let persons = 0;
  let answers: Answers = always(open(1));
  // the question a decision on the person opened, which its decision on the source answers: reads that run at once would otherwise be given halves of two answers
  const opened = new AsyncLocalStorage<number>();
  // the reads of the gate of a request, counted, and the one the decision is another for while it runs
  const reading = new AsyncLocalStorage<number>();
  let reads = 0;
  let changed: { readonly read: number; readonly to: Access } | undefined;
  let turning: { readonly read: number; readonly to: Access } | undefined;
  const done = <T>(read: number, answer: Promise<T>): Promise<T> => answer.finally(() => {
    if (turning?.read === read) answers = always(turning.to);
  });
  const answeredAt = (question: number): Access => (changed !== undefined && reading.getStore() === changed.read ? changed.to : answers(question));
  const personOf = ({ version, masks: onSource, personMasks }: Access) => ({ ...communityDecision(), policyVersion: `investigator.g${String(version)}`, maskSensitive: personMasks ?? onSource });
  const policy: Seams['policy'] = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => {
      // the first of a request is the masking floor's own, which asks nothing of the source
      const question = Math.max(1, persons);
      persons += 1;
      opened.enterWith(question);
      return Promise.resolve(personOf(answeredAt(question)));
    },
    decideSource: () => {
      const question = opened.getStore() ?? 1;
      asked = Math.max(asked, question);
      const access = answeredAt(question);
      const policyVersion = `investigator.g${String(access.version)}.s${access.mayReveal ? '1' : '0'}.m${access.masks ? '1' : '0'}`;
      return Promise.resolve({ ...personOf(access), restrictedEntityTypes: [...(access.hides ?? [])], policyVersion, maskSensitive: access.masks, sensitiveGrant: access.mayReveal, mayReveal: access.mayReveal });
    },
  };
  const between: NonNullable<SearchAppOptions['between']> = ({ gate, indexes }) => ({
    indexes,
    gate: {
      run: (request) => reading.run((reads += 1), () => done(reading.getStore() ?? 0, gate.run(request))),
      runMany: (requests) => reading.run((reads += 1), () => done(reading.getStore() ?? 0, gate.runMany(requests))),
      fileQuery: (request) => gate.fileQuery(request),
    },
  });
  const app = await startSearchApp({ mapping, policy, respond: source, between, declaredTypesOf, appOptions: { declaredTypesOf, ...(cached ? { degreeVerdicts: NO_DEGREE_VERDICTS } : {}) } });
  onTestFinished(() => app.app.close());
  const sent = async (send: Request, given: Answers, during?: { readonly read: number; readonly to: Access }, after?: { readonly read: number; readonly to: Access }) => {
    asked = 0;
    persons = 0;
    reads = 0;
    changed = during;
    turning = after;
    answers = given;
    const response = await send(app.app);
    return { response, questions: asked, reads };
  };
  return { ...app, sent };
}

type App = Awaited<ReturnType<typeof startSearchApp>>['app'];
type Request = (app: App) => Promise<Awaited<ReturnType<App['inject']>>>;

const ref = { entityType: 'person', stableId: 'p1' };
const at = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
const AGGREGATE: AggregateEdgeRef = { sourceId: 'demo', aggregate: { type: 'USES', from: at('person', 'p1'), to: at('item', 'i1') } };
const post = (url: string, payload: object): Request => (app) => app.inject({ method: 'POST', url, payload });
const STORED = { sourceId: 'demo', type: 'KNOWS', from: 'person', to: 'person', stableId: 'k1' };
const DERIVED = { sourceId: 'demo', derived: { ruleId: 'mutual', from: at('person', 'p1'), to: at('person', 'p2') } };

const REQUEST_NAMES = [
  'a degree preview',
  'an expansion',
  'the derived neighbors and the lookup of their anchor',
  'a read of references',
  'an aggregate relationship',
  'an entity read',
  'a search, with the context of its related hits',
  'a read of a stored relationship and a derived one',
] as const;
const MASKED_REQUEST_NAMES = [...REQUEST_NAMES, 'a search with its type-ahead group'] as const;

/** The requests that make more than one read, or answer from a kept read, each given the `mask` member it sends. */
const requestsOf = (mask: { readonly mask?: false }): Readonly<Record<(typeof REQUEST_NAMES)[number], Request>> => ({
  'a degree preview': post('/v1/graph/preview-expansion', { sourceId: 'demo', ref, ...mask }),
  'an expansion': post('/v1/graph/expand', { sourceId: 'demo', ref, neighborTypes: ['person'], relTypes: ['KNOWS'], ...mask }),
  'the derived neighbors and the lookup of their anchor': post('/v1/graph/derived-neighbors', { sourceId: 'demo', ref, ...mask }),
  'a read of references': post('/v1/graph/read-refs', { sourceId: 'demo', entities: [at('person', 'p1')], edges: [], aggregates: [AGGREGATE], derived: [], ...mask }),
  'an aggregate relationship': (app) => app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(AGGREGATE))}${mask.mask === false ? '?mask=false' : ''}` }),
  'an entity read': (app) => app.inject({ method: 'GET', url: `/v1/entities/demo/person/p1${mask.mask === false ? '?mask=false' : ''}` }),
  'a search, with the context of its related hits': post('/v1/search/entities', { sourceId: 'demo', text: 'needle', ...mask }),
  'a read of a stored relationship and a derived one': post('/v1/graph/read-refs', { sourceId: 'demo', entities: [], edges: [STORED], aggregates: [], derived: [DERIVED], ...mask }),
});

/** Answered only to a person who is not masked. */
const TYPEAHEAD: Request = post('/v1/search/entities', { sourceId: 'demo', text: 'needle', startsWith: true, mask: false });

const maskedAndTypeahead = (): Readonly<Record<(typeof MASKED_REQUEST_NAMES)[number], Request>> => ({ ...requestsOf({ mask: false }), 'a search with its type-ahead group': TYPEAHEAD });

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
  it.each(REQUEST_NAMES)('refuses %s as changed', async (name) => {
    const app = await started();
    await refusedAfterThePlan(app, requestsOf(mask)[name], before, then);
  });
});

describe('the reveal right withdrawn after a search with its type-ahead group is planned', () => {
  it('refuses it as changed', async () => {
    const app = await started();
    await refusedAfterThePlan(app, TYPEAHEAD, reveals(1), masks(1));
  });
});

describe('a reveal that begins to hold between the plan of a request and its reads', () => {
  it.each(MASKED_REQUEST_NAMES)('refuses %s as changed, though it was planned masked', async (name) => {
    const send = maskedAndTypeahead()[name];
    const app = await started();
    // the floor records the reveal under one version, the plan meets another, so it is masked, and the reads meet the first again
    const { response } = await app.sent(send, (question) => (question === 2 ? reveals(2) : reveals(1)));
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
  });
});

describe('a person whose access does not change', () => {
  it.each(REQUEST_NAMES)('is answered %s, whether they may reveal or are only masked', async (name) => {
    const app = await started();
    for (const send of [requestsOf({ mask: false })[name], requestsOf({})[name]]) {
      for (const decision of [reveals(1), masks(1)]) {
        const { response } = await app.sent(send, always(decision));
        expect(response.statusCode, response.body).toBe(200);
      }
    }
  });
});

/** The first page of a search, and the request for the next page of one of its groups. */
async function nextPageOf(app: Awaited<ReturnType<typeof started>>, group: 'exact' | 'related' | 'startsWith', given: Access, mask: { readonly mask?: false } = { mask: false }): Promise<Request> {
  const first = await app.sent(post('/v1/search/entities', { sourceId: 'demo', text: 'needle', ...(group === 'startsWith' ? { startsWith: true } : {}), ...mask }), always(given));
  const answered = searchResultSchema.parse(first.response.json());
  const cursor = group === 'exact' ? answered.exactNextCursor : group === 'related' ? answered.related.nextCursor : answered.startsWith?.nextCursor;
  if (cursor === undefined) throw new Error(`there is no second page of the ${group} group`);
  // a page of the related group pairs its records with the exact matches held, which is one more read
  const held = group === 'related' ? { exactRefs: [at('person', 'p1')] } : {};
  return post('/v1/search/entities/more', { sourceId: 'demo', text: 'needle', group, cursor, ...held, ...mask });
}

describe('the next page of a search while the reveal changes', () => {
  it.each(['exact', 'related', 'startsWith'] as const)('of the %s group is refused as changed at every question after the one it is planned from, and answered when nothing changes', async (group) => {
    const app = await started();
    const more = await nextPageOf(app, group, reveals(1));
    await refusedAfterThePlan(app, more, reveals(1), masks(1));
    if (group === 'related') expect(app.executor.calls.map((call) => call.templateId)).toContain('entity-related-context');
  });
});

/** Every read of the gate the request makes is refused when the decision is another while that read alone runs, so the checks around it cannot stand in for its binding. */
async function refusedAtEachReadAlone(app: Awaited<ReturnType<typeof started>>, send: Request): Promise<void> {
  const usual = await app.sent(send, always(reveals(1)));
  expect(usual.response.statusCode, usual.response.body).toBeLessThan(300);
  expect(usual.reads).toBeGreaterThan(0);
  for (let read = 1; read <= usual.reads; read += 1) {
    const { response } = await app.sent(send, always(reveals(1)), { read, to: masks(1) });
    expect([response.statusCode, response.statusCode === 409 ? errorResponseSchema.parse(response.json()).error : response.body], `read ${String(read)}`).toMatchObject([409, CHANGED]);
  }
}

describe('a decision that changes for one read alone', () => {
  it.each(MASKED_REQUEST_NAMES)('refuses %s as changed', async (name) => {
    const send = maskedAndTypeahead()[name];
    const app = await started();
    await refusedAtEachReadAlone(app, send);
  });

  it.each(['exact', 'related', 'startsWith'] as const)('refuses the next page of the %s group as changed', async (group) => {
    const app = await started();
    await refusedAtEachReadAlone(app, await nextPageOf(app, group, reveals(1)));
  });
});

/** The properties the reads of a search named in their targets and probes. */
const searched = (calls: readonly ExecuteCall[]): string => calls.filter((call) => call.templateId.startsWith('entity-') || call.templateId === 'search-facets').map((call) => `${call.cypher} ${JSON.stringify(call.parameters)}`).join('\n');

describe('a search of a person masked on the source and not by the masking floor', () => {
  it('leaves the masked property out and counts the other targets', async () => {
    const app = await started();
    const { response } = await app.sent(post('/v1/search/entities', { sourceId: 'demo', text: 'needle', mask: false }), always(sourceOnly(1)));
    expect(response.statusCode, response.body).toBe(200);
    const answered = searchResultSchema.parse(response.json());
    expect(answered.counts.exact).toMatchObject({ value: 2, quality: 'lowerBound' });
    expect(answered.related.hits.length).toBeGreaterThan(0);
    expect(searched(app.executor.calls)).not.toContain('nickname');
  });

  it.each(['exact', 'related'] as const)('answers the next page of the %s group the same way', async (group) => {
    const app = await started();
    const more = await nextPageOf(app, group, sourceOnly(1));
    const { response } = await app.sent(more, always(sourceOnly(1)));
    expect(response.statusCode, response.body).toBe(200);
    expect(searched(app.executor.calls)).not.toContain('nickname');
  });

  it('refuses the type-ahead group before any read', async () => {
    const app = await started();
    const { response } = await app.sent(TYPEAHEAD, always(sourceOnly(1)));
    expect(response.statusCode, response.body).toBe(400);
    expect(app.executor.calls).toEqual([]);
  });

  it('refuses the next page of the type-ahead group before any read', async () => {
    const app = await started();
    const more = await nextPageOf(app, 'startsWith', open(1));
    const reads = app.executor.calls.length;
    const { response } = await app.sent(more, always(sourceOnly(1)));
    expect(response.statusCode, response.body).toBe(400);
    expect(app.executor.calls, 'reads made for the refused next page').toHaveLength(reads);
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
  });

  it.each([
    // the third question is the one asked of a kept answer
    ['withdrawn', from(3, masks(1), reveals(1))],
    ['moved to another policy version', from(3, reveals(2), reveals(1))],
    ['planned masked and holding afterwards', (question: number) => (question === 2 ? reveals(2) : reveals(1))],
  ])('is refused as changed, with no read, when the reveal is %s', async (_name, answers) => {
    const app = await primed();
    const reads = degreeReads(app.executor.calls);
    const { response } = await app.sent(preview, answers);
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    expect(degreeReads(app.executor.calls)).toBe(reads);
  });
});

describe('a degree preview and the coverage counted from it, kept under one version and one masking', () => {
  const preview = post('/v1/graph/preview-expansion', { sourceId: 'demo', ref });
  const coverage = (mask: boolean) => post('/v1/graph/coverage', { sourceId: 'demo', entities: [{ ref: at('person', 'p1'), loadedRelationships: 0, loadedQuality: 'exact' }], mask });
  const degreeReads = (calls: readonly ExecuteCall[]) => calls.filter((call) => call.templateId.startsWith('degree-preview')).length;
  const uncounted = (response: { json(): unknown }) => coverageResponseSchema.parse(response.json()).uncounted;

  it('is not served once the version has moved, though the masking has not', async () => {
    const app = await started(true);
    for (const version of [1, 2]) await app.sent(preview, always(masks(version)));
    const reads = degreeReads(app.executor.calls);
    const { response } = await app.sent(preview, from(3, masks(2), masks(1)));
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    expect(degreeReads(app.executor.calls)).toBe(reads);
  });

  it('is not kept when the version has moved by the time it would be', async () => {
    const app = await started(true);
    const moved = await app.sent(preview, from(4, masks(2), masks(1)));
    expect(moved.response.statusCode, moved.response.body).toBe(200);
    const reads = degreeReads(app.executor.calls);
    await app.sent(preview, always(masks(1)));
    expect(degreeReads(app.executor.calls)).toBe(reads + 1);
  });

  it.each([
    ['a type is hidden by the time it would be kept, under the version it was read under', from(4, { ...masks(1), hides: ['item'] }, masks(1))],
    ['the version moves while it is read and has moved back by the time it would be kept', only(3, masks(2), masks(1))],
  ])('is refused as changed, and not kept, when %s', async (_name, answers) => {
    const app = await started(true);
    const { response } = await app.sent(preview, answers);
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    const reads = degreeReads(app.executor.calls);
    await app.sent(preview, always(masks(1)));
    expect(degreeReads(app.executor.calls)).toBe(reads + 1);
  });

  it('is counted for a request that asks for values under the masking the read had', async () => {
    const app = await started(true);
    await app.sent(post('/v1/graph/preview-expansion', { sourceId: 'demo', ref, mask: false }), always(sourceOnly(1)));
    const { response } = await app.sent(coverage(false), always(sourceOnly(1)));
    expect(response.statusCode, response.body).toBe(200);
    expect(uncounted(response)).toBe(0);
  });

  it('is counted under the version that authorized the count and no other', async () => {
    const app = await started(true);
    await app.sent(preview, always(masks(1)));
    expect(uncounted((await app.sent(coverage(true), always(masks(1)))).response)).toBe(0);
    // the decision that authorizes this count is of another version, whatever is answered to a later question
    const { response } = await app.sent(coverage(true), only(2, masks(2), masks(1)));
    expect(uncounted(response), 'what is left uncounted under the other version').toBe(1);
  });
});

const HOLDER = makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: 'holder' }, 'h1');
const openingOf = (entityType: string, stableId: string, mask: { readonly mask?: false }, caseRef?: string): Request => post('/v1/investigations', { sourceId: 'demo', entity: at(entityType, stableId), ...mask, ...(caseRef === undefined ? {} : { caseRef }) });

describe.each([
  ['an entity', 'person', 'p1'],
  ['an entity whose title is read a second time', 'holder', HOLDER],
])('opening an investigation on %s while the reveal is withdrawn', (_name, entityType, stableId) => {
  // the route asks what the person may do before the floor does, so the decision the opening is planned from is the third question
  const AFTER_THE_PLAN = 4;

  it('creates nothing at any question after the plan', async () => {
    const app = await started();
    const send = openingOf(entityType, stableId, { mask: false });
    const usual = await app.sent(send, always(reveals(1)));
    expect(usual.response.statusCode, usual.response.body).toBe(201);
    expect(usual.questions).toBeGreaterThanOrEqual(AFTER_THE_PLAN);
    for (let question = AFTER_THE_PLAN; question <= usual.questions; question += 1) {
      const { response } = await app.sent(send, from(question, masks(1), reveals(1)));
      expect(response.statusCode, `question ${String(question)} ${response.body}`).toBe(409);
      expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    }
    expect(app.store.investigations).toHaveLength(1);
  });

  it('refuses it as changed when the reveal is withdrawn while its entity is read, and keeps nothing', async () => {
    const app = await started();
    const { response } = await app.sent(openingOf(entityType, stableId, { mask: false }), always(reveals(1)), { read: 1, to: masks(1) });
    expect(response.statusCode, response.body).toBe(409);
    expect(app.store.investigations).toEqual([]);
  });

  it('refuses it as changed when a type becomes hidden while any of its reads runs, the masked title read too', async () => {
    const app = await started();
    const send = openingOf(entityType, stableId, { mask: false });
    const { reads } = await app.sent(send, always(reveals(1)));
    expect(reads).toBe(entityType === 'holder' ? 2 : 1);
    for (let read = 1; read <= reads; read += 1) {
      const { response } = await app.sent(send, always(reveals(1)), { read, to: { ...reveals(1), hides: ['item'] } });
      expect(response.statusCode, `read ${String(read)} ${response.body}`).toBe(409);
      expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    }
    expect(app.store.investigations).toHaveLength(1);
  });

  it.each([
    ['creates none', undefined, 201],
    ['answers nothing of the one it would reuse', 'CASE-2', 200],
  ])('%s when the reveal is withdrawn once its last read of the source is done', async (_name, caseRef, answered) => {
    const app = await started();
    const send = openingOf(entityType, stableId, { mask: false }, caseRef);
    if (caseRef !== undefined) await app.sent(send, always(reveals(1)));
    const usual = await app.sent(send, always(reveals(1)));
    expect(usual.response.statusCode, usual.response.body).toBe(answered);
    const kept = app.store.investigations.length;
    const { response } = await app.sent(send, always(reveals(1)), undefined, { read: usual.reads, to: masks(1) });
    expect(response.statusCode, response.body).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    expect(app.store.investigations).toHaveLength(kept);
  });

  it('answers nothing of an investigation it would reuse', async () => {
    const app = await started();
    const send = openingOf(entityType, stableId, { mask: false }, 'CASE-1');
    expect((await app.sent(send, always(reveals(1)))).response.statusCode).toBe(201);
    const usual = await app.sent(send, always(reveals(1)));
    expect(usual.response.statusCode, usual.response.body).toBe(200);
    for (let question = AFTER_THE_PLAN; question <= usual.questions; question += 1) {
      const { response } = await app.sent(send, from(question, masks(1), reveals(1)));
      expect(response.statusCode, `question ${String(question)} ${response.body}`).toBe(409);
      expect(errorResponseSchema.parse(response.json()).error).toMatchObject(CHANGED);
    }
    expect(app.store.investigations).toHaveLength(1);
  });
});
