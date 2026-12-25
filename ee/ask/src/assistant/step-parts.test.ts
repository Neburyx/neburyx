import { ASSISTANT_STEP_PHASES, assistantStepMembersSchema, type AskAnswer, type AuditEvent, type ExtensionRequest } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, VIEW_BODY, answerOf, downRecorder, heavyResult, ok, okResult, refusalOf, rig, routeAsk, type RigOptions } from '../testing/assistant-rig.js';
import { AUDIT_REFUSED_EVENT } from '../audit-refusal.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { STEP_PART_CLASS, isBookkeepingStep } from './step-classification.js';
import { STEP_PART_ACTION, bindStepDelivery, stepsOf } from './steps.js';

afterAll(removeAskFolders);

const SHARED = routeAsk('shared', { id: 'A-1' });
const DONE = ok('{"done":true}');
const sentences = (...list: { text: string; cites: string[] }[]) => ok(JSON.stringify({ sentences: list }));
const isPart = (event: AuditEvent): boolean => event.action === STEP_PART_ACTION;
const settle = async (): Promise<void> => {
  for (let step = 0; step < 30; step += 1) await new Promise((resolve) => setImmediate(resolve));
};
const loopOptions = (over: Partial<RigOptions> = {}): RigOptions => ({ reply: SHARED, step: () => DONE, answer: sentences({ text: 'Account A-1 is listed.', cites: ['r1'] }), run: () => ({ status: 'ok', result: okResult() }), ...over });

type Told = { name: string; members: Record<string, unknown> };

async function streamed(options: RigOptions, body: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  const t = await rig(options);
  const events: Told[] = [];
  const call = t.route.handler(t.request({ ...VIEW_BODY, ...body }, { emit: (name: string, members: unknown) => events.push({ name, members: members as Record<string, unknown> }), ...over }));
  const outcome = call.then(
    (answer) => ({ answer }),
    (error: unknown) => ({ error }),
  );
  return { t, events, call, outcome };
}
const phases = (events: Told[]): unknown[] => events.map((event) => event.members['phase']);

/** A request of a stub that only collects what is emitted, for the emitter alone. */
function stub(): { request: ExtensionRequest; told: Told[] } {
  const told: Told[] = [];
  const request = { principalId: 'p', principalRole: 'investigator', traceId: 't', emit: (name: string, members: unknown) => told.push({ name, members: members as Record<string, unknown> }) } as unknown as ExtensionRequest;
  return { request, told };
}

describe('the classification of the step parts', () => {
  it('lists every phase of the step schema, and the schema members are the ones reviewed', () => {
    expect(Object.keys(STEP_PART_CLASS).sort()).toEqual([...ASSISTANT_STEP_PHASES].sort());
    expect(Object.keys(assistantStepMembersSchema.shape).sort()).toEqual(['kind', 'label', 'n', 'phase', 'read', 'subject', 'tool']);
  });

  it.each([
    ['routing', true],
    ['reading-view', true],
    ['reading', false],
    ['read-done', false],
    ['answering', true],
  ] as const)('classifies the phase %s (bookkeeping: %s)', (phase, bookkeeping) => {
    expect(STEP_PART_CLASS[phase] === 'bookkeeping').toBe(bookkeeping);
    expect(isBookkeepingStep({ n: 1, phase })).toBe(bookkeeping);
  });

  it.each(['tool', 'label', 'subject', 'kind', 'read'])('does not take a bookkeeping phase that also names %s as bookkeeping', (member) => {
    for (const phase of ['routing', 'reading-view', 'answering']) expect(isBookkeepingStep({ n: 1, phase, [member]: 'x' })).toBe(false);
  });

  it('does not take a phase it does not know as bookkeeping', () => {
    expect(isBookkeepingStep({ n: 1, phase: 'thinking' })).toBe(false);
    expect(isBookkeepingStep({ n: 1 })).toBe(false);
  });
});

