import { describe, expect, it } from 'vitest';
import { communityDecision } from '@neburyx/contracts';
import { z } from 'zod';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { plainNode } from '../testing/entity-fixtures.js';
import type { Seams } from '../seams/seams.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { answering, postMore, postSearch, searchMappingOf, startSearchApp, type SearchAppOptions } from '../testing/search-app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { searchModelOf, type StoredNode, type StoredRelationship } from '../testing/search-fixtures.js';

const TEXT = 'needle';
const MAPPED = {
  entities: [
    { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'code'], reference: ['batchRef'] },
    { type: 'vault', label: 'Vault', stable_id: 'vaultId', search: ['vaultId', 'code'], reference: ['batchRef'] },
  ],
  relationships: [
    { type: 'HOLDS', from: 'widget', to: 'widget', stable_id: 'holdId', evidence: ['caseRef'] },
    { type: 'STORED_IN', from: 'widget', to: 'vault', stable_id: 'storeId', evidence: ['caseRef'] },
  ],
  derived: [
    { id: 'shared-holder', from: 'widget', to: 'widget', via: ['HOLDS', 'widget', 'HOLDS'], rule_version: 1 },
    { id: 'shared-vault', from: 'widget', to: 'widget', via: ['STORED_IN', 'vault', 'STORED_IN'], rule_version: 1 },
  ],
  budgets: { max_page: 2 },
};
const mapping = searchMappingOf(MAPPED);
const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'vault']), relationshipTypes: new Set(['HOLDS', 'STORED_IN']) });

const widget = (elementId: string, name: string, properties: Record<string, unknown>, alsoLabels?: string[]): StoredNode => ({ elementId, label: 'Widget', properties: { widgetId: name, ...properties }, ...(alsoLabels === undefined ? {} : { alsoLabels }) });
const matching = { code: TEXT, batchRef: TEXT };
const shown = [widget('4:s:2', 'W-2', matching), widget('4:s:3', 'W-3', matching), widget('4:s:4', 'W-4', matching), widget('4:s:5', 'W-5', { code: `${TEXT}-a` }), widget('4:s:6', 'W-6', { code: `${TEXT}-b` }), widget('4:s:7', 'W-7', { code: `${TEXT}-c` })];
// hidden by a label of the restricted type, and sorting before every record above
const carrying = widget('4:s:0', 'W-0', matching, ['Vault']);
const carryingPrefix = widget('4:s:1', 'W-1', { code: `${TEXT}-0` }, ['Vault']);
const nameless: StoredNode = { elementId: '4:s:00', label: 'Widget', alsoLabels: ['Vault'], properties: matching };
const vault: StoredNode = { elementId: '4:a:0', label: 'Vault', properties: { vaultId: 'V-1', code: TEXT, batchRef: TEXT } };

const relationship = (elementId: string, type: string, from: StoredNode, to: StoredNode): StoredRelationship => ({ elementId, type, from, to, properties: { holdId: elementId, storeId: elementId, caseRef: TEXT } });
const [first, second] = [shown[0] ?? vault, shown[1] ?? vault];
const shownRelationships = [relationship('5:r:5', 'HOLDS', first, second), relationship('5:r:6', 'HOLDS', second, first), relationship('5:r:7', 'HOLDS', first, first)];
const hiddenRelationships = [relationship('5:r:0', 'HOLDS', carrying, first), relationship('5:r:1', 'HOLDS', first, carrying), relationship('5:r:2', 'STORED_IN', first, vault)];

const WITH_HIDDEN = { nodes: [vault, nameless, carrying, carryingPrefix, ...shown], relationships: [...hiddenRelationships, ...shownRelationships] };
const WITHOUT_HIDDEN = { nodes: shown, relationships: shownRelationships };

async function app(stored: typeof WITH_HIDDEN, hidden: Hidden = { entityTypes: ['vault'] }, mapped = mapping) {
  return startSearchApp({
    mapping: mapped,
    declaredTypesOf,
    policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }),
    respond: searchModelOf(stored.nodes, undefined, stored.relationships),
  });
}

