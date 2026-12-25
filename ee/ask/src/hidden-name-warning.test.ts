import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigureContext, ConfigureOutcome } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from './index.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

const prompts = mkdtempSync(join(tmpdir(), 'hidden-name-'));
afterAll(() => {
  removeAskFolders();
  rmSync(prompts, { recursive: true, force: true });
});

const CANARY = 'Quokka ledgers hum beneath the violet turbine.';
const EVENT = 'ai.hidden_name_sent';
const WITHHELD: NonNullable<ConfigureContext['withheldNames']> = { demo: { viewer: ['shape_card', 'ShapeCard'] } };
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
  readonly withheld?: ConfigureContext['withheldNames'];
  readonly features?: ConfigureContext['features'];
  readonly sources?: readonly string[];
}

async function configure(start: Start): Promise<ConfigureOutcome> {
  const env = { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: start.folder ?? folderOf(), ...start.env };
  const context = { sourceIds: start.sources ?? ['demo'], withheldNames: 'withheld' in start ? start.withheld : WITHHELD, ...(start.features === undefined ? {} : { features: start.features }) };
  const outcome = await createEnterpriseExtension().configure?.({ preview: true }, env, context);
  if (outcome === undefined) throw new Error('the extension has no configure');
  return outcome;
}

async function warningsOf(start: Start): Promise<string[]> {
  const outcome = await configure(start);
  if (!outcome.ok) throw new Error(outcome.problems.join('; '));
  return (outcome.warnings ?? []).filter((warning) => warning.event === EVENT).map((warning) => warning.message);
}

const warningFor = (from: string, roles = 'viewer: "shape_card", "ShapeCard"', sourceId = 'demo'): string =>
  `source "${sourceId}": ${from} names what is hidden from a role (${roles}) and is sent to the model as written, also for a person of that role; take the name out`;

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
    const withheld = { demo: { viewer: ['shape_card', 'LINKS'], investigator: ['LINKS'], administrator: ['absent_type'] } };
    const messages = await warningsOf({ folder: folderOf({ classification: 'A link joins a shape card to another.' }), withheld });
    expect(messages).toEqual([warningFor('classification.md', 'viewer: "shape_card", "LINKS"; investigator: "LINKS"')]);
  });

  it('is given for each source a prompt is sent with, and for a classification text only for its own source', async () => {
    const withheld = { demo: { viewer: ['shape_card'] }, other: { investigator: ['shape_card'] } };
    const folder = folderOf({ sources: ['demo', 'other'] });
    writeFileSync(join(folder, 'other', 'classification.md'), NAMED);
    const messages = await warningsOf({ folder, sources: ['demo', 'other'], withheld, env: { NEBURYX_SUMMARY_PROMPT_FILE: fileOf(NAMED) } });
    expect(messages).toEqual([
      warningFor('NEBURYX_SUMMARY_PROMPT_FILE', 'viewer: "shape_card"'),
      warningFor('classification.md', 'investigator: "shape_card"', 'other'),
      warningFor('NEBURYX_SUMMARY_PROMPT_FILE', 'investigator: "shape_card"', 'other'),
    ]);
  });

  it.each([
    ['in another case', 'SHAPECARD records', ['ShapeCard']],
    ['as a plural', 'compare the shapecards', ['ShapeCard']],
    ['with its words apart', 'a shape card', ['ShapeCard']],
    ['with its words hyphenated, as a plural', 'shape-cards', ['shape_card']],
    ['wrapped over two lines of a paragraph', 'compare the shape\ncard with another', ['shape_card']],
    ['of a type hidden because it shares a label with the named one', 'the gizmo records', ['gadget', 'Gadget', 'gizmo']],
  ])('finds a name %s', async (_how, text, names) => {
    expect(await warningsOf({ folder: folderOf({ classification: text }), withheld: { demo: { viewer: names } } })).toHaveLength(1);
  });

  it('finds a name in the label of a template intent alone, and in its name alone', async () => {
    expect(await warningsOf({ folder: folderOf({ intents: { plain: template('Every Shape Card') } }) })).toEqual([warningFor(INTENTS, 'viewer: "shape_card", "ShapeCard"')]);
    expect(await warningsOf({ folder: folderOf({ intents: { 'shape-cards-by-id': template() } }) })).toEqual([warningFor(INTENTS)]);
  });

  it('does not join the name of one intent to the label of the next, nor one passage to another', async () => {
    const folder = folderOf({ classification: '# About a shape\ncard games are not asked here', intents: { 'by-shape': template(), 'card-list': template() } });
    expect(await warningsOf({ folder })).toEqual([]);
  });

  it('is not given when only the typology names it', async () => {
    const env = Object.fromEntries(TYPOLOGY_SETTINGS.map((setting) => [setting, fileOf(`- ${NAMED}`)]));
    expect(await warningsOf({ folder: folderOf({ typology: `- ${NAMED}` }) })).toEqual([]);
    expect(await warningsOf({ env })).toEqual([]);
  });

  it('is not given with no rule, or when no text names what is hidden', async () => {
    const start = everywhere();
    expect(await warningsOf({ ...start, withheld: undefined })).toEqual([]);
    expect(await warningsOf({ ...start, withheld: { demo: { viewer: ['absent_type'] } } })).toEqual([]);
  });

  it('is not given for a shipped prompt, nor for a query of the folder, which no person with a hidden type is offered', async () => {
    const folder = folderOf({ intents: { shape_cards: query } });
    // words the shipped prompts hold
    expect(await warningsOf({ folder, withheld: { demo: { viewer: ['sentence', 'element'] } } })).toEqual([]);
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
