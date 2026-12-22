import { randomUUID } from 'node:crypto';
import { entityViewKey } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../seams/seams.js';
import { startDeliveryRig, type DeliveryRig } from '../testing/ai-delivery-rig.js';

type Role = NonNullable<Principal['role']>;

const person = { id: randomUUID(), role: 'investigator' as Role, granted: true };
let unreadablePolicy = false;

const principal = (): Principal => ({ id: person.id, displayName: 'Synthetic Person', role: person.role, grants: person.granted ? [{ sourceId: 'demo', viewSensitive: false }] : [], grantsVersion: 0 });

let rig: DeliveryRig;
beforeAll(async () => {
  const roles = createRolePolicy();
  rig = await startDeliveryRig(
    { sink: { record: async () => undefined } },
    {
      agent: true,
      principals: { resolve: async () => principal() },
      policy: { authorizeSource: (request) => roles.authorizeSource(request), decidePerson: (request) => (unreadablePolicy ? Promise.reject(new Error('lookup failed')) : roles.decidePerson?.(request) ?? Promise.reject(new Error('no decision'))) },
    },
  );
});
afterAll(async () => {
  await rig.stop();
});
beforeEach(() => {
  person.role = 'investigator';
  person.granted = true;
  unreadablePolicy = false;
});

/** What a call did beyond its answer: the calls of the provider, the reads of the source, the stored runs and the audit events. */
function marks() {
  const before = { model: rig.stub.bodies.length, reads: rig.executor.calls.length, runs: rig.askRuns.length, events: rig.events.length };
  return () => ({ model: rig.stub.bodies.length - before.model, reads: rig.executor.calls.length - before.reads, runs: rig.askRuns.length - before.runs, events: rig.events.slice(before.events) });
}

async function expectRefused(call: () => Promise<{ statusCode: number; json: () => unknown }>): Promise<void> {
  const since = marks();
  const response = await call();
  expect(response.statusCode).toBe(403);
  expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'role-not-allowed' } } });
  const { events, ...done } = since();
  expect(done).toEqual({ model: 0, reads: 0, runs: 0 });
  expect(events).toEqual([expect.objectContaining({ actorId: person.id, actorRole: 'viewer', action: 'ai.route_refused', result: 'denied', detail: { reason: 'role-not-allowed' } })]);
}

const continueBody = { sourceId: 'demo', intent: 'widgetById', entities: { id: 'W-1' }, continueToken: 'a-token' };

describe('Ask and a role that may not use AI features', () => {
  it('answers an Investigator, so the refusals below are the role and nothing else', async () => {
    rig.stub.script('{"intent":"widgetById","entities":{"id":"W-1"}}', '{"sentences":[{"text":"Widget W-1 is listed.","cites":["r1"]}]}');
    const since = marks();
    const response = await rig.ask('Which widget is W-1?');
    expect(response.statusCode).toBe(200);
    expect(since().model).toBeGreaterThan(0);
  });

  it.each(['administrator', 'investigator'] as const)('lets the %s continue an answer as before', async (role) => {
    person.role = role;
    const response = await rig.post('/v1/ask/continue', continueBody);
    expect(response.json()).not.toMatchObject({ error: { code: 'ACCESS_DENIED' } });
  });

  it('refuses a Viewer a question before the provider or the source is reached, and records it as denied', async () => {
    person.role = 'viewer';
    await expectRefused(() => rig.ask('Which widget is W-1?'));
  });

  it('refuses a Viewer a continued answer the same way', async () => {
    person.role = 'viewer';
    await expectRefused(() => rig.post('/v1/ask/continue', continueBody));
  });

  it.each(['/v1/ask', '/v1/ask/continue'])('refuses a Viewer at %s before the body is judged', async (url) => {
    person.role = 'viewer';
    await expectRefused(() => rig.post(url, { nothing: 'that fits' }));
  });

  it('runs nothing when the person cannot be judged', async () => {
    unreadablePolicy = true;
    const since = marks();
    const response = await rig.ask('Which widget is W-1?');
    expect(response.statusCode).toBe(500);
    expect(since()).toMatchObject({ model: 0, reads: 0, runs: 0 });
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
    await expectRefused(() => rig.get(rig.notesUrl));
  });

  it('does not replay a stored draft to a person whose role changed', async () => {
    const replayKey = 'a-key-used-before-the-role-changed';
    rig.stub.script('{"sentences":[{"text":"The view holds one widget.","cites":["e1"]}]}');
    expect((await rig.summary(replayKey)).statusCode).toBe(200);
    person.role = 'viewer';
    await expectRefused(() => rig.summary(replayKey));
  });
});