/** What a cursor states, without when it lapses: it is signed, not encrypted, so its holder can read it. */
const statedBy = (cursor: string): unknown => {
  const payload: unknown = JSON.parse(Buffer.from(cursor.split('.')[1] ?? '', 'base64url').toString('utf8'));
  return Object.fromEntries(Object.entries(z.record(z.string(), z.unknown()).parse(payload)).filter(([key]) => key !== 'e'));
};

/** An answer without what differs from one run to the next: the time it took, and of a cursor its expiry and signature, which are random text that a pattern can match by chance. */
const comparable = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, each: unknown) => (key === 'elapsedMs' ? undefined : /[Cc]ursor$/.test(key) && typeof each === 'string' ? statedBy(each) : each)));

describe('a search by a person a type is hidden from', () => {
  it.each([{ startsWith: true }, { typeahead: true }])('answers %o as the source without the hidden records would, when one of them sorts before a full page', async (kind) => {
    const request = { sourceId: 'demo', text: TEXT, ...kind };
    const [mixed, clean] = [await app(WITH_HIDDEN), await app(WITHOUT_HIDDEN)];
    const [answer, expected] = [await postSearch(mixed.app, request), await postSearch(clean.app, request)];
    expect(answer.statusCode).toBe(200);
    expect(comparable(answer.json())).toEqual(comparable(expected.json()));
    const body = answer.json<{ exact: unknown[] }>();
    expect(body.exact.length).toBe(2);
    expect(JSON.stringify(comparable(body))).not.toMatch(/Vault|vault|V-1|W-0|STORED_IN/);
    await Promise.all([mixed.app.close(), clean.app.close()]);
  });

  it.each(['exact', 'related', 'evidence', 'startsWith'])('answers the next page of %s as the source without the hidden records would', async (group) => {
    const [mixed, clean] = [await app(WITH_HIDDEN), await app(WITHOUT_HIDDEN)];
    const pageOf = async (each: typeof mixed) => {
      const body = (await postSearch(each.app, { sourceId: 'demo', text: TEXT, startsWith: true })).json<{ exactNextCursor?: string; related: { nextCursor?: string }; evidence: { nextCursor?: string }; startsWith: { nextCursor?: string } }>();
      const cursor = group === 'exact' ? body.exactNextCursor : body[group as 'related' | 'evidence' | 'startsWith'].nextCursor;
      expect(cursor, group).toBeDefined();
      return postMore(each.app, { sourceId: 'demo', text: TEXT, group, cursor });
    };
    const [answer, expected] = [await pageOf(mixed), await pageOf(clean)];
    expect(answer.statusCode).toBe(200);
    expect(comparable(answer.json())).toEqual(comparable(expected.json()));
    expect(JSON.stringify(comparable(answer.json()))).not.toMatch(/Vault|vault|V-1|W-0|STORED_IN/);
    await Promise.all([mixed.app.close(), clean.app.close()]);
  });

  it('names with an evidence hit only the derived rules that pass through nothing hidden', async () => {
    const mixed = await app(WITH_HIDDEN);
    const answer = await postSearch(mixed.app, { sourceId: 'demo', text: TEXT });
    expect(JSON.stringify(answer.json<{ evidence: { hits: unknown[] } }>().evidence.hits)).toContain('shared-holder');
    expect(answer.body).not.toContain('shared-vault');
    await mixed.app.close();
  });

  it('names with a hit that stays shown no derived rule that ends at a hidden type', async () => {
    const onward = searchMappingOf({ ...MAPPED, derived: [...MAPPED.derived, { id: 'held-then-stored', from: 'widget', to: 'vault', via: ['HOLDS', 'widget', 'STORED_IN'], rule_version: 1 }] });
    const rulesNamed = async (hidden: Hidden) => {
      const started = await app(WITH_HIDDEN, hidden, onward);
      const answer = await postSearch(started.app, { sourceId: 'demo', text: TEXT });
      await started.app.close();
      return JSON.stringify(answer.json<{ evidence: { hits: { rules: unknown[] }[] } }>().evidence.hits.map((hit) => hit.rules));
    };
    // the hits are of HOLDS, which both people may see: only the rule that goes on into the vault tells them apart
    expect(await rulesNamed({})).toContain('held-then-stored');
    const restricted = await rulesNamed({ entityTypes: ['vault'] });
    expect(restricted).toContain('shared-holder');
    expect(restricted).not.toContain('held-then-stored');
  });

  it('leaves a restricted relationship type out of the evidence search, its pages, the counts and the context', async () => {
    const hidden = { relationshipTypes: ['STORED_IN'] };
    const stored = WITH_HIDDEN.relationships.filter((each) => each.type !== 'STORED_IN');
    const [mixed, clean] = [await app(WITH_HIDDEN, hidden), await app({ nodes: WITH_HIDDEN.nodes, relationships: stored }, hidden)];
    const request = { sourceId: 'demo', text: TEXT };
    const [answer, expected] = [await postSearch(mixed.app, request), await postSearch(clean.app, request)];
    expect(answer.statusCode).toBe(200);
    expect(comparable(answer.json())).toEqual(comparable(expected.json()));
    expect(mixed.executor.calls.map((call) => call.cypher).join('\n')).not.toMatch(/STORED_IN|AND NOT/);
    await Promise.all([mixed.app.close(), clean.app.close()]);
  });

  it('writes the condition into every branch of every search statement', async () => {
    const mixed = await app(WITH_HIDDEN);
    await postSearch(mixed.app, { sourceId: 'demo', text: TEXT, startsWith: true });
    const data = mixed.executor.calls.filter((call) => call.templateId !== 'schema-indexes');
    const count = (cypher: string, pattern: RegExp): number => cypher.match(pattern)?.length ?? 0;
    for (const call of data) {
      // every node a statement matches by a label has its own condition
      for (const variable of ['n', 'a', 'm']) expect([call.templateId, variable, count(call.cypher, new RegExp(`AND NOT ${variable}:\`Vault\``, 'g'))]).toEqual([call.templateId, variable, count(call.cypher, new RegExp(`MATCH \\(${variable}:`, 'g'))]);
      expect(count(call.cypher, /AND NOT b:`Vault`/g)).toBe(count(call.cypher, /->\(b:/g));
      expect(call.cypher).not.toMatch(/\(\w:`Vault`\)|STORED_IN/);
    }
    expect(new Set(data.map((call) => call.templateId))).toEqual(new Set(['entity-search', 'entity-related', 'relationship-evidence', 'entity-search-prefix', 'search-facets', 'entity-related-context']));
    await mixed.app.close();
  });

  it('refuses a filter on a hidden type as it refuses one on a type the source does not declare', async () => {
    const mixed = await app(WITH_HIDDEN);
    const answers = await Promise.all(['vault', 'unheard_of'].map((type) => postSearch(mixed.app, { sourceId: 'demo', text: TEXT, entityTypes: [type] })));
    expect(answers.map((answer) => [answer.statusCode, answer.json<{ error?: { code: string } }>().error?.code])).toEqual([[400, 'INVALID_REQUEST'], [400, 'INVALID_REQUEST']]);
    expect(mixed.executor.calls).toEqual([]);
    await mixed.app.close();
  });

  it('is refused, with nothing of the record, when a read returns a hidden record its statement should have left out', async () => {
    const careless = await startSearchApp({
      mapping,
      declaredTypesOf,
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }),
      respond: answering([plainNode(['Widget', 'Vault'], { widgetId: 'W-0', code: TEXT }, '4:s:0')]),
    });
    const answer = await postSearch(careless.app, { sourceId: 'demo', text: TEXT });
    expect([answer.statusCode, answer.json<{ error?: { code: string } }>().error?.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(answer.body).not.toContain('W-0');
    await careless.app.close();
  });

  it('fails the group of a read that returns a relationship of a restricted type its statement should have left out', async () => {
    const [from, to] = [plainNode(['Widget'], { widgetId: 'W-8' }, '4:s:8'), plainNode(['Widget'], { widgetId: 'W-9' }, '4:s:9')];
    const kept = { $type: 'relationship', elementId: '5:r:9', type: 'STORED_IN', startElementId: '4:s:8', endElementId: '4:s:9', properties: { storeId: 'held', caseRef: TEXT } };
    const nothing = answering([]);
    const careless = await startSearchApp({
      mapping,
      declaredTypesOf,
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { relationshipTypes: ['STORED_IN'] } }),
      respond: (call) => (call.templateId === 'relationship-evidence' ? Promise.resolve({ status: 'rows', rows: [{ r: kept, a: from, b: to }] }) : nothing(call)),
    });
    const answer = await postSearch(careless.app, { sourceId: 'demo', text: TEXT });
    expect([answer.statusCode, answer.json<{ failures?: unknown }>().failures]).toEqual([200, [{ group: 'evidence', code: 'INTERNAL_ERROR' }]]);
    expect(answer.body).not.toContain('W-8');
    await careless.app.close();
  });

  it('refuses a next page asked with an exact match of a hidden type, before any read', async () => {
    const mixed = await app(WITH_HIDDEN);
    const first = (await postSearch(mixed.app, { sourceId: 'demo', text: TEXT })).json<{ related: { nextCursor?: string } }>();
    const reads = mixed.executor.calls.length;
    const answer = await postMore(mixed.app, { sourceId: 'demo', text: TEXT, group: 'related', cursor: first.related.nextCursor, exactRefs: [{ sourceId: 'demo', entityType: 'vault', stableId: 'V-1' }] });
    expect([answer.statusCode, answer.json<{ error?: { code: string } }>().error?.code]).toEqual([400, 'INVALID_REQUEST']);
    expect(mixed.executor.calls).toHaveLength(reads);
    await mixed.app.close();
  });

  it('names no hidden type in its notes of what could not be searched', async () => {
    const gaps = await startSearchApp({
      mapping,
      declaredTypesOf,
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }),
      ownSchema: true,
      respond: (call) => Promise.resolve(call.templateId === 'schema-indexes' ? { status: 'rows', rows: [{ indexes: [], truncated: false }] } : { status: 'rows', rows: [] }),
    });
    const body = (await postSearch(gaps.app, { sourceId: 'demo', text: TEXT })).json<{ disabledTypes: unknown[] }>();
    expect(body.disabledTypes).not.toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/vault|Vault|STORED_IN/);
    await gaps.app.close();
  });
});

