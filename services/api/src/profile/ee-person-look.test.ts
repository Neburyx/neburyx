import { rmSync } from 'node:fs';
import { AGENT_RUN_ENDED_STATES, agentRunStartResponseSchema, agentRunStatusResponseSchema, aiNotesResponseSchema, entityViewKey, investigationResponseSchema, summaryResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AuditEvent, AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { DONE, ROUTE_TO_W1, SUMMARY } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';
import { memoryAppStore } from '../testing/app-store.js';
import { el, exportWebRoot } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const STARTED: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CHANGED = { status: 409, error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } };
/** Each change with what a fresh request of the person would be answered for it. */
const CHANGES: readonly (readonly [string, Principal | undefined, { readonly status: number; readonly error: object }])[] = [
  ['a grant on another source given', { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'other', viewSensitive: false }] }, CHANGED],
  ['the role changed', { ...STARTED, role: 'administrator' }, CHANGED],
  ['the person disabled', undefined, { status: 401, error: { code: 'UNAUTHENTICATED' } }],
];
const WITHDRAWN: Principal = { ...STARTED, grantsVersion: 2, grants: [] };
const NOT_A_ROUTE = 'I would rather talk about something else.';
/** A supported sentence that holds no value, so it stands for a person who is masked. */
const ANSWER_TEXT = 'Widget W-1 is listed.';
const ANSWER = JSON.stringify({ sentences: [{ text: ANSWER_TEXT, cites: ['r1'] }] });

/** The application with the AI features, one investigation of `demo` in it, and one person the test can change while a request runs. */
async function started(options: Pick<DeliveryRigOptions, 'env' | 'agent' | 'policy' | 'store' | 'answer' | 'recordsAfter'> = {}) {
  const person: { now: Principal | undefined } = { now: STARTED };
  const events: AuditEvent[] = [];
  const hooks: { onStored: (event: AuditEvent) => void; whileHeld: () => void } = { onStored: () => undefined, whileHeld: () => undefined };
  const sink: AuditSink = {
    record: (event) => {
      events.push(event);
      hooks.onStored(event);
      return Promise.resolve();
    },
  };
  const rig = await startDeliveryRig({ sink }, { policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(STARTED), current: () => Promise.resolve(person.now), again: () => Promise.resolve(person.now) }, auditMember: sink, queued: sink, whileHeld: () => hooks.whileHeld(), ...options });
  events.length = 0;
  /** Changes the person once the `nth` record of this action is stored, so between that call and the next one. */
  const changeAfter = (action: string, to: Principal | undefined, nth = 1): void => {
    let seen = 0;
    hooks.onStored = (event) => {
      if (event.action === action && ++seen >= nth) person.now = to;
    };
  };
  /** Changes the person as the save of a checked list takes the investigation's row. */
  const changeWhileHeld = (to: Principal | undefined): void => {
    hooks.whileHeld = () => void (person.now = to);
  };
  const of = (action: string): readonly AuditEvent[] => events.filter((event) => event.action === action);
  return { rig, person, events, changeAfter, changeWhileHeld, of, sent: () => rig.stub.bodies.length };
}
type Held = Awaited<ReturnType<typeof started>>;

const summary = (held: Held) => {
  held.rig.stub.script(SUMMARY);
  return held.rig.summary();
};
const turn = (held: Held, stream = false) => {
  held.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
  return held.rig.turn('Which accounts are shown?', {}, stream);
};
const question = (held: Held) => {
  held.rig.stub.script('{"intent":"widgetById","entities":{"id":"W-1"}}', ANSWER);
  return held.rig.post('/v1/ask', { sourceId: 'demo', question: 'Which widget is W-1?' });
};

const ASKS = [
  ['a case summary', summary],
  ['an assistant turn', turn],
  ['a question to Ask', question],
] as const;

