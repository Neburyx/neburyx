import { randomUUID } from 'node:crypto';
import { EXTENSION_STREAM_MEDIA_TYPE, communityDecision, meResponseSchema, runShortIdOf, type AnswerTags, type AuditEvent, type ElementRef, type ExtensionRoute } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, createMemoryAssistantThreadStore } from '@neburyx/ee-ask';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { startSearchApp, widget } from '../testing/search-app.js';

const RUN = '0192f000-0000-7000-8000-00000000bbbb';
const CHECKED_LIST = { runId: RUN, runState: 'finished', planVersion: '1', counts: {}, items: [] };
const CHAT_ROW = { investigationId: '0192f000-0000-7000-8000-00000000cccc', title: 'A chat', caseRef: null, sourceId: 'demo', sourceAlias: 'demo', sourceState: 'available', lastQuestionAt: '2026-12-01T10:00:00.000Z', turns: 0, lastQuestion: null, lastQuestionCut: false };
const REFUSED = { refused: { cause: 'no-intent', sentence: 'Not answered.' } };

/** What one route of the extension answers in this file, in a shape its schema takes, and what it is asked with; or why the page keeps nothing of what it answers. */
type Row = { readonly answer: unknown; readonly body?: (investigationId: string) => unknown; readonly query?: string; readonly rows?: true } | { readonly untagged: string };

const ROUTES: Readonly<Record<string, Row>> = {
  'POST /v1/ask': { answer: REFUSED, body: () => ({ sourceId: 'demo', question: 'Which widgets are here?' }) },
  'POST /v1/ask/continue': { answer: REFUSED, body: () => ({ sourceId: 'demo', intent: 'listed', entities: {}, continueToken: `1.${'c'.repeat(64)}.${'a'.repeat(64)}` }) },
  'POST /v1/summary': { answer: { status: 'tooLarge', limit: 'elements', elements: 1, cap: 1 }, body: (investigationId) => ({ investigationId, sourceId: 'demo' }) },
  'POST /v1/assistant/turns': { answer: { status: 'cancelled' }, body: (investigationId) => ({ sourceId: 'demo', investigationId, message: 'What is here?', viewElementKeys: [] }) },
  'GET /v1/assistant/investigations/:id/thread': { answer: { turns: [], earlierTurns: 0, previousThreadClearedAt: null } },
  'GET /v1/assistant/threads': { answer: { items: [CHAT_ROW], nextCursor: null }, rows: true },
  'GET /v1/investigations/:id/draft/ai-notes': { answer: { entries: [], skipped: [] }, query: '?mask=false' },
  'GET /v1/investigations/:id/screenings/:screeningId': { answer: { screeningId: RUN, lists: [], elements: [], coverage: { complete: true } } },
  'GET /v1/investigations/:id/checked-list': { answer: { savedAt: '2026-12-01T10:00:00.000Z', runShortId: runShortIdOf(RUN), list: CHECKED_LIST } },
  'GET /v1/agent/investigations/:id/runs/:runId': { answer: { runId: RUN, state: 'running', partial: false, usage: { reads: { limit: 1 }, timeMs: { limit: 1 }, steps: { limit: 1 }, rows: { limit: 1 } }, steps: [] } },
  'GET /v1/agent/investigations/:id/runs/:runId/result': { answer: { runId: RUN, state: 'finished', planVersion: '1', partial: false, usage: { reads: { limit: 1 } }, bounds: { hops: 1, windowsDays: [] }, leads: [], steps: [], patterns: [] } },
  'GET /v1/agent/investigations/:id/runs/:runId/continuation': { answer: { runId: RUN, waitId: RUN, stepKey: 'read', decideTimeLeftMs: 0, decided: false } },
  'GET /v1/agent/investigations/:id/runs/:runId/checked-list': { answer: CHECKED_LIST },
  'GET /v1/agent/plan': { untagged: 'the fixed plan, of no source' },
  'POST /v1/agent/investigations/:id/runs': { untagged: 'the ids of a start; the run is read by its status' },
  'POST /v1/agent/investigations/:id/runs/:runId/cancel': { untagged: 'what a cancel came to; the run is read by its status' },
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': { untagged: 'that a decision was taken' },
  'POST /v1/investigations/:id/checked-lists': { untagged: 'the id and time of a save' },
  'POST /v1/assistant/investigations/:id/thread/clear': { untagged: 'whether a thread was deleted' },
  'POST /v1/assistant/threads/lookup': { untagged: 'which investigations have a chat, by id' },
  'POST /v1/investigations/:id/draft/ai-notes': { untagged: 'counts and the save state' },
};
const TAGGED = Object.entries(ROUTES).flatMap(([key, row]) => ('answer' in row ? [key] : []));

