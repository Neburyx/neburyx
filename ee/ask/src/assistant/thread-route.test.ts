import { ExtensionRefusal, assistantThreadResponseSchema, type AssistantThreadTurnWrite, type AuditEvent, type AuditSink, type ExtensionRequest, type StoredCheck, type StoredElements } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAssistantThreadRoute } from './thread-route.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const STORED: AuditSink = { record: () => Promise.resolve() };
const turn = (over: Partial<AssistantThreadTurnWrite> = {}): AssistantThreadTurnWrite => ({ id: crypto.randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), intent: 'widgetById', entities: [{ role: 'id', ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } }], citationRefs: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], steps: 1, modelRef: 'm', tokensIn: 5, runId: crypto.randomUUID(), ...over });
const requestOf = (over: Partial<ExtensionRequest> = {}): ExtensionRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 'tr-1', policyMasks: async () => false, sourceGranted: async () => true, checkStored: async (_scope, copies) => ({ restricted: false, sourceChanged: false, copies: copies.map(() => 'checked') }), investigation: { id: INVESTIGATION, sourceId: 'demo' }, policyVersion: () => Promise.resolve('none'), signal: new AbortController().signal, audit: { record: () => Promise.resolve() }, askClassifier: { availability: () => ({ available: true }), classify: () => Promise.reject(new Error('unused')) }, caseSummarizer: { maxElements: 1, availability: () => ({ available: false, reason: 'off' }), renderForExport: () => ({ status: 'refused' }), summarize: () => Promise.reject(new Error('unused')), recordEarlyEnd: () => Promise.resolve() }, ...over });

