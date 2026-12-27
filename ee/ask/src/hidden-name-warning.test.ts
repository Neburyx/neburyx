import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigureContext, ConfigureOutcome, HiddenTypes } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from './index.js';
import { hiddenBeside, makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

const prompts = mkdtempSync(join(tmpdir(), 'hidden-name-'));
afterAll(() => {
  removeAskFolders();
  rmSync(prompts, { recursive: true, force: true });
});

const CANARY = 'Quokka ledgers hum beneath the violet turbine.';
const EVENT = 'ai.hidden_name_left_out';
/** What is hidden from a role: the names looked for, and by default no type that a template intent of the test folders names, so that the role is offered them. */
const hides = (names: readonly string[], entityTypes: readonly string[] = ['gizmo'], relationshipTypes: readonly string[] = []): HiddenTypes => hiddenBeside({ entityTypes, relationshipTypes, names });
const CARDS = ['shape_card', 'ShapeCard'];
const HIDDEN: NonNullable<ConfigureContext['hiddenTypesByRole']> = { demo: { investigator: hides(CARDS) } };
const NAMED = `${CANARY}\nAsk about a shape card when the person wants one.`;

const PROMPT_SETTINGS = ['NEBURYX_SUMMARY_PROMPT_FILE', 'NEBURYX_ASSISTANT_PROMPT_FILE', 'NEBURYX_ASSISTANT_VIEW_PROMPT_FILE', 'NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE'] as const;
const TYPOLOGY_SETTINGS = ['NEBURYX_SUMMARY_TYPOLOGY_FILE', 'NEBURYX_ASSISTANT_TYPOLOGY_FILE'] as const;

const template = (label?: string) => ({ ...(label === undefined ? {} : { label }), parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } });
const query = { parameters: ['id'], query: 'MATCH (n) WHERE n.id = $id RETURN n LIMIT 5' };

let files = 0;
function fileOf(text: string): string {
  files += 1;
  const path = join(prompts, `text-${files}.md`);
  writeFileSync(path, text);
  return path;
}

function folderOf(input: { readonly sources?: readonly string[]; readonly classification?: string; readonly intents?: unknown; readonly typology?: string } = {}): string {
  const sources = input.sources ?? ['demo'];
  const folder = makeAskFolder(sources, input.intents ?? { byId: query });
  for (const id of sources) {
    if (input.classification !== undefined) writeFileSync(join(folder, id, 'classification.md'), input.classification);
    if (input.typology !== undefined) writeFileSync(join(folder, id, 'typologies.md'), input.typology);
  }
  return folder;
}

interface Start {
  readonly folder?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly hidden?: ConfigureContext['hiddenTypesByRole'];
  readonly features?: ConfigureContext['features'];
  readonly sources?: readonly string[];
  readonly typeDescriptions?: ConfigureContext['typeDescriptions'];
}

async function configure(start: Start): Promise<ConfigureOutcome> {
  const env = { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: start.folder ?? folderOf(), ...start.env };
  const context = { sourceIds: start.sources ?? ['demo'], hiddenTypesByRole: 'hidden' in start ? start.hidden : HIDDEN, ...(start.features === undefined ? {} : { features: start.features }), ...(start.typeDescriptions === undefined ? {} : { typeDescriptions: start.typeDescriptions }) };
  const outcome = await createEnterpriseExtension().configure?.({ preview: true }, env, context);
  if (outcome === undefined) throw new Error('the extension has no configure');
  return outcome;
}

async function warningsOf(start: Start): Promise<string[]> {
  const outcome = await configure(start);
  if (!outcome.ok) throw new Error(outcome.problems.join('; '));
  return (outcome.warnings ?? []).filter((warning) => warning.event === EVENT).map((warning) => warning.message);
}

/** What the product does for a person of the role in place of sending the text as written. */
const afterwards = (from: string): string => {
  if (from === 'classification.md') return 'it is not sent for a person of that role: the model is given the list of the questions they may ask in its place';
  if (from === INTENTS) return 'the question is not offered to a person of that role';
  return from.endsWith('_PROMPT_FILE') ? 'it is not sent for a person of that role: the shipped prompt is used in its place' : 'it is not sent for a person of that role';
};
const warningFor = (from: string, roles = 'investigator: "shape_card", "ShapeCard"', sourceId = 'demo'): string => `source "${sourceId}": ${from} names what is hidden from a role (${roles}), so ${afterwards(from)}; take the name out`;

