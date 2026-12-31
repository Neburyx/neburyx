import { ASSISTANT_CONFIRMATION_INVALID_SENTENCE, ASSISTANT_LIMIT_SENTENCES, ExtensionRefusal, askRunResultSchema, parseAuditDetail, type AssistantTurnAnswer } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';
import { removeAskFolders, hiddenBeside } from '../testing/ask-folder.js';
import { BODY, VIEW_BODY, answerOf, heavyResult, nodeOf, offerOf, ok, okResult, rig, routeAsk, sign, zeroResult, type Rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore, type MemoryAssistantPendingStore } from './pending-store.js';
import { openedPayload } from './plan-token.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';
import type { RecordJob, RecordQueue } from '@neburyx/contracts';
import { CONFIRMATION_ACTION } from './confirmation.js';
import { TURN_CLOSED_ACTION } from './turn-audit.js';

afterAll(removeAskFolders);

const SHARED = routeAsk('shared', { id: 'A-1' });
const DONE = ok('{"done":true}');
const byId = (id: string) => ok(JSON.stringify({ tool: 'byId', values: { id } }));
const GOOD = ok(JSON.stringify({ sentences: [{ text: 'Account A-1 and account A-2 are listed.', cites: ['r1', 'r2'] }] }));
const sequence = (...replies: FixtureReply[]) => {
  let next = 0;
  return () => replies[Math.min(next++, replies.length - 1)] ?? DONE;
};

/** The first read and every read made again as an `ok` result; the step `byId` of `A-9` is heavy until it is read as a continue. */
const runOf = (heavyFor = 'A-9') => (continuing: boolean, asked: unknown) => {
  const text = JSON.stringify(asked);
  return text.includes(heavyFor) && !continuing ? { status: 'ok' as const, result: heavyResult() } : { status: 'ok' as const, result: okResult() };
};