describe('the route that reads the thread of an investigation', () => {
  it.each([['says it masks', async () => true], ['cannot say', undefined]] as const)('withholds the counts of a turn written without the mask when the host %s', async (_case, policyMasks) => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn(), 0);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    const answer = assistantThreadResponseSchema.parse(await route.handler(requestOf({ policyMasks })));
    expect(answer.turns).toHaveLength(1);
    expect(answer.turns[0]).not.toHaveProperty('citedElements');
    expect(answer.turns[0]).not.toHaveProperty('steps');
  });

  it.each([
    ['lost the right to values', false, false, 1],
    ['may still turn masking off', false, true, 0],
    ['was masked when the turns were written', true, false, 0],
  ] as const)('records one refused read for a request whose thread is cut down, when the person %s', async (_case, maskOn, reveals, events) => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn({ question: 'Who?', maskOn }), 0);
    await store.append(turn({ question: 'And where?', maskOn }), 0);
    const recorded: AuditEvent[] = [];
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    await route.handler(requestOf({ policyMasks: async () => true, mayReveal: async () => reveals, sourceReadable: async () => true, audit: { record: async (event) => void recorded.push(event) } }));
    const refused = { actorId: PERSON, actorRole: 'investigator', action: 'assistant.thread.read', result: 'denied', sourceId: 'demo', investigationId: INVESTIGATION, traceId: 'tr-1' };
    expect(recorded).toEqual(Array.from({ length: events }, () => refused));
  });

  it('records nothing for a masked person whose thread holds a turn that kept no mask, as one that waits for a confirmation does', async () => {
    const memory = createMemoryAssistantThreadStore();
    await memory.append(turn({ question: 'Who?', maskOn: true }), 0);
    await memory.append(turn({ outcome: 'waiting' }), 0);
    // the built-in store keeps the version of the decision for every turn, so a turn with no text has something stored of it and no mask
    const store = { ...memory, read: async (...asked: Parameters<typeof memory.read>) => {
      const read = await memory.read(...asked);
      return { ...read, turns: read.turns.map((held) => ({ ...held, stored: held.stored ?? { policyVersion: 'none' } })) };
    } };
    const recorded: AuditEvent[] = [];
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    const answer = assistantThreadResponseSchema.parse(await route.handler(requestOf({ policyMasks: async () => true, mayReveal: async () => false, sourceReadable: async () => true, audit: { record: async (event) => void recorded.push(event) } })));
    expect(answer.turns).toHaveLength(2);
    expect(recorded).toEqual([]);
  });

  it('declares the investigation of the caller, so a miss is NOT_FOUND before the handler runs, and a GET with no body', () => {
    const route = createAssistantThreadRoute({ threads: () => undefined, limit: () => 100, logger: () => undefined, durable: () => STORED });
    expect(route).toMatchObject({ method: 'GET', url: '/v1/assistant/investigations/:id/thread', permission: 'principal', investigation: { param: 'id', missing: 'NOT_FOUND' } });
    expect(route.requestSchema).toBeUndefined();
  });

  it('names the investigation as what tells the source of its answer, and says nothing of the source itself: the application adds that from its own decision', async () => {
    const route = createAssistantThreadRoute({ threads: () => createMemoryAssistantThreadStore(), limit: () => 100, logger: () => undefined, durable: () => STORED });
    expect(route.answerTags).toBe('investigation');
    const answer = assistantThreadResponseSchema.parse(await route.handler(requestOf()));
    expect([answer.allowanceTag, answer.sourceTag, answer.reusable]).toEqual([undefined, undefined, undefined]);
  });

  it('answers the caller’s turns in order, as kinds and counts only, and nothing of the hash, the references, the tokens or the run', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn(), 0);
    await store.append(turn({ route: 'refuse', outcome: 'refused', cause: 'verdict', intent: undefined, entities: [], citationRefs: [], steps: 0 }), 0);
    const answer = assistantThreadResponseSchema.parse(await createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED }).handler(requestOf()));
    expect(answer.turns.map((held) => [held.seq, held.route, held.outcome, held.cause, held.intent, held.citedElements, held.steps])).toEqual([[1, 'ask', 'answered', undefined, 'widgetById', 1, 1], [2, 'refuse', 'refused', 'verdict', undefined, 0, 0]]);
    expect(answer.previousThreadClearedAt).toBeNull();
    expect(JSON.stringify(answer)).not.toMatch(/aaaaaaaa|W-1|modelRef|tokens|runId|questionHash/);
  });

  it('sends the question and the answer item by item under the mask of the query and the current version, and withholds an unbound item only under the mask', async () => {
    const store = createMemoryAssistantThreadStore();
    const answer = { blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: 'Fixed text.', cites: [] }, { form: 'unbound', text: 'Jordan is listed.', cites: [] }] }] };
    await store.append(turn({ question: 'Who?', maskOn: false, answer: answer as never, sensitivityVersion: 'sv1:a' }), 0);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    const read = async (query: unknown, version: string | undefined) => assistantThreadResponseSchema.parse(await route.handler(requestOf({ query, sensitivityVersion: () => version as string })));
    const items = (shown: Awaited<ReturnType<typeof read>>) => (shown.turns[0]?.answer?.blocks[0]?.kind === 'sentences' ? shown.turns[0].answer.blocks[0].items.map((entry) => entry.item) : []);
    expect(items(await read({ mask: 'true' }, 'sv1:a'))).toEqual([{ state: 'text', text: 'Fixed text.' }, { state: 'withheld' }]);
    expect(items(await read({ mask: 'false' }, 'sv1:a'))[1]).toEqual({ state: 'text', text: 'Jordan is listed.' });
    expect(items(await read(undefined, 'sv1:a'))[1]).toEqual({ state: 'text', text: 'Jordan is listed.' });
    expect(items(await read({ mask: 'true' }, 'sv1:other'))).toEqual([{ state: 'withheld' }, { state: 'withheld' }]);
    expect(items(await read({ mask: 'true' }, undefined))).toEqual([{ state: 'withheld' }, { state: 'withheld' }]);
    expect((await read({ mask: 'true' }, 'sv1:a')).turns[0]?.question).toBe('Who?');
    expect(createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED }).query?.safeParse({ mask: 'maybe' }).success).toBe(false);
  });

  it.each([
    ['the decision it was made under', 'investigator.g2.s0.m0', 'investigator.g2.s0.m0', true],
    ['a decision after a grant on another source', 'investigator.g2.s0.m0', 'investigator.g3.s0.m0', true],
    ['another decision on the source', 'investigator.g2.s0.m0', 'investigator.g2.s1.m0', false],
    ['a property newly marked since', 'investigator.g2.s0.m0', 'investigator.g2.s0.m0.p0123456789abcdef', false],
    ['the same personal marks', 'investigator.g2.s0.m0.p0123456789abcdef', 'investigator.g2.s0.m0.p0123456789abcdef', true],
    ['no recorded version, under a sign-in', undefined, 'investigator.g2.s0.m0', false],
    ['a decision that cannot be asked', 'investigator.g2.s0.m0', undefined, false],
    ['a turn of a person no sign-in resolved, once there is one', 'none', 'investigator.g2.s0.m0', false],
    ['no recorded version, with no sign-in', undefined, 'none', true],
    ['a recorded version, with no sign-in', 'investigator.g2.s0.m0', 'none', true],
  ])('draws a turn for %s, or says that access changed and sends none of it', async (_name, recorded, now, current) => {
    const store = createMemoryAssistantThreadStore();
    const answer = { blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: 'Fixed text.', cites: [] }] }] };
    await store.append(turn({ question: 'Who?', maskOn: false, answer: answer as never, sensitivityVersion: 'sv1:a', ...(recorded === undefined ? {} : { policyVersion: recorded }) }), 0);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    const request = requestOf({ query: { mask: 'true' }, sensitivityVersion: () => 'sv1:a', policyVersion: () => (now === undefined ? Promise.reject(new Error('down')) : Promise.resolve(now)) });
    const [shown] = assistantThreadResponseSchema.parse(await route.handler(request)).turns;
    if (current) expect(shown?.answer?.blocks[0]).toMatchObject({ kind: 'sentences', items: [{ item: { state: 'text', text: 'Fixed text.' } }] });
    else expect(shown).toMatchObject({ question: 'Who?', accessChanged: true });
    expect(shown?.answer === undefined).toBe(!current);
    expect(shown).not.toHaveProperty('policyVersion');
  });

  it('sends only the questions, with no answer and no count, of a source that can no longer be read', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn({ question: 'Who?', intent: 'widgetById', maskOn: false, answer: { blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: 'Fixed text.', cites: [] }] }] } as never, sensitivityVersion: 'sv1:a' }), 0);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    const [shown] = assistantThreadResponseSchema.parse(await route.handler(requestOf({ policyVersion: () => Promise.reject(new Error('no decision')), sourceReadable: () => Promise.resolve(false) }))).turns;
    expect(shown).toMatchObject({ question: 'Who?', route: 'ask', outcome: 'answered' });
    for (const member of ['answer', 'citedElements', 'steps', 'intent']) expect(shown).not.toHaveProperty(member);
  });

  it('tells a refusal by the rules of the source as itself, not as a thread that could not be read', async () => {
    const route = createAssistantThreadRoute({ threads: () => createMemoryAssistantThreadStore(), limit: () => 100, logger: () => undefined, durable: () => STORED });
    const refusal = Object.assign(new Error('SOURCE_UNAVAILABLE'), { code: 'SOURCE_UNAVAILABLE' });
    await expect(route.handler(requestOf({ policyVersion: () => Promise.reject(refusal), sourceReadable: () => Promise.reject(refusal) }))).rejects.toBe(refusal);
  });

  it('treats a version that cannot be read as unknown: every item is withheld under the mask', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn({ question: 'Who?', maskOn: false, answer: { blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: 'Fixed text.', cites: [] }] }] } as never, sensitivityVersion: 'sv1:a' }), 0);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    const shown = assistantThreadResponseSchema.parse(await route.handler(requestOf({ query: { mask: 'true' }, sensitivityVersion: () => { throw new Error('down'); } })));
    expect(JSON.stringify(shown.turns[0]?.answer)).not.toContain('Fixed text.');
  });

  it('answers only the caller’s own thread, whoever else has one in the investigation', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn({ userId: OTHER }), 0);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    expect((await route.handler(requestOf())) as unknown).toEqual({ turns: [], earlierTurns: 0, previousThreadClearedAt: null, epoch: 0 });
    expect(((await route.handler(requestOf({ principalId: OTHER }))) as { turns: unknown[] }).turns).toHaveLength(1);
  });

  it('gives only as many of the newest turns as the limit says, and how many older ones there are', async () => {
    const store = createMemoryAssistantThreadStore();
    for (let index = 0; index < 5; index += 1) await store.append(turn(), 0);
    const answer = assistantThreadResponseSchema.parse(await createAssistantThreadRoute({ threads: () => store, limit: () => 2, logger: () => undefined, durable: () => STORED }).handler(requestOf()));
    expect([answer.turns.map((held) => held.seq), answer.earlierTurns]).toEqual([[4, 5], 3]);
  });

  it('says when the caller’s previous thread was cleared, and only the caller’s', async () => {
    const store = createMemoryAssistantThreadStore({ now: () => new Date('2026-11-18T12:00:00Z') });
    await store.append(turn(), 0);
    store.clear(INVESTIGATION);
    store.reopen(INVESTIGATION);
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => STORED });
    expect(await route.handler(requestOf())).toEqual({ turns: [], earlierTurns: 0, previousThreadClearedAt: '2026-11-18T12:00:00.000Z', epoch: 1 });
    expect(await route.handler(requestOf({ principalId: OTHER }))).toEqual({ turns: [], earlierTurns: 0, previousThreadClearedAt: null, epoch: 1 });
  });

  it('refuses as unsupported without a store or an investigation, and ends in an error with no text of the failure when the store cannot read, logging the investigation id only', async () => {
    expect(await createAssistantThreadRoute({ threads: () => undefined, limit: () => 100, logger: () => undefined, durable: () => STORED }).handler(requestOf()).then(() => undefined, (error: unknown) => error)).toBeInstanceOf(ExtensionRefusal);
    const lines: Record<string, unknown>[] = [];
    const failing = createAssistantThreadRoute({ threads: () => createMemoryAssistantThreadStore({ failOn: 'read' }), limit: () => 100, logger: () => ({ warn: (fields) => void lines.push(fields) }), durable: () => STORED });
    const error = await failing.handler(requestOf()).then(() => undefined, (failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ExtensionRefusal);
    expect(lines).toEqual([{ event: 'assistant-thread.read-failed', investigationId: INVESTIGATION }]);
    await expect(createAssistantThreadRoute({ threads: () => createMemoryAssistantThreadStore(), limit: () => 100, logger: () => undefined, durable: () => STORED }).handler(requestOf({ investigation: undefined }))).rejects.toBeInstanceOf(ExtensionRefusal);
  });
});

