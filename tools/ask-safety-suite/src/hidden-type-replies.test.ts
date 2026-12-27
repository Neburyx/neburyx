import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import type { RuledRole } from '../../../services/api/src/testing/file-rules.js';
import { startAssistantRig, type AssistantRig, type AssistantRigOptions } from './assistant-rig.js';
import { HIDES_SPROCKET, MESHES_WITH, SPROCKET, SPROCKET_INTENT, sprocketRead } from './hidden-type-fixtures.js';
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
const blocks = (...shown: readonly unknown[]): string => JSON.stringify({ blocks: shown });
/** A value with the name the reply gave written as one word, and the ids and times of its request taken out, so that what two names lead to can be compared. */
const alike = (value: unknown, name: string): string =>
  JSON.stringify(value, (key, held: unknown) => (/^(traceId|turnId|runId|id|at|createdAt|generatedAt|summaryToken|choiceToken)$/u.test(key) ? '<id>' : held))
    .replaceAll(/toolu_\w+/g, 'toolu')
    .replaceAll(new RegExp(name, 'giu'), '<name>');

/** The same person, the same message and the same draft of the model, once with each name: the answer, its status and every text the model was sent. */
async function draftedWith(reply: (name: string) => Reply, name: string) {
  const { answer } = await answered('investigator', reply(name));
  // the stand-in starts its record anew with each application
  expect(stub.requests.length).toBeGreaterThan(0);
  return { status: answer.status, answer: alike(answer.body, name), sent: alike(stub.requests, name) };
}

describe('a reply of the model that names what is hidden from the person', () => {
  it.each<[string, (name: string) => Reply]>([
    ['a sentence about the view', (name) => ({ message: 'What is in view?', replies: [VIEW_ROUTE, READ_VIEW, DONE, sentences('W-1 is in view.', `W-1 turns a ${name}.`)], view: [KEY('widget', 'W-1')] })],
    ['an item of a list and its label', (name) => ({ message: 'List what is in view.', replies: [VIEW_ROUTE, READ_VIEW, DONE, blocks({ kind: 'list', label: name, items: [{ text: 'W-1 is a widget.', cites: ['n1'] }, { text: `W-1 carries a ${name}.`, cites: ['n1'] }] })], view: [KEY('widget', 'W-1')] })],
    ['a cell of a table', (name) => ({ message: 'What is in view, as a table?', replies: [route({ route: 'view', form: 'table' }), READ_VIEW, DONE, blocks({ kind: 'table', columns: ['Element'], rows: [{ cells: ['W-1'], cites: ['n1'] }, { cells: [`a ${name}`], cites: ['n1'] }] })], view: [KEY('widget', 'W-1')] })],
    ['a column label of a table', (name) => ({ message: 'What is in view, as a table?', replies: [route({ route: 'view', form: 'table' }), READ_VIEW, DONE, blocks({ kind: 'table', columns: [name], rows: [{ cells: ['W-1'], cites: ['n1'] }] })], view: [KEY('widget', 'W-1')] })],
    ['a sentence after the tool steps of a question', (name) => ({ message: 'Show W-1.', replies: [ASK_ROUTE, DONE, JSON.stringify({ sentences: [{ text: 'W-1 is listed.', cites: ['r1'] }, { text: `W-1 meshes with a ${name}.`, cites: ['r1'] }] })] })],
    ['a sentence of the overview beside a verdict refusal', (name) => ({ message: 'Is this owner laundering money?', replies: [route({ route: 'refuse', cause: 'verdict' }), JSON.stringify({ sentences: [{ text: `A widget is made from a gadget, not from a ${name}.`, cites: ['e1'] }] })], view: VIEW })],
  ])('gives the answer, and tells the model, exactly as one that names nothing declared does: %s', async (_name, reply) => {
    const hidden = await draftedWith(reply, 'sprocket');
    const undeclared = await draftedWith(reply, 'gasket');
    expect(hidden.status).toBe(200);
    expect(hidden).toEqual(undeclared);
  });

  it('shows the sentence that names it, as a word of the draft like any other', async () => {
    const { answer } = await answered('investigator', { message: 'What is in view?', replies: [VIEW_ROUTE, READ_VIEW, DONE, sentences('W-1 turns a sprocket.')], view: [KEY('widget', 'W-1')] });
    expect(JSON.stringify(answer.body)).toContain('W-1 turns a sprocket.');
  });

  it('drafts a case summary exactly as for a name nothing declares', async () => {
    const drafted = async (name: string) => {
      const rig = await rigOf('investigator', { summary: true, stores: true });
      const reply = sentences('W-1 is a widget.', `W-1 turns a ${name}.`);
      stub.replies.push(reply, reply, reply);
      const before = stub.requests.length;
      const response = await rig.app.inject({
        method: 'POST',
        url: '/v1/summary',
        headers: { 'content-type': 'application/json', 'idempotency-key': `summary-key-of-sixteen-${name}` },
        payload: JSON.stringify({ investigationId: rig.investigationId, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }),
      });
      const sent = alike(stub.requests.slice(before), name);
      stub.replies.length = 0;
      await rig.close();
      return { status: response.statusCode, body: alike(response.json(), name), sent };
    };
    const hidden = await drafted('sprocket');
    expect(hidden.status).toBe(200);
    expect(hidden.body).toContain('W-1 turns a <name>.');
    expect(hidden).toEqual(await drafted('gasket'));
  });
});

const ask = (intent: string): string => route({ route: 'ask', intent, entities: { id: 'W-1' } });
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
