import type { AskFolder, AskIntent, ExtensionRequest, ExtensionRoute, HiddenTypes } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { overPermittedFolder } from './permitted-folder.js';

const SOURCE = 'demo';
const place = { entityType: 'maker', stableId: '$id' };
const template = (name: string, settings: Readonly<Record<string, unknown>>): AskIntent => ({ name, parameters: ['id'], kind: 'template', template: 'entity', settings });
const INTENTS: readonly AskIntent[] = [
  template('asRef', { ref: place }),
  template('asEnd', { ends: [place, { entityType: '$other', stableId: '$to' }] }),
  template('asEntityTypes', { entityTypes: ['widget'], text: '$id' }),
  template('asNeighbor', { ref: place, neighborTypes: ['gadget'] }),
  template('asAttribute', { ref: place, attributeType: 'shape', via: 'USES' }),
  template('asTarget', { ref: place, targetType: 'gadget', via: ['OWNS'] }),
  template('asRelTypes', { ref: place, relTypes: ['SENT'] }),
  // a value that only reads like a type name is not one
  template('asText', { entityTypes: ['$type'], text: 'widget' }),
  { name: 'asQuery', parameters: ['id'], kind: 'query', query: { text: 'MATCH (n) RETURN n', sha256: 'a'.repeat(64) } },
];
const folder: AskFolder = { sourceIds: [SOURCE], source: () => ({ classification: { text: 'As written.', sha256: '' }, intents: INTENTS }), intent: (_sourceId, name) => INTENTS.find((intent) => intent.name === name) };

/** The folder a route is given for a request of a person with this much hidden. */
async function givenTo(hidden: HiddenTypes | undefined, held: AskFolder = folder): Promise<AskFolder> {
  let seen: AskFolder | undefined;
  const route = overPermittedFolder(
    () => held,
    (cut): ExtensionRoute => ({ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: undefined as never, handler: () => Promise.resolve((seen = cut())) }),
  );
  await route.handler({ hiddenTypes: () => hidden } as unknown as ExtensionRequest);
  if (seen === undefined) throw new Error('no folder');
  return seen;
}
const namesOf = (given: AskFolder): readonly string[] => (given.source(SOURCE)?.intents ?? []).map((intent) => intent.name);
const without = (all: readonly string[], hidden: readonly string[]): readonly string[] => all.filter((name) => !hidden.includes(name));
const hiding = (entityTypes: readonly string[], relationshipTypes: readonly string[] = [], rules: readonly string[] = []): HiddenTypes => ({
  entityTypes,
  relationshipTypes,
  names: [...entityTypes, ...relationshipTypes],
  shown: { entityTypes: without(['maker', 'widget', 'gadget', 'shape'], entityTypes), relationshipTypes: without(['USES', 'OWNS', 'SENT'], relationshipTypes), derivedRules: without(['shared-shape'], rules) },
});

describe('the folder a route is given', () => {
  it('is the folder itself for a person with nothing hidden', async () => {
    const given = await givenTo(undefined);
    expect(namesOf(given)).toEqual(INTENTS.map((intent) => intent.name));
    expect(given.intent(SOURCE, 'asQuery')).toBe(INTENTS.at(-1));
  });

  it.each([
    ['maker', ['asEntityTypes', 'asText']],
    ['widget', ['asRef', 'asEnd', 'asNeighbor', 'asAttribute', 'asTarget', 'asRelTypes', 'asText']],
    ['gadget', ['asRef', 'asEnd', 'asEntityTypes', 'asAttribute', 'asRelTypes', 'asText']],
    ['shape', ['asRef', 'asEnd', 'asEntityTypes', 'asNeighbor', 'asTarget', 'asRelTypes', 'asText']],
  ])('leaves out every query and each intent that names the hidden entity type %s', async (type, left) => {
    const given = await givenTo(hiding([type]));
    expect(namesOf(given)).toEqual(left);
    for (const intent of INTENTS) expect(given.intent(SOURCE, intent.name) !== undefined, intent.name).toBe(left.includes(intent.name));
    expect(given.source(SOURCE)?.classification.text).toBe('As written.');
  });

  it.each([
    ['USES', 'asAttribute'],
    ['OWNS', 'asTarget'],
    ['SENT', 'asRelTypes'],
  ])('leaves out the intent that names the hidden relationship type %s', async (type, gone) => {
    expect(namesOf(await givenTo(hiding([], [type])))).toEqual(INTENTS.map((intent) => intent.name).filter((name) => name !== gone && name !== 'asQuery'));
  });

  it('leaves out an intent over a derived rule the view does not hold, and one that names what nothing declares, alike', async () => {
    const over = (ruleId: string): AskIntent => template(ruleId, { ref: place, ruleId });
    const unknown = template('unknown', { ref: place, targetType: 'nothing' });
    const all = [...INTENTS, over('shared-shape'), over('hidden-rule'), unknown];
    const given = await givenTo(hiding(['unused']), { ...folder, source: () => ({ classification: { text: '', sha256: '' }, intents: all }), intent: (_sourceId, name) => all.find((intent) => intent.name === name) });
    expect(namesOf(given)).toContain('shared-shape');
    expect(namesOf(given)).not.toContain('hidden-rule');
    expect(namesOf(given)).not.toContain('unknown');
    expect(given.intent(SOURCE, 'hidden-rule')).toBeUndefined();
  });

  it('leaves out every query when something is hidden that no intent names', async () => {
    expect(namesOf(await givenTo(hiding(['unused'])))).not.toContain('asQuery');
  });
});
