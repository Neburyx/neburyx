import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_REFUSAL_SENTENCES } from '@neburyx/contracts';
import { removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import type { RuledRole } from '../../../services/api/src/testing/file-rules.js';
import { startAssistantRig, type AssistantRig, type AssistantRigOptions } from './assistant-rig.js';
import { HIDDEN_WORDS, HIDES_SPROCKET, MESHES_WITH, SPROCKET, SPROCKET_INTENT, sprocketRead } from './hidden-type-fixtures.js';
import { startModelStub, type ModelStub } from './stub.js';


/** The rule comes from the mapping file and the application answers it under the shipped role policy: an Investigator is hidden the sprocket, and an Administrator, given the same reply of the model, is the canary. */
const KEY = (entityType: string, id: string): string => JSON.stringify(['node', 'demo', entityType, id]);
const VIEW = [KEY('widget', 'W-1'), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1'])];
const route = (value: Record<string, unknown>): string => JSON.stringify(value);
const VIEW_ROUTE = route({ route: 'view' });
const ASK_ROUTE = route({ route: 'ask', intent: 'widgetById', entities: { id: 'W-1' } });
const READ_VIEW = JSON.stringify({ tool: 'view', values: {} });
const DONE = '{"done":true}';
const tool = (name: string, values: Record<string, unknown>): string => JSON.stringify({ tool: name, values });
const widgetNode = { $type: 'node', elementId: '4:s:W-1', labels: ['Widget'], properties: { widgetId: 'W-1', ownerName: 'Ana Silva' } };

let stub: ModelStub;
beforeAll(async () => {
  stub = await startModelStub();
});
afterAll(async () => {
  removeAskFolders();
  await stub.close();
});

const rigOf = (role: RuledRole, over: Partial<AssistantRigOptions> = {}): Promise<AssistantRig> =>
  startAssistantRig({
    stub,
    role,
    hiddenTypes: HIDES_SPROCKET,
    moreEntities: [SPROCKET],
    moreRelationships: [MESHES_WITH],
    moreIntents: { sprocketHolders: SPROCKET_INTENT },
    respond: (call) => sprocketRead(call.templateId) ?? (call.templateId === 'entity-load' ? { status: 'rows', rows: [{ n: widgetNode }] } : undefined),
    ...over,
  });

interface Reply {
  readonly message: string;
  readonly replies: readonly string[];
  readonly view?: readonly string[];
}

/** The answer a person of the role is shown for the replies, and the reads made for it. */
async function answered(role: RuledRole, { message, replies, view }: Reply) {
  const rig = await rigOf(role);
  const answer = await rig.turn(message, replies, view === undefined ? {} : { viewElementKeys: view });
  const reads = rig.reads();
  await rig.close();
  return { answer, reads };
}

/** The answer and what every model call of the turn was sent, for a view turn over the keys. */
async function viewTurnOf(role: RuledRole, view: readonly string[]) {
  const rig = await rigOf(role);
  const before = stub.requests.length;
  const answer = await rig.turn('What is in view?', [VIEW_ROUTE, READ_VIEW, DONE, JSON.stringify({ sentences: [{ text: 'W-1 is in view.', cites: ['n1'] }] })], { viewElementKeys: view });
  // the stand-in names each tool call anew, which is nothing of what was sent
  const sent = stub.requests.slice(before).map((request) => request.replace(/toolu_[a-z0-9_]+/g, 'toolu'));
  await rig.close();
  const { turnId: _turn, ...body } = answer.body;
  return { body: JSON.stringify(body), sent };
}

describe('a canvas that still holds hidden elements', () => {
  const held = [KEY('widget', 'W-1'), KEY('sprocket', 'S-9'), JSON.stringify(['edge', 'demo', 'stored', 'MESHES_WITH', 'widget', 'sprocket', 'M-9'])];

  it('gives the answer and every model call exactly as the same canvas without them does', async () => {
    const without = await viewTurnOf('investigator', [KEY('widget', 'W-1')]);
    const holding = await viewTurnOf('investigator', held);
    expect(holding.body).toContain('W-1 is in view.');
    expect(holding).toEqual(without);
  });

  it('canary: a person nothing is hidden from is told of what the canvas holds that could not be read', async () => {
    const without = await viewTurnOf('administrator', [KEY('widget', 'W-1')]);
    const holding = await viewTurnOf('administrator', held);
    expect(holding.body).not.toBe(without.body);
  });
});

const sentences = (...texts: string[]): string => JSON.stringify({ sentences: texts.map((text) => ({ text, cites: ['n1'] })) });

describe('a reply of the model that names a type hidden from the person', () => {
  it.each<[string, Reply, string]>([
    ['a sentence about the view', { message: 'What is in view?', replies: [VIEW_ROUTE, READ_VIEW, DONE, sentences('W-1 is in view.', 'W-1 turns a sprocket.')], view: [KEY('widget', 'W-1')] }, 'W-1 is in view.'],
    ['an item of a list', { message: 'List what is in view.', replies: [VIEW_ROUTE, READ_VIEW, DONE, JSON.stringify({ blocks: [{ kind: 'list', items: [{ text: 'W-1 is a widget.', cites: ['n1'] }, { text: 'W-1 carries a flywheel.', cites: ['n1'] }] }] })], view: [KEY('widget', 'W-1')] }, 'W-1 is a widget.'],
    ['a sentence after the tool steps of a question', { message: 'Show W-1.', replies: [ASK_ROUTE, DONE, JSON.stringify({ sentences: [{ text: 'W-1 is listed.', cites: ['r1'] }, { text: 'W-1 meshes with another part.', cites: ['r1'] }] })] }, 'W-1 is listed.'],
    ['a sentence of the overview beside a verdict refusal', { message: 'Is this owner laundering money?', replies: [route({ route: 'refuse', cause: 'verdict' }), JSON.stringify({ sentences: [{ text: 'A widget is made from a gadget, not from a sprocket.', cites: ['e1'] }] })], view: VIEW }, ASSISTANT_REFUSAL_SENTENCES.verdict],
  ])('does not show %s, which a person it is not hidden from is shown', async (_name, reply, kept) => {
    const open = await answered('administrator', reply);
    expect(open.answer.status).toBe(200);
    expect(JSON.stringify(open.answer.body)).toMatch(HIDDEN_WORDS);

    const restricted = await answered('investigator', reply);
    expect(restricted.answer.status).toBe(200);
    expect(JSON.stringify(restricted.answer.body)).not.toMatch(HIDDEN_WORDS);
    expect(JSON.stringify(restricted.answer.body)).toContain(kept);
    expect(restricted.answer.body).not.toHaveProperty('overview');
  });

  it('does not show a sentence of a case summary, which a person it is not hidden from is shown', async () => {
    const drafted = async (role: RuledRole) => {
      const rig = await rigOf(role, { summary: true, stores: true });
      const reply = sentences('W-1 is a widget.', 'W-1 turns a sprocket.');
      stub.replies.push(reply, reply, reply);
      const response = await rig.app.inject({
        method: 'POST',
        url: '/v1/summary',
        headers: { 'content-type': 'application/json', 'idempotency-key': `summary-key-of-sixteen-${role}` },
        payload: JSON.stringify({ investigationId: rig.investigationId, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }),
      });
      await rig.close();
      return { status: response.statusCode, body: response.body };
    };
    const open = await drafted('administrator');
    expect(open.status).toBe(200);
    expect(open.body).toMatch(HIDDEN_WORDS);
    const restricted = await drafted('investigator');
    expect(restricted.status).toBe(200);
    expect(restricted.body).toContain('widget');
    expect(restricted.body).not.toMatch(HIDDEN_WORDS);
  });
});

const ask = (intent: string): string => route({ route: 'ask', intent, entities: { id: 'W-1' } });
/** An answer with the name the reply gave written as one word and the ids of the request taken out, so that the answers for two names can be compared. */
const alike = (body: Record<string, unknown>, name: string): string => JSON.stringify(body, (key, value: unknown) => (/^(traceId|turnId|runId|id|at|createdAt)$/u.test(key) ? '<id>' : value)).replaceAll(name, '<name>');

describe('a plan or a tool call of the model that names a type hidden from the person', () => {
  it.each<[string, (name: string) => Reply, string, string]>([
    ['a plan of the router', (name) => ({ message: 'Who else holds what W-1 holds?', replies: [ask(name), ask(name)] }), 'sprocketHolders', 'gasketHolders'],
    ['a tool call of a step', (name) => ({ message: 'Show W-1.', replies: [ASK_ROUTE, tool(name, { id: 'W-1' }), tool(name, { id: 'W-1' })] }), 'sprocketHolders', 'gasketHolders'],
    ['a question about the meaning of the type', (name) => ({ message: 'What is that?', replies: [route({ route: 'meaning', types: [name] }), route({ route: 'meaning', types: [name] })] }), 'sprocket', 'gasket'],
  ])('is answered, for %s, as for one the mapping does not have, and nothing of the type is read', async (_name, reply, hidden, unknown) => {
    const asked = await answered('investigator', reply(hidden));
    const undeclared = await answered('investigator', reply(unknown));
    expect(alike(asked.answer.body, hidden)).toBe(alike(undeclared.answer.body, unknown));
    expect(asked.answer.status).toBe(undeclared.answer.status);
    expect(asked.reads.map((read) => read.cypher)).toEqual(undeclared.reads.map((read) => read.cypher));
    expect(asked.reads.map((read) => read.templateId)).not.toContain('linked-entities');
  });

  it.each<[string, Reply]>([
    ['a plan of the router', { message: 'Who else holds what W-1 holds?', replies: [ask('sprocketHolders'), DONE, sentences('W-1 is a widget.')] }],
    ['a tool call of a step', { message: 'Show W-1.', replies: [ASK_ROUTE, tool('sprocketHolders', { id: 'W-1' }), DONE, sentences('W-1 is a widget.')] }],
  ])('canary: %s reads the type for a person it is not hidden from', async (_name, reply) => {
    const asked = await answered('administrator', reply);
    expect(asked.reads.map((read) => read.templateId)).toContain('linked-entities');
  });
});