async function waiting(over: Partial<RigOptions> = {}) {
  const pending = createMemoryAssistantPendingStore();
  const opts: RigOptions = { reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf(), ...over };
  const r = await rig(opts);
  const first = await answerOf(r.route.handler(r.request()));
  if (first.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(first).slice(0, 200)}`);
  return { r, pending, first, opts };
}

const decide = (r: Rig, first: Extract<AssistantTurnAnswer, { status: 'confirmation' }>, decision: 'confirm' | 'skip' | 'cancel', over: Record<string, unknown> = {}) =>
  answerOf(r.route.handler(r.request({ ...BODY, ...over, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } })));

const agentCalls = (r: Rig): number => r.events.filter((event) => event.action === 'assistant.agent').length;
const events = (r: Rig) => r.events.filter((event) => event.action === CONFIRMATION_ACTION).map((event) => (event.detail as { turn: { cause: string; intent?: string } }).turn);
const closings = (r: Rig) => r.events.filter((event) => event.action === TURN_CLOSED_ACTION).map((event) => (event.detail as { turn: Record<string, unknown> }).turn);

describe('a heavy step of the loop waits for the analyst', () => {
  it('reads nothing of the step, makes no further model call, and answers with what it would read, the reads made so far and a signed plan with no token in it', async () => {
    const { r, first, pending } = await waiting();
    expect(first.step).toMatchObject({ tool: 'byId', kind: 'intent', subject: 'A-9', count: { quality: 'lowerBound' }, page: expect.any(Number) });
    expect(first.reads).toMatchObject([{ tool: 'shared', read: true }, { tool: 'byId', subject: 'A-2', read: true }]);
    // the first read, the second read and the read of the heavy step, which stopped at its count and read no page
    expect(r.runs).toHaveLength(3);
    expect(r.runs.filter((run) => (run.options as { continue?: boolean } | undefined)?.continue === true)).toHaveLength(0);
    expect(agentCalls(r)).toBe(3);
    expect(JSON.stringify(first)).not.toMatch(/continueToken|"result"/);
    expect([...pending.rows.values()]).toMatchObject([{ status: 'waiting', investigationId: BODY.investigationId, sourceId: BODY.sourceId }]);
    expect(closings(r)).toMatchObject([{ outcome: 'confirmation', route: 'ask' }]);
    expect(events(r)).toEqual([expect.objectContaining({ cause: 'shown', intent: 'byId' })]);
  });

  it('refuses to run a waiting step whose intent the person may no longer use', async () => {
    const { r, first } = await waiting();
    const hiddenTypes = () => (hiddenBeside({ entityTypes: ['widget'], relationshipTypes: [], names: ['widget'] }));
    const answer = await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { hiddenTypes })));
    expect(answer).toMatchObject({ status: 'confirmation-invalid' });
    expect(r.runs).toHaveLength(3);
  });

  it.each(['confirm', 'skip'] as const)('refuses to %s once a rule hides the intent of an earlier step, so its stored name reaches no read and no model call', async (decision) => {
    const naming = (entityType: string) => ({ parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType, stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } });
    const intents = { shared: naming('widget'), byId: naming('widget'), ofGizmo: naming('gizmo') };
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: SHARED, step: sequence(ok(JSON.stringify({ tool: 'ofGizmo', values: { id: 'Z-9' } })), byId('A-9'), DONE), answer: GOOD, pending, run: runOf(), intents });
    const under = (version: string, gone: readonly string[]) => ({ policyVersion: () => Promise.resolve(version), hiddenTypes: () => hiddenBeside({ entityTypes: gone, relationshipTypes: [], names: gone }) });
    const first = await answerOf(r.route.handler(r.request(BODY, under('investigator.g1.s0.m0', []))));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    expect(first.reads).toMatchObject([{ tool: 'shared' }, { tool: 'ofGizmo', read: true }]);
    const [reads, calls] = [r.runs.length, r.fixture.calls.length];
    const agents = agentCalls(r);

    const answer = await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } }, under('investigator.g1.s0.m0.r0123456789abcdef', ['gizmo']))));

    expect(answer).toEqual({ status: 'confirmation-invalid', sentence: ASSISTANT_CONFIRMATION_INVALID_SENTENCE });
    expect([r.runs.length, r.fixture.calls.length, agentCalls(r)]).toEqual([reads, calls, agents]);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'invalid-plan']);
  });

  it.each(['confirm', 'skip'] as const)('refuses to %s once a property of the source is newly marked, with no read, no model call and no value of the reads before it', async (decision) => {
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    const under = (version: string) => ({ policyVersion: () => Promise.resolve(version) });
    const first = await answerOf(r.route.handler(r.request(BODY, under('investigator.g1.s0.m1'))));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    const [reads, calls, recorded] = [r.runs.length, r.fixture.calls.length, r.events.length];

    const answer = await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } }, under('investigator.g1.s0.m1.p0123456789abcdef'))));

    expect(answer).toEqual({ status: 'confirmation-invalid', sentence: ASSISTANT_CONFIRMATION_INVALID_SENTENCE });
    expect([r.runs.length, r.fixture.calls.length]).toEqual([reads, calls]);
    expect(JSON.stringify([answer, r.events.slice(recorded)])).not.toMatch(/A-2|A-9/);
  });

  it.each([
    ['cannot be resolved', () => Promise.reject(new Error('down'))],
    ['is not stated by the host', undefined],
  ])('makes nothing wait, and is unavailable, when the version of the access to the source %s', async (_name, policyVersion) => {
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    const answer = await answerOf(r.route.handler(r.request(BODY, { policyVersion })));
    expect(answer).toMatchObject({ status: 'unavailable', kind: 'service' });
    expect(pending.rows.size).toBe(0);
  });

  it('fails a decision, with nothing read, when the version of the access to the source cannot be resolved', async () => {
    const { r, first, pending } = await waiting();
    const reads = r.runs.length;
    await expect(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { policyVersion: () => Promise.reject(new Error('down')) }))).rejects.toThrow('down');
    expect(r.runs).toHaveLength(reads);
    expect([...pending.rows.values()]).toMatchObject([{ status: 'waiting' }]);
  });

  it('keeps no value the person may not be told in the plan, and replays that step as not read', async () => {
    const template = { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } };
    const hiddenTypes = () => hiddenBeside({ entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'] });
    const entity = ok(JSON.stringify({ tool: 'entity', values: { entityType: 'gizmo', stableId: 'Z~9' } }));
    const read = runOf();
    const run = (continuing: boolean, asked: unknown) => (JSON.stringify(asked).includes('gizmo') ? { status: 'refused' as const, refusal: { code: 'NOT_FOUND' as const } } : read(continuing, asked));
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: SHARED, step: sequence(entity, byId('A-9'), DONE), answer: GOOD, pending, run, intents: { shared: template, byId: template } });
    const first = await answerOf(r.route.handler(r.request(BODY, { hiddenTypes })));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    const signed = openedPayload(sign, first.plan.split('.')[1] ?? '');
    expect(signed).toContain('"tool":"entity"');
    expect(signed).not.toMatch(/gizmo|Z~9/);
    const answer = await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { hiddenTypes })));
    expect(answer).toMatchObject({ status: 'answered', reads: expect.arrayContaining([{ tool: 'entity', kind: 'intent', read: false }]) });
    expect(JSON.stringify([first, answer])).not.toMatch(/gizmo|Z~9/);
  });

  it('waits for the analyst for a first read that is heavy, with the step it would read and nothing read', async () => {
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: routeAsk('shared', { id: 'A-9' }), step: sequence(DONE), answer: GOOD, pending, run: runOf() });
    const answer = await answerOf(r.route.handler(r.request()));
    expect(answer).toMatchObject({ status: 'confirmation', step: { tool: 'shared' } });
    expect(pending.rows.size).toBe(1);
  });

  it('stops the turn as unavailable, with nothing read and nothing waiting, when the store cannot be reached', async () => {
    const pending = createMemoryAssistantPendingStore();
    pending.failing = true;
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    expect(await answerOf(r.route.handler(r.request()))).toMatchObject({ status: 'unavailable', kind: 'service', readStarted: true });
    expect(r.runs).toHaveLength(3);
  });

  it('replaces the confirmation of a person with a new one, and drops it when the person sends another message', async () => {
    const { r, first, pending } = await waiting();
    await answerOf(r.route.handler(r.request({ ...BODY, message: 'something else' })));
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['dropped']);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'replaced']);
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'confirmation-invalid', sentence: ASSISTANT_CONFIRMATION_INVALID_SENTENCE });
  });

  it('audits a replaced confirmation with the investigation it was waiting in, not the one that replaced it', async () => {
    const { r } = await waiting({ step: sequence(byId('A-2'), byId('A-9'), byId('A-2'), byId('A-9')) });
    const second = await answerOf(r.route.handler(r.request({ ...BODY, investigationId: 'inv-2' })));
    expect(second.status).toBe('confirmation');
    const replaced = r.events.filter((event) => event.action === CONFIRMATION_ACTION && (event.detail as { turn: { cause: string } }).turn.cause === 'replaced');
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({ investigationId: BODY.investigationId, sourceId: BODY.sourceId });
    expect(JSON.stringify(replaced[0]?.detail)).not.toContain('intent');
  });

  it('lets a new message run when the store cannot be reached', async () => {
    const { r, pending } = await waiting();
    pending.failing = true;
    const answer = await answerOf(r.route.handler(r.request({ ...BODY, message: 'something else' })));
    expect(answer.status).not.toBe('unavailable');
  });
});

describe('a turn that fails for the type rules after it changed what waits', () => {
  const rulesFailure = () => Object.assign(new Error('the rules could not be read'), { rulesFailure: 'unread' });
  /** The source is readable when the turn starts and its rules cannot be read at its end. */
  const failingAtTheEnd = () => {
    let asked = 0;
    return {
      askSourceReadable: async () => {
        asked += 1;
        if (asked > 1) throw rulesFailure();
      },
    };
  };
  const twoHeavy = (continuing: boolean, asked: unknown) => (/A-8|A-9/.test(JSON.stringify(asked)) && !continuing ? { status: 'ok' as const, result: heavyResult() } : { status: 'ok' as const, result: okResult() });
  const rowsOf = (pending: ReturnType<typeof createMemoryAssistantPendingStore>) => [...pending.rows.values()].map((row) => [row.id, row.status]);

  it('lets the confirmed step wait again when the turn that confirmed it made another one wait and then failed', async () => {
    const { r, first, pending } = await waiting({ step: sequence(byId('A-2'), byId('A-9'), byId('A-8'), DONE), run: twoHeavy });
    await expect(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, failingAtTheEnd()))).rejects.toMatchObject({ rulesFailure: 'unread' });
    expect(rowsOf(pending)).toEqual([[first.pendingId, 'waiting']]);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'confirm', 'restored']);
    expect(await decide(r, first, 'cancel')).toEqual({ status: 'cancelled' });
  });

  it('lets the dropped step wait again when the turn of a new message fails', async () => {
    const { r, first, pending } = await waiting();
    await expect(r.route.handler(r.request({ ...BODY, message: 'something else' }, failingAtTheEnd()))).rejects.toMatchObject({ rulesFailure: 'unread' });
    expect(rowsOf(pending)).toEqual([[first.pendingId, 'waiting']]);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'replaced', 'restored']);
  });

  it('lets the dropped step wait again when the turn of a new message made another one wait and then failed', async () => {
    const { r, first, pending } = await waiting({ step: sequence(byId('A-2'), byId('A-9'), byId('A-8'), DONE), run: twoHeavy });
    await expect(r.route.handler(r.request({ ...BODY, message: 'something else' }, failingAtTheEnd()))).rejects.toMatchObject({ rulesFailure: 'unread' });
    expect(rowsOf(pending)).toEqual([[first.pendingId, 'waiting']]);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'replaced', 'restored']);
  });
});

describe('Confirm runs the step', () => {
  it('reads the earlier steps again, reads the step as one bounded page and goes on to the answer, as a turn of its own naming the one it resumes', async () => {
    const { r, first } = await waiting({ step: sequence(byId('A-2'), byId('A-9'), DONE) });
    const readsBefore = r.runs.length;
    const answer = await decide(r, first, 'confirm');
    expect(answer).toMatchObject({ status: 'answered', route: 'ask', steps: 3 });
    expect(r.runs.slice(readsBefore).map((run) => (run.options as { continue?: boolean } | undefined)?.continue === true)).toEqual([false, false, true]);
    const [, resumed] = closings(r);
    expect(resumed).toMatchObject({ outcome: 'answered', route: 'ask', resumes: expect.any(String) });
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'confirm']);
    const readEvents = r.events.filter((event) => (event.detail as { askRun?: { replay?: boolean } } | undefined)?.askRun?.replay === true);
    expect(readEvents).toHaveLength(2);
  });

  it('counts the confirmed step with its rows and, with the answer, names the reads in order', async () => {
    const { r, first } = await waiting();
    const answer = await decide(r, first, 'confirm');
    if (answer.status !== 'answered' || !('reads' in answer) || !('steps' in answer)) throw new Error('not a steps answer');
    expect(answer.reads.map((entry) => entry.tool)).toEqual(['shared', 'byId', 'byId']);
    expect(answer.steps).toBe(3);
  });

  it('runs a plan once when it is sent twice at the same time', async () => {
    const { r, first } = await waiting();
    const [one, two] = await Promise.all([decide(r, first, 'confirm'), decide(r, first, 'confirm')]);
    expect([one.status, two.status].sort()).toEqual(['answered', 'confirmation-invalid']);
    expect(r.runs.filter((run) => (run.options as { continue?: boolean } | undefined)?.continue === true)).toHaveLength(1);
  });

  it('holds in its plan tools, accepted values and counters, and none of what the reads returned', async () => {
    const { first } = await waiting();
    const [, payload = ''] = first.plan.split('.');
    const text = openedPayload(sign, payload);
    expect(text).not.toMatch(/Account|display|properties|continueToken|SENTINEL/);
    expect(JSON.parse(text)).toMatchObject({ steps: [{ tool: 'shared' }, { tool: 'byId', values: { id: 'A-2' } }], wait: { tool: 'byId', values: { id: 'A-9' } }, counters: { steps: 2, calls: 4 } });
  });

  it('never runs a plan twice: the second use is refused and audited as invalid', async () => {
    const { r, first } = await waiting();
    await decide(r, first, 'confirm');
    const runs = r.runs.length;
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'confirmation-invalid' });
    expect(await decide(r, first, 'skip')).toMatchObject({ status: 'confirmation-invalid' });
    expect(r.runs.length).toBe(runs);
    expect(events(r).filter((event) => event.cause === 'invalid-used')).toHaveLength(2);
  });

  it.each([
    ['steps', { loopSteps: 2 }, 'answered', 'steps'],
    ['rows', { loopRows: 1 }, 'answered', 'rows'],
    ['time', {}, 'limit', 'time'],
    ['calls', { maxCalls: 3 }, 'limit', 'calls'],
    ['input', { maxInputTokens: 20 }, 'limit', 'input'],
  ] as const)('reads nothing of the heavy step when the %s limit is spent at the moment of the decision, and a decision never lifts it', async (name, limits, status, limit) => {
    const pending = createMemoryAssistantPendingStore();
    const options: RigOptions = { reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf(), loopSteps: 4 };
    const r = await rig(options);
    const first = await answerOf(r.route.handler(r.request()));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const readsBefore = r.runs.length;
    // the settings are read when a limit is tested, so a limit seeded now is the limit the decision meets
    Object.assign(options, limits);
    const answer = await (async () => {
      if (name === 'time') r.expire();
      return decide(r, first, 'confirm');
    })();
    expect(r.runs.slice(readsBefore).some((run) => (run.options as { continue?: boolean } | undefined)?.continue === true)).toBe(false);
    expect(answer).toMatchObject(status === 'limit' ? { status: 'limit', limit } : { status: 'answered', stoppedAt: limit });
  });

  it('writes an over-ceiling step event for the heavy step the step limit refuses at the moment of the decision', async () => {
    const pending = createMemoryAssistantPendingStore();
    const options: RigOptions = { reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf(), loopSteps: 4 };
    const r = await rig(options);
    const first = await answerOf(r.route.handler(r.request()));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    Object.assign(options, { loopSteps: 2 });
    await decide(r, first, 'confirm');
    const refused = r.events.filter((event) => event.action === 'assistant.turn.step').map((event) => parseAuditDetail(event.detail).step).filter((step) => step?.outcome === 'over-ceiling');
    expect(refused).toMatchObject([{ ceiling: 'steps', tool: 'byId' }]);
  });
});

describe('Skip, Cancel and a confirmation that is no longer valid', () => {
  it('skips the step: it is read again nowhere, the earlier steps are, and the model is told only that the analyst skipped it', async () => {
    const { r, first } = await waiting();
    const readsBefore = r.runs.length;
    const answer = await decide(r, first, 'skip');
    expect(answer).toMatchObject({ status: 'answered', route: 'ask' });
    expect(r.runs.slice(readsBefore).every((run) => (run.options as { continue?: boolean } | undefined)?.continue !== true)).toBe(true);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'skip']);
  });

  it('cancels: nothing is read, not even the earlier steps, and the turn ends as cancelled', async () => {
    const { r, first, pending } = await waiting();
    const readsBefore = r.runs.length;
    expect(await decide(r, first, 'cancel')).toEqual({ status: 'cancelled' });
    expect(r.runs.length).toBe(readsBefore);
    expect(closings(r).at(-1)).toMatchObject({ outcome: 'cancelled' });
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['used']);
    expect(events(r).map((event) => event.cause)).toEqual(['shown', 'cancel']);
  });

  it.each([
    ['the message was changed', { message: 'another message' }, 'message'],
    ['the view was changed', { viewElementKeys: ['n9'] }, 'view'],
  ])('is refused when %s, and reads nothing', async (_name, over, cause) => {
    const { r, first } = await waiting();
    const readsBefore = r.runs.length;
    expect(await decide(r, first, 'confirm', over)).toMatchObject({ status: 'confirmation-invalid' });
    expect(r.runs.length).toBe(readsBefore);
    expect(events(r).at(-1)).toMatchObject({ cause: `invalid-${cause}` });
  });

  it('is refused for a plan that is altered, for a pending id that was never given, and for another person’s', async () => {
    const { r, first } = await waiting();
    const readsBefore = r.runs.length;
    const [expiry = '', payload = '', signature = ''] = first.plan.split('.');
    const altered = `${expiry}.${Buffer.from(JSON.stringify({ ...JSON.parse(openedPayload(sign, payload)), wait: { tool: 'byId', values: { id: 'A-1' } } })).toString('base64url')}.${signature}`;
    expect(await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: altered, decision: 'confirm' } })))).toMatchObject({ status: 'confirmation-invalid' });
    expect(await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: '0192f000-0000-7000-8000-000000000001', plan: first.plan, decision: 'confirm' } })))).toMatchObject({ status: 'confirmation-invalid' });
    expect(await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { principalId: 'someone-else' })))).toMatchObject({ status: 'confirmation-invalid' });
    expect(r.runs.length).toBe(readsBefore);
  });

  it('is refused when the confirmation has expired, and the expiry is found and audited at that moment', async () => {
    const { r, first, pending } = await waiting();
    r.clock.now += 15.5 * 60 * 1000;
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'confirmation-invalid' });
    expect(events(r).map((event) => event.cause)).toContain('expired');
    expect(pending.rows.size).toBe(0);
  });

  it('is refused with the fixed sentence when the store cannot be reached to claim it, and nothing is read', async () => {
    const { r, first, pending } = await waiting();
    pending.failing = true;
    const readsBefore = r.runs.length;
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'unavailable', readStarted: false });
    expect(r.runs.length).toBe(readsBefore);
  });
});

/** The capabilities that read the person's saved patterns, counted. */
const spiedPatterns = () => {
  const read = { list: 0, find: 0 };
  return { read, capabilities: { askPatterns: async () => ((read.list += 1), { offers: [], cut: false }), askPatternFind: async () => ((read.find += 1), undefined) } };
};

describe('a confirmation under other access than it was made under', () => {
  const made = { policyVersion: () => Promise.resolve('investigator.g1.s0.m0'), sourceIdentity: () => 'first-identity' };
  const changes = [
    ['another role', { ...made, policyVersion: () => Promise.resolve('viewer.g1.s0.m0') }],
    ['another grant of sensitive values', { ...made, policyVersion: () => Promise.resolve('investigator.g1.s1.m0') }],
    ['another masking by the policy', { ...made, policyVersion: () => Promise.resolve('investigator.g1.s0.m1') }],
    ['a removed source', { ...made, sourceIdentity: () => '' }],
    ['a re-pointed source', { ...made, sourceIdentity: () => 'second-identity' }],
  ] as const;
  const waitingSignedIn = async () => {
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    const first = await answerOf(r.route.handler(r.request(BODY, made)));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    const body = (decision: 'confirm' | 'skip' | 'cancel') => ({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } });
    return { r, pending, body };
  };

  it.each(changes.flatMap(([name, over]) => (['confirm', 'skip', 'cancel'] as const).map((decision) => [decision, name, over] as const)))('refuses %s under %s as no longer valid, with nothing read and the row left unused', async (decision, _name, over) => {
    const { r, pending, body } = await waitingSignedIn();
    const reads = [r.runs.length, r.elementReads.length, agentCalls(r)];
    const saved = spiedPatterns();
    expect(await answerOf(r.route.handler(r.request(body(decision), { ...over, ...saved.capabilities })))).toMatchObject({ status: 'confirmation-invalid' });
    expect([r.runs.length, r.elementReads.length, agentCalls(r)]).toEqual(reads);
    expect(saved.read).toEqual({ list: 0, find: 0 });
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['waiting']);
  });

  it('reads nothing and leaves the confirmation waiting when the access cannot be decided', async () => {
    const { r, pending, body } = await waitingSignedIn();
    const reads = [r.runs.length, r.elementReads.length, agentCalls(r), r.fixture.calls.length];
    const failing = { ...made, policyVersion: () => Promise.reject(new Error('no decision')) };
    await expect(r.route.handler(r.request(body('confirm'), failing))).rejects.toThrow('no decision');
    expect([r.runs.length, r.elementReads.length, agentCalls(r), r.fixture.calls.length]).toEqual(reads);
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['waiting']);
  });

  it.each([
    ['nothing changed', made],
    ['only the count of their grants moved', { ...made, policyVersion: () => Promise.resolve('investigator.g2.s0.m0') }],
  ])('runs the step as before when %s', async (_name, over) => {
    const { r, body } = await waitingSignedIn();
    const saved = spiedPatterns();
    expect(await answerOf(r.route.handler(r.request(body('confirm'), { ...over, ...saved.capabilities })))).toMatchObject({ status: 'answered', route: 'ask' });
    expect(saved.read).toEqual({ list: 1, find: 0 });
  });

  it.each(['confirm', 'skip', 'cancel'] as const)('reads no saved pattern to refuse %s of another person’s plan, an altered one or an expired one', async (decision) => {
    const { r, pending, body } = await waitingSignedIn();
    const sent = body(decision);
    const altered = { ...sent, confirmation: { ...sent.confirmation, plan: `${sent.confirmation.plan.slice(0, -1)}${sent.confirmation.plan.endsWith('0') ? '1' : '0'}` } };
    const saved = spiedPatterns();
    for (const [asked, over] of [[sent, { principalId: 'p-2' }], [altered, {}]] as const) {
      expect(await answerOf(r.route.handler(r.request(asked, { ...made, ...over, ...saved.capabilities })))).toMatchObject({ status: 'confirmation-invalid' });
    }
    r.clock.now += 24 * 60 * 60_000;
    expect(await answerOf(r.route.handler(r.request(sent, { ...made, ...saved.capabilities })))).toMatchObject({ status: 'confirmation-invalid' });
    expect(saved.read).toEqual({ list: 0, find: 0 });
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['waiting']);
  });

  it('reads no saved pattern to cancel', async () => {
    const { r, body } = await waitingSignedIn();
    const saved = spiedPatterns();
    await answerOf(r.route.handler(r.request(body('cancel'), { ...made, ...saved.capabilities })));
    expect(saved.read).toEqual({ list: 0, find: 0 });
  });
});

describe('the limits of a turn that goes on after a decision', () => {
  it('has the fixed sentences of the limits, none with a digit', () => {
    for (const sentence of Object.values(ASSISTANT_LIMIT_SENTENCES)) expect(sentence).not.toMatch(/\d/);
  });
});

type Run = NonNullable<RigOptions['run']>;
const readsOf = (answer: AssistantTurnAnswer) => (answer.status === 'answered' && 'reads' in answer ? (answer.reads ?? []) : []);
const GOOD_PLAIN = ok(JSON.stringify({ sentences: [{ text: 'Account Z-0 is listed.', cites: ['r1'] }] }));
const asks = (text: unknown, id: string): boolean => JSON.stringify(text).includes(`"${id}"`);
const continuing = (r: Rig) => r.runs.map((run) => (run.options as { continue?: boolean } | undefined)?.continue === true);
const bigResult = () =>
  askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 12, scope: 'rows' }, nodes: Array.from({ length: 12 }, (_, index) => nodeOf(`Z-${index}`)), edges: [], notices: [], warnings: [] } });

/** A turn that waits at a heavy step, whose reads then behave as `onReplay` says when they are read again (`seen` counts the reads of an id). */
async function replayed(onReplay: (seen: number, id: string, continuing: boolean) => ReturnType<Run>, over: Partial<RigOptions> = {}) {
  const seen = new Map<string, number>();
  const run: Run = (isContinue, asked) => {
    const id = ['A-1', 'A-2', 'A-9'].find((candidate) => asks(asked, candidate)) ?? 'A-1';
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    if (id === 'A-9') return isContinue ? { status: 'ok', result: okResult() } : { status: 'ok', result: heavyResult() };
    return count === 1 ? { status: 'ok', result: okResult() } : onReplay(count, id, isContinue);
  };
  return waiting({ run, ...over });
}

describe('a decision reads the earlier steps again, and meets what changed', () => {
  it('goes on over what the reads gave now, never over what they gave the first time', async () => {
    const { r, first } = await replayed(() => ({ status: 'ok', result: zeroResult() }));
    const answer = await decide(r, first, 'confirm');
    const reads = readsOf(answer);
    expect(reads[0]).toMatchObject({ tool: 'shared', rows: 0, quality: 'exact' });
  });

  it('does not read the heavy step when the replayed reads reach the rows of the turn, and answers over what was read with the limit named', async () => {
    const { r, first, opts } = await replayed(() => ({ status: 'ok', result: bigResult() }), { loopRows: 20, answer: GOOD_PLAIN });
    const before = r.runs.length;
    // the settings are read when a limit is tested: the replayed reads now hold more rows than the turn may read
    Object.assign(opts, { loopRows: 5 });
    const answer = await decide(r, first, 'confirm');
    expect(answer).toMatchObject({ status: 'answered', stoppedAt: 'rows' });
    expect(continuing(r).slice(before).some(Boolean)).toBe(false);
  });

  it('lists a replayed read that is now heavy as not read, reads no page of it, and goes on', async () => {
    const { r, first } = await replayed((_count, id) => ({ status: 'ok', result: id === 'A-2' ? heavyResult() : okResult() }));
    const answer = await decide(r, first, 'confirm');
    const reads = readsOf(answer);
    expect(reads.find((entry) => entry.tool === 'byId' && !entry.read)).toBeDefined();
    expect(reads.filter((entry) => entry.tool === 'byId' && entry.read)).toHaveLength(1);
  });

  it('lists a replayed read the gate refuses as not read, and goes on', async () => {
    const { r, first } = await replayed((_count, id) => {
      if (id === 'A-2') throw new ExtensionRefusal({ code: 'ASK_INTENT_INVALID' });
      return { status: 'ok', result: okResult() };
    });
    const answer = await decide(r, first, 'confirm');
    expect(readsOf(answer).find((entry) => entry.tool === 'byId' && !entry.read)).toBeDefined();
  });

  it('ends the decision as unavailable with a read started when the source fails during the replay, and the confirmation is used', async () => {
    const { r, first, pending } = await replayed((_count, id) => {
      if (id === 'A-2') throw new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
      return { status: 'ok', result: okResult() };
    });
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'unavailable', kind: 'source-unavailable', readStarted: true });
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['used']);
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'confirmation-invalid' });
  });

  it('reads a step the analyst confirmed as its one page when a later decision reads it again, and a second confirmation waits too', async () => {
    const pending = createMemoryAssistantPendingStore();
    const run: Run = (isContinue, asked) => (asks(asked, 'A-9') || asks(asked, 'A-8')) && !isContinue ? { status: 'ok', result: heavyResult() } : { status: 'ok', result: okResult() };
    const r = await rig({ reply: SHARED, step: sequence(byId('A-9'), byId('A-8'), DONE), answer: GOOD, pending, run });
    const about = { message: 'What do A-9 and A-8 share?' };
    const first = await answerOf(r.route.handler(r.request({ ...BODY, ...about })));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const second = await decide(r, first, 'confirm', about);
    if (second.status !== 'confirmation') throw new Error(`no second confirmation: ${JSON.stringify(second).slice(0, 160)}`);
    expect(second.reads.map((entry) => entry.tool)).toEqual(['shared', 'byId']);
    const before = r.runs.length;
    const done = await decide(r, second, 'confirm', about);
    expect(done).toMatchObject({ status: 'answered', route: 'ask' });
    // the first, the step confirmed before (as its one page), then the step now confirmed
    expect(continuing(r).slice(before)).toEqual([false, true, true]);
  });

  it('reads the view again from the keys that were sent when the turn began from the view, and goes on from it', async () => {
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: ok('{"route":"view"}'), step: sequence(ok('{"tool":"view","values":{}}'), byId('A-9'), DONE), answer: ok(JSON.stringify({ sentences: [{ text: 'Account A-1 and account A-2 are listed.', cites: ['n1', 'n2'] }] })), pending, run: runOf() });
    const first = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(first).slice(0, 160)}`);
    expect(first.reads).toMatchObject([{ tool: 'view', kind: 'view' }]);
    const readsBefore = r.elementReads.length;
    const answer = await answerOf(r.route.handler(r.request({ ...VIEW_BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } })));
    expect(answer).toMatchObject({ status: 'answered', route: 'view' });
    expect(r.elementReads.length - readsBefore).toBe(1);
  });

  it('does not count the time of the wait: a decision long after still has the time the turn had left', async () => {
    const { r, first } = await waiting({ totalTimeoutMs: 60_000 });
    r.clock.now += 10 * 60 * 1000;
    expect(await decide(r, first, 'confirm')).toMatchObject({ status: 'answered' });
  });
});