describe('the thread of a source the person may no longer read', () => {
  const routed = async (over: Partial<ExtensionRequest>, record: (event: AuditEvent) => Promise<void>) => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn({ question: 'Who?', maskOn: false }), 0);
    let reads = 0;
    const counted = { ...store, read: (...args: Parameters<typeof store.read>) => ((reads += 1), store.read(...args)) };
    const durable: AuditEvent[] = [];
    const route = createAssistantThreadRoute({ threads: () => counted, limit: () => 100, logger: () => undefined, durable: () => ({ record: async (event) => void durable.push(event) }) });
    const answer = await route.handler(requestOf({ audit: { record }, ...over })).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    return { answer, reads: () => reads, durable };
  };

  it('is NOT_FOUND with one denied event, and the store is not read', async () => {
    const events: AuditEvent[] = [];
    const { answer, reads, durable } = await routed({ sourceGranted: async () => false }, async (event) => void events.push(event));
    expect(answer).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(JSON.stringify(answer)).not.toContain('Who?');
    expect([reads(), durable.length]).toEqual([0, 0]);
    expect(events).toEqual([{ actorId: PERSON, actorRole: 'investigator', action: 'assistant.thread.read', result: 'denied', sourceId: 'demo', investigationId: INVESTIGATION, traceId: 'tr-1' }]);
  });

  it('stays refused as NOT_FOUND when the denied event cannot be stored', async () => {
    const { answer, reads } = await routed({ sourceGranted: async () => false }, async () => Promise.reject(new Error('down')));
    expect(answer).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(reads()).toBe(0);
  });

  it('is refused, not read, where the grant cannot be asked', async () => {
    const { answer, reads } = await routed({ sourceGranted: undefined }, async () => undefined);
    expect(answer).toMatchObject({ error: { code: 'ASK_UNSUPPORTED' } });
    expect(reads()).toBe(0);
  });
});

