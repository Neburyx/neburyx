import { randomUUID } from 'node:crypto';
import {
  AGENT_RUN_ENDED_STATES,
  agentRunStartResponseSchema,
  agentRunStatusResponseSchema,
  askAnswerSchema,
  assistantChatLookupResponseSchema,
  assistantThreadListResponseSchema,
  assistantThreadResponseSchema,
  deleteInvestigationResponseSchema,
  entityViewKey,
  errorResponseSchema,
  investigationResponseSchema,
  summaryResponseSchema,
  type AuditEvent,
} from '@neburyx/contracts';
import { runEventsOf, runTraceOf } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAuditQueue } from '../audit/queue.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { SUMMARY } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig, type DeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';

type Role = NonNullable<Principal['role']>;
type Answer = { readonly statusCode: number; readonly json: () => unknown; readonly headers: Readonly<Record<string, unknown>>; readonly body: string };
type Call = readonly [string, () => Promise<Answer>];

const person: { readonly id: string; role: Role; granted: boolean } = { id: randomUUID(), role: 'investigator', granted: true };
let unreadablePolicy = false;
/** A policy of its own may let a person save and not use AI features, which no built-in role does. */
let withoutAi = false;
let heldReads: { readonly released: Promise<void>; readonly entered: () => void } | undefined;
/** The policy takes the source away, after this many more decisions on it, while the grants of the person stay as they were. */
let refuseAfter: number | undefined;
const sourceTaken = (): boolean => refuseAfter !== undefined && refuseAfter-- <= 0;
/** What the extension wrote on its durable writer, the events of the runs among them. */
const durableEvents: AuditEvent[] = [];
let onDurable: ((event: AuditEvent) => void) | undefined;

const principal = (): Principal => ({ id: person.id, displayName: 'Synthetic Person', role: person.role, grants: person.granted ? [{ sourceId: 'demo', viewSensitive: false }] : [], grantsVersion: 0 });
const roles = createRolePolicy();
const policy: PolicyProvider = {
  authorizeSource: (request) => (sourceTaken() ? Promise.resolve({ allowed: false, reason: 'no-grant' }) : roles.authorizeSource(request)),
  decidePerson: async (request) => {
    if (unreadablePolicy) throw new Error('lookup failed');
    const decision = await roles.decidePerson?.(request);
    if (decision === undefined) throw new Error('no decision');
    return withoutAi && decision.allowed ? { ...decision, capabilities: decision.capabilities.filter((capability) => capability !== 'ai') } : decision;
  },
  decideSource: (request) => {
    if (sourceTaken()) return Promise.resolve({ allowed: false, reason: 'no-grant' });
    return unreadablePolicy ? Promise.reject(new Error('lookup failed')) : (roles.decideSource?.(request) ?? Promise.reject(new Error('no decision')));
  },
};
const answer = (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => {
  if (heldReads === undefined || call.templateId !== 'entity-load-many') return undefined;
  heldReads.entered();
  return heldReads.released.then(() => ({ status: 'rows', rows: [] }));
};

const start = (options: DeliveryRigOptions = {}) => startDeliveryRig({ sink: { record: async (event) => (durableEvents.push(event), onDurable?.(event), undefined) } }, { principals: { resolve: async () => principal() }, policy, answer, ...options });

let rig: DeliveryRig;
beforeAll(async () => {
  rig = await start({ agent: true });
});
afterAll(async () => {
  await rig.stop();
});
function asInvestigator(): void {
  person.role = 'investigator';
  person.granted = true;
  unreadablePolicy = false;
  withoutAi = false;
  heldReads = undefined;
  refuseAfter = undefined;
  onDurable = undefined;
}
beforeEach(asInvestigator);

function marks(of: DeliveryRig = rig) {
  const before = { model: of.stub.bodies.length, reads: of.executor.calls.length, runs: of.askRuns.length, lists: of.savedListCalls.length, events: of.events.length };
  return () => ({ model: of.stub.bodies.length - before.model, reads: of.executor.calls.length - before.reads, runs: of.askRuns.length - before.runs, lists: of.savedListCalls.length - before.lists, events: of.events.slice(before.events) });
}

const NOTHING = { model: 0, reads: 0, runs: 0, lists: 0 };

async function expectRefused(call: () => Promise<Answer>, of: DeliveryRig = rig): Promise<void> {
  const since = marks(of);
  const response = await call();
  expect(response.statusCode).toBe(403);
  expect((errorResponseSchema.parse(response.json()).error.details as { reason?: string } | undefined)?.reason).toBe('role-not-allowed');
  expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'role-not-allowed' } } });
  const { traceId } = errorResponseSchema.parse(response.json()).error;
  const { events, ...done } = since();
  expect(done).toEqual(NOTHING);
  expect(events).toEqual([{ actorId: person.id, actorRole: 'viewer', action: 'ai.route_refused', result: 'denied', traceId, detail: { reason: 'role-not-allowed' } }]);
}