const widgetRef = (stableId: string): ElementRef => ({ sourceId: 'demo', entityType: 'widget', stableId });

/** The application with every route of the extension, each tagged one answering what its row says, so that what is added to an answer is the application's own work. `signedIn` false is the Community policy. */
async function started(signedIn = true) {
  const held = { grants: 1, role: 'investigator', sensitive: false, masked: false, hidden: false };
  const version = () => `${held.role}.g${held.grants}`;
  const policy: Seams['policy'] = signedIn
    ? {
        authorizeSource: () => Promise.resolve({ allowed: true }),
        decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: version() }),
        decideSource: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: held.sensitive, maskSensitive: held.masked, restrictedEntityTypes: held.hidden ? ['gadget'] : [], policyVersion: `${version()}.s${held.sensitive ? 1 : 0}.m${held.masked ? 1 : 0}` }),
      }
    : communitySeams().policy;
  const events: AuditEvent[] = [];
  const audit = { record: async (event: AuditEvent) => void events.push(event) };
  const runs = createMemoryAgentRunStore();
  const threads = createMemoryAssistantThreadStore();
  const extension = createEnterpriseExtension({ assistantThreadStore: () => threads, agentStores: { runStore: () => Object.assign(Object.create(runs) as typeof runs, { close: async () => undefined }), auditReader: () => ({ read: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }), close: async () => undefined }) } });
  expect(await extension.configure?.({}, {}, { sourceIds: ['demo'], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: false } })).toEqual({ ok: true });
  extension.attachAudit?.(audit);
  extension.attachDurableAudit?.(audit);
  const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const declared: ExtensionRoute[] = extension.routeGroups.flatMap((group) => [...group.routes]);
  const routes = declared.map((route) => {
    const row = ROUTES[`${route.method} ${route.url}`];
    if (row === undefined || !('answer' in row)) return route;
    // the route's own look before a replay needs a role of a sign-in, and is proved with the route
    const replayed = route.idempotent === undefined ? {} : { idempotent: { ...route.idempotent, recheck: () => Promise.resolve(true) } };
    return { ...route, ...replayed, active: () => true, handler: () => Promise.resolve(row.answer) };
  });
  const mounted = new Proxy(extension, { get: (target, name) => (name === 'routeGroups' ? [{ routes }] : (Reflect.get(target, name, target) as unknown)) });
  const rig = await startSearchApp({ rows: [widget(1)], held: ['widget/W-001'], policy, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set<string>(), ruleDigestOf: () => '0123456789abcdef' }), appOptions: { extension: mounted, previewOn: true, seams: { ...communitySeams(), audit, readAudit: audit, policy } } });
  await rig.store.syncSources(rig.mapping.sources);
  const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: JSON.stringify({ sourceId: 'demo', entity: widgetRef('W-001') }), headers: { 'content-type': 'application/json' } });
  expect(opened.statusCode).toBeLessThan(300);
  const investigationId = opened.json<{ investigation: { id: string } }>().investigation.id;
  const sent = async (key: string, { accept, idempotencyKey = randomUUID() }: { readonly accept?: string; readonly idempotencyKey?: string } = {}) => {
    const [method, pattern] = key.split(' ') as ['GET' | 'POST', string];
    const row = ROUTES[key];
    const asked = row !== undefined && 'answer' in row ? row : undefined;
    const url = pattern.replace('/investigations/:id', `/investigations/${investigationId}`).replace(':runId', RUN).replace(':screeningId', RUN) + (asked?.query ?? '');
    const body = asked?.body?.(investigationId);
    const headers = { ...(body === undefined ? {} : { 'content-type': 'application/json', 'idempotency-key': idempotencyKey }), ...(accept === undefined ? {} : { accept }) };
    return rig.app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
  };
  const ask = async (key: string): Promise<{ status: number; body: Record<string, unknown> }> => {
    const answer = await sent(key);
    return { status: answer.statusCode, body: answer.json() };
  };
  /** What the answer of a route says of the source: of its first row where each row is tagged. */
  const tagsOf = async (key: string): Promise<AnswerTags> => {
    const { status, body } = await ask(key);
    expect(status, `${key} ${JSON.stringify(body)}`).toBe(200);
    const row = ROUTES[key];
    const said = (row !== undefined && 'rows' in row ? (body['items'] as Record<string, unknown>[])[0] : body) ?? {};
    return Object.fromEntries(['allowanceTag', 'sourceTag', 'reusable'].flatMap((field) => (field in said ? [[field, said[field]]] : [])));
  };
  const me = async () => {
    const [source] = meResponseSchema.parse((await rig.app.inject({ url: '/v1/me' })).json()).sources;
    if (source === undefined) throw new Error('the person has a source');
    return source;
  };
  const stop = async (): Promise<void> => {
    await stores?.stopRuns?.();
    await rig.app.close();
    await stores?.close();
  };
  return { ...rig, held, declared, sent, ask, tagsOf, me, stop };
}

