import { rmSync } from 'node:fs';
import { askAnswerSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditSink, Principal } from '../seams/seams.js';
import { ANSWER, DONE, ROUTE_TO_W1 } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const STARTED: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CHANGED: Principal = { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'other', viewSensitive: false }] };
const QUESTIONS = {
  'an entity': '{"intent":"widgetById","entities":{"id":"W-1"}}',
  'a template': '{"intent":"sharedGadget","entities":{"id":"W-1"}}',
} as const;

/** The application with Ask and the assistant, and one person the test can change while a request runs. */
async function started() {
  const person: { now: Principal | undefined } = { now: STARTED };
  const events: AuditEvent[] = [];
  const hooks: { onStored: (event: AuditEvent) => void } = { onStored: () => undefined };
  const sink: AuditSink = {
    record: (event) => {
      events.push(event);
      hooks.onStored(event);
      return Promise.resolve();
    },
  };
  const look = () => Promise.resolve(person.now);
  const principals = { resolve: () => Promise.resolve(STARTED), current: look, again: look };
  const rig = await startDeliveryRig({ sink }, { policy: createRolePolicy(), principals, auditMember: sink, queued: sink });
  events.length = 0;
  const changeWhen = (stored: (event: AuditEvent) => boolean, to: Principal | undefined = CHANGED): void => {
    hooks.onStored = (event) => {
      if (stored(event)) person.now = to;
    };
  };
  const changeAfter = (action: string): void => changeWhen((event) => event.action === action);
  const signOutAfter = (action: string, nth = 1): void => {
    let seen = 0;
    hooks.onStored = (event) => {
      if (event.action === action && (seen += 1) === nth) person.now = undefined;
    };
  };
  const readsBefore = rig.executor.calls.length;
  // the reads of data: what the source's indexes are is read for no person
  return { rig, person, events, changeAfter, changeWhen, signOutAfter, reads: () => rig.executor.calls.slice(readsBefore).filter((call) => !call.cypher.startsWith('SHOW ')), of: (action: string) => events.filter((event) => event.action === action) };
}
type Held = Awaited<ReturnType<typeof started>>;

const ask = (held: Held, question: keyof typeof QUESTIONS) => {
  held.rig.stub.script(QUESTIONS[question]);
  return held.rig.ask('Which widget is W-1?');
};
const expectRefused = (held: Held, answer: Awaited<ReturnType<typeof ask>>, action: string) => {
  expect([answer.statusCode, answer.json()]).toMatchObject([409, { error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } }]);
  expect(held.of(action)).toEqual([expect.objectContaining({ result: 'refused', detail: expect.objectContaining({ askRun: expect.objectContaining({ cause: 'read-access-changed' }) }) })]);
};

describe.each(['an entity', 'a template'] as const)('a question to Ask about %s by a person whose access changed while the model chose', (question) => {
  it('reads nothing and records the question and its run as refused', async () => {
    const held = await started();
    held.changeAfter('ask.classify');
    expectRefused(held, await ask(held, question), 'ask.question');
    expect(held.reads()).toEqual([]);
    expect(held.rig.askRuns).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    await held.rig.stop();
  });

  it('reads and answers while nothing changed, so the refusal above can fail', async () => {
    const held = await started();
    expect((await ask(held, question)).statusCode).toBe(200);
    expect(held.reads()).not.toEqual([]);
    await held.rig.stop();
  });
});

describe('a continued question of a person whose access changed once it was planned', () => {
  it('reads nothing and records the continue and its run as refused', async () => {
    const held = await started();
    const stopped = askAnswerSchema.parse((await ask(held, 'a template')).json());
    const continueToken = 'answered' in stopped ? stopped.answered.continueToken : undefined;
    expect(continueToken).toBeDefined();
    const reads = held.reads().length;
    held.events.length = 0;
    held.rig.askRuns.length = 0;
    held.person.now = CHANGED;
    const answer = await held.rig.post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken });
    expectRefused(held, answer, 'ask.continue');
    expect(held.reads()).toHaveLength(reads);
    expect(held.rig.askRuns).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    await held.rig.stop();
  });
});

describe('the read of an assistant turn by a person whose access changed while the model chose', () => {
  it('is not made', async () => {
    const held = await started();
    held.changeAfter('assistant.route');
    held.rig.stub.script(ROUTE_TO_W1);
    const answer = await held.rig.turn('Which accounts are shown?');
    expect([answer.statusCode, answer.json()]).toMatchObject([409, { error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } }]);
    expect(held.reads()).toEqual([]);
    await held.rig.stop();
  });
});