const CLASSIFY_HEAVY = '{"intent":"sharedGadget","entities":{"id":"W-1"}}';

async function heavyContinuation(): Promise<Record<string, unknown>> {
  rig.stub.script(CLASSIFY_HEAVY);
  const stopped = askAnswerSchema.parse((await rig.ask('Which widgets share a gadget with W-1?')).json());
  const continueToken = 'answered' in stopped ? stopped.answered.continueToken : undefined;
  if (continueToken === undefined) throw new Error('the question was not stopped');
  return { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken };
}

const anyContinuation = { sourceId: 'demo', intent: 'widgetById', entities: { id: 'W-1' }, continueToken: 'a-token' };

describe('Ask and a role that may not use AI features', () => {
  it('answers an Investigator, so the refusals below are the role and nothing else', async () => {
    rig.stub.script('{"intent":"widgetById","entities":{"id":"W-1"}}', '{"sentences":[{"text":"Widget W-1 is listed.","cites":["r1"]}]}');
    const since = marks();
    const response = await rig.ask('Which widget is W-1?');
    expect(response.statusCode).toBe(200);
    expect(since().model).toBeGreaterThan(0);
  });

  it.each(['administrator', 'investigator'] as const)('lets the %s continue a heavy answer as before', async (role) => {
    person.role = role;
    expect((await rig.post('/v1/ask/continue', await heavyContinuation())).statusCode).toBe(200);
  });

  it('refuses a Viewer a question before the provider or the source is reached, and records it as denied', async () => {
    person.role = 'viewer';
    await expectRefused(() => rig.ask('Which widget is W-1?'));
  });

  it('refuses a Viewer a continued answer the same way, one whose token was made before the role changed included', async () => {
    const made = await heavyContinuation();
    person.role = 'viewer';
    await expectRefused(() => rig.post('/v1/ask/continue', made));
  });

  it.each(['/v1/ask', '/v1/ask/continue'])('refuses a Viewer at %s before the body is judged', async (url) => {
    person.role = 'viewer';
    await expectRefused(() => rig.post(url, { nothing: 'that fits' }));
  });

  it('refuses a Viewer without a grant for the source both routes', async () => {
    person.role = 'viewer';
    person.granted = false;
    await expectRefused(() => rig.ask('Which widget is W-1?'));
    await expectRefused(() => rig.post('/v1/ask/continue', anyContinuation));
  });

  it('runs nothing when the person cannot be judged', async () => {
    unreadablePolicy = true;
    const since = marks();
    const response = await rig.ask('Which widget is W-1?');
    expect(response.statusCode).toBe(500);
    expect(since()).toMatchObject(NOTHING);
  });

  it('answers a Viewer what the deployment offers, which is no AI feature', async () => {
    person.role = 'viewer';
    const since = marks();
    expect((await rig.get('/v1/ai/status')).statusCode).toBe(200);
    expect(since()).toEqual({ ...NOTHING, events: [] });
  });
});