describe('a step that is no longer available is refused as invalid, and is never read as a skip', () => {
  it('refuses a plan whose tool the registry no longer offers, with nothing read and the row left unused', async () => {
    const { r, first, pending } = await waiting();
    const [expiry = '', payload = '', signature = ''] = first.plan.split('.');
    expect(expiry.length + payload.length + signature.length).toBeGreaterThan(0);
    // the folder loses the intent: a rig with no folder offers no tool at all
    const bare = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf(), noFolder: true });
    const readsBefore = bare.runs.length;
    expect(await decide(bare, first, 'confirm')).toMatchObject({ status: 'confirmation-invalid' });
    expect(bare.runs.length).toBe(readsBefore);
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['waiting']);
    expect(r.runs.length).toBeGreaterThan(0);
  });
});

describe('a turn whose first read was a saved pattern', () => {
  it('reads the pattern again under its own name when a decision is made, and lists it as a read of a pattern', async () => {
    const pending = createMemoryAssistantPendingStore();
    const pattern = offerOf('22222222-2222-4222-8222-222222222222', 'Mine');
    const r = await rig({ patterns: [pattern], reply: routeAsk('saved-pattern', { pattern: 'pat_1' }), step: sequence(byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    const first = await answerOf(r.route.handler(r.request()));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(first).slice(0, 200)}`);
    expect(first.reads[0]).toMatchObject({ kind: 'pattern', tool: 'Mine', read: true });
    const before = r.runs.length;
    const answer = await decide(r, first, 'confirm');
    expect(readsOf(answer)[0]).toMatchObject({ kind: 'pattern', tool: 'Mine', read: true });
    expect(r.runs.length - before).toBe(2);
  });
});

describe('a decision that cannot be made does not use the confirmation up', () => {
  it('answers that nothing was read, and leaves the confirmation waiting, when the turn has no loop', async () => {
    const { first, pending } = await waiting();
    const noLoop = await rig({ reply: SHARED, answer: GOOD, pending, run: runOf() });
    const answer = await decide(noLoop, first, 'confirm');
    expect(answer).toMatchObject({ status: 'unavailable', readStarted: false });
    expect([...pending.rows.values()].map((row) => row.status)).toEqual(['waiting']);
  });
});

describe('the label of a waiting intent', () => {
  const intents = { byId: { label: 'Account by id', parameters: ['id'], query: 'MATCH (n) WHERE n.id = $id RETURN n LIMIT 5' }, shared: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } } };

  it('is on the step the analyst is asked about and on its read, and the plan still names the id', async () => {
    const { first } = await waiting({ intents });
    expect(first.step).toMatchObject({ tool: 'byId', label: 'Account by id' });
    expect(first.reads[1]).toMatchObject({ tool: 'byId', label: 'Account by id' });
    expect(first.reads[0]).not.toHaveProperty('label');
    expect(first.plan).not.toContain('Account by id');
  });
});

describe('the steps a streamed decision reports', () => {
  it('says a read for each earlier step it reads again and for the step it runs, then answering, with no routing', async () => {
    const { r, first } = await waiting();
    const events: { name: string; members: Record<string, unknown> }[] = [];
    const answer = await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { emit: (name: string, members: unknown) => events.push({ name, members: members as Record<string, unknown> }) })));
    expect(answer).toMatchObject({ status: 'answered' });
    const phases = events.map((event) => event.members['phase']);
    expect(phases).not.toContain('routing');
    expect(phases.at(-1)).toBe('answering');
    expect(events.filter((event) => event.members['phase'] === 'reading').map((event) => event.members['tool'])).toEqual(['shared', 'byId', 'byId']);
  });

  it('says a read and an answering for a skip, never routing', async () => {
    const { r, first } = await waiting();
    const events: Record<string, unknown>[] = [];
    await answerOf(r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'skip' } }, { emit: (_name: string, members: unknown) => events.push(members as Record<string, unknown>) })));
    expect(events.map((event) => event['phase'])).not.toContain('routing');
    expect(events.at(-1)?.['phase']).toBe('answering');
  });
});

describe('a plan that waits for a decision and the selection on the canvas', () => {
  it('is valid for a decision sent after the selection changed, because the plan is bound to the view and holds no selection', async () => {
    const pending = createMemoryAssistantPendingStore();
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    const first = await answerOf(r.route.handler(r.request({ ...BODY, selectionKeys: [BODY.viewElementKeys[0] ?? ''] })));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const decided = await decide(r, first, 'skip');
    expect(decided).not.toMatchObject({ status: 'confirmation-invalid' });
  });
});

describe('the text a decision keeps in the thread', () => {
  const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
  const PERSON = '0192f000-0000-7000-8000-000000000001';
  const BASE = { ...BODY, investigationId: INVESTIGATION };
  const immediate: RecordQueue = { enqueue: (job: RecordJob) => void job.write().catch(() => undefined) };
  const drain = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  const heldIn = (threads: ReturnType<typeof createMemoryAssistantThreadStore>) => [...threads.threads.values()].flatMap((thread) => thread.turns);
  async function waitingIn(threads: ReturnType<typeof createMemoryAssistantThreadStore>, over: Partial<RigOptions> = {}) {
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending: createMemoryAssistantPendingStore(), run: runOf(), threadStore: threads, records: immediate, ...over });
    const first = await answerOf(r.route.handler(r.request(BASE, { principalId: PERSON })));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    await drain();
    return { r, first };
  }
  const decideIn = (r: Rig, first: Extract<AssistantTurnAnswer, { status: 'confirmation' }>, decision: 'confirm' | 'cancel') => answerOf(r.route.handler(r.request({ ...BASE, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } }, { principalId: PERSON })));

  it('keeps, in the resumed turn, a sentence that states a hidden name, as one that states a name nothing declares', async () => {
    for (const name of ['listed', 'doodad']) {
      const threads = createMemoryAssistantThreadStore();
      // both intents are template intents: a file query is not offered to a person with anything hidden
      const template = { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } };
      const { r, first } = await waitingIn(threads, { intents: { shared: template, byId: template } });
      const hiddenTypes = () => (hiddenBeside({ entityTypes: [], relationshipTypes: [], names: [name] }));
      const answer = await answerOf(r.route.handler(r.request({ ...BASE, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { principalId: PERSON, hiddenTypes })));
      expect(JSON.stringify(answer), name).toContain('A-2 are listed');
    }
  });

  const waitingOverEarlierTurns = async () => {
    const threads = createMemoryAssistantThreadStore();
    await threads.append({ id: crypto.randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'view', outcome: 'answered', questionHash: 'a'.repeat(64), entities: [], citationRefs: [], steps: 0, question: 'What is listed?', maskOn: false, sensitivityVersion: 'sv1:a' }, 0);
    const template = { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } };
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending: createMemoryAssistantPendingStore(), run: runOf(), threadStore: threads, records: immediate, intents: { shared: template, byId: template } });
    // a signed-in person, so what an earlier turn cites is checked again before its question is read
    const signedIn = { principalId: PERSON, policyVersion: () => Promise.resolve('investigator.g1.s0.m0'), checkStored: () => Promise.resolve({ restricted: false, sourceChanged: false, copies: [] }) };
    const first = await answerOf(r.route.handler(r.request(BASE, signedIn)));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    await drain();
    const [calls, reads] = [agentCalls(r), r.runs.length];
    const confirm = { ...BASE, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } };
    const checkStored = () => Promise.reject(new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' }));
    return { r, signedIn, confirm, calls, reads, refused: { ...signedIn, checkStored } };
  };

  it('ends a confirmation as refused when the elements of the thread are refused, for a person nothing is hidden from', async () => {
    const { r, confirm, calls, reads, refused } = await waitingOverEarlierTurns();
    await expect(r.route.handler(r.request(confirm, refused))).rejects.toMatchObject({ code: 'CONFLICT', reason: 'read-access-changed' });
    expect(agentCalls(r)).toBe(calls);
    expect(r.runs).toHaveLength(reads);
  });

  it('keeps no text for the waiting turn, the typed question and the answer for the resumed turn when it is kept, and nothing for a cancelled decision', async () => {
    const threads = createMemoryAssistantThreadStore();
    const { r, first } = await waitingIn(threads);
    const [waitingTurn] = heldIn(threads);
    expect(waitingTurn).toMatchObject({ outcome: 'waiting' });
    expect(waitingTurn).not.toHaveProperty('question');
    expect(waitingTurn).not.toHaveProperty('answer');
    expect((await decideIn(r, first, 'confirm')).status).toBe('answered');
    await drain();
    const kept = heldIn(threads).at(-1);
    expect(kept).toMatchObject({ outcome: 'answered', maskOn: false, question: BODY.message });
    expect(kept?.answer?.blocks[0]).toMatchObject({ kind: 'sentences' });
    const before = heldIn(threads).length;
    const other = await waitingIn(threads);
    await decideIn(other.r, other.first, 'cancel');
    await drain();
    expect(heldIn(threads).slice(before).filter((turn) => turn.question !== undefined || turn.answer !== undefined)).toEqual([]);
  });
});

describe('what a decision still names', () => {
  const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
  const PERSON = '0192f000-0000-7000-8000-000000000001';
  const BASE = { ...BODY, investigationId: INVESTIGATION, message: 'Who else?' };
  const heavyOn = (ids: RegExp): NonNullable<RigOptions['run']> => (continuing, asked) => ({ status: 'ok', result: !continuing && ids.test(JSON.stringify(asked)) ? heavyResult() : okResult() });
  const send = (r: Rig, body: Record<string, unknown>) => answerOf(r.route.handler(r.request({ ...BASE, ...body }, { principalId: PERSON })));
  const confirmed = async (r: Rig) => {
    const first = await send(r, {});
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    return send(r, { confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } });
  };

  it('offers a second heavy read on an element of the thread after the first was confirmed', async () => {
    const threads = createMemoryAssistantThreadStore();
    const cited = ['A-7', 'A-8'].map((stableId) => ({ sourceId: 'demo', entityType: 'widget', stableId }));
    await threads.append({ id: crypto.randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), intent: 'byId', entities: [], citationRefs: cited, steps: 1 }, await threads.epoch(INVESTIGATION, PERSON));
    const r = await rig({ reply: SHARED, step: sequence(byId('A-7'), byId('A-8'), DONE), answer: GOOD, pending: createMemoryAssistantPendingStore(), run: heavyOn(/"A-[78]"/), threadStore: threads, readNodes: (refs) => refs.entities.map((entity) => nodeOf(entity.stableId)) });
    expect(await confirmed(r)).toMatchObject({ status: 'confirmation', step: { tool: 'byId', subject: 'A-8' } });
  });

  /** A turn that waits, in a thread that holds elements, whose read of them a case can make fail. */
  const overThread = async (fails: (r: Rig, signal: AbortSignal | undefined) => Error | undefined) => {
    const threads = createMemoryAssistantThreadStore();
    const cited = ['A-7', 'A-8'].map((stableId) => ({ sourceId: 'demo', entityType: 'widget', stableId }));
    await threads.append({ id: crypto.randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), intent: 'byId', entities: [], citationRefs: cited, steps: 1 }, await threads.epoch(INVESTIGATION, PERSON));
    let down = false;
    const r: Rig = await rig({ reply: SHARED, step: sequence(byId('A-7'), DONE), answer: GOOD, pending: createMemoryAssistantPendingStore(), run: heavyOn(/"A-7"/), threadStore: threads, readNodes: (refs) => refs.entities.map((ref) => nodeOf(ref.stableId)), elementsHold: (_count, signal) => {
      const error = down ? fails(r, signal) : undefined;
      return error === undefined ? Promise.resolve() : Promise.reject(error);
    } });
    const first = await send(r, {});
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${first.status}`);
    down = true;
    return { r, decideIt: () => send(r, { confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }) };
  };
  const unreachable = () => new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });

  it('ends at the time limit, not as unavailable, when the time is used up and the thread holds elements', async () => {
    const { r, decideIt } = await overThread((_r, signal) => (signal?.aborted === true ? unreachable() : undefined));
    r.expire();
    expect(await decideIt()).toMatchObject({ status: 'limit', limit: 'time' });
  });

  it('runs the confirmed step when the elements of the thread cannot be read', async () => {
    const { r, decideIt } = await overThread((rigNow) => (JSON.stringify(rigNow.elementReads.at(-1)?.refs).includes('A-8') ? unreachable() : undefined));
    expect(await decideIt()).toMatchObject({ status: 'answered' });
    expect(r.runs.filter((run) => (run.options as { continue?: boolean } | undefined)?.continue === true)).toHaveLength(1);
  });

  it('names the subject of the confirmed step, though the read that gave it gives it no longer', async () => {
    let reads = 0;
    const found = askRunResultSchema.parse({ ...okResult(), result: { ...okResult().result, nodes: [nodeOf('A-1'), nodeOf('A-7')] } });
    const r = await rig({ reply: SHARED, step: sequence(byId('A-7'), DONE), answer: GOOD, pending: createMemoryAssistantPendingStore(), run: (continuing, asked) => (JSON.stringify(asked).includes('"A-7"') ? { status: 'ok', result: continuing ? okResult() : heavyResult() } : { status: 'ok', result: reads++ === 0 ? found : okResult() }) });
    expect(await confirmed(r)).toMatchObject({ status: 'answered', reads: expect.arrayContaining([expect.objectContaining({ tool: 'byId', subject: 'A-7', read: true })]) });
  });
});

