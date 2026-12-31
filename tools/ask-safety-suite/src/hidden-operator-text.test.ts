import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import type { RuledRole } from '../../../services/api/src/testing/file-rules.js';
import { startAssistantRig, type AssistantRig, type AssistantRigOptions } from './assistant-rig.js';
import { HIDDEN_WORDS, HIDES_SPROCKET, MESHES_WITH, SPROCKET, sprocketRead } from './hidden-type-fixtures.js';
import { startModelStub, type ModelStub } from './stub.js';

/** Each text the operator writes holds a mark of its own beside a name of the hidden type, so that what is sent says which texts were left out; an Administrator, from whom nothing is hidden, is the canary. */
const folder = mkdtempSync(join(tmpdir(), 'hidden-operator-text-'));
const file = (name: string, text: string): string => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};

const CLASSIFICATION = 'MARKCLASS questions of this source.\n\nNever ask for a tooth tally.';
const TYPOLOGY = '# Shapes\n\n- MARKTYPOLOGY ring: links leave an element and return to it.\n- Flywheel ring: links leave a flywheel and return to it.\n';
const KIT = { type: 'bracket', label: 'Bracket', stable_id: 'bracketRef', display: { name: 'Flywheel bracket' }, description: 'MARKBRACKET holds a plain part.' };
const DESCRIPTIONS = { widget: 'MARKDESCRIPTION: a widget that turns a sprocket.' };
const byId = { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } };
const INTENTS = { besideIt: { ...byId, label: 'MARKLABEL widgets beside a flywheel' }, cogwheelWidgets: byId, plainWidgets: { ...byId, label: 'MARKPLAIN widgets by id' } };
/** The marks of the texts that name something hidden. */
const NAMING = ['MARKCLASS', 'MARKTYPOLOGY', 'MARKDESCRIPTION', 'MARKLABEL'];