describe('Ask, the assistant and the case summary for a person with no grant for the source', () => {
  async function expectNotThere(call: () => Promise<Answer>): Promise<void> {
    const since = marks();
    expect((await call()).statusCode).toBe(404);
    expect(since()).toMatchObject({ model: 0, reads: 0, runs: 0 });
  }

  it('answers a question as a source that is not there, before the model or the source is reached', async () => {
    person.granted = false;
    await expectNotThere(() => rig.ask('Which widget is W-1?'));
  });

  it('drafts no case summary', async () => {
    person.granted = false;
    await expectNotThere(() => rig.summary());
  });

  it('takes no assistant turn', async () => {
    person.granted = false;
    await expectNotThere(() => rig.turn('What is in view?'));
  });

  it('starts no run', async () => {
    person.granted = false;
    const since = marks();
    expect((await startRun(rig, `agent-start-${randomUUID()}`)).statusCode).toBe(503);
    expect(since()).toMatchObject({ model: 0, reads: 0 });
  });

  it('names the investigation in neither the list of chats nor the lookup', async () => {
    rig.stub.script('{"route":"refuse"}');
    expect((await rig.turn('What is in view?')).statusCode).toBe(200);
    /** Both answers, read as what they are: an error would name nothing and prove nothing. */
    const named = async (): Promise<readonly string[][]> => {
      const list = await rig.get('/v1/assistant/threads');
      const lookup = await rig.post('/v1/assistant/threads/lookup', { investigationIds: [rig.investigationId] });
      expect([list.statusCode, lookup.statusCode]).toEqual([200, 200]);
      return [assistantThreadListResponseSchema.parse(list.json()).items.map((item) => item.investigationId), assistantChatLookupResponseSchema.parse(lookup.json()).withChat];
    };
    await expect.poll(named).toEqual([[rig.investigationId], [rig.investigationId]]);
    person.granted = false;
    // the lengths, so that a failure reads the same whatever id the investigation drew: the list first, then the lookup
    expect((await named()).map((ids) => ids.length)).toEqual([0, 0]);
  });
});

describe('the AI case summary and a role that may not use AI features', () => {
  it('writes the draft for an Investigator, so the refusals below are the role and nothing else', async () => {
    rig.stub.script('{"sentences":[{"text":"The view holds one widget.","cites":["e1"]}]}');
    const since = marks();
    expect((await rig.summary()).statusCode).toBe(200);
    expect(since().model).toBeGreaterThan(0);
    expect((await rig.get(rig.notesUrl)).statusCode).toBe(200);
  });

  it('refuses a Viewer a draft, the copy to the notes and the notes, whatever the request holds', async () => {
    person.role = 'viewer';
    await expectRefused(() => rig.summary());
    await expectRefused(() => rig.copy('a-token', 1));
    await expectRefused(() => rig.post(rig.notesUrl, { nothing: 'that fits' }));
    await expectRefused(() => rig.get(rig.notesUrl));
    await expectRefused(() => rig.get(`/v1/investigations/${randomUUID()}/draft/ai-notes`));
  });

  it('refuses a Viewer without a grant for the source the same way', async () => {
    person.role = 'viewer';
    person.granted = false;
    await expectRefused(() => rig.summary());
    await expectRefused(() => rig.copy('a-token', 1));
    await expectRefused(() => rig.get(rig.notesUrl));
  });

  it('leaves the notes as they were when it refuses the copy of a draft made before the role changed', async () => {
    rig.stub.script(SUMMARY);
    const drafted = summaryResponseSchema.parse((await rig.summary()).json());
    if (drafted.status !== 'ok') throw new Error('the summary was not drafted');
    const before = (await rig.get(rig.notesUrl)).json();
    const { version } = investigationResponseSchema.parse((await rig.get(`/v1/investigations/${rig.investigationId}`)).json()).investigation;
    person.role = 'viewer';
    await expectRefused(() => rig.copy(drafted.summaryToken, version));
    person.role = 'investigator';
    expect((await rig.get(rig.notesUrl)).json()).toEqual(before);
    // the same copy by one who may does change them, so their staying the same was the refusal
    expect((await rig.copy(drafted.summaryToken, version)).statusCode).toBe(200);
    expect((await rig.get(rig.notesUrl)).json()).not.toEqual(before);
  });

  it('does not replay a stored draft to a person whose role changed', async () => {
    const replayKey = 'a-key-used-before-the-role-changed';
    rig.stub.script('{"sentences":[{"text":"The view holds one widget.","cites":["e1"]}]}');
    expect((await rig.summary(replayKey)).statusCode).toBe(200);
    person.role = 'viewer';
    await expectRefused(() => rig.summary(replayKey));
  });
});

const threadTurns = async (): Promise<number> => assistantThreadResponseSchema.parse((await rig.get(rig.threadUrl)).json()).turns.length;