/** Every text the warning is about names the hidden type, and carries the canary. */
const everywhere = (): Required<Pick<Start, 'folder' | 'env'>> => ({
  folder: folderOf({ classification: NAMED, intents: { byId: query, shape_cards: template(`${CANARY} Shape cards`) } }),
  env: Object.fromEntries(PROMPT_SETTINGS.map((setting) => [setting, fileOf(NAMED)])),
});

const INTENTS = 'a name or label of a template intent in intents.json';

describe('the warning for a text of the operator that names a hidden type', () => {
  it('holds no path and no other word of any text, and the start goes on', async () => {
    const start = everywhere();
    const outcome = await configure(start);
    expect(outcome.ok).toBe(true);
    const messages = JSON.stringify(outcome.ok ? outcome.warnings : []);
    for (const path of [start.folder, prompts, ...Object.values(start.env), tmpdir()]) expect(messages).not.toContain(path);
    for (const word of CANARY.replace('.', '').split(' ').filter((word) => word.length > 3)) expect(messages.toLowerCase()).not.toContain(word.toLowerCase());
    expect(messages).not.toContain('wants one');
  });

  it('is given once for the classification text, for each replacement prompt and for the template intents', async () => {
    expect(await warningsOf(everywhere())).toEqual(['classification.md', INTENTS, ...PROMPT_SETTINGS].map((from) => warningFor(from)));
  });

  it('is given once for a text and source, with each role it is hidden from and the names hidden from that one', async () => {
    const hidden = { demo: { investigator: hides(['shape_card', 'LINKS']), administrator: hides(['LINKS']), viewer: hides(['absent_type']) } };
    const messages = await warningsOf({ folder: folderOf({ classification: 'A link joins a shape card to another.' }), hidden });
    expect(messages).toEqual([warningFor('classification.md', 'investigator: "shape_card", "LINKS"; administrator: "LINKS"')]);
  });

  it('is given for each source a prompt is sent with, and for a classification text only for its own source', async () => {
    const hidden = { demo: { investigator: hides(['shape_card']) }, other: { administrator: hides(['shape_card']) } };
    const folder = folderOf({ sources: ['demo', 'other'] });
    writeFileSync(join(folder, 'other', 'classification.md'), NAMED);
    const messages = await warningsOf({ folder, sources: ['demo', 'other'], hidden, env: { NEBURYX_SUMMARY_PROMPT_FILE: fileOf(NAMED) } });
    expect(messages).toEqual([
      warningFor('NEBURYX_SUMMARY_PROMPT_FILE', 'investigator: "shape_card"'),
      warningFor('classification.md', 'administrator: "shape_card"', 'other'),
      warningFor('NEBURYX_SUMMARY_PROMPT_FILE', 'administrator: "shape_card"', 'other'),
    ]);
  });

  it.each([
    ['an entity type', hides(CARDS, ['shape'])],
    ['a relationship type', hides(CARDS, [], ['USES_SHAPE'])],
    ['the type it starts from', hides(CARDS, ['widget'])],
  ])('leaves out an intent the role is not offered because it names %s hidden from it', async (_what, hidden) => {
    const folder = folderOf({ intents: { shape_cards: template(`${CANARY} Shape cards`) } });
    expect(await warningsOf({ folder, hidden: { demo: { investigator: hidden } } })).toEqual([]);
  });

  it('names for an intent only the roles that are offered it, and still warns of every role for a text sent to all', async () => {
    const hidden = { demo: { investigator: hides(CARDS), administrator: hides(CARDS, ['shape']) } };
    const messages = await warningsOf({ folder: folderOf({ classification: NAMED, intents: { shape_cards: template() } }), hidden });
    expect(messages).toEqual([warningFor('classification.md', 'investigator: "shape_card", "ShapeCard"; administrator: "shape_card", "ShapeCard"'), warningFor(INTENTS)]);
  });

  it.each([
    ['in another case', 'SHAPECARD records', ['ShapeCard']],
    ['as a plural', 'compare the shapecards', ['ShapeCard']],
    ['with its words apart', 'a shape card', ['ShapeCard']],
    ['with its words hyphenated, as a plural', 'shape-cards', ['shape_card']],
    ['wrapped over two lines of a paragraph', 'compare the shape\ncard with another', ['shape_card']],
    ['of a type hidden because it shares a label with the named one', 'the gizmo records', ['gadget', 'Gadget', 'gizmo']],
  ])('finds a name %s', async (_how, text, names) => {
    expect(await warningsOf({ folder: folderOf({ classification: text }), hidden: { demo: { investigator: hides(names) } } })).toHaveLength(1);
  });

  it('finds a name in the label of a template intent alone, and in its name alone', async () => {
    expect(await warningsOf({ folder: folderOf({ intents: { plain: template('Every Shape Card') } }) })).toEqual([warningFor(INTENTS)]);
    expect(await warningsOf({ folder: folderOf({ intents: { 'shape-cards-by-id': template() } }) })).toEqual([warningFor(INTENTS)]);
  });

  it('does not join the name of one intent to the label of the next', async () => {
    const folder = folderOf({ intents: { 'by-shape': template(), 'card-list': template() } });
    expect(await warningsOf({ folder })).toEqual([]);
  });

  it('is given for the typology that is sent: the file the operator names, or else that of the source\'s folder', async () => {
    expect(await warningsOf({ folder: folderOf({ typology: `- ${NAMED}` }) })).toEqual([warningFor('typologies.md')]);
    const env = Object.fromEntries(TYPOLOGY_SETTINGS.map((setting) => [setting, fileOf(`- ${NAMED}`)]));
    expect(await warningsOf({ folder: folderOf({ typology: `- ${NAMED}` }), env })).toEqual(TYPOLOGY_SETTINGS.map((setting) => warningFor(setting)));
    expect(await warningsOf({ folder: folderOf({ typology: `- ${NAMED}` }), features: { ask: true, summary: false, assistant: false } })).toEqual([]);
  });

  it('is given for a description or display name of a type the role is shown, and not for one of a type hidden from it', async () => {
    const described = (type: string, over: Partial<{ readonly description: string; readonly displayName: string }>) => ({ demo: { entityTypes: [{ type, label: type, displayName: type, ...over }], relationshipTypes: [] } });
    const from = 'a description or display name of a type in the mapping file';
    expect(await warningsOf({ typeDescriptions: described('widget', { description: NAMED }) })).toEqual([warningFor(from)]);
    expect(await warningsOf({ typeDescriptions: described('widget', { displayName: 'Shape card holder' }) })).toEqual([warningFor(from)]);
    expect(await warningsOf({ typeDescriptions: described('gizmo', { description: NAMED }) })).toEqual([]);
  });

  it('is not given with no rule, or when no text names what is hidden', async () => {
    const start = everywhere();
    expect(await warningsOf({ ...start, hidden: undefined })).toEqual([]);
    expect(await warningsOf({ ...start, hidden: {} })).toEqual([]);
    expect(await warningsOf({ ...start, hidden: { demo: { investigator: hides(['absent_type']) } } })).toEqual([]);
  });

  it('is not given for a shipped prompt, nor for a query of the folder, which no person with a hidden type is offered', async () => {
    const folder = folderOf({ intents: { shape_cards: query } });
    // words the shipped prompts hold
    expect(await warningsOf({ folder, hidden: { demo: { investigator: hides(['sentence', 'element']) } } })).toEqual([]);
    expect(await warningsOf({ folder })).toEqual([]);
  });

  it('is not given with Ask and the AI features off', async () => {
    expect(await configure({ ...everywhere(), features: { ask: false, summary: false, assistant: false } })).toEqual({ ok: true });
  });

  it.each([
    ['Ask alone', { ask: true, summary: false, assistant: false }, ['classification.md']],
    ['the case summary alone', { ask: false, summary: true, assistant: false }, ['NEBURYX_SUMMARY_PROMPT_FILE']],
    ['the assistant alone', { ask: false, summary: false, assistant: true }, ['classification.md', INTENTS, 'NEBURYX_ASSISTANT_PROMPT_FILE', 'NEBURYX_ASSISTANT_VIEW_PROMPT_FILE', 'NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE']],
  ])('is given with %s only for what that sends', async (_what, features, from) => {
    expect(await warningsOf({ ...everywhere(), features })).toEqual(from.map((each) => warningFor(each)));
  });
});