describe('the emitter of step parts', () => {
  it('sends no data-bearing part while its event is held, and sends it once the event is stored', async () => {
    const { request, told } = stub();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const stored: AuditEvent[] = [];
    bindStepDelivery(request, { durable: () => ({ record: (event) => (stored.push(event), held) }), scope: { id: 'inv-1', sourceId: 'demo' } });
    const steps = stepsOf(request);
    steps.reading('shared', undefined, { id: 'A-1' }, 'intent');
    steps.answering();
    await settle();
    expect(told).toEqual([]);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ action: STEP_PART_ACTION, result: 'success', sourceId: 'demo', investigationId: 'inv-1' });
    expect(stored[0]?.detail).toBeUndefined();
    release();
    await steps.settled();
    expect(told.map((event) => event.members['phase'])).toEqual(['reading', 'answering']);
  });

  it('withholds a data-bearing part and every later part, and throws AUDIT_UNAVAILABLE, when no writer is attached, and still sends a bookkeeping part before it', async () => {
    const { request, told } = stub();
    const steps = stepsOf(request);
    steps.routing();
    steps.reading('shared', undefined, { id: 'A-1' }, 'intent');
    steps.answering();
    await expect(steps.settled()).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(told.map((event) => event.members['phase'])).toEqual(['routing']);
  });

  it('sends a bookkeeping part with the writer down', async () => {
    const { request, told } = stub();
    bindStepDelivery(request, { durable: () => ({ record: () => Promise.reject(new Error('down')) }), scope: { id: 'inv-1', sourceId: 'demo' } });
    const steps = stepsOf(request);
    steps.routing();
    steps.readingView();
    steps.answering();
    await steps.settled();
    expect(told.map((event) => event.members['phase'])).toEqual(['routing', 'reading-view', 'answering']);
  });

  it('writes nothing for a request that is not streamed', async () => {
    const { request } = stub();
    const stored: AuditEvent[] = [];
    bindStepDelivery(request, { durable: () => ({ record: (event) => (stored.push(event), Promise.resolve()) }), scope: { id: 'inv-1', sourceId: 'demo' } });
    const plain = { ...request, emit: undefined } as ExtensionRequest;
    bindStepDelivery(plain, { durable: () => ({ record: (event) => (stored.push(event), Promise.resolve()) }), scope: { id: 'inv-1', sourceId: 'demo' } });
    const steps = stepsOf(plain);
    steps.reading('shared', undefined, undefined, 'intent');
    await steps.settled();
    expect(stored).toEqual([]);
  });
});

describe('a streamed turn through the route', () => {
  it('sends no read part while the acknowledgement of its event is held, then sends it, with one event for each data-bearing part', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { t, events, outcome } = await streamed(loopOptions({ sinkHolds: (event) => (isPart(event) ? held : undefined) }), { message: 'Show A-1' });
    await settle();
    expect(phases(events)).toEqual(['routing']);
    expect(t.events.filter(isPart)).toHaveLength(0);
    release();
    const done = await outcome;
    expect(done).toHaveProperty('answer');
    expect(phases(events)).toEqual(['routing', 'reading', 'read-done', 'answering']);
    expect(t.events.filter(isPart)).toHaveLength(2);
    expect(t.events.filter(isPart).every((event) => event.detail === undefined)).toBe(true);
  });

  it('refuses a continue turn whose first part cannot be stored, with no line at all', async () => {
    const r = await rig(loopOptions({ run: (continuing) => ({ status: 'ok', result: continuing ? okResult() : heavyResult() }), sinkRejects: isPart }));
    const first = await answerOf(r.route.handler(r.request({ ...BODY, message: 'Which accounts does A-1 share a device with?' })));
    if (first.status !== 'answered' || first.route !== 'ask' || !('answer' in first)) throw new Error('no heavy stop');
    const asked: AskAnswer = first.answer;
    if (!('answered' in asked)) throw new Error('no heavy stop');
    const token = asked.answered.continueToken;
    const events: Told[] = [];
    const body = { sourceId: 'demo', investigationId: 'inv-1', viewElementKeys: [], continue: { intent: 'shared', entities: { id: 'A-1' }, continueToken: token ?? '' } };
    const refused = await refusalOf(r.route.handler(r.request(body, { emit: (name: string, members: unknown) => events.push({ name, members: members as Record<string, unknown> }) })));
    expect(refused?.code).toBe('AUDIT_UNAVAILABLE');
    expect(events).toEqual([]);
  });

  it('withholds the first read part when the writer rejects, keeps the bookkeeping part before it, ends with the refusal and sends no later part', async () => {
    const { t, events, outcome } = await streamed(loopOptions({ sinkRejects: isPart }), { message: 'Show A-1' });
    const done = await outcome;
    expect(done).toHaveProperty('error');
    expect(done).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(phases(events)).toEqual(['routing']);
    expect(JSON.stringify(events)).not.toContain('shared');
    expect(t.events.filter(isPart)).toHaveLength(0);
  });

  it('keeps the parts already delivered when the writer fails at a later part, withholds that part and sends nothing after it', async () => {
    let parts = 0;
    const { events, outcome } = await streamed(loopOptions({ sinkRejects: (event) => isPart(event) && (parts += 1) > 1 }), { message: 'Show A-1' });
    const done = await outcome;
    expect(done).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(phases(events)).toEqual(['routing', 'reading']);
    expect(events.some((event) => event.members['phase'] === 'read-done' || event.members['phase'] === 'answering')).toBe(false);
  });

  it('sends the bookkeeping parts of a turn with a writer that only fails for data-bearing parts, and ends the turn', async () => {
    const { events, outcome } = await streamed({ view: sentences({ text: 'Account A-1 is in view.', cites: ['n1'] }), sinkRejects: isPart });
    const done = await outcome;
    expect(phases(events)).toEqual(['routing', 'reading-view', 'answering']);
    expect(done).toHaveProperty('answer');
  });

  it('withholds the answer and ends with the refusal when the closing event is rejected after the parts were sent', async () => {
    const { events, outcome } = await streamed({ view: sentences({ text: 'Account A-1 is in view.', cites: ['n1'] }), sinkRejects: (event) => event.action === 'assistant.turn.closed' });
    const done = await outcome;
    expect(done).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(phases(events)).toEqual(['routing', 'reading-view', 'answering']);
  });
});

