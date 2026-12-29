import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { STEP_ACTION } from '@neburyx/ee-assistant-agent';
import { parseAuditDetail, type AuditEvent } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { hiddenBeside, removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, heavyResult, nodeOf, ok, okResult, rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { productStarterOffer } from './starter-production.js';
import { readAssistantSettings } from './settings.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const view = { name: 'view', args: {} };
const elements = (keys: unknown) => ({ name: 'get_elements', args: { keys } });
const answerOn = (text: string, cites: string[]) => ({ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text, cites }] }] } });
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);

interface Script {
  readonly calls: readonly (readonly { name: string; args: Record<string, unknown> }[])[];
  readonly answer?: ReturnType<typeof answerOn>;
  readonly over?: RigOptions;
  readonly request?: Record<string, unknown>;
}

/** One turn through the route over a scripted model, with the application's own offer of the starter tools; the texts the model was sent are kept. */
async function turnOf(script: Script) {
  let model = fakeModel();
  for (const call of script.calls) model = model.respondWithTools([...call]);
  const final = model.respondWithTools([script.answer ?? answerOn(`${V.title} A-1 is in view.`, ['n1'])]).respond(new AIMessage('Done.'));
  const read = readAssistantSettings({});
  if (!read.ok) throw new Error('the default settings are not valid');
  const { settings } = read;
  const r = await rig({
    reply: VIEW,
    agent: { model: final, maxCalls: 8, starter: productStarterOffer({ settings: () => settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }) },
    ...script.over,
  });
  const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY, script.request))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, outcome, model: final };
}

/** The texts the model was given as the result of a tool, from the calls the scripted model received. */
const toolTexts = (model: unknown, name: string): string[] => {
  const calls = (model as { calls?: { messages: { type?: string; name?: string; content: unknown }[] }[] }).calls ?? [];
  const last = calls.at(-1)?.messages ?? [];
  return last.filter((message) => message.type === 'tool' && message.name === name).map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)));
};

/** Everything the scripted model was sent, as text. */
const sentText = (model: unknown): string => JSON.stringify((model as { calls?: unknown }).calls ?? []);