describe.each(ASKS)('%s of a person whose access changed before the model was called', (_name, send) => {
  it.each(CHANGES)('sends the model nothing and answers no result with %s', async (_change, now, fresh) => {
    const held = await started();
    held.person.now = now;
    const answer = await send(held);
    expect(answer.statusCode, answer.body).toBe(fresh.status);
    expect(answer.json().error).toMatchObject(fresh.error);
    expect(held.sent()).toBe(0);
    await held.rig.stop();
  });

  it('answers a source lost since as one that is not there, with one denied event, and sends the model nothing', async () => {
    const held = await started();
    held.person.now = WITHDRAWN;
    const answer = await send(held);
    expect(answer.statusCode, answer.body).toBe(404);
    expect(held.sent()).toBe(0);
    // the reveal a summary asks for is refused to a masked person on its own event
    expect(held.events.filter((event) => event.result === 'denied' && event.action !== 'sensitive.access')).toHaveLength(1);
    await held.rig.stop();
  });

  it('is answered while nothing changed, so the refusals above can fail', async () => {
    const held = await started();
    const answer = await send(held);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(held.sent()).toBeGreaterThan(0);
    await held.rig.stop();
  });
});

describe('a case summary drafted for a person whose access changed before it was kept', () => {
  it('is kept under no key, so the same request drafts it again', async () => {
    const held = await started();
    const key = 'delivery-key-of-a-late-refusal';
    held.changeAfter('ai.case-summary.closed', CHANGES[1]?.[1]);
    held.rig.stub.script(SUMMARY);
    const refused = await held.rig.summary(key);
    expect(refused.statusCode, refused.body).toBe(409);
    held.changeAfter('none', STARTED);
    held.person.now = STARTED;
    held.rig.stub.script(SUMMARY);
    const again = await held.rig.summary(key);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.headers['idempotent-replay']).toBeUndefined();
    expect(held.sent()).toBe(2);
    await held.rig.stop();
  });
});

