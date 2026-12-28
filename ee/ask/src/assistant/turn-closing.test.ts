import { ExtensionRefusal, assistantTurnAnswerSchema, type AssistantTurnAnswer, type AuditEvent, type AuditSink, type ExtensionRequest, type RecordQueue } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { createRefusalRecorder } from '../audit-refusal.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, VIEW_BODY, answerOf, heavyResult, ok, okResult, rig, routeAsk, type Rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';
import { createMemoryAssistantRunStore } from './run-store.js';
import { queuedAssistantRunStore } from './queued-run-store.js';
import { TURN_BOOKKEEPING_FIELDS, bookkeepingAnswerOf } from './turn-classification.js';
import { presentThread } from './thread-present.js';
import { TURN_CLOSED_ACTION, noteTurnStarted, withTurnAudit } from './turn-audit.js';

afterAll(removeAskFolders);

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const immediate: RecordQueue = { enqueue: (job) => void job.write().catch(() => undefined) };
const SHARED = routeAsk('shared', { id: 'A-1' });
const closedEvents = (r: Rig): AuditEvent[] => r.events.filter((event) => event.action === TURN_CLOSED_ACTION);
const isClosing = (event: AuditEvent): boolean => event.action === TURN_CLOSED_ACTION;
const settle = async (): Promise<void> => {
  for (let step = 0; step < 30; step += 1) await new Promise((resolve) => setImmediate(resolve));
};
const failure = (call: Promise<unknown>): Promise<unknown> => call.then(() => undefined, (thrown: unknown) => thrown);