const widgetNode = { $type: 'node', elementId: '4:s:W-1', labels: ['Widget'], properties: { widgetId: 'W-1', ownerName: 'Ana Silva' } };
const route = (value: Record<string, unknown>): string => JSON.stringify(value);
const KEY = (entityType: string, id: string): string => JSON.stringify(['node', 'demo', entityType, id]);
const VIEW = [KEY('widget', 'W-1'), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1'])];
const sentences = JSON.stringify({ sentences: [{ text: 'W-1 is in view.', cites: ['n1'] }] });

let stub: ModelStub;
beforeAll(async () => {
  stub = await startModelStub();
});
afterAll(async () => {
  removeAskFolders();
  rmSync(folder, { recursive: true, force: true });
  await stub.close();
});

const rigOf = (role: RuledRole, over: Partial<AssistantRigOptions> = {}): Promise<AssistantRig> =>
  startAssistantRig({
    stub,
    role,
    hiddenTypes: HIDES_SPROCKET,
    moreEntities: [SPROCKET, KIT],
    moreRelationships: [MESHES_WITH],
    moreIntents: INTENTS,
    classification: CLASSIFICATION,
    descriptions: DESCRIPTIONS,
    respond: (call) => sprocketRead(call.templateId) ?? (call.templateId === 'entity-load' ? { status: 'rows', rows: [{ n: widgetNode }] } : undefined),
    settings: { NEBURYX_ASSISTANT_TYPOLOGY_FILE: file('assistant-typology.md', TYPOLOGY) },
    ...over,
  });

/** What every model call of one turn was sent, as one text. */
async function sentIn(role: RuledRole, over: Partial<AssistantRigOptions>, message: string, replies: readonly string[], view: readonly string[] = [KEY('widget', 'W-1')]): Promise<string> {
  const rig = await rigOf(role, over);
  const before = stub.requests.length;
  const answer = await rig.turn(message, replies, { viewElementKeys: view });
  await rig.close();
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return stub.requests.slice(before).join('\n');
}

const prompts = (setting: string, mark: string): Record<string, string> => ({ [setting]: file(`${mark}.md`, `${mark}: never speak of a cogwheel.`) });

const expectLeftOut = (restricted: string, open: string, marks: readonly string[]): void => {
  for (const mark of marks) {
    expect(open, `${mark} is sent to a person nothing is hidden from`).toContain(mark);
    expect(restricted, `${mark} is not sent to a person the type is hidden from`).not.toContain(mark);
  }
  expect(open).toMatch(HIDDEN_WORDS);
  expect(restricted).not.toMatch(HIDDEN_WORDS);
};

describe('a text of the operator that names a type hidden from the person', () => {
  it('is left out whole of every call of a turn that reads with tools: the prompts, the questions of the source, the typology, the descriptions and the questions offered as tools', async () => {
    const over = { settings: { NEBURYX_ASSISTANT_TYPOLOGY_FILE: file('loop-typology.md', TYPOLOGY), ...prompts('NEBURYX_ASSISTANT_PROMPT_FILE', 'MARKROUTER'), ...prompts('NEBURYX_ASSISTANT_VIEW_PROMPT_FILE', 'MARKVIEW') } };
    const replies = [route({ route: 'view' }), JSON.stringify({ tool: 'typology', values: {} }), JSON.stringify({ tool: 'view', values: {} }), '{"done":true}', sentences];
    const open = await sentIn('administrator', over, 'What is in view?', replies);
    const restricted = await sentIn('investigator', over, 'What is in view?', replies);
    expectLeftOut(restricted, open, [...NAMING, 'MARKROUTER', 'MARKVIEW']);
    // what names nothing hidden is sent as before
    expect(restricted).toContain('MARKPLAIN widgets by id');
    expect(restricted).toContain('plainWidgets');
    expect(restricted).toContain('# Investigation assistant');
  });

  it('keeps the questions of the source in the router call as a list of those the person may ask', async () => {
    const restricted = await sentIn('investigator', {}, 'What is in view?', [route({ route: 'view' }), sentences]);
    expect(restricted).toContain("# This source's questions");
    expect(restricted).toContain('`plainWidgets` (inputs: id): MARKPLAIN widgets by id');
    expect(restricted).not.toContain('besideIt');
  });

  it('is left out whole of the overview beside a verdict refusal, for which the shipped prompt is used', async () => {
    const over = { settings: prompts('NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE', 'MARKOVERVIEW') };
    const replies = [route({ route: 'refuse', cause: 'verdict' }), JSON.stringify({ sentences: [{ text: 'A widget is made from a gadget.', cites: ['e1'] }] })];
    const open = await sentIn('administrator', over, 'Is this owner laundering money?', replies, VIEW);
    const restricted = await sentIn('investigator', over, 'Is this owner laundering money?', replies, VIEW);
    expectLeftOut(restricted, open, ['MARKOVERVIEW']);
  });

  it('is left out whole of a case summary, for which the shipped prompt is used', async () => {
    const drafted = async (role: RuledRole): Promise<string> => {
      const rig = await rigOf(role, { summary: true, stores: true, settings: { NEBURYX_SUMMARY_TYPOLOGY_FILE: file('summary-typology.md', TYPOLOGY), ...prompts('NEBURYX_SUMMARY_PROMPT_FILE', 'MARKSUMMARY') } });
      const before = stub.requests.length;
      stub.replies.push(sentences);
      const response = await rig.app.inject({
        method: 'POST',
        url: '/v1/summary',
        headers: { 'content-type': 'application/json', 'idempotency-key': `summary-key-of-sixteen-${role}` },
        payload: JSON.stringify({ investigationId: rig.investigationId, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }),
      });
      await rig.close();
      expect(response.statusCode, response.body).toBe(200);
      return stub.requests.slice(before).join('\n');
    };
    expectLeftOut(await drafted('investigator'), await drafted('administrator'), ['MARKSUMMARY', 'MARKTYPOLOGY']);
  });

  it('names a type to the model by its identifier where its display name names what is hidden, and keeps a description that names nothing hidden', async () => {
    const replies = [route({ route: 'view' }), JSON.stringify({ tool: 'view', values: {} }), '{"done":true}', sentences];
    const open = await sentIn('administrator', {}, 'Which bracket is in view?', replies);
    const restricted = await sentIn('investigator', {}, 'Which bracket is in view?', replies);
    expect(open).toContain('entity type Flywheel bracket');
    expect(restricted).toContain('entity type bracket');
    expect(restricted).toContain('MARKBRACKET');
    expect(restricted).not.toMatch(HIDDEN_WORDS);
  });

  it('sends the operator’s files as written, to a person a type is hidden from, where they name nothing hidden', async () => {
    const plain = (mark: string): string => file(`plain-${mark}.md`, `${mark}: answer briefly.`);
    const over = {
      classification: 'MARKPLAINCLASS questions of this source.',
      descriptions: { widget: 'MARKPLAINDESCRIPTION: a widget.' },
      settings: { NEBURYX_ASSISTANT_TYPOLOGY_FILE: plain('MARKPLAINTYPOLOGY'), NEBURYX_ASSISTANT_PROMPT_FILE: plain('MARKPLAINROUTER'), NEBURYX_ASSISTANT_VIEW_PROMPT_FILE: plain('MARKPLAINVIEW'), NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE: plain('MARKPLAINOVERVIEW') },
    };
    const loop = await sentIn('investigator', over, 'What is in view?', [route({ route: 'view' }), JSON.stringify({ tool: 'typology', values: {} }), JSON.stringify({ tool: 'view', values: {} }), '{"done":true}', sentences]);
    for (const mark of ['MARKPLAINCLASS', 'MARKPLAINDESCRIPTION', 'MARKPLAINTYPOLOGY', 'MARKPLAINROUTER', 'MARKPLAINVIEW']) expect(loop, mark).toContain(mark);
    const overview = await sentIn('investigator', over, 'Is this owner laundering money?', [route({ route: 'refuse', cause: 'verdict' }), JSON.stringify({ sentences: [{ text: 'A widget is made from a gadget.', cites: ['e1'] }] })], VIEW);
    expect(overview).toContain('MARKPLAINOVERVIEW');
  });

  it.each([
    ['both name nothing hidden', 'MARKPLAINSUMMARY: answer briefly.', 'MARKPLAINTYPOLOGY ring.', ['MARKPLAINSUMMARY', 'MARKPLAINTYPOLOGY'], []],
    ['the typology alone names something hidden', 'MARKPLAINSUMMARY: answer briefly.', TYPOLOGY, ['MARKPLAINSUMMARY'], ['MARKTYPOLOGY']],
  ])('sends a case summary the operator’s texts that name nothing hidden, where %s', async (name, prompt, typology, sent, left) => {
    const key = name.replaceAll(' ', '-');
    const rig = await rigOf('investigator', { summary: true, stores: true, settings: { NEBURYX_SUMMARY_PROMPT_FILE: file(`${key}-prompt.md`, prompt), NEBURYX_SUMMARY_TYPOLOGY_FILE: file(`${key}-typology.md`, typology) } });
    const before = stub.requests.length;
    stub.replies.push(sentences);
    const response = await rig.app.inject({ method: 'POST', url: '/v1/summary', headers: { 'content-type': 'application/json', 'idempotency-key': `summary-key-${key}` }, payload: JSON.stringify({ investigationId: rig.investigationId, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }) });
    await rig.close();
    expect(response.statusCode, response.body).toBe(200);
    const body = stub.requests.slice(before).join('\n');
    for (const mark of sent) expect(body, mark).toContain(mark);
    for (const mark of left) expect(body, mark).not.toContain(mark);
  });

  it('keeps the words of the person, whatever they name', async () => {
    const restricted = await sentIn('investigator', {}, 'Does W-1 turn a sprocket?', [route({ route: 'view' }), sentences]);
    expect(restricted).toContain('Does W-1 turn a sprocket?');
  });
});