describe('a later model call of one request', () => {
  const change = CHANGES[1]?.[1];

  it('is not made for the second draft of a case summary', async () => {
    const held = await started();
    held.changeAfter('ai.case-summary', change);
    held.rig.stub.script('not a summary', SUMMARY);
    const answer = await held.rig.summary();
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    expect(held.of('ai.case-summary').length).toBe(1);
    expect(held.of('ai.case-summary.closed')).toEqual([expect.objectContaining({ result: 'refused', detail: { summary: expect.objectContaining({ outcome: 'access-changed' }) } })]);
    expect(answer.body).not.toContain('summaryToken');
    await held.rig.stop();
  });

  it('is not made for a question whose call failed and is tried again', async () => {
    const unchanged = await started({ env: { NEBURYX_ASK_MAX_RETRIES: '1' } });
    unchanged.rig.stub.failNext(1);
    expect((await question(unchanged)).statusCode).toBe(200);
    expect(unchanged.of('ask.classify').map((event) => event.result)).toEqual(['failed', 'success']);
    await unchanged.rig.stop();

    const held = await started({ env: { NEBURYX_ASK_MAX_RETRIES: '1' } });
    held.changeAfter('ask.classify', change);
    held.rig.stub.failNext(1);
    const answer = await question(held);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    expect(held.of('ask.question').map((event) => event.result)).toEqual(['refused']);
    await held.rig.stop();
  });

  const inView = { viewElementKeys: [entityViewKey(el('widget', 'W-1')), entityViewKey(el('widget', 'W-2'))] };
  const summaryStep = async (held: Held, ...first: string[]) => {
    held.rig.stub.script(ROUTE_TO_W1, ...first, '{"tool":"ai-summary","values":{}}', SUMMARY, DONE, ANSWER);
    return held.rig.turn('Which accounts are shown?', inView);
  };

  it('is not made for a case summary drafted as a step of a turn over a view it had read', async () => {
    const unchanged = await started();
    expect((await summaryStep(unchanged, '{"tool":"view","values":{}}')).statusCode).toBe(200);
    expect(unchanged.of('ai.case-summary.closed').map((event) => event.result)).toEqual(['success']);
    await unchanged.rig.stop();

    const held = await started();
    // the third call of the loop asks for the summary, whose own call is then the next one
    held.changeAfter('assistant.agent', change, 3);
    const answer = await summaryStep(held, '{"tool":"view","values":{}}');
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(4);
    expect(held.of('ai.case-summary')).toEqual([]);
    expect(held.of('ai.case-summary.closed')).toEqual([expect.objectContaining({ result: 'refused', detail: { summary: expect.objectContaining({ calls: 0, outcome: 'access-changed' }) } })]);
    await held.rig.stop();
  });

  it('starts no case summary as a step of a turn that would first have to read the view', async () => {
    const held = await started();
    held.changeAfter('assistant.agent', change, 2);
    const answer = await summaryStep(held);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(3);
    expect(held.of('ai.case-summary')).toEqual([]);
    expect(held.of('ai.case-summary.closed')).toEqual([]);
    await held.rig.stop();
  });

  it('is not made for the second try of the router', async () => {
    const held = await started();
    held.changeAfter('assistant.route', change);
    held.rig.stub.script(NOT_A_ROUTE, ROUTE_TO_W1, DONE, ANSWER);
    const answer = await held.rig.turn('Which accounts are shown?');
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    await held.rig.stop();
  });

  it.each([
    ['the step after the route', 'assistant.route', 1],
    ['the answer after that step', 'assistant.agent', 2],
  ])('is not made for %s of an assistant turn', async (_step, action, calls) => {
    const held = await started();
    held.changeAfter(action, change);
    const answer = await turn(held);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).not.toContain(ANSWER_TEXT);
    expect(held.sent()).toBe(calls);
    expect(held.of('assistant.turn.closed').map((event) => event.result)).not.toEqual(['success']);
    await held.rig.stop();
  });

  it.each([
    ['before the answer exists', 'assistant.route', 'failed'],
    ['as the turn is being closed', 'assistant.turn.closed', 'success'],
  ])('leaves a turn whose grant is withdrawn %s one closing event, and records the refusal under the read', async (_when, action, closed) => {
    const held = await started();
    held.changeAfter(action, WITHDRAWN);
    const answer = await turn(held);
    expect(answer.statusCode, answer.body).toBe(404);
    expect(held.of('assistant.turn.closed').map((event) => event.result)).toEqual([closed]);
    expect(held.events.filter((event) => event.result === 'denied').map((event) => event.action)).toEqual(['graph.read_refs']);
    await held.rig.stop();
  });

  it.each([
    ['the answer from the view', '{"route":"view"}'],
    ['the overview beside a refused verdict', '{"route":"refuse","cause":"verdict"}'],
  ])('is not made for %s, which is drafted while nothing changed', async (_path, route) => {
    const inView = { viewElementKeys: [entityViewKey(el('widget', 'W-1')), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1'])] };
    const unchanged = await started();
    unchanged.rig.stub.script(route, SUMMARY);
    const given = await unchanged.rig.turn('What is shown?', inView);
    expect(given.statusCode, given.body).toBe(200);
    expect(unchanged.sent()).toBeGreaterThan(1);
    await unchanged.rig.stop();

    const held = await started();
    held.changeAfter('assistant.route', change);
    held.rig.stub.script(route, SUMMARY);
    const answer = await held.rig.turn('What is shown?', inView);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    await held.rig.stop();
  });
});

describe('a case summary of a person whose access changed while the model was answering', () => {
  const change = CHANGES[1]?.[1];
  /** What the records hold of each draft once the queue of records has been written. */
  const draftsOf = (held: Held) => held.rig.summaryRuns.map((run) => ({ outcome: run.outcome, replies: run.callEnds.filter((end) => end.replyText !== undefined).length, removals: run.removals.length }));
  const repliesOfTurns = (held: Held): number => held.rig.turnRuns.flatMap((run) => run.callEnds).filter((end) => end.replyText !== undefined).length;
  const closedOf = (held: Held) => held.of('ai.case-summary.closed');
  const refused = [expect.objectContaining({ result: 'refused', detail: { summary: expect.objectContaining({ calls: 1, outcome: 'access-changed' }) } })];
  const inView = { viewElementKeys: [entityViewKey(el('widget', 'W-1')), entityViewKey(el('widget', 'W-2'))] };
  const summaryStep = (held: Held) => {
    held.rig.stub.script(ROUTE_TO_W1, '{"tool":"view","values":{}}', '{"tool":"ai-summary","values":{}}', SUMMARY, DONE, ANSWER);
    return held.rig.turn('Which accounts are shown?', inView);
  };

  it('keeps no reply and no draft, and records the draft as refused', async () => {
    const held = await started();
    // the event of the call is stored once the provider has answered and before the draft reads the answer
    held.changeAfter('ai.case-summary', change);
    const answer = await summary(held);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).not.toContain('summaryToken');
    expect(closedOf(held)).toEqual(refused);
    await held.rig.stop();
    expect(draftsOf(held)).toEqual([{ outcome: 'access-changed', replies: 0, removals: 0 }]);
  });

  it('keeps neither of the draft nor of the turn where the draft is a step of it', async () => {
    const held = await started();
    held.changeAfter('ai.case-summary', change);
    const answer = await summaryStep(held);
    expect(answer.statusCode, answer.body).toBe(409);
    // the draft's own call is the last one made: the route and three calls of the loop before it
    expect(held.sent()).toBe(5);
    expect(closedOf(held)).toEqual(refused);
    await held.rig.stop();
    expect(draftsOf(held)).toEqual([{ outcome: 'access-changed', replies: 0, removals: 0 }]);
    expect(repliesOfTurns(held)).toBe(0);
    expect(held.rig.threadsKept()).not.toContain('Which accounts are shown?');
  });

  it('keeps the replies of the draft and of the turn while nothing changed, those written after the answer was sent included', async () => {
    const held = await started();
    const answer = await summaryStep(held);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(held.sent()).toBeGreaterThan(5);
    await held.rig.stop();
    expect(draftsOf(held)).toEqual([{ outcome: 'ok', replies: 1, removals: 0 }]);
    expect(repliesOfTurns(held)).toBeGreaterThan(0);
    expect(held.rig.threadsKept()).toContain('Which accounts are shown?');
  });
});