describe('the closing event of an assistant turn, stored before the answer is released', () => {
  it('releases no answer while the acknowledgement of the closing event is held, then returns it', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const r = await rig({ reply: SHARED, sinkHolds: (event) => (isClosing(event) ? held : undefined) });
    let released = false;
    const call = r.route.handler(r.request()).then((value) => ((released = true), value));
    await settle();
    expect(released).toBe(false);
    expect(closedEvents(r)).toHaveLength(0);
    release();
    expect(await call).toMatchObject({ status: 'answered', route: 'ask' });
    expect(closedEvents(r)).toHaveLength(1);
  });

  it('refuses with AUDIT_UNAVAILABLE and returns no answer when the writer rejects the closing event, and the run record holds no reply text', async () => {
    const store = createMemoryAssistantRunStore();
    const r = await rig({ reply: SHARED, runStore: store, sinkRejects: isClosing });
    const error = await failure(r.route.handler(r.request()));
    expect(error).toBeInstanceOf(ExtensionRefusal);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(closedEvents(r)).toHaveLength(0);
    expect(store.runs).toHaveLength(1);
    expect(store.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(store.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
  });

  it('writes the reply text of the run record only once the closing event is stored', async () => {
    const store = createMemoryAssistantRunStore();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const r = await rig({ reply: SHARED, runStore: store, sinkHolds: (event) => (isClosing(event) ? held : undefined) });
    const call = r.route.handler(r.request());
    await settle();
    expect(store.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    release();
    await call;
    await settle();
    expect(store.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(true);
  });

  it('stores the turn in the thread only after its closing event is stored, and keeps nothing of a turn whose event cannot be stored', async () => {
    const options = { principalId: PERSON };
    const body = { ...BODY, investigationId: INVESTIGATION };
    const kept = createMemoryAssistantThreadStore();
    const stored = await rig({ reply: SHARED, threadStore: kept, records: immediate });
    await stored.route.handler(stored.request(body, options));
    await settle();
    expect((await kept.read(INVESTIGATION, PERSON, 10)).turns).toHaveLength(1);
    const dropped = createMemoryAssistantThreadStore();
    const refused = await rig({ reply: SHARED, threadStore: dropped, records: immediate, sinkRejects: isClosing });
    expect(await failure(refused.route.handler(refused.request(body, options)))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    await settle();
    expect((await dropped.read(INVESTIGATION, PERSON, 10)).turns).toHaveLength(0);
  });

  /** The write look of an assistant turn that runs Ask: the run takes one before its records, and `later` answers every look after it. */
  const afterTheRun = (later: () => Promise<void>) => {
    let looks = 0;
    return () => ((looks += 1) === 1 ? Promise.resolve() : later());
  };

  it('confirms the person before it closes a turn as answered: a refusal there closes it as refused and keeps no text of it', async () => {
    const threads = createMemoryAssistantThreadStore();
    const runs = createMemoryAssistantRunStore();
    const refusal = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
    const r = await rig({ reply: SHARED, threadStore: threads, records: immediate, runStore: runs });
    const eventsAtTheLook: number[] = [];
    const confirmBeforeKeeping = afterTheRun(() => (eventsAtTheLook.push(closedEvents(r).length), Promise.reject(refusal)));
    expect(await failure(r.route.handler(r.request({ ...BODY, investigationId: INVESTIGATION }, { principalId: PERSON, confirmBeforeKeeping })))).toBe(refusal);
    await settle();
    expect(eventsAtTheLook).toEqual([0]);
    expect(closedEvents(r)).toEqual([expect.objectContaining({ result: 'refused', detail: expect.objectContaining({ turn: expect.objectContaining({ outcome: 'refused', cause: 'read-access-changed' }) }) })]);
    expect((await threads.read(INVESTIGATION, PERSON, 10)).turns).toHaveLength(0);
    expect(runs.runs[0]?.outcome).toBe('refused');
    expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
  });

  const keptBy = async (look: Error, over: Partial<RigOptions> = {}) => {
    const threads = createMemoryAssistantThreadStore();
    const runs = createMemoryAssistantRunStore();
    const r = await rig({ reply: SHARED, threadStore: threads, records: immediate, runStore: runs, ...over });
    const request = r.request({ ...BODY, investigationId: INVESTIGATION }, { principalId: PERSON, confirmBeforeKeeping: afterTheRun(() => Promise.reject(look)) });
    const thrown = await failure(r.route.handler(request));
    await settle();
    return { r, runs, thrown, turns: (await threads.read(INVESTIGATION, PERSON, 10)).turns, read: await threads.read(INVESTIGATION, PERSON, 10) };
  };

  it('keeps no reply text and no turn where the last look says the source is gone', async () => {
    const refusal = new ExtensionRefusal({ code: 'NOT_FOUND' });
    const { thrown, runs, turns } = await keptBy(refusal);
    expect(thrown).toBe(refusal);
    expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    expect(turns).toEqual([]);
  });

  it('keeps no reply text of a turn whose access could not be read at the last look, and keeps the turn without its answer, saying so', async () => {
    const unread = new Error('the person could not be read');
    const { r, thrown, runs, turns, read } = await keptBy(unread);
    expect(thrown).toBe(unread);
    expect(closedEvents(r)).toEqual([expect.objectContaining({ result: 'failed', detail: expect.objectContaining({ turn: expect.objectContaining({ outcome: 'failed', failureKind: 'internal' }) }) })]);
    expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    expect(turns).toEqual([expect.objectContaining({ route: 'ask', outcome: 'answered', cause: 'access-unchecked', stored: expect.objectContaining({ question: BODY.message }), held: { entities: [], citationRefs: [] } })]);
    expect(turns[0]?.stored).not.toHaveProperty('answer');
    expect(presentThread(read, false, undefined, false, 'none').turns).toEqual([expect.objectContaining({ question: BODY.message, unchecked: true })]);
    for (const absent of ['cause', 'intent', 'citedElements', 'steps', 'answer']) expect(presentThread(read, false, undefined, false, 'none').turns[0]).not.toHaveProperty(absent);
  });

  it('keeps no reply text of a turn that failed after a reply, where the look before the record is written is refused or cannot be made', async () => {
    for (const look of [new ExtensionRefusal({ code: 'UNAUTHENTICATED' }), new Error('the person could not be read')]) {
      const runs = createMemoryAssistantRunStore();
      const r = await rig({ reply: SHARED, runThrows: new Error('boom'), runStore: runs });
      expect(await failure(r.route.handler(r.request(BODY, { confirmBeforeKeeping: () => Promise.reject(look) })))).toMatchObject({ message: 'boom' });
      expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
      expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    }
    const runs = createMemoryAssistantRunStore();
    const r = await rig({ reply: SHARED, runThrows: new Error('boom'), runStore: runs });
    await failure(r.route.handler(r.request(BODY, { confirmBeforeKeeping: () => Promise.resolve() })));
    await settle();
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(true);
  });

  it('keeps no reply text of the run record of a turn a refused look stopped before its end', async () => {
    const runs = createMemoryAssistantRunStore();
    const refusal = new ExtensionRefusal({ code: 'UNAUTHENTICATED' });
    const r = await rig({ reply: ok('{"route":"view"}'), view: ok('{"sentences":[]}'), runStore: runs });
    let looks = 0;
    const confirmPerson = () => ((looks += 1) > 1 ? Promise.reject(refusal) : Promise.resolve());
    expect(await failure(r.route.handler(r.request(VIEW_BODY, { confirmPerson })))).toBe(refusal);
    expect(looks).toBe(2);
    expect(closedEvents(r)).toEqual([expect.objectContaining({ result: 'failed' })]);
    expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
  });

  it('refuses a turn when no durable writer is attached, and a failure of the turn goes on as it was', async () => {
    const r = await rig({ reply: SHARED });
    const answered = withTurnAudit({ durable: () => undefined, logger: () => undefined }, async () => {
      await noteTurnStarted({ sourceId: 'demo', investigationId: 'inv-1' });
      return { status: 'not-answered', route: 'view', sentence: 'placeholder' } as const;
    });
    expect(await failure(answered(r.request()))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    const failed = withTurnAudit({ durable: () => undefined, logger: () => undefined }, async () => {
      await noteTurnStarted({ sourceId: 'demo', investigationId: 'inv-1' });
      throw new Error('boom');
    });
    expect(await failure(failed(r.request()))).toMatchObject({ message: 'boom' });
  });

  it('keeps the failure of the turn when the writer rejects the closing event of a failed turn', async () => {
    const r = await rig({ reply: SHARED, runThrows: new Error('boom'), sinkRejects: isClosing });
    expect(await failure(r.route.handler(r.request()))).toMatchObject({ message: 'boom' });
  });

  it('stores the closing event of a turn whose model call was refused, and then its refusal row, as two durable rows', async () => {
    const rows: AuditEvent[] = [];
    const writer: AuditSink = { record: (event) => (rows.push(event), Promise.resolve()) };
    const r = await rig({ reply: ok('{"route":"view"}'), sinkFailsAfter: 0, refusals: createRefusalRecorder({ durable: () => writer, logger: () => undefined }) });
    expect(await failure(r.route.handler(r.request()))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(closedEvents(r).map((event) => [event.result, event.detail !== undefined])).toEqual([['failed', true]]);
    expect(rows.map((event) => [event.action, event.result, event.detail !== undefined])).toEqual([[TURN_CLOSED_ACTION, 'refused', false]]);
  });
});

describe('a change of access while what a turn keeps is being written', () => {
  const changedAccess = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
  const unreadable = new Error('the person could not be read');
  const body = { ...BODY, investigationId: INVESTIGATION };

  /** A turn whose person is as they were until `change` is called, from when on every look rejects with `refusal`. */
  const changing = () => {
    let refusal: Error | undefined;
    const confirmBeforeKeeping = () => (refusal === undefined ? Promise.resolve() : Promise.reject(refusal));
    return { confirmBeforeKeeping, change: (made: Error) => void (refusal = made) };
  };

  const heldClosing = async (made: Error) => {
    const threads = createMemoryAssistantThreadStore();
    const runs = createMemoryAssistantRunStore();
    const person = changing();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const r = await rig({ reply: SHARED, threadStore: threads, records: immediate, runStore: runs, sinkHolds: (event) => (isClosing(event) ? held : undefined) });
    const call = failure(r.route.handler(r.request(body, { principalId: PERSON, confirmBeforeKeeping: person.confirmBeforeKeeping })));
    await settle();
    person.change(made);
    release();
    const thrown = await call;
    await settle();
    return { thrown, runs, turns: (await threads.read(INVESTIGATION, PERSON, 10)).turns };
  };

  it('keeps no reply text and no turn where access changed while the closing event waited for its writer', async () => {
    const { thrown, runs, turns } = await heldClosing(changedAccess);
    expect(thrown).toBe(changedAccess);
    expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    expect(turns).toEqual([]);
  });

  it('keeps the turn without its answer where the person could not be read once the closing event was stored', async () => {
    const { thrown, runs, turns } = await heldClosing(unreadable);
    expect(thrown).toBe(unreadable);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    expect(turns).toEqual([expect.objectContaining({ cause: 'access-unchecked', held: { entities: [], citationRefs: [] } })]);
    expect(turns[0]?.stored).not.toHaveProperty('answer');
  });

  /** A turn answered while its records wait in the queue, which is run after `made`, when there is one, has happened. */
  const queuedWrites = async (made: Error | undefined) => {
    const threads = createMemoryAssistantThreadStore();
    const runs = createMemoryAssistantRunStore();
    const waiting: Parameters<RecordQueue['enqueue']>[0][] = [];
    const records: RecordQueue = { enqueue: (job) => void waiting.push(job) };
    const person = changing();
    const r = await rig({ reply: SHARED, threadStore: threads, records, runStore: queuedAssistantRunStore(runs, () => records) });
    expect(await r.route.handler(r.request(body, { principalId: PERSON, confirmBeforeKeeping: person.confirmBeforeKeeping }))).toMatchObject({ status: 'answered' });
    if (made !== undefined) person.change(made);
    for (const job of waiting.splice(0)) await job.write(new AbortController().signal);
    return { runs, turns: (await threads.read(INVESTIGATION, PERSON, 10)).turns };
  };

  it('writes the reply text and the answered turn when the queue reaches them and nothing has changed', async () => {
    const { runs, turns } = await queuedWrites(undefined);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(true);
    expect(turns).toEqual([expect.objectContaining({ outcome: 'answered', stored: expect.objectContaining({ answer: expect.anything() }) })]);
  });

  it('writes neither where access changed while the writes waited in the queue', async () => {
    const { runs, turns } = await queuedWrites(changedAccess);
    expect(runs.runs[0]?.callEnds.length).toBeGreaterThan(0);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    expect(turns).toEqual([]);
  });

  it('writes the turn without its answer where the person cannot be read when the queue reaches it', async () => {
    const { runs, turns } = await queuedWrites(unreadable);
    expect(runs.runs[0]?.callEnds.some((end) => 'replyText' in end)).toBe(false);
    expect(turns).toEqual([expect.objectContaining({ cause: 'access-unchecked', held: { entities: [], citationRefs: [] } })]);
    expect(turns[0]?.stored).not.toHaveProperty('answer');
  });
});

describe('the confirmation resume of the turn route', () => {
  const resumeRig = async (options: RigOptions) => {
    const pending = createMemoryAssistantPendingStore();
    const byId = (id: string) => ok(JSON.stringify({ tool: 'byId', values: { id } }));
    let next = 0;
    const replies = [byId('A-2'), byId('A-9'), ok('{"done":true}')];
    const run = (continuing: boolean, asked: unknown) => (JSON.stringify(asked).includes('A-9') && !continuing ? { status: 'ok' as const, result: heavyResult() } : { status: 'ok' as const, result: okResult() });
    const r = await rig({ reply: routeAsk('shared', { id: 'A-1' }), step: () => replies[Math.min(next++, replies.length - 1)] ?? ok('{"done":true}'), answer: ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is listed.', cites: ['r1'] }] })), pending, run, ...options });
    const first = await answerOf(r.route.handler(r.request()));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const resume = (over: Partial<ExtensionRequest> = {}) => r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, over));
    return { r, resume };
  };
  const resumed = (event: AuditEvent): boolean => isClosing(event) && event.detail !== undefined && 'turn' in event.detail && event.detail.turn?.resumes !== undefined;

  it('releases no answer while the closing event of the resumed turn is held, then returns it', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { r, resume } = await resumeRig({ sinkHolds: (event) => (resumed(event) ? held : undefined) });
    let released = false;
    const call = resume().then((value) => ((released = true), value));
    await settle();
    expect(released).toBe(false);
    expect(r.events.filter(resumed)).toHaveLength(0);
    release();
    expect(await call).toMatchObject({ status: 'answered' });
    expect(r.events.filter(resumed)).toHaveLength(1);
  });

  it('refuses with AUDIT_UNAVAILABLE and no answer when the writer rejects the closing event of the resumed turn', async () => {
    const { r, resume } = await resumeRig({ sinkRejects: resumed });
    const error = await failure(resume());
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(r.events.filter(resumed)).toHaveLength(0);
  });

  it('keeps the confirmation events on the queued path: they are not stored on the durable writer', async () => {
    const { r, resume } = await resumeRig({});
    const queued: AuditEvent[] = [];
    const audit: AuditSink = { record: (event) => (queued.push(event), Promise.resolve()) };
    const before = r.events.length;
    await resume({ audit });
    expect(queued.some((event) => event.action === 'assistant.confirmation')).toBe(true);
    expect(r.events.slice(before).some((event) => event.action === 'assistant.confirmation')).toBe(false);
  });
});

describe('the reviewed classification of the answers released with the writer down', () => {
  const examples = {
    'too-long': { status: 'too-long', words: 12, limit: 10 },
    'too-large': { status: 'too-large', sentence: 'The question is too large.' },
    'continue-invalid': { status: 'continue-invalid', sentence: 'That continuation is not valid.' },
    'choice-invalid': { status: 'choice-invalid', sentence: 'That choice is not valid.' },
    'summary-invalid': { status: 'summary-invalid', sentence: 'That summary is not valid.' },
    'confirmation-invalid': { status: 'confirmation-invalid', sentence: 'That confirmation is not valid.' },
    cancelled: { status: 'cancelled' },
  } as const satisfies Record<keyof typeof TURN_BOOKKEEPING_FIELDS, AssistantTurnAnswer>;
  const withheld: readonly AssistantTurnAnswer[] = [
    { status: 'not-answered', route: 'view', sentence: 'placeholder' },
    { status: 'unavailable', kind: 'timeout', readStarted: true },
    { status: 'unavailable', kind: 'service', readStarted: false },
    { status: 'limit', limit: 'steps', sentence: 'A limit.', reads: [] },
    { status: 'no-description', route: 'view', sentence: 'None.', names: ['Thing'] },
    { status: 'answered', route: 'refuse', cause: 'unplaced', sentence: 'Refused.' },
  ];
  const wrapped = (answer: AssistantTurnAnswer, r: Rig) =>
    withTurnAudit({ durable: () => ({ record: () => Promise.reject(new Error('down')) }), logger: () => undefined }, async () => {
      await noteTurnStarted({ sourceId: 'demo', investigationId: 'inv-1' });
      return answer;
    })(r.request());

  it('withholds every status that is not classified, as AUDIT_UNAVAILABLE', async () => {
    const r = await rig();
    for (const answer of withheld) {
      expect(assistantTurnAnswerSchema.safeParse(answer).success).toBe(true);
      expect(await failure(wrapped(answer, r))).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    }
  });

  it.each(Object.entries(examples))('releases %s with exactly its classified fields', async (status, answer) => {
    const r = await rig();
    const released = await wrapped(answer, r);
    expect(Object.keys(released).sort()).toEqual([...TURN_BOOKKEEPING_FIELDS[answer.status]].sort());
    expect(released).toEqual(answer);
    expect(status).toBe(answer.status);
  });

  it.each(Object.entries(examples))('drops a field of %s that is not classified', (_status, answer) => {
    const leaky = Object.assign({}, answer, { leak: 'SENTINEL-LEAK', reads: ['SENTINEL-LEAK'] });
    expect(JSON.stringify(bookkeepingAnswerOf(leaky))).not.toContain('SENTINEL-LEAK');
    expect(bookkeepingAnswerOf(leaky)).toEqual(answer);
  });

  it('lists only fields of the strict schema of each status, and no status the schema does not have', () => {
    for (const [status, fields] of Object.entries(TURN_BOOKKEEPING_FIELDS)) {
      const member = assistantTurnAnswerSchema.options.find((option) => 'shape' in option && option.shape.status.safeParse(status).success);
      expect(member).toBeDefined();
      const keys = member !== undefined && 'shape' in member ? Object.keys(member.shape) : [];
      expect([...fields].every((field) => keys.includes(field))).toBe(true);
    }
  });

  it('names no status that carries a subject, a read result, a citation, a list or a table', () => {
    const named = Object.keys(TURN_BOOKKEEPING_FIELDS);
    expect(named.sort()).toEqual(['cancelled', 'choice-invalid', 'confirmation-invalid', 'continue-invalid', 'summary-invalid', 'too-large', 'too-long']);
    for (const fields of Object.values(TURN_BOOKKEEPING_FIELDS)) expect(fields.every((field) => ['status', 'sentence', 'words', 'limit'].includes(field))).toBe(true);
  });
});