describe('a waiting confirmation and a person whose access is lost', () => {
  const refusal = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
  /** The look at the person, which refuses from the moment `lose` is called. */
  function looks() {
    let lost = false;
    const look = () => (lost ? Promise.reject(refusal) : Promise.resolve());
    return { lose: () => void (lost = true), over: { confirmPerson: look, confirmBeforeKeeping: look } };
  }
  const thrownBy = (call: Promise<unknown>): Promise<unknown> => call.then(() => undefined, (thrown: unknown) => thrown);
  const statuses = (pending: ReturnType<typeof createMemoryAssistantPendingStore>) => [...pending.rows.values()].map((row) => row.status);

  it.each(['confirm', 'skip', 'cancel'] as const)('is not claimed by a decision to %s: it still waits, with no event of a decision', async (decision) => {
    const { r, first, pending } = await waiting();
    const person = looks();
    person.lose();
    const request = r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } }, person.over);
    expect(await thrownBy(r.route.handler(request))).toBe(refusal);
    expect(statuses(pending)).toEqual(['waiting']);
    expect(events(r).map((event) => event.cause)).toEqual(['shown']);
    expect(r.runs).toHaveLength(3);
    expect(agentCalls(r)).toBe(3);
    expect(closings(r).at(-1)).toMatchObject({ outcome: 'refused', cause: 'read-access-changed', modelCalls: 0 });
  });

  it('is not dropped by a new message: it still waits, with no event of its replacement', async () => {
    const { r, pending } = await waiting();
    const person = looks();
    person.lose();
    expect(await thrownBy(r.route.handler(r.request(BODY, person.over)))).toBe(refusal);
    expect(statuses(pending)).toEqual(['waiting']);
    expect(events(r).map((event) => event.cause)).toEqual(['shown']);
    expect(agentCalls(r)).toBe(3);
    expect(closings(r).at(-1)).toMatchObject({ outcome: 'refused', cause: 'read-access-changed', modelCalls: 0 });
  });

  it('is not stored and not shown when the access is lost by the time a heavy step is reached', async () => {
    const pending = createMemoryAssistantPendingStore();
    const person = looks();
    const read = runOf();
    const run = (continuing: boolean, asked: unknown) => {
      if (JSON.stringify(asked).includes('A-9')) person.lose();
      return read(continuing, asked);
    };
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run });
    expect(await thrownBy(r.route.handler(r.request(BODY, person.over)))).toBe(refusal);
    expect(r.runs).toHaveLength(3);
    expect(statuses(pending)).toEqual([]);
    expect(events(r).map((event) => event.cause)).not.toContain('shown');
  });
});