describe('what the AI features keep of an investigation, for a person whose access changed while the request ran', () => {
  const change = CHANGES[1]?.[1];

  it('copies nothing of a draft into the AI notes, answering as a copy answers a lost right', async () => {
    const held = await started();
    const drafted = summaryResponseSchema.parse((await summary(held)).json());
    if (drafted.status !== 'ok') throw new Error('the summary was not drafted');
    const notes = async () => aiNotesResponseSchema.parse((await held.rig.get(held.rig.notesUrl)).json()).entries;
    const version = async () => investigationResponseSchema.parse((await held.rig.get(`/v1/investigations/${held.rig.investigationId}`)).json()).draft.version;
    const before = await version();
    held.person.now = change;
    held.events.length = 0;
    const refused = await held.rig.copy(drafted.summaryToken, before);
    held.person.now = STARTED;
    expect(refused.statusCode, refused.body).toBe(403);
    expect(held.events.filter((event) => event.result === 'denied').map((event) => event.action)).toEqual(['request.withheld']);
    expect([await version(), await notes()]).toEqual([before, []]);
    const given = await held.rig.copy(drafted.summaryToken, before);
    expect(given.statusCode, given.body).toBe(200);
    expect(await notes()).toHaveLength(1);
    await held.rig.stop();
  });

  it('saves no checked list and records no save, for a change between the reads of the save', async () => {
    const held = await started({ agent: true });
    const runs = `/v1/agent/investigations/${held.rig.investigationId}/runs`;
    const start = await held.rig.post(runs, { sourceId: 'demo', selection: [entityViewKey(el('widget', 'W-1'))] }, { 'idempotency-key': 'a-key-of-the-checked-run' });
    const { runId } = agentRunStartResponseSchema.parse(start.json());
    await vi.waitFor(async () => expect(AGENT_RUN_ENDED_STATES).toContain(agentRunStatusResponseSchema.parse((await held.rig.get(`${runs}/${runId}`)).json()).state), { timeout: 10_000, interval: 10 });
    const save = () => held.rig.post(`/v1/investigations/${held.rig.investigationId}/checked-lists`, { runId });
    held.events.length = 0;
    held.changeAfter('graph.read_refs', change);
    const refused = await save();
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(held.of('graph.read_refs').length).toBeGreaterThan(0);
    expect([held.rig.savedList(), held.of('checked-list.save')]).toEqual([undefined, []]);
    held.changeAfter('graph.read_refs', STARTED);
    held.person.now = STARTED;
    expect((await save()).statusCode).toBe(201);
    expect(held.rig.savedList()).toBeDefined();
    expect(held.of('checked-list.save').map((event) => event.result)).toEqual(['success']);
    await held.rig.stop();
  });

  it('saves no checked list for a change while the save waits for the row of the investigation', async () => {
    const held = await started({ agent: true });
    const runs = `/v1/agent/investigations/${held.rig.investigationId}/runs`;
    const start = await held.rig.post(runs, { sourceId: 'demo', selection: [entityViewKey(el('widget', 'W-1'))] }, { 'idempotency-key': 'a-key-of-the-waiting-save' });
    const { runId } = agentRunStartResponseSchema.parse(start.json());
    await vi.waitFor(async () => expect(AGENT_RUN_ENDED_STATES).toContain(agentRunStatusResponseSchema.parse((await held.rig.get(`${runs}/${runId}`)).json()).state), { timeout: 10_000, interval: 10 });
    held.events.length = 0;
    held.changeWhileHeld(change);
    const refused = await held.rig.post(`/v1/investigations/${held.rig.investigationId}/checked-lists`, { runId });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(held.rig.savedList()).toBeUndefined();
    expect(held.of('checked-list.save')).toEqual([]);
    await held.rig.stop();
  });

  it('copies no note for a change while the copy waits for the row of the investigation', async () => {
    const store = memoryAppStore();
    const append = store.appendAiNotes.bind(store);
    let waiting: (() => void) | undefined;
    store.appendAiNotes = (write) => {
      waiting?.();
      return append(write);
    };
    const held = await started({ store });
    const drafted = summaryResponseSchema.parse((await summary(held)).json());
    if (drafted.status !== 'ok') throw new Error('the summary was not drafted');
    const notes = async () => aiNotesResponseSchema.parse((await held.rig.get(held.rig.notesUrl)).json()).entries;
    const version = async () => investigationResponseSchema.parse((await held.rig.get(`/v1/investigations/${held.rig.investigationId}`)).json()).draft.version;
    const before = await version();
    waiting = () => void (held.person.now = change);
    held.events.length = 0;
    const refused = await held.rig.copy(drafted.summaryToken, before);
    waiting = undefined;
    held.person.now = STARTED;
    expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
    expect(held.events.filter((event) => event.result === 'denied').map((event) => event.action)).toEqual(['request.withheld']);
    expect([await version(), await notes()]).toEqual([before, []]);
    await held.rig.stop();
  });

  it('clears no thread', async () => {
    const held = await started();
    await turn(held);
    await held.rig.threadWritten(1);
    const kept = held.rig.threadsKept();
    const clear = () => held.rig.post(`/v1/assistant/investigations/${held.rig.investigationId}/thread/clear`, {});
    held.person.now = change;
    const refused = await clear();
    held.person.now = STARTED;
    expect(refused.statusCode, refused.body).toBe(409);
    expect(held.rig.threadsKept()).toBe(kept);
    expect((await clear()).statusCode).toBe(200);
    expect(held.rig.threadsKept()).not.toBe(kept);
    await held.rig.stop();
  });
});