/** Sends one turn the model refuses and waits for that turn to be in the thread: the records are written behind the answer. */
async function answeredTurnStored(): Promise<void> {
  const before = await threadTurns();
  rig.stub.script('{"route":"refuse"}');
  expect((await rig.turn('What is in view?')).statusCode).toBe(200);
  for (let wait = 0; wait < 200; wait += 1) {
    if ((await threadTurns()) > before) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the turn was not stored');
}

describe('the Assistant and a role that may not use AI features', () => {
  const screeningUrl = () => `/v1/investigations/${rig.investigationId}/screenings/${randomUUID()}`;
  const calls: readonly Call[] = [
    ['a turn', () => rig.turn('What is in view?')],
    ['a streamed turn', () => rig.turn('What is in view?', {}, true)],
    ['a turn that fits no schema', () => rig.post('/v1/assistant/turns', { nothing: 'that fits' })],
    ['the read of a thread', () => rig.get(rig.threadUrl)],
    ['the read of a thread at a path that fits no schema', () => rig.get('/v1/assistant/investigations/not-an-id/thread')],
    ['the clear of a thread', () => rig.post(`${rig.threadUrl}/clear`, {})],
    ['the list of chats', () => rig.get('/v1/assistant/threads')],
    ['the list of chats with a query that fits no schema', () => rig.get('/v1/assistant/threads?q=x&nothing=here')],
    ['the lookup of chats', () => rig.post('/v1/assistant/threads/lookup', { investigationIds: [rig.investigationId] })],
    ['the read of a screening', () => rig.get(screeningUrl())],
  ];

  it.each(calls)('refuses a Viewer %s', async (_label, call) => {
    person.role = 'viewer';
    await expectRefused(call);
  });

  it.each(calls)('refuses a Viewer without a grant for the source %s', async (_label, call) => {
    person.role = 'viewer';
    person.granted = false;
    await expectRefused(call);
  });

  it.each(['administrator', 'investigator'] as const)('answers the %s a turn, the thread, the chats and the clear as before', async (role) => {
    person.role = role;
    await answeredTurnStored();
    expect((await rig.get('/v1/assistant/threads')).statusCode).toBe(200);
    expect((await rig.post('/v1/assistant/threads/lookup', { investigationIds: [rig.investigationId] })).statusCode).toBe(200);
    expect((await rig.get(screeningUrl())).statusCode).toBe(404);
    expect((await rig.post(`${rig.threadUrl}/clear`, {})).statusCode).toBe(200);
    expect(await threadTurns()).toBe(0);
  });

  it('keeps the chat of a person it refuses as it was', async () => {
    await answeredTurnStored();
    const before = (await rig.get(rig.threadUrl)).json();
    person.role = 'viewer';
    await expectRefused(() => rig.post(`${rig.threadUrl}/clear`, {}));
    person.role = 'investigator';
    expect((await rig.get(rig.threadUrl)).json()).toEqual(before);
  });
});

describe('a source the person may no longer read', () => {
  async function actionOfRefusal(call: () => Promise<Answer>): Promise<string> {
    const since = marks();
    const { traceId } = errorResponseSchema.parse((await call()).json()).error;
    const refused = since().events.filter((event) => event.result === 'denied');
    expect(refused).toMatchObject([{ actorId: person.id, sourceId: 'demo', traceId }]);
    return refused[0]?.action ?? '';
  }

  it('is recorded under the action of the route that asked: a summary, a question and a turn each their own', async () => {
    person.granted = false;
    const actions: Record<string, string> = {};
    for (const [label, call] of [
      ['a summary', () => rig.summary()],
      ['a question', () => rig.ask('Which widget is W-1?')],
      ['a turn', () => rig.turn('What is in view?')],
    ] as const) actions[label] = await actionOfRefusal(call);
    expect(actions).toEqual({ 'a summary': 'ai.case-summary.read', 'a question': 'ask.question', 'a turn': 'assistant.turn.closed' });
  });
});

const runsUrl = (of: DeliveryRig) => `/v1/agent/investigations/${of.investigationId}/runs`;
const startRun = (of: DeliveryRig, key: string) => of.post(runsUrl(of), { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': key });
const stateOf = async (runId: string): Promise<string> => agentRunStatusResponseSchema.parse((await rig.get(`${runsUrl(rig)}/${runId}`)).json()).state;
const runIdOf = (response: Answer): string => agentRunStartResponseSchema.parse(response.json()).runId;

const ENDED: readonly string[] = AGENT_RUN_ENDED_STATES;

async function ended(runId: string): Promise<string> {
  for (let wait = 0; wait < 500; wait += 1) {
    const state = await stateOf(runId);
    if (ENDED.includes(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the run did not end');
}

const agentCalls = (runId: () => string): readonly Call[] => [
  ['the plan', () => rig.get('/v1/agent/plan')],
  ['a run start', () => startRun(rig, `agent-start-${randomUUID()}`)],
  ['a run start that fits no schema', () => rig.post(runsUrl(rig), { nothing: 'that fits' })],
  ['the status of a run', () => rig.get(`${runsUrl(rig)}/${runId()}`)],
  ['the result of a run', () => rig.get(`${runsUrl(rig)}/${runId()}/result`)],
  ['the waiting step of a run', () => rig.get(`${runsUrl(rig)}/${runId()}/continuation`)],
  ['a decision on a waiting step', () => rig.post(`${runsUrl(rig)}/${runId()}/continuation`, {})],
  ['the cancel of a run', () => rig.post(`${runsUrl(rig)}/${runId()}/cancel`, {})],
  ['the checked list of a run', () => rig.get(`${runsUrl(rig)}/${runId()}/checked-list`)],
  ['the save of a checked list', () => rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId: runId() })],
  ['the saved checked list', () => rig.get(`/v1/investigations/${rig.investigationId}/checked-list`)],
];

describe('the agent and a role that may not use AI features', () => {
  let finished = '';
  // a suite's setup runs before the reset of its first test
  beforeAll(async () => {
    asInvestigator();
    finished = runIdOf(await startRun(rig, `agent-start-${randomUUID()}`));
    await ended(finished);
    expect((await rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId: finished })).statusCode).toBe(201);
  });
  const held = () => structuredClone([...rig.agentRuns.rows.entries()]);

  it.each(agentCalls(() => finished))('refuses a Viewer %s, and changes no run', async (_label, call) => {
    person.role = 'viewer';
    const before = held();
    await expectRefused(call);
    expect(held()).toEqual(before);
  });

  it.each(agentCalls(() => finished))('refuses a Viewer without a grant for the source %s', async (_label, call) => {
    person.role = 'viewer';
    person.granted = false;
    await expectRefused(call);
  });

  it.each(['administrator', 'investigator'] as const)('answers the %s each of them as before', async (role) => {
    person.role = role;
    // a run is read by the role that made it: the record is bound to the policy the run was made under
    const own = runIdOf(await startRun(rig, `agent-start-${randomUUID()}`));
    await ended(own);
    const answers: Record<string, number> = {};
    for (const [label, call] of agentCalls(() => own)) {
      answers[label] = (await call()).statusCode;
      // a person has one run at a time: a run this loop starts ends before the next call
      for (const runId of rig.agentRuns.rows.keys()) await ended(runId);
    }
    expect(answers).toEqual({
      'the plan': 200,
      'a run start': 200,
      'a run start that fits no schema': 400,
      'the status of a run': 200,
      'the result of a run': 200,
      'the waiting step of a run': 409,
      'a decision on a waiting step': 400,
      'the cancel of a run': 200,
      'the checked list of a run': 200,
      'the save of a checked list': 201,
      'the saved checked list': 200,
    });
  });

  /** A run that waits for its owner's decision: a finished run's bindings, inserted again as a run and put into a wait. */
  async function waitingRun(): Promise<{ readonly runId: string; readonly waitId: string }> {
    const made = await rig.agentRuns.get(finished);
    if (made === undefined) throw new Error('the finished run is not there');
    const runId = randomUUID();
    const waitId = randomUUID();
    expect(await rig.agentRuns.insert({ ...made, id: runId })).toEqual({ status: 'inserted' });
    await rig.agentRuns.release(runId, made.ownerId);
    expect(await rig.agentRuns.enterWait(runId, made.ownerId, 60_000, { id: waitId, stepKey: 'run-patterns', tool: undefined, position: 0, maxReads: 1, readsLeft: 10 })).toBe(true);
    return { runId, waitId };
  }

  it('refuses a Viewer the decision on a run that waits, which the owner can then make', async () => {
    const { runId, waitId } = await waitingRun();
    const decide = () => rig.post(`${runsUrl(rig)}/${runId}/continuation`, { waitId, decision: 'confirm' });
    try {
      const before = held();
      person.role = 'viewer';
      await expectRefused(decide);
      expect(held()).toEqual(before);
      person.role = 'investigator';
      const made = await decide();
      expect(made.statusCode, made.body).toBe(202);
      expect(await rig.agentRuns.get(runId)).toMatchObject({ state: 'waiting', waitDecision: 'confirm' });
    } finally {
      // a run left waiting would be the person's one run in progress for every case after this
      rig.agentRuns.drop(runId);
    }
  });

  it('leaves a run that is going to go on when it refuses its cancel', async () => {
    let release: () => void = () => undefined;
    let entered: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const reading = new Promise<void>((resolve) => (entered = resolve));
    heldReads = { released, entered };
    try {
      const started = await startRun(rig, `agent-start-${randomUUID()}`);
      expect(started.statusCode).toBe(200);
      const runId = runIdOf(started);
      await reading;
      person.role = 'viewer';
      await expectRefused(() => rig.post(`${runsUrl(rig)}/${runId}/cancel`, {}));
      person.role = 'investigator';
      expect(await stateOf(runId)).toBe('running');
      release();
      expect(await ended(runId)).not.toBe('cancelled');
    } finally {
      release();
    }
  });

  it('records an element read refused during a run as that of the read, never as the end of the run, whose events still read', async () => {
    const refusedActions = new Set<string>();
    // taken away at each decision in turn once the run has said it started, so one of the runs is refused at its read of the elements
    for (let after = 0; after < 8; after += 1) {
      asInvestigator();
      onDurable = (event) => (event.action === 'agent.run.started' ? void (refuseAfter = after) : undefined);
      const runId = runIdOf(await startRun(rig, `agent-start-${randomUUID()}`));
      const ofRun = (events: readonly AuditEvent[]) => events.filter((event) => event.traceId === runTraceOf(runId));
      await expect.poll(() => ofRun(durableEvents).some((event) => event.action === 'agent.run.closed'), { timeout: 3_000 }).toBe(true);
      for (const event of ofRun(rig.events).filter((entry) => entry.result === 'denied')) refusedActions.add(event.action);
      const rows = ofRun([...durableEvents, ...rig.events]).filter((event) => event.action === 'agent.run.started' || event.action === 'agent.run.closed');
      expect(runEventsOf(runId, rows.map((event) => ({ action: event.action, detail: event.detail }))).closed).toBeDefined();
    }
    expect(refusedActions).toContain('graph.read_refs');
    expect(refusedActions).not.toContain('agent.run.closed');
  });

  it('does not replay a stored run start to a person whose role changed', async () => {
    const key = `agent-start-${randomUUID()}`;
    const first = await startRun(rig, key);
    expect(first.statusCode).toBe(200);
    await ended(runIdOf(first));
    person.role = 'viewer';
    await expectRefused(async () => {
      const again = await startRun(rig, key);
      expect(again.headers['idempotent-replay']).toBeUndefined();
      expect(again.body).not.toContain('runId');
      return again;
    });
  });

  it('tells a Viewer nothing of a saved checked list in the investigation, and reads no list for it', async () => {
    const url = `/v1/investigations/${rig.investigationId}`;
    expect((await rig.get(url)).json()).toMatchObject({ savedCheckedList: true });
    person.role = 'viewer';
    const since = marks();
    const read = await rig.get(url);
    expect(read.statusCode).toBe(200);
    expect(read.json()).not.toHaveProperty('savedCheckedList');
    expect(since().lists).toBe(0);
  });
});

describe('a deployment with the agent off and features switched off, and a role that may not use AI features', () => {
  let off: DeliveryRig;
  beforeAll(async () => {
    asInvestigator();
    off = await start({ features: { ask: true, summary: false, assistant: false } });
  });
  afterAll(async () => {
    await off.stop();
  });

  const calls: readonly Call[] = [
    ['the saved checked list', () => off.get(`/v1/investigations/${off.investigationId}/checked-list`)],
    ['a draft of the summary, which is off', () => off.summary()],
    ['the notes of the summary, which is off', () => off.get(off.notesUrl)],
    ['a turn of the Assistant, which is off', () => off.turn('What is in view?')],
    ['the chats of the Assistant, which is off', () => off.get('/v1/assistant/threads')],
  ];

  it.each(calls)('refuses a Viewer %s, for the role before the switch', async (_label, call) => {
    person.role = 'viewer';
    await expectRefused(call, off);
  });

  it('answers an Investigator for the switch, and reads the saved list', async () => {
    const since = marks(off);
    for (const [label, call] of calls.slice(1)) expect(errorResponseSchema.parse((await call()).json()).error.details, label).toEqual({ reason: 'ai-off' });
    expect((await off.get(`/v1/investigations/${off.investigationId}/checked-list`)).statusCode).toBe(404);
    expect(since().lists).toBeGreaterThan(0);
  });

  it.each([
    ['the person is a Viewer', 403, 'ACCESS_DENIED'],
    ['what the person may do cannot be read', 500, 'INTERNAL_ERROR'],
  ] as const)('refuses a restore and reads an investigation with nothing said of a saved list, and asks no list, where %s', async (where, status, code) => {
    const url = `/v1/investigations/${off.investigationId}`;
    const version = async () => investigationResponseSchema.parse((await off.get(url)).json()).investigation.version;
    const restore = (expectedVersion: number) => off.post(`${url}/restore`, { expectedVersion });
    expect((await off.get(url)).json()).toHaveProperty('savedCheckedList', false);
    const deleted = await off.app.inject({ method: 'DELETE', url, headers: { 'if-match': `"${await version()}"` } });
    expect(deleted.statusCode).toBe(200);
    const deletedVersion = deleteInvestigationResponseSchema.parse(deleted.json()).version;
    const lock = () => {
      if (where === 'the person is a Viewer') person.role = 'viewer';
      else unreadablePolicy = true;
    };
    lock();
    const since = marks(off);
    const refused = await restore(deletedVersion);
    expect(refused.statusCode).toBe(status);
    expect(refused.json()).toMatchObject({ error: { code } });
    expect(refused.body).not.toContain('savedCheckedList');
    expect(since().lists).toBe(0);
    asInvestigator();
    expect((await restore(deletedVersion)).statusCode).toBe(200);
    lock();
    const later = marks(off);
    const read = await off.get(url);
    // a Viewer still reads their own saved work; where the grant on its source cannot be decided, nothing of it is sent
    expect(read.statusCode).toBe(where === 'the person is a Viewer' ? 200 : 500);
    expect(read.body).not.toContain('savedCheckedList');
    expect(later().lists).toBe(0);
  });

  it('restores an investigation with nothing said of a saved list, and asks no list, for a person who may save but not use AI features', async () => {
    const url = `/v1/investigations/${off.investigationId}`;
    const before = investigationResponseSchema.parse((await off.get(url)).json()).investigation.version;
    const deleted = await off.app.inject({ method: 'DELETE', url, headers: { 'if-match': `"${before}"` } });
    expect(deleted.statusCode).toBe(200);
    withoutAi = true;
    const since = marks(off);
    const restored = await off.post(`${url}/restore`, { expectedVersion: deleteInvestigationResponseSchema.parse(deleted.json()).version });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).not.toHaveProperty('savedCheckedList');
    expect(since().lists).toBe(0);
  });
});

describe('a refusal whose event cannot be stored', () => {
  it('is still refused with nothing read or sent, and the event is counted as failed', async () => {
    const tried: AuditEvent[] = [];
    const queue = createAuditQueue({
      sinks: [{ name: 'store', sink: { record: (event) => (tried.push(event), Promise.reject(new Error('the store is down'))) } }],
      settings: { queueSize: 10, retryLimit: 0, retryWaitMs: 1, writeTimeoutMs: 1000 },
      logger: { warn: () => undefined },
    });
    const failing = await start({ auditMember: queue.sink });
    person.role = 'viewer';
    const before = queue.counts().failed;
    const since = marks(failing);
    const response = await failing.ask('Which widget is W-1?');
    expect(response.statusCode).toBe(403);
    expect(since()).toMatchObject(NOTHING);
    for (let wait = 0; wait < 200 && queue.counts().failed === before; wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(queue.counts().failed).toBe(before + 1);
    expect(tried.map((event) => event.action)).toContain('ai.route_refused');
    await failing.stop();
  });
});