describe('get_elements in the live turn', () => {
  it('reads the elements named by key and gives the model keyed lines, one step event, and a read of its own kind', async () => {
    const { r, outcome, model } = await turnOf({ calls: [[view], [elements(['n1'])]] });
    expect(outcome).toMatchObject({ value: { status: 'answered', reads: [{ tool: 'view' }, { tool: 'get_elements', kind: 'starter', read: true, rows: 1, quality: 'exact', partial: false }] } });
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['view', 'view', 'ok'], ['get_elements', 'read', 'ok']]);
    const text = toolTexts(model, 'get_elements').join('\n');
    expect(text).toMatch(/^s1: read of elements by key: 1 shown/mu);
    expect(text).not.toContain('"status"');
    expect(text).not.toContain('read-1');
  });

  it('reads with the turn\'s own mask and source, and never takes a scope or a reference of the model', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n1'])]] });
    expect(r.elementReads).toHaveLength(2);
    expect(r.elementReads[1]?.mask).toBe(r.elementReads[0]?.mask);
    const bad = await turnOf({ calls: [[view], [{ name: 'get_elements', args: { keys: ['n1'], sourceId: 'other', mask: false } }], [{ name: 'get_elements', args: { entities: [{ sourceId: 'other', entityType: 'x', stableId: 'y' }] } }]] });
    expect(stepsOf(bad.r.events).map((step) => step?.outcome)).toEqual(['ok', 'invalid-arguments', 'invalid-arguments']);
    expect(bad.r.elementReads).toHaveLength(1);
  });

  it('refuses a key no line holds with one event and reads nothing', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n9', 'zz'])]] });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'invalid-arguments']);
    expect(r.elementReads).toHaveLength(1);
  });

  it('takes the keys of the lines the model was shown: a key of a read made in the same reply is not one yet, and the call is refused with one event', async () => {
    const { r } = await turnOf({ calls: [[view, elements(['n1'])]] });
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['view', 'ok'], ['get_elements', 'invalid-arguments']]);
    expect(r.elementReads).toHaveLength(1);
  });

  it('refuses a read before any line holds a key, and the answer that follows is judged as it is today', async () => {
    const { r, outcome } = await turnOf({ calls: [[elements(['n1'])]] });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['invalid-arguments']);
    expect(outcome).toMatchObject({ value: expect.anything() });
  });

  it('accepts an answer that cites a key of the read and its line, and refuses one that cites a key the read did not return', async () => {
    const cited = await turnOf({ calls: [[view], [elements(['n1'])]], answer: answerOn(`${V.title} A-1 is in view.`, ['n1', 's1']) });
    expect(JSON.stringify(cited.outcome)).toContain('is in view.');
    const uncited = await turnOf({ calls: [[view], [elements(['n1'])]], answer: answerOn(`${V.title} A-7 is in view.`, ['r9']) });
    expect(JSON.stringify(uncited.outcome)).not.toContain('A-7 is in view.');
  });

  it('refuses a figure of a line that has no count entry in what the check holds', async () => {
    const wrong = await turnOf({ calls: [[view], [elements(['n1'])]], answer: answerOn('The read of elements by key shows 7 elements.', ['s1']) });
    expect(JSON.stringify(wrong.outcome)).not.toContain('shows 7 elements');
  });

  it('makes no model call for the step: the calls are those of a turn that reads a product tool', async () => {
    const product = await turnOf({ calls: [[view], [view]] });
    const starter = await turnOf({ calls: [[view], [elements(['n1'])]] });
    expect((starter.model as { calls?: unknown[] }).calls?.length).toBe((product.model as { calls?: unknown[] }).calls?.length);
  });

  it('tells the model after a wait that a read of the tool before it is not read again', async () => {
    const pending = createMemoryAssistantPendingStore();
    const model = fakeModel().respondWithTools([view]).respondWithTools([elements(['n1'])]).respondWithTools([{ name: 'byId', args: { id: 'A-9' } }]).respondWithTools([answerOn(`${V.title} A-1 is in view.`, ['n1'])]).respond(new AIMessage('Done.'));
    const settings = readAssistantSettings({});
    if (!settings.ok) throw new Error('the default settings are not valid');
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8, starter: productStarterOffer({ settings: () => settings.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }) }, pending, run: (continuing: boolean, asked: unknown) => ({ status: 'ok' as const, result: JSON.stringify(asked).includes('A-9') && !continuing ? heavyResult() : okResult() }) });
    const first = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(first).slice(0, 200)}`);
    const after = await answerOf(r.route.handler(r.request({ ...VIEW_BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } })));
    expect(after.status).toBe('answered');
    expect(sentText(model)).toContain('get_elements, find_cycles, rank_and_group: not read again after the wait');
  });

  it('counts, for a person a type is hidden from, the elements the read returned, so one gone since its line leaves what a key never named leaves', async () => {
    const hidden = { hiddenTypes: () => hiddenBeside({ entityTypes: ['Hidden'], relationshipTypes: [], names: [] }, { entityTypes: [V.anchor, V.other], relationshipTypes: V.links }) };
    const left = async (keys: readonly string[]) => {
      let gone = false;
      const { r } = await turnOf({
        calls: [[view], [elements(keys)]],
        request: hidden,
        over: { readNodes: () => (gone ? [nodeOf('A-1')] : [nodeOf('A-1'), nodeOf('A-2')]), sinkHolds: (event) => { gone ||= event.action === STEP_ACTION; return undefined; } },
      });
      return stepsOf(r.events).map((step) => ({ tool: step?.tool, outcome: step?.outcome, references: step?.parameters?.find((parameter) => parameter.name === 'references')?.count }));
    };
    const [beside, without] = [await left(['n1', 'n2']), await left(['n1'])];
    expect(without.map((step) => [step.tool, step.references])).toEqual([['view', undefined], ['get_elements', 1]]);
    expect(beside, 'counted the key the read did not give back').toEqual(without);
  });
});