describe('what is written after an answer was given, for a person who changed since', () => {
  const GIVEN = [
    ['an assistant turn', (held: Held) => turn(held)],
    ['a streamed assistant turn', (held: Held) => turn(held, true)],
    ['a case summary', summary],
  ] as const;

  describe.each(GIVEN)('by %s', (_name, send) => {
    it.each([...CHANGES.map(([change, now]) => [change, now] as const), ['the grant withdrawn', WITHDRAWN] as const])('is not kept, and no refusal is recorded, with %s', async (_change, now) => {
      let write: () => void = () => undefined;
      const held = await started({ recordsAfter: new Promise<void>((resolve) => (write = resolve)) });
      const answer = await send(held);
      expect(answer.statusCode, answer.body).toBe(200);
      const given = held.events.length;
      held.person.now = now;
      write();
      await held.rig.stop();
      const replies = [...held.rig.turnRuns, ...held.rig.summaryRuns].flatMap((run) => run.callEnds).filter((end) => end.replyText !== undefined);
      expect(replies).toEqual([]);
      expect(held.rig.threadsKept()).not.toContain('Which accounts are shown?');
      expect(held.events.slice(given)).toEqual([]);
    });
  });

  it('is kept while nothing changed, so the cases above can fail', async () => {
    let write: () => void = () => undefined;
    const held = await started({ recordsAfter: new Promise<void>((resolve) => (write = resolve)) });
    expect((await turn(held)).statusCode).toBe(200);
    write();
    await held.rig.stop();
    expect(held.rig.turnRuns.flatMap((run) => run.callEnds).some((end) => end.replyText !== undefined)).toBe(true);
    expect(held.rig.threadsKept()).toContain('Which accounts are shown?');
  });
});

