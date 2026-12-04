import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { ExtensionRefusal } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, V, VIEW_BODY, answerOf, heavyResult, ok, okResult, routeAsk, rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { createMemoryAssistantRunStore } from './run-store.js';

afterAll(removeAskFolders);

const MARKER = 'SENTINEL-REFUSED-ANSWER';
const VIEW = ok('{"route":"view"}');

const scriptedModel = () =>
  fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view. ${MARKER}`, cites: ['n1'] }] }] } }])
    .respond(new AIMessage('Done.'));

async function refused(over: RigOptions, body: Record<string, unknown> = VIEW_BODY, request: Record<string, unknown> = {}) {
  const store = createMemoryAssistantRunStore();
  const logs: NonNullable<RigOptions['logs']> = [];
  const r = await rig({ reply: VIEW, agent: { model: scriptedModel() }, runStore: store, logs, ...over });
  const error = await r.route.handler(r.request(body, request)).then(() => undefined, (thrown: unknown) => thrown);
  for (let step = 0; step < 10; step += 1) await Promise.resolve();
  const everything = JSON.stringify([error instanceof Error ? [error.message, error.stack] : error, store.runs, logs, r.events]);
  return { r, error, everything, store };
}

describe('an assistant turn whose model call cannot be recorded', () => {
  it('ends as AUDIT_UNAVAILABLE when the first model call, the router, cannot be recorded, and keeps nothing of its reply', async () => {
    const { error, everything } = await refused({ sink: 'fails', reply: ok(`${MARKER}\n{"route":"view"}`) });
    expect(error).toBeInstanceOf(ExtensionRefusal);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(everything).not.toContain(MARKER);
  });

  it('ends as AUDIT_UNAVAILABLE when a model call of the loop cannot be recorded, shows no tool result as an answer and keeps nothing of the refused call', async () => {
    const { r, error, everything, store } = await refused({ sinkFailsAfter: 2 });
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(r.elementReads.length).toBeGreaterThan(0);
    expect(everything).not.toContain(MARKER);
    expect(store.runs[0]?.outcome).not.toBe('answered');
  });

  it('ends as AUDIT_UNAVAILABLE when the first model call of the loop cannot be recorded, with no tool run', async () => {
    const { r, error, everything } = await refused({ sinkFailsAfter: 1 });
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(r.elementReads).toHaveLength(0);
    expect(everything).not.toContain(MARKER);
  });

  it('ends the same way when the writer does not settle and gives up at its own bound', async () => {
    const { error, everything } = await refused({ sink: 'times-out', reply: ok(`${MARKER}\n{"route":"view"}`) });
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(everything).not.toContain(MARKER);
  });

  it('ends as AUDIT_UNAVAILABLE when the model call of a confirmation resume cannot be recorded', async () => {
    const pending = createMemoryAssistantPendingStore();
    const byId = (id: string) => ok(JSON.stringify({ tool: 'byId', values: { id } }));
    let next = 0;
    const replies = [byId('A-2'), byId('A-9'), ok('{"done":true}')];
    const run = (continuing: boolean, asked: unknown) => (JSON.stringify(asked).includes('A-9') && !continuing ? { status: 'ok' as const, result: heavyResult() } : { status: 'ok' as const, result: okResult() });
    const r = await rig({ reply: routeAsk('shared', { id: 'A-1' }), step: () => replies[Math.min(next++, replies.length - 1)] ?? ok('{"done":true}'), answer: ok(JSON.stringify({ sentences: [{ text: `Account A-1 is listed. ${MARKER}`, cites: ['r1'] }] })), pending, run, sinkFailsAfter: 4 });
    const first = await answerOf(r.route.handler(r.request()));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const error = await r.route.handler(r.request({ ...BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } })).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify([error instanceof Error ? error.message : error, r.events])).not.toContain(MARKER);
  });

  it('emits no answer and no later event of a streamed turn whose model call cannot be recorded, and the route ends with the refusal', async () => {
    const emitted: { name: string; members: unknown }[] = [];
    const { error } = await refused({ sinkFailsAfter: 2 }, VIEW_BODY, { emit: (name: string, members: unknown) => void emitted.push({ name, members }) });
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(emitted)).not.toContain(MARKER);
    expect(emitted.map((event) => event.name)).not.toContain('answer');
  });
});


describe('the order of a model call and its tools', () => {
  const asks = () => fakeModel().respondWithTools([{ name: 'byId', args: { id: 'A-2' } }]).respond(new AIMessage('never asked'));
  const ASK = routeAsk('shared', { id: 'A-1' });
  const settle = async () => {
    for (let step = 0; step < 50; step += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  it('dispatches no tool of a model call until its event is acknowledged, and stores the event before the tool runs', async () => {
    let release: () => void = () => undefined;
    let held = 0;
    const gate = () => {
      held += 1;
      return held === 1 ? new Promise<void>((resolve) => void (release = resolve)) : Promise.resolve();
    };
    const r = await rig({ reply: ASK, agent: { model: asks() }, sinkGate: (event) => (event.action === 'assistant.route' ? Promise.resolve() : gate()) });
    const turn = r.route.handler(r.request()).catch(() => undefined);
    await settle();
    expect(held).toBe(1);
    expect(r.elementReads).toHaveLength(0);
    expect(r.runs).toHaveLength(0);
    expect(r.events.filter((event) => event.action === 'assistant.agent')).toHaveLength(0);
    release();
    await turn;
    expect(r.runs.length).toBeGreaterThan(0);
    expect(r.events.filter((event) => event.action === 'assistant.agent').length).toBeGreaterThan(0);
  });

  it('ends the turn with the dispatch error and writes no model-call event after the failed dispatch', async () => {
    const r = await rig({ reply: ASK, agent: { model: asks() }, runThrows: new Error('dispatch failed') });
    const modelEvents = () => r.events.filter((event) => event.action === 'assistant.agent').length;
    const error = await r.route.handler(r.request()).then(() => undefined, (thrown: unknown) => thrown);
    await settle();
    expect(r.runs.length).toBe(1);
    expect(error).toEqual(new Error('dispatch failed'));
    expect(modelEvents()).toBe(1);
  });
});