describe.each([
  ['answered as one response', false],
  ['streamed', true],
])('an assistant turn, %s, of a person whose access changed after its last reply', (_name, stream) => {
  /** The loop asks the model three times: the change comes once the last of those calls is recorded, when only the closing of the turn is left. */
  const turn = async (change: boolean) => {
    const held = await started();
    let replies = 0;
    if (change) held.changeWhen((event) => event.action === 'assistant.agent' && (replies += 1) === 3);
    held.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
    const answer = await held.rig.turn('Which accounts are shown?', {}, stream);
    return { held, answer };
  };
  const refused = { error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } };

  it('is closed once, as failed, and keeps nothing in the thread', async () => {
    const { held, answer } = await turn(true);
    if (stream) expect(JSON.parse(answer.body.trim().split('\n').at(-1) ?? '')).toMatchObject({ event: 'error', ...refused.error });
    else expect([answer.statusCode, answer.json()]).toMatchObject([409, refused]);
    expect(held.of('assistant.turn.closed')).toEqual([expect.objectContaining({ result: 'failed', detail: expect.objectContaining({ turn: expect.objectContaining({ outcome: 'failed', failureKind: 'conflict', modelCalls: 4 }) }) })]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(held.rig.threadsKept()).not.toContain('questionHash');
    await held.rig.stop();
  });

  it('is kept in the thread while nothing changed, so the refusal above can fail', async () => {
    const { held, answer } = await turn(false);
    expect(answer.statusCode).toBe(200);
    await held.rig.threadWritten(1);
    expect(held.of('assistant.turn.closed')).toHaveLength(1);
    expect(held.rig.threadsKept()).toContain('questionHash');
    await held.rig.stop();
  });
});

describe('a person signed out or disabled while their request runs', () => {
  const gone = { error: { code: 'UNAUTHENTICATED' } };

  it.each(['an entity', 'a template'] as const)('has nothing read for a question to Ask about %s', async (question) => {
    const held = await started();
    held.signOutAfter('ask.classify');
    const answer = await ask(held, question);
    expect([answer.statusCode, answer.json()]).toMatchObject([401, gone]);
    expect(held.reads()).toEqual([]);
    expect(held.of('ask.question')).toEqual([expect.objectContaining({ result: 'refused', detail: expect.objectContaining({ askRun: expect.objectContaining({ cause: 'unauthenticated' }) }) })]);
    expect(held.rig.askRuns).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    await held.rig.stop();
  });

  it('has nothing read for a continued question', async () => {
    const held = await started();
    const stopped = askAnswerSchema.parse((await ask(held, 'a template')).json());
    const continueToken = 'answered' in stopped ? stopped.answered.continueToken : undefined;
    const reads = held.reads().length;
    held.person.now = undefined;
    const answer = await held.rig.post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken });
    expect([answer.statusCode, answer.json()]).toMatchObject([401, gone]);
    expect(held.reads()).toHaveLength(reads);
    await held.rig.stop();
  });

  it('has nothing read for an assistant turn', async () => {
    const held = await started();
    held.signOutAfter('assistant.route');
    held.rig.stub.script(ROUTE_TO_W1);
    const answer = await held.rig.turn('Which accounts are shown?');
    expect([answer.statusCode, answer.json()]).toMatchObject([401, gone]);
    expect(held.reads()).toEqual([]);
    await held.rig.stop();
  });

  it.each([
    ['answered as one response', false],
    ['streamed', true],
  ])('keeps nothing of an assistant turn, %s, after its last reply', async (_name, stream) => {
    const held = await started();
    held.signOutAfter('assistant.agent', 3);
    held.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
    const answer = await held.rig.turn('Which accounts are shown?', {}, stream);
    if (stream) expect(JSON.parse(answer.body.trim().split('\n').at(-1) ?? '')).toMatchObject({ event: 'error', code: 'UNAUTHENTICATED' });
    else expect([answer.statusCode, answer.json()]).toMatchObject([401, gone]);
    expect(held.of('assistant.turn.closed').map((event) => event.result)).toEqual(['failed']);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(held.rig.threadsKept()).not.toContain('questionHash');
    await held.rig.stop();
  });
});

describe('a question to Ask by a person whose grant was withdrawn once it was planned, the person of its arrival still able to read', () => {
  const withdrawn: Principal = { ...STARTED, grantsVersion: 2, grants: [] };
  const expectLost = (held: Held, answer: Awaited<ReturnType<typeof ask>>, action: string) => {
    expect([answer.statusCode, answer.json()]).toMatchObject([404, { error: { code: 'NOT_FOUND' } }]);
    expect(held.events.filter((event) => event.result === 'denied')).toHaveLength(1);
    expect(held.of(action).filter((event) => event.result !== 'denied')).toEqual([expect.objectContaining({ result: 'refused', detail: expect.objectContaining({ askRun: expect.objectContaining({ cause: 'not-found' }) }) })]);
    expect(held.rig.askRuns).toEqual([expect.objectContaining({ outcome: 'failed' })]);
  };

  it.each(['an entity', 'a template'] as const)('is a source that is not there, not an empty result, for %s', async (question) => {
    const held = await started();
    held.changeWhen((event) => event.action === 'ask.classify', withdrawn);
    const answer = await ask(held, question);
    expectLost(held, answer, 'ask.question');
    expect(held.reads()).toEqual([]);
    await held.rig.stop();
  });

  it('is a source that is not there for a continued question', async () => {
    const held = await started();
    const stopped = askAnswerSchema.parse((await ask(held, 'a template')).json());
    const continueToken = 'answered' in stopped ? stopped.answered.continueToken : undefined;
    const reads = held.reads().length;
    held.events.length = 0;
    held.rig.askRuns.length = 0;
    held.person.now = withdrawn;
    const answer = await held.rig.post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken });
    expectLost(held, answer, 'ask.continue');
    expect(held.reads()).toHaveLength(reads);
    await held.rig.stop();
  });
});