describe('a streamed assistant turn', () => {
  it('delivers no answer to a person who changed after the last model call, which only the look at each delivery can catch', async () => {
    const held = await started();
    // the closing event is the last thing stored before the answer is written to the stream
    held.changeAfter('assistant.turn.closed', undefined);
    const answer = await turn(held, true);
    const lines = answer.body.trim().split('\n').map((line) => JSON.parse(line) as { readonly event: string; readonly code?: string });
    expect(lines.at(-1)).toMatchObject({ event: 'error', code: 'UNAUTHENTICATED' });
    expect(lines.filter((line) => line.event === 'answer')).toEqual([]);
    expect(lines.length).toBeGreaterThan(1);
    expect(answer.body).not.toContain(ANSWER_TEXT);
    expect(held.of('request.withheld')).toHaveLength(1);
    await held.rig.stop();
  });

  it.each([
    ['the route was chosen', 'assistant.route'],
    ['the first step', 'assistant.turn.step'],
  ])('closes the turn as refused, not as given up by the client, for a change found once %s', async (_when, action) => {
    const held = await started();
    held.changeAfter(action, CHANGES[1]?.[1]);
    const answer = await turn(held, true);
    expect(answer.body).not.toContain(ANSWER_TEXT);
    expect(held.of('assistant.turn.closed')).toEqual([expect.objectContaining({ result: 'refused', detail: { turn: expect.objectContaining({ outcome: 'refused', cause: 'read-access-changed' }) } })]);
    await held.rig.stop();
  });

  it('is given whole while nothing changed, so the refusal above can fail', async () => {
    const held = await started();
    const answer = await turn(held, true);
    expect(answer.body).toContain(ANSWER_TEXT);
    await held.rig.stop();
  });
});

describe('a policy that cannot decide on the source when a thread is cleared', () => {
  it.each([
    ['answers that it could not decide', { allowed: false, reason: 'policy-unavailable' }],
    ['answers in no shape at all', {}],
  ])('is a fault where the policy %s: the thread is kept and no refusal is recorded', async (_form, answer) => {
    const failing = { on: false };
    const base = createRolePolicy();
    const decide = base.decideSource as NonNullable<PolicyProvider['decideSource']>;
    const policy: PolicyProvider = { ...base, decideSource: (request) => (failing.on ? (Promise.resolve(answer) as ReturnType<typeof decide>) : decide(request)) };
    const held = await started({ policy });
    await turn(held);
    await held.rig.threadWritten(1);
    const kept = held.rig.threadsKept();
    const clear = () => held.rig.post(`/v1/assistant/investigations/${held.rig.investigationId}/thread/clear`, {});
    failing.on = true;
    held.events.length = 0;
    const refused = await clear();
    failing.on = false;
    expect(refused.statusCode, refused.body).toBe(500);
    expect(held.rig.threadsKept()).toBe(kept);
    expect(held.events.filter((event) => event.result === 'denied')).toEqual([]);
    expect((await clear()).statusCode).toBe(200);
    await held.rig.stop();
  });
});

describe('a question to Ask whose person changed while its answer was read from the source', () => {
  it.each(CHANGES)('records it as refused and its run as failed, never as complete, with %s', async (_change, now, fresh) => {
    let during: () => void = () => undefined;
    const held = await started({
      answer: (call) => {
        if (call.templateId === 'entity-load') during();
        return undefined;
      },
    });
    during = () => void (held.person.now = now);
    const answer = await question(held);
    expect(answer.statusCode, answer.body).toBe(fresh.status);
    expect(answer.json().error).toMatchObject(fresh.error);
    expect(held.of('ask.question').map((event) => event.result)).toEqual(['refused']);
    await held.rig.stop();
    expect(held.rig.askRuns).toEqual([expect.objectContaining({ outcome: 'failed', rowCount: 0 })]);
  });

  it('is recorded as complete while nothing changed, so the refusal above can fail', async () => {
    const held = await started();
    const answer = await question(held);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(held.of('ask.question').map((event) => event.result)).toEqual(['success']);
    await held.rig.stop();
    expect(held.rig.askRuns).toEqual([expect.objectContaining({ outcome: 'complete', rowCount: 1 })]);
  });
});