type Started = Awaited<ReturnType<typeof started>>;
const TAG = /^[A-Za-z0-9_-]{43}$/;

describe('what every answer the page keeps says of its source', () => {
  let rig: Started;
  beforeAll(async () => {
    rig = await started();
  });
  afterAll(async () => {
    await rig.stop();
  });

  it('is judged for every route of the extension, and declared by each that the page keeps', () => {
    const keys = rig.declared.map((route) => `${route.method} ${route.url}`);
    expect(keys.toSorted()).toEqual(Object.keys(ROUTES).toSorted());
    expect(rig.declared.filter((route) => route.answerTags !== undefined).map((route) => `${route.method} ${route.url}`).toSorted()).toEqual(TAGGED.toSorted());
  });

  it.each(TAGGED)('is both texts and whether it may be kept, on the answer of %s', async (key) => {
    const me = await rig.me();
    expect(await rig.tagsOf(key)).toEqual({ allowanceTag: me.allowanceTag, sourceTag: me.sourceTag, reusable: true });
  });

  it('is texts of one length that hold no name, id or role, on the source in /v1/me', async () => {
    const { allowanceTag, sourceTag, reusable } = await rig.me();
    expect([allowanceTag, sourceTag, reusable]).toEqual([expect.stringMatching(TAG), expect.stringMatching(TAG), true]);
    expect(allowanceTag).not.toBe(sourceTag);
    const person = await rig.store.localPrincipal();
    for (const text of ['demo', 'investigator', person.id]) expect(`${allowanceTag} ${sourceTag}`).not.toContain(text);
  });

  it('is on the last line of a streamed turn, with the answer', async () => {
    const { allowanceTag, sourceTag, reusable } = await rig.me();
    const streamed = await rig.sent('POST /v1/assistant/turns', { accept: EXTENSION_STREAM_MEDIA_TYPE });
    const last = JSON.parse(streamed.body.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
    expect(last).toEqual({ event: 'answer', answer: { status: 'cancelled', allowanceTag, sourceTag, reusable } });
  });

  it('is kept with a summary that is replayed, so that a replay says what the first answer said', async () => {
    const idempotencyKey = randomUUID();
    const first = await rig.sent('POST /v1/summary', { idempotencyKey });
    const again = await rig.sent('POST /v1/summary', { idempotencyKey });
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual(first.json());
    expect(again.json()).toMatchObject({ allowanceTag: (await rig.me()).allowanceTag });
  });

  it('is the same after a change of the grants on other sources, and another allowance after a change of this one, on an answer as in /v1/me', async () => {
    const thread = 'GET /v1/assistant/investigations/:id/thread';
    const before = await rig.tagsOf(thread);
    rig.held.grants = 2;
    expect(await rig.tagsOf(thread)).toEqual(before);
    expect(await rig.me()).toMatchObject(before);
    for (const change of [{ role: 'administrator' }, { sensitive: true }, { masked: true }, { hidden: true }]) {
      const given = { ...rig.held };
      Object.assign(rig.held, change);
      const after = await rig.tagsOf(thread);
      expect({ change, same: after.allowanceTag === before.allowanceTag, source: after.sourceTag, reusable: after.reusable }).toEqual({ change, same: false, source: before.sourceTag, reusable: !('hidden' in change) });
      expect(await rig.me()).toMatchObject(after);
      Object.assign(rig.held, given);
    }
  });
});

describe('with no sign-in', () => {
  it('adds nothing to an answer, to a row or to a source of /v1/me', async () => {
    const rig = await started(false);
    for (const key of TAGGED) expect({ key, tags: await rig.tagsOf(key) }).toEqual({ key, tags: {} });
    expect(Object.keys(await rig.me()).filter((field) => ['allowanceTag', 'sourceTag', 'reusable'].includes(field))).toEqual([]);
    await rig.stop();
  });
});