describe('a stored answer that cannot be checked', () => {
  const UNDER = 'investigator.g2.s0.m0';
  const answer = { given: [], blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: 'Fixed text.', cites: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }] }] }] };
  const held = (over: Partial<AssistantThreadTurnWrite> = {}) => turn({ question: 'Who?', maskOn: false, answer: answer as never, sensitivityVersion: 'sv1:a', policyVersion: UNDER, ...over });

  /** A thread of the turns given, read while the application answers as `check` says for the copies it is asked about. */
  async function readWith(turns: readonly AssistantThreadTurnWrite[], check: (copies: readonly StoredElements[]) => StoredCheck | Promise<StoredCheck>, over: Partial<ExtensionRequest> = {}) {
    const store = createMemoryAssistantThreadStore();
    for (const each of turns) await store.append(each, 0);
    const asked: { scope: unknown; copies: readonly StoredElements[] }[] = [];
    const delivered: AuditEvent[] = [];
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => ({ record: async (event) => void delivered.push(event) }) });
    const request = requestOf({ policyVersion: () => Promise.resolve(UNDER), sensitivityVersion: () => 'sv1:a', checkStored: async (scope, copies) => (asked.push({ scope, copies }), check(copies)), ...over });
    const ask = () =>
      route.handler(request).then(
        (value) => ({ thread: assistantThreadResponseSchema.parse(value), error: undefined }),
        (error: unknown) => ({ thread: undefined, error }),
      );
    return { ...(await ask()), asked, delivered, again: ask };
  }
  const all = (result: StoredCheck['copies'][number], restricted = true) => (copies: readonly StoredElements[]): StoredCheck => ({ restricted, sourceChanged: false, copies: copies.map(() => result) });

  it('asks about the turns of the same access only, with every element each one holds', async () => {
    const other = held({ policyVersion: 'investigator.g2.s1.m0' });
    const { asked } = await readWith([held({ citationRefs: [{ sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: 'r-1' }] }), other], all('checked'));
    expect(asked).toEqual([{ scope: { investigationId: INVESTIGATION, sourceId: 'demo', madeUnder: UNDER }, copies: [expect.anything()] }]);
    expect(asked[0]?.copies[0]?.entities.map((ref) => ref.stableId)).toEqual(['W-1', 'W-1']);
    expect(asked[0]?.copies[0]?.relationships).toEqual([{ sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: 'r-1' }]);
  });

  it('sends none of the answer, the counts or the intent of a turn that does not check, and keeps the turn stored', async () => {
    const { thread } = await readWith([held()], all('unchecked'));
    expect(thread?.turns).toEqual([{ id: expect.any(String), seq: 1, at: '2026-11-18T10:00:00.000Z', route: 'ask', outcome: 'answered', question: 'Who?', unchecked: true }]);
    expect(JSON.stringify(thread)).not.toContain('Fixed text.');
  });

  it.each(['unchecked', 'unreachable'] as const)('draws a turn again on a later read, though one read found it %s', async (first) => {
    const results: StoredCheck['copies'][number][] = [first, 'checked'];
    const { thread, again } = await readWith([held()], (copies) => ({ restricted: true, sourceChanged: false, copies: copies.map(() => results.shift() ?? 'unchecked') }));
    expect(thread?.turns[0]).toMatchObject({ unchecked: true });
    const later = await again();
    expect(later.error).toBeUndefined();
    expect(later.thread?.turns).toHaveLength(1);
    expect(later.thread?.turns[0]).not.toHaveProperty('unchecked');
    expect(JSON.stringify(later.thread)).toContain('Fixed text.');
  });

  it('offers to check again on the newest turn the source could not be asked about, and on no other', async () => {
    const results: StoredCheck['copies'] = ['unreachable', 'unreachable', 'unchecked'];
    const { thread } = await readWith([held(), held(), held()], () => ({ restricted: true, sourceChanged: false, copies: results }));
    expect(thread?.turns.map((each) => [each.unchecked, each.retry])).toEqual([[true, undefined], [true, true], [true, undefined]]);
  });

  it('asks about what the model of an answer was given beside what the turn holds, and leaves the turn to be asked again where that could not be read', async () => {
    const given = [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-9' }];
    const { thread, asked } = await readWith([held({ answer: { ...answer, given } as never })], (copies) => ({ restricted: true, sourceChanged: false, copies: [copies[0]?.entities[0]?.stableId === 'W-9' ? 'unreachable' : 'checked'] }));
    expect(asked.map((each) => each.copies)).toEqual([[expect.anything()], [{ entities: given, relationships: [] }]]);
    expect(thread?.turns.map((each) => [each.unchecked, each.retry, each.answer])).toEqual([[true, true, undefined]]);
  });

  it('asks once where the list of an answer names nothing beside what the turn holds', async () => {
    const given = [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }];
    const { thread, asked } = await readWith([held({ answer: { ...answer, given } as never })], all('checked'));
    expect(asked).toHaveLength(1);
    expect(thread?.turns.map((each) => [each.leftOut, each.answer !== undefined])).toEqual([[undefined, true]]);
  });

  it('keeps what a turn holds where the rate is used up before its list is asked about, and passes any other failure on', async () => {
    const given = [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-9' }];
    const listed = [held({ answer: { ...answer, given } as never })];
    const failingOnTheList = (code: string) => (copies: readonly StoredElements[]): StoredCheck => {
      if (copies[0]?.entities[0]?.stableId === 'W-9') throw Object.assign(new Error(code), { code });
      return { restricted: true, sourceChanged: false, copies: ['checked'] };
    };
    const limited = await readWith(listed, failingOnTheList('RATE_LIMITED'));
    expect(limited.thread?.turns.map((each) => [each.unchecked, each.leftOut])).toEqual([[undefined, true]]);
    const unrecorded = await readWith(listed, failingOnTheList('AUDIT_UNAVAILABLE'));
    expect(unrecorded.error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(unrecorded.thread).toBeUndefined();
  });

  it('keeps what a turn holds where its list could not be checked in time, and leaves out only the words of the model', async () => {
    const given = [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-9' }];
    const { thread } = await readWith([held({ answer: { ...answer, given } as never })], (copies) => ({ restricted: true, sourceChanged: false, copies: [copies[0]?.entities[0]?.stableId === 'W-9' ? 'unchecked' : 'checked'] }));
    expect(thread?.turns.map((each) => [each.unchecked, each.leftOut])).toEqual([[undefined, true]]);
    expect(JSON.stringify(thread)).not.toContain('Fixed text.');
  });

  it.each([
    ['something is hidden from the person', true],
    ['nothing is hidden', false],
  ])('draws no turn the application answered nothing about, where %s', async (_name, restricted) => {
    const { thread } = await readWith([held(), held()], () => ({ restricted, sourceChanged: false, copies: ['checked'] }));
    expect(thread?.turns.map((each) => [each.unchecked, each.answer !== undefined])).toEqual([[undefined, true], [true, false]]);
  });

  it('sends no turn of a source since removed or re-pointed, one of other access among them, with no offer to check again', async () => {
    const { thread } = await readWith([held(), held({ policyVersion: 'investigator.g2.s1.m0' })], () => ({ restricted: false, sourceChanged: true, copies: ['unchecked'] }));
    expect(thread?.turns.map((each) => [each.unchecked, each.accessChanged, each.retry, each.answer])).toEqual([[true, undefined, undefined, undefined], [true, undefined, undefined, undefined]]);
  });

  it('asks nothing with no sign-in', async () => {
    const { asked, thread } = await readWith([held()], all('unchecked'), { policyVersion: () => Promise.resolve('none') });
    expect(asked).toEqual([]);
    expect(thread?.turns[0]?.answer).toBeDefined();
  });

  it.each([
    ['access that changed between the reads', { code: 'CONFLICT', reason: 'read-access-changed' }],
    ['a read that cannot be audited', { code: 'AUDIT_UNAVAILABLE' }],
  ] as const)('sends nothing for %s, and the refusal is the route’s own', async (_name, refusal) => {
    const { thread, error, delivered } = await readWith([held()], () => Promise.reject(new ExtensionRefusal(refusal)));
    expect(thread).toBeUndefined();
    expect(error).toMatchObject({ code: refusal.code });
    expect(delivered).toEqual([]);
  });

  it('is refused where the application offers no check to a signed-in person', async () => {
    const { error } = await readWith([held()], all('checked'), { checkStored: undefined });
    expect(error).toMatchObject({ code: 'ASK_UNSUPPORTED' });
  });
});

describe('a thread whose source the policy cannot decide on', () => {
  it('is a fault: no turn is answered as of changed access, nothing is sent and nothing is recorded', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn({ question: 'Who?', maskOn: false, policyVersion: 'investigator.g2.s0.m0' }), 0);
    const recorded: AuditEvent[] = [];
    const delivered: AuditEvent[] = [];
    const route = createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: () => ({ record: async (event) => void delivered.push(event) }) });
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });

    await expect(route.handler(requestOf({ policyVersion: () => Promise.reject(fault), audit: { record: async (event) => void recorded.push(event) } }))).rejects.toBe(fault);
    expect([recorded, delivered]).toEqual([[], []]);
  });
});