describe('a waiting confirmation and a person whose access is lost while the turn waits or goes on', () => {
  const refusal = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
  function looks(gone: Error = refusal) {
    let lost = false;
    const look = () => (lost ? Promise.reject(gone) : Promise.resolve());
    return { lose: () => void (lost = true), regain: () => void (lost = false), over: { confirmPerson: look, confirmBeforeKeeping: look } };
  }
  const thrownBy = (call: Promise<unknown>): Promise<unknown> => call.then(() => undefined, (thrown: unknown) => thrown);
  const statuses = (pending: MemoryAssistantPendingStore) => [...pending.rows.values()].map((row) => row.status);
  const causes = (r: Rig) => events(r).map((event) => event.cause);
  type Waits = Extract<AssistantTurnAnswer, { status: 'confirmation' }>;
  const decisionOf = (first: Waits, decision: 'confirm' | 'skip' | 'cancel') => ({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision } });

  /** The next change of the store stops where it would wait for the lock of the person, until the test lets it go on. */
  function held() {
    let reach: () => void = () => undefined;
    let release: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const wrap =
      <A extends unknown[], R>(original: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        reach();
        await gate;
        return original(...args);
      };
    return { reached, release, wrap };
  }

  it.each(['confirm', 'skip', 'cancel'] as const)('is not claimed by a decision to %s when the access changes while the claim waits', async (decision) => {
    const { r, first, pending } = await waiting();
    const person = looks();
    const claim = held();
    pending.claim = claim.wrap(pending.claim.bind(pending));
    const call = thrownBy(r.route.handler(r.request(decisionOf(first, decision), person.over)));
    await claim.reached;
    person.lose();
    claim.release();
    expect(await call).toBe(refusal);
    expect(statuses(pending)).toEqual(['waiting']);
    expect(causes(r)).toEqual(['shown']);
    expect(r.runs).toHaveLength(3);
  });

  it('is not dropped by a new message when the access changes while the drop waits', async () => {
    const { r, pending } = await waiting();
    const person = looks();
    const drop = held();
    pending.drop = drop.wrap(pending.drop.bind(pending));
    const call = thrownBy(r.route.handler(r.request(BODY, person.over)));
    await drop.reached;
    person.lose();
    drop.release();
    expect(await call).toBe(refusal);
    expect(statuses(pending)).toEqual(['waiting']);
    expect(causes(r)).toEqual(['shown']);
    expect(agentCalls(r)).toBe(3);
  });

  it('is not stored when the access changes while the row of a heavy step waits to be written', async () => {
    const pending = createMemoryAssistantPendingStore();
    const person = looks();
    const add = held();
    pending.add = add.wrap(pending.add.bind(pending));
    const r = await rig({ reply: SHARED, step: sequence(byId('A-2'), byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    const call = thrownBy(r.route.handler(r.request(BODY, person.over)));
    await add.reached;
    person.lose();
    add.release();
    expect(await call).toBe(refusal);
    expect(statuses(pending)).toEqual([]);
    expect(causes(r)).toEqual([]);
  });

  /** A turn that waits, then a person whose access is lost by the time a read of `id` is made. */
  async function lostAtRead(id: string, gone: Error = refusal) {
    const person = looks(gone);
    const read = runOf();
    let armed = false;
    const run = (continuing: boolean, asked: unknown) => {
      if (armed && JSON.stringify(asked).includes(id)) person.lose();
      return read(continuing, asked);
    };
    const made = await waiting({ run, step: sequence(byId('A-2'), byId('A-9'), DONE, DONE) });
    armed = true;
    return { ...made, person, disarm: () => void (armed = false) };
  }

  it('ends a decision as refused, and not as out of time, when its time is spent while the look that refuses it is made', async () => {
    // only the look before a model call is given: a look at the end of the turn would refuse either way
    const { r, first, person } = await lostAtRead('A-9');
    const late = (): Promise<void> =>
      person.over.confirmPerson().catch((error: unknown) => {
        r.expire();
        throw error;
      });
    expect(await thrownBy(r.route.handler(r.request(decisionOf(first, 'confirm'), { confirmPerson: late })))).toBe(refusal);
    expect(closings(r).at(-1)).toMatchObject({ outcome: 'refused', cause: 'read-access-changed' });
  });

  it.each([
    ['has changed', refusal],
    ['cannot be read', new Error('the person could not be read')],
  ] as const)('waits again, as it did, when the person %s after a new message dropped it', async (_name, gone) => {
    const { r, first, pending } = await waiting({ step: sequence(byId('A-2'), byId('A-9'), DONE) });
    const person = looks(gone);
    const read = runOf();
    const run = (continuing: boolean, asked: unknown) => (person.lose(), read(continuing, asked));
    const next = await rig({ reply: SHARED, step: sequence(DONE), answer: GOOD, pending, run });
    expect(await thrownBy(next.route.handler(next.request(BODY, person.over)))).toBe(gone);
    expect([...pending.rows.entries()].map(([id, row]) => [id, row.status])).toEqual([[first.pendingId, 'waiting']]);
    expect(causes(next)).toEqual(['replaced', 'restored']);
    person.regain();
    expect(await answerOf(r.route.handler(r.request(decisionOf(first, 'skip'), person.over)))).toMatchObject({ status: 'answered' });
  });

  it('waits again when the access changes while the confirmed step is being read, and can be confirmed once', async () => {
    const { r, first, pending, person, disarm } = await lostAtRead('A-9');
    expect(await thrownBy(r.route.handler(r.request(decisionOf(first, 'confirm'), person.over)))).toBe(refusal);
    expect(statuses(pending)).toEqual(['waiting']);
    expect(causes(r)).toEqual(['shown', 'confirm', 'restored']);
    disarm();
    person.regain();
    expect(await answerOf(r.route.handler(r.request(decisionOf(first, 'confirm'), person.over)))).toMatchObject({ status: 'answered' });
    expect(statuses(pending)).toEqual(['used']);
  });

  it('waits again in place of the step a new message found, when the access changes once that step is stored', async () => {
    const { first, pending } = await waiting();
    const person = looks();
    const add = pending.add.bind(pending);
    pending.add = async (...args) => {
      const stored = await add(...args);
      person.lose();
      return stored;
    };
    const next = await rig({ reply: SHARED, step: sequence(byId('A-9'), DONE), answer: GOOD, pending, run: runOf() });
    expect(await thrownBy(next.route.handler(next.request(BODY, person.over)))).toBe(refusal);
    expect([...pending.rows.entries()].map(([id, row]) => [id, row.status])).toEqual([[first.pendingId, 'waiting']]);
    expect(causes(next)).toEqual(['replaced', 'shown', 'restored']);
  });

  it('stays used by a confirmed turn that failed for another reason', async () => {
    const person = looks();
    const read = runOf();
    let armed = false;
    const run = (continuing: boolean, asked: unknown) => {
      if (armed && continuing) throw new Error('the source failed');
      return read(continuing, asked);
    };
    const { r, first, pending } = await waiting({ run });
    armed = true;
    await thrownBy(r.route.handler(r.request(decisionOf(first, 'confirm'), person.over)));
    expect(statuses(pending)).toEqual(['used']);
    expect(causes(r)).toEqual(['shown', 'confirm']);
  });
});
