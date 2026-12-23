import { describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { packRig } from '../testing/agent-pack-rig.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { PACKS, packMappingText, type Pack } from '../testing/pack-fixtures.js';

/** An entity type of the pack that the seeded pattern does not use, so that the run still has its work to do, and its label. */
function hiddenTypeOf(pack: Pack) {
  const source = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0];
  if (source === undefined) throw new Error('the pack has no source');
  const preset = source.presets.find((each) => each.template === 'shared-attribute');
  const used = new Set([preset?.bind['anchor'], preset?.bind['attribute']].map((type) => source.entities.find((entity) => entity.type === type)?.label));
  const hidden = source.entities.find((entity) => !used.has(entity.label));
  if (hidden === undefined) throw new Error('every label of the pack is used by the pattern');
  const declared = { entityTypes: new Set(source.entities.map((entity) => entity.type)), relationshipTypes: new Set(source.relationships.map((relationship) => relationship.type)) };
  return { hidden, declared };
}

/** The text of every statement of one finished run, the schema read apart. */
async function statementsOf(pack: Pack, restriction: Parameters<typeof packRig>[4]) {
  const rig = await packRig(pack, {}, undefined, undefined, restriction);
  const runId = await rig.begin();
  const state = (await rig.ended(runId)).state;
  const statements = rig.app.executor.calls.filter((call) => call.templateId !== 'schema-indexes').map((call) => call.cypher);
  const reads = [...rig.gateCalls];
  await rig.stop();
  return { state, statements, reads };
}

describe.each(PACKS.map((pack) => [pack] as const))('an agent run for a person a type is hidden from, on the %s pack', (pack) => {
  it('reads every step under the restriction, so its figures are counted from what that person may see', async () => {
    const { hidden, declared } = hiddenTypeOf(pack);
    const excluded = new RegExp(`NOT \\w+:\`${hidden.label}\``);
    const restricted = await statementsOf(pack, { policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: [hidden.type] } }), declaredTypesOf: () => declared });
    const free = await statementsOf(pack, {});
    expect(restricted.state).toBe(free.state);
    expect(restricted.reads).toContain('shared-attribute');
    expect(restricted.statements.length).toBeGreaterThan(0);
    expect(restricted.statements.filter((statement) => !excluded.test(statement))).toEqual([]);
    expect(free.statements.filter((statement) => excluded.test(statement))).toEqual([]);
  });
});