describe('the refusal of a part is recorded once for the turn', () => {
  const lineOf = (down: ReturnType<typeof downRecorder>) => down.lines.filter((line) => line.event === AUDIT_REFUSED_EVENT);

  it('logs one line and attempts one row for a turn whose first part is refused, with the closing event stored', async () => {
    const down = downRecorder();
    const { outcome } = await streamed(loopOptions({ sinkRejects: isPart, refusals: down.refusals }), { message: 'Show A-1' });
    expect(await outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(lineOf(down)).toEqual([expect.objectContaining({ code: 'AUDIT_UNAVAILABLE', action: STEP_PART_ACTION })]);
    expect(down.attempts).toEqual([STEP_PART_ACTION]);
  });

  it('logs one line and attempts one row for a turn whose later part is refused', async () => {
    let parts = 0;
    const down = downRecorder();
    const { outcome } = await streamed(loopOptions({ sinkRejects: (event) => isPart(event) && (parts += 1) > 1, refusals: down.refusals }), { message: 'Show A-1' });
    expect(await outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(lineOf(down)).toHaveLength(1);
    expect(down.attempts).toHaveLength(1);
  });

  it('logs one line and attempts one row for a turn whose parts and closing event are both refused', async () => {
    const down = downRecorder();
    const { outcome } = await streamed(loopOptions({ sinkRejects: (event) => isPart(event) || event.action === 'assistant.turn.closed', refusals: down.refusals }), { message: 'Show A-1' });
    expect(await outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(lineOf(down)).toHaveLength(1);
    expect(down.attempts).toHaveLength(1);
  });
});

describe('a streamed confirmation resume through the route', () => {
  const byId = (id: string) => ok(JSON.stringify({ tool: 'byId', values: { id } }));
  /** A turn that waits for a confirmation, then resumed as a stream with its part events rejected from the first part or from the second. */
  async function resumed(rejected: 'first' | 'later') {
    let resuming = false;
    let parts = 0;
    let next = 0;
    const replies = [byId('A-2'), byId('A-9'), DONE];
    const run = (continuing: boolean, asked: unknown) => (JSON.stringify(asked).includes('A-9') && !continuing ? { status: 'ok' as const, result: heavyResult() } : { status: 'ok' as const, result: okResult() });
    const t = await rig({ reply: SHARED, step: () => replies[Math.min(next++, replies.length - 1)] ?? DONE, answer: sentences({ text: 'Account A-1 is listed.', cites: ['r1'] }), pending: createMemoryAssistantPendingStore(), run, sinkRejects: (event) => resuming && isPart(event) && (rejected === 'first' || (parts += 1) > 1) });
    const first = await answerOf(t.route.handler(t.request()));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    resuming = true;
    const events: Told[] = [];
    const outcome = await t.route.handler(t.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { emit: (name: string, members: unknown) => events.push({ name, members: members as Record<string, unknown> }) })).then(
      (answer) => ({ answer }),
      (error: unknown) => ({ error }),
    );
    return { events, outcome };
  }

  it('withholds the first data-bearing part and ends the resume with the refusal when its event is rejected', async () => {
    const { events, outcome } = await resumed('first');
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(events.some((event) => event.members['phase'] === 'reading' || event.members['phase'] === 'read-done')).toBe(false);
  });

  it('keeps the parts already sent and withholds the one whose event is rejected and every later one', async () => {
    const { events, outcome } = await resumed('later');
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(events.some((event) => event.members['phase'] === 'answering')).toBe(false);
  });
});