describe('the Assistant and a role that may not use AI features', () => {
  const screeningUrl = () => `/v1/investigations/${rig.investigationId}/screenings/${randomUUID()}`;
  const calls: ReadonlyArray<readonly [string, () => Promise<{ statusCode: number; json: () => unknown }>]> = [
    ['a turn', () => rig.turn('What is in view?')],
    ['a streamed turn', () => rig.turn('What is in view?', {}, true)],
    ['a turn that fits no schema', () => rig.post('/v1/assistant/turns', { nothing: 'that fits' })],
    ['the read of a thread', () => rig.get(rig.threadUrl)],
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

  it('answers an Administrator and an Investigator as before', async () => {
    for (const role of ['investigator', 'administrator'] as const) {
      person.role = role;
      expect((await rig.get(rig.threadUrl)).statusCode).toBe(200);
      expect((await rig.get('/v1/assistant/threads')).statusCode).toBe(200);
      expect((await rig.post('/v1/assistant/threads/lookup', { investigationIds: [rig.investigationId] })).statusCode).toBe(200);
      expect((await rig.get(screeningUrl())).statusCode).toBe(404);
    }
  });

  it('keeps the chat of a person it refuses as it was', async () => {
    rig.stub.script('{"route":"refuse"}');
    await rig.turn('What is in view?');
    await rig.threadWritten(1);
    const before = (await rig.get(rig.threadUrl)).json();
    person.role = 'viewer';
    await expectRefused(() => rig.post(`${rig.threadUrl}/clear`, {}));
    person.role = 'investigator';
    expect((await rig.get(rig.threadUrl)).json()).toEqual(before);
  });
});

describe('the agent and a role that may not use AI features', () => {
  const run = randomUUID();
  const runs = () => `/v1/agent/investigations/${rig.investigationId}/runs`;
  const start = (key: string) => rig.post(runs(), { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': key });
  const calls: ReadonlyArray<readonly [string, () => Promise<{ statusCode: number; json: () => unknown }>]> = [
    ['the plan', () => rig.get('/v1/agent/plan')],
    ['a run start', () => start(`agent-start-${randomUUID()}`)],
    ['a run start that fits no schema', () => rig.post(runs(), { nothing: 'that fits' })],
    ['the status of a run', () => rig.get(`${runs()}/${run}`)],
    ['the result of a run', () => rig.get(`${runs()}/${run}/result`)],
    ['the waiting step of a run', () => rig.get(`${runs()}/${run}/continuation`)],
    ['a decision on a waiting step', () => rig.post(`${runs()}/${run}/continuation`, {})],
    ['the cancel of a run', () => rig.post(`${runs()}/${run}/cancel`, {})],
    ['the checked list of a run', () => rig.get(`${runs()}/${run}/checked-list`)],
    ['the save of a checked list', () => rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId: run })],
    ['the saved checked list', () => rig.get(`/v1/investigations/${rig.investigationId}/checked-list`)],
  ];

  it.each(calls)('refuses a Viewer %s, and changes no run', async (_label, call) => {
    person.role = 'viewer';
    const held = rig.agentRuns.rows.size;
    await expectRefused(call);
    expect(rig.agentRuns.rows.size).toBe(held);
  });

  it.each(calls)('refuses a Viewer without a grant for the source %s', async (_label, call) => {
    person.role = 'viewer';
    person.granted = false;
    await expectRefused(call);
  });

  it('does not replay a stored run start to a person whose role changed', async () => {
    const key = `agent-start-${randomUUID()}`;
    const first = await start(key);
    expect(first.statusCode).toBe(200);
    person.role = 'viewer';
    await expectRefused(() => start(key));
  });

  it.each(['administrator', 'investigator'] as const)('answers the %s as before', async (role) => {
    person.role = role;
    expect((await rig.get('/v1/agent/plan')).statusCode).toBe(200);
    expect((await rig.get(`${runs()}/${run}`)).statusCode).toBe(404);
  });
});