describe('a search while what the person may see changes', () => {
  const HIDDEN: Hidden = { entityTypes: ['vault'] };
  const refusedAsChanged = { error: { code: 'CONFLICT', message: 'Your access changed while this was being read. Try again.', retryable: true, details: { reason: 'read-access-changed' } } };
  const request = { sourceId: 'demo', text: TEXT, startsWith: true };
  const stored = searchModelOf(WITH_HIDDEN.nodes, undefined, WITH_HIDDEN.relationships);
  type Sent = Awaited<ReturnType<typeof postSearch>>;

  /** An application whose policy answers `base`, except to the questions of a request that a case picks, which it answers with `other`. */
  async function turning(base: Hidden, other: Hidden, options: SearchAppOptions = {}) {
    let asked = 0;
    let picks: (question: number) => boolean = () => false;
    let ran = 0;
    let changesAt = 0;
    const counted = (reply: (call: ExecuteCall) => Promise<ExecuteOutcome>) => (call: ExecuteCall) => {
      ran += 1;
      if (ran === changesAt) picks = () => true;
      return reply(call);
    };
    const policy = restrictingPolicy({
      get [LOCAL_IDENTITY.principal.id](): Hidden {
        asked += 1;
        return picks(asked) ? other : base;
      },
    });
    const started = await startSearchApp({ mapping, declaredTypesOf, policy, ...options, respond: counted(options.respond ?? stored), context: counted(options.context ?? (() => Promise.resolve({ status: 'rows', rows: [] }))) });
    /** Sends one request twice, the second time with `other` answered to everything asked once its last read has run. */
    const changingAfterReads = async (send: () => Promise<Sent>) => {
      ran = 0;
      const usual = await send();
      const reads = ran;
      ran = 0;
      changesAt = reads;
      const answer = await send();
      changesAt = 0;
      picks = () => false;
      return { usual, answer };
    };
    /** Sends one request and counts what it asked; `picked` numbers the questions of this request from 1. */
    const sending = async (send: () => Promise<Sent>, picked: (question: number) => boolean = () => false) => {
      const before = asked;
      picks = (question) => picked(question - before);
      const answer = await send();
      picks = () => false;
      return { answer, questions: asked - before };
    };
    return { ...started, sending, changingAfterReads };
  }

  async function refusedAtEveryQuestion(started: Awaited<ReturnType<typeof turning>>, send: () => Promise<Sent>): Promise<void> {
    const usual = await started.sending(send);
    expect(usual.answer.statusCode, usual.answer.body).toBe(200);
    // the first question makes the view; the listing, each read and the one before the answer are each held to it
    expect(usual.questions).toBeGreaterThan(2);
    for (let question = 2; question <= usual.questions; question += 1) {
      const { answer } = await started.sending(send, (each) => each === question);
      expect({ question, status: answer.statusCode, body: answer.json<object>() }).toMatchObject({ question, status: 409, body: refusedAsChanged });
      expect(Object.keys(answer.json<object>())).toEqual(['error']);
    }
  }

  const DIRECTIONS: readonly (readonly [string, Hidden, Hidden])[] = [
    ['hidden and then shown again', {}, HIDDEN],
    ['shown and then hidden again', HIDDEN, {}],
  ];

  it.each(DIRECTIONS)('is refused whichever single question after its first finds a type %s', async (_name, base, other) => {
    const started = await turning(base, other);
    await refusedAtEveryQuestion(started, () => postSearch(started.app, request));
    await started.app.close();
  });

  it.each([
    ['exact', 'hidden and then shown again', {}, HIDDEN],
    ['related', 'hidden and then shown again', {}, HIDDEN],
    ['evidence', 'hidden and then shown again', {}, HIDDEN],
    ['startsWith', 'hidden and then shown again', {}, HIDDEN],
    ['exact', 'shown and then hidden again', HIDDEN, {}],
    ['related', 'shown and then hidden again', HIDDEN, {}],
    ['evidence', 'shown and then hidden again', HIDDEN, {}],
    ['startsWith', 'shown and then hidden again', HIDDEN, {}],
  ] as const)('refuses the next page of %s the same way when a type is %s', async (group, _name, base, other) => {
    const started = await turning(base, other);
    const first = (await postSearch(started.app, request)).json<{ exact: { ref: unknown }[]; exactNextCursor?: string; related: { nextCursor?: string }; evidence: { nextCursor?: string }; startsWith: { nextCursor?: string } }>();
    const cursor = group === 'exact' ? first.exactNextCursor : first[group as 'related' | 'evidence' | 'startsWith'].nextCursor;
    expect(cursor, group).toBeDefined();
    const exactRefs = group === 'related' ? { exactRefs: first.exact.map((each) => each.ref) } : {};
    await refusedAtEveryQuestion(started, () => postMore(started.app, { sourceId: 'demo', text: TEXT, group, cursor, ...exactRefs }));
    await started.app.close();
  });

  it('sends no records and no rule names once the access differs after the last read', async () => {
    const started = await turning({}, HIDDEN);
    const first = (await postSearch(started.app, { sourceId: 'demo', text: TEXT })).json<{ evidence: { nextCursor?: string } }>();
    // the second page of evidence holds the relationship whose rule passes through the type
    const { usual, answer } = await started.changingAfterReads(() => postMore(started.app, { sourceId: 'demo', text: TEXT, group: 'evidence', cursor: first.evidence.nextCursor }));
    expect(usual.body).toContain('shared-vault');
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ error: { ...refusedAsChanged.error, traceId: expect.any(String) } });
    await started.app.close();
  });

  const timedOut = (): Promise<ExecuteOutcome> => Promise.resolve({ status: 'timeout' });
  /** The reads of one template time out once `failing` says so. */
  const timingOut = (templateId: string, failing: () => boolean) => (call: ExecuteCall) => (call.templateId === templateId && failing() ? timedOut() : stored(call));
  const noIndexes = (): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [{ indexes: [], truncated: false }] });

  it.each([
    ['keeps the other groups and names the one that failed', { respond: timingOut('entity-related', () => true) }, /"failures":\[\{"group":"related"/],
    ['keeps the records and says their context was not read', { context: timedOut }, /"group":"context"/],
    ['reads nothing and names what has no index', { ownSchema: true, respond: noIndexes }, /"disabledTypes":\[\{/],
  ])('sends no answer that %s once the access differs', async (_name, options, partial) => {
    const started = await turning({}, HIDDEN, options);
    const { usual, answer } = await started.changingAfterReads(() => postSearch(started.app, request));
    expect(usual.statusCode, usual.body).toBe(200);
    expect(usual.body).toMatch(partial);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ error: { ...refusedAsChanged.error, traceId: expect.any(String) } });
    await started.app.close();
  });

  it.each([
    ['exact', 'entity-search'],
    ['startsWith', 'entity-search-prefix'],
  ])('sends no empty next page of %s with a failed read once the access differs', async (group, templateId) => {
    let failing = false;
    const started = await turning({}, HIDDEN, { respond: timingOut(templateId, () => failing) });
    const first = (await postSearch(started.app, request)).json<{ exactNextCursor?: string; startsWith: { nextCursor?: string } }>();
    failing = true;
    const send = () => postMore(started.app, { sourceId: 'demo', text: TEXT, group, cursor: group === 'exact' ? first.exactNextCursor : first.startsWith.nextCursor });
    const { usual, answer } = await started.changingAfterReads(send);
    expect(usual.body).toContain('"failure":{"group":');
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject(refusedAsChanged);
    await started.app.close();
  });

  const unavailable = (): Promise<ExecuteOutcome> => Promise.resolve({ status: 'unavailable', reason: 'unreachable' });
  const plain = { sourceId: 'demo', text: TEXT };

  it.each([
    ['one read fails for the source', 503, (call: ExecuteCall) => (call.templateId === 'entity-related' ? unavailable() : stored(call))],
    ['every group of results fails', 504, (call: ExecuteCall) => (call.templateId === 'search-facets' ? stored(call) : timedOut())],
  ])('is answered as a change whichever single question finds one, when %s', async (_name, failed, respond) => {
    // an application of its own for each question, so that the timeouts of one do not open the breaker for the next
    const sent = async (picked: (question: number) => boolean) => {
      const started = await turning({}, HIDDEN, { respond });
      const result = await started.sending(() => postSearch(started.app, plain), picked);
      await started.app.close();
      return result;
    };
    const usual = await sent(() => false);
    expect(usual.answer.statusCode, usual.answer.body).toBe(failed);
    for (let question = 2; question <= usual.questions; question += 1) {
      const { answer } = await sent((each) => each === question);
      expect({ question, status: answer.statusCode, body: answer.json<object>() }).toMatchObject({ question, status: 409, body: refusedAsChanged });
    }
  });

  it.each([
    ['refused and then changed', 4, 5],
    ['changed and then refused', 5, 4],
  ])('answers a refused source ahead of a change when two reads find it %s', async (_name, refused, changed) => {
    let asked = 0;
    const policy: Seams['policy'] = {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve(communityDecision()),
      decideSource: () => {
        asked += 1;
        if (asked === refused) return Promise.resolve({ allowed: false, reason: 'no-grant' });
        return Promise.resolve({ ...communityDecision(), restrictedEntityTypes: asked === changed ? ['vault'] : [] });
      },
    };
    const started = await startSearchApp({ mapping, declaredTypesOf, policy, respond: stored });
    const answer = await postSearch(started.app, plain);
    expect(answer.statusCode).toBe(404);
    expect(answer.json<{ error: { code: string } }>().error.code).toBe('NOT_FOUND');
    expect(started.events.filter((event) => event.result === 'denied')).toHaveLength(1);
    await started.app.close();
  });

  it('answers a search that fails as a whole as a change when the access differs by then', async () => {
    const started = await turning({}, HIDDEN, { respond: (call) => (call.templateId === 'entity-search' ? unavailable() : stored(call)) });
    const { usual, answer } = await started.changingAfterReads(() => postSearch(started.app, plain));
    expect(usual.statusCode, usual.body).toBe(503);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject(refusedAsChanged);
    await started.app.close();
  });

  it.each([
    ['exact', 'entity-search'],
    ['startsWith', 'entity-search-prefix'],
  ])('answers a next page of %s that fails as a whole the same way', async (group, templateId) => {
    let failing = false;
    const started = await turning({}, HIDDEN, { respond: (call) => (call.templateId === templateId && failing ? unavailable() : stored(call)) });
    const first = (await postSearch(started.app, request)).json<{ exactNextCursor?: string; startsWith: { nextCursor?: string } }>();
    failing = true;
    const { usual, answer } = await started.changingAfterReads(() => postMore(started.app, { sourceId: 'demo', text: TEXT, group, cursor: group === 'exact' ? first.exactNextCursor : first.startsWith.nextCursor }));
    expect(usual.statusCode, usual.body).toBe(503);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject(refusedAsChanged);
    await started.app.close();
  });

  it('answers a source refused while a read of it failed as not there, with one denied event', async () => {
    let asked = 0;
    let refusedAt = 0;
    const policy = { authorizeSource: () => Promise.resolve(++asked === refusedAt ? ({ allowed: false, reason: 'denied' } as const) : ({ allowed: true } as const)) };
    const started = await startSearchApp({ mapping, policy, respond: (call) => (call.templateId === 'entity-search' ? unavailable() : stored(call)) });
    expect((await postSearch(started.app, plain)).statusCode).toBe(503);
    refusedAt = asked * 2;
    started.events.length = 0;
    const answer = await postSearch(started.app, plain);
    expect(answer.statusCode).toBe(404);
    expect(started.events.filter((event) => event.result === 'denied')).toEqual([expect.objectContaining({ action: 'entity.search', sourceId: 'demo' })]);
    await started.app.close();
  });

  it('delivers nothing from a source the person was refused while it ran', async () => {
    let asked = 0;
    let refusedAt = 0;
    const policy = { authorizeSource: () => Promise.resolve(++asked === refusedAt ? ({ allowed: false, reason: 'denied' } as const) : ({ allowed: true } as const)) };
    const started = await startSearchApp({ mapping, policy, respond: stored });
    // this policy masks what it answers, and a masked search takes no starts-with group, so the plain request
    expect((await postSearch(started.app, plain)).statusCode).toBe(200);
    refusedAt = asked * 2;
    started.events.length = 0;
    const answer = await postSearch(started.app, plain);
    expect(answer.statusCode).toBe(404);
    expect(Object.keys(answer.json<object>())).toEqual(['error']);
    expect(started.events.filter((event) => event.result === 'denied')).toEqual([expect.objectContaining({ action: 'entity.search', sourceId: 'demo' })]);
    await started.app.close();
  });
});
