import { STOP_LISTED_FLAG, parseAuditDetail, type GraphNode } from '@neburyx/contracts';
import { analysisOffer, STEP_ACTION } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { analysisRolesOf, stopListPropertiesOf } from '../../../../services/api/src/mapping/roles.js';
import { PACKS, packSource, type Pack } from '../../../../services/api/src/testing/pack-fixtures.js';
import { analysisRig, link, node, prop } from '../testing/analysis-rig.js';
import type { ProjectionRoles } from './projection/roles.js';
import { askRunResultSchema, type AskRunResult } from '@neburyx/contracts';
import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { checkedTextOf, withPartsCited } from '../case-summary/judge.js';
import { analysisReadOf } from './starter-read.js';
import { assembleResults } from './tool-answer.js';

const chosen = process.env['NEBURYX_TEST_PACK'];
const packs: readonly Pack[] = PACKS.filter((pack) => chosen === undefined || chosen === pack);
type Output = Record<string, unknown>;
const listOf = (value: unknown): Output[] => (Array.isArray(value) ? (value as Output[]) : []);

/** The roles of a shipped pack as the application reads them from its mapping file, and the names of its types and links read from the same file: no name of a pack is written here. */
function packOf(pack: Pack) {
  const source = packSource(pack);
  const roles = analysisRolesOf(source);
  const [actor] = roles.actors;
  if (actor === undefined) throw new Error('the pack declares no actor');
  const stopLists = stopListPropertiesOf(source.derived);
  const identifiers = roles.identifiers.map((identifier) => {
    const joining = source.relationships.find((relationship) => relationship.from === actor && relationship.to === identifier.entityType);
    if (joining === undefined) throw new Error('no relationship type joins the actor to an identifier');
    return { ...identifier, link: joining.type, stopListed: stopLists.has(identifier.entityType) };
  });
  const projection: ProjectionRoles = { actors: [...roles.actors], identifiers: roles.identifiers, relationships: [] };
  return { roles, projection, actor, identifiers };
}

const flagged = (held: GraphNode): GraphNode => ({ ...held, qualityFlags: [STOP_LISTED_FLAG] });
const PRODUCT: AskRunResult = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 1, scope: 'rows' }, nodes: [], edges: [], notices: [], warnings: [] } });

/** Whether the answer's checker keeps a sentence that cites the analysis's finding line, built from what the tool gave the model. */
function keptOn(text: string): (sentence: string) => boolean {
  const [first = '', ...sentences] = text.split('\n');
  const starter = analysisReadOf('shared_identifiers', first, sentences);
  if (starter === undefined) throw new Error('the result is not a usable result');
  const { assembled } = assembleResults([{ tool: 'byId', result: PRODUCT }, { tool: 'shared_identifiers', starter }]);
  const checked = checkedTextOf(assembled);
  return (sentence) => withPartsCited(judgeSentences([{ text: sentence, cites: ['s2'] }], checked), checked).kept.length === 1;
}

describe.each(packs)('shared_identifiers over the roles of the %s pack', (pack) => {
  const { roles, projection, actor, identifiers } = packOf(pack);
  const [a1, a2, a3, a4] = ['A1', 'A2', 'A3', 'A4'].map((id) => node(actor, id)) as [GraphNode, GraphNode, GraphNode, GraphNode];
  const rigOf = (nodes: readonly GraphNode[], edges: Parameters<typeof analysisRig>[0]['edges'], over: Partial<Parameters<typeof analysisRig>[0]> = {}) => analysisRig({ nodes, edges, roles: projection, analysisRoles: roles, ...over });
  const stepsOf = (events: Parameters<typeof parseAuditDetail>[0][]) => events.map((detail) => parseAuditDetail(detail).step);

  it('does not offer flow_summary: a call by name is not offered, with its one event, and reads nothing', async () => {
    expect(analysisOffer(roles)).toEqual({ find_cycles: true, rank_and_group: true, flow_summary: false, shared_identifiers: true });
    const rig = rigOf([a1, a2], []);
    expect(rig.installed).not.toContain('flow_summary');
    await rig.call('flow_summary', { windowStart: '2026-03-01T00:00:00Z', maxDelaySeconds: 60 });
    expect(rig.events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step?.outcome)).toEqual(['not-offered']);
    expect(rig.reads).toHaveLength(0);
  });

  it.each(identifiers.map((identifier) => [identifier.entityType, identifier] as const))('groups two actors that hold one %s node by node', async (_type, identifier) => {
    const held = node(identifier.entityType, 'I1');
    const rig = rigOf([a1, a2, held], [link(identifier.link, a1, held, 'E1'), link(identifier.link, a2, held, 'E2')]);
    const { result, text } = await rig.call('shared_identifiers', { basis: 'node' });
    expect(result.status).toBe('ok');
    expect(listOf((result.output as Output).groups)).toHaveLength(1);
    expect(text).not.toContain('stop list');
  });

  const valued = identifiers.filter((identifier) => identifier.valueProperty !== undefined);
  const unvalued = identifiers.filter((identifier) => identifier.valueProperty === undefined);

  it.runIf(valued.length === 0)('says no identifier value is mapped, so the groups are by shared node only', async () => {
    const [identifier] = identifiers;
    if (identifier === undefined) throw new Error('the pack declares no identifier');
    const held = node(identifier.entityType, 'I1');
    const { text } = await rigOf([a1, a2, held], [link(identifier.link, a1, held, 'E1'), link(identifier.link, a2, held, 'E2')]).call('shared_identifiers', { basis: 'both' });
    const [first = '', ...sentences] = text.split('\n');
    expect(analysisReadOf('shared_identifiers', first, sentences)?.parts).toEqual(['no identifier value mapped: groups by shared identifier only']);
  });

  it.each(valued.map((identifier) => [identifier.entityType, identifier] as const))('groups two actors whose %s nodes have one value, names the key compared, and no finding line holds the value', async (_type, identifier) => {
    const value = 'VALUE-SHARED-1';
    const [i1, i2] = ['I1', 'I2'].map((id) => node(identifier.entityType, id, [prop(identifier.valueProperty ?? '', value)])) as [GraphNode, GraphNode];
    const { result, text } = await rigOf([a1, a2, i1, i2], [link(identifier.link, a1, i1, 'E1'), link(identifier.link, a2, i2, 'E2')]).call('shared_identifiers', { basis: 'value' });
    expect(listOf((result.output as Output).groups).map((group) => group.basis)).toEqual(['value']);
    const [first = '', ...sentences] = text.split('\n');
    const read = analysisReadOf('shared_identifiers', first, sentences);
    expect(read?.parts.join(' ')).toMatch(/^values compared only within: /u);
    expect(JSON.stringify(read?.findings)).not.toContain(value);
  });

  it.runIf(unvalued.length > 0)('compares no value on an identifier whose value is its stable ID', () => {
    for (const identifier of unvalued) expect(identifier.valueProperty).toBeUndefined();
  });

  const stopListed = identifiers.filter((identifier) => identifier.stopListed);

  it.each(stopListed.map((identifier) => [identifier.entityType, identifier] as const))('leaves out a %s node on the stop list, counts it exact in the sentence, the event and the finding line, and still groups the one not on it', async (_type, identifier) => {
    const listed = flagged(node(identifier.entityType, 'I1'));
    const open = node(identifier.entityType, 'I2');
    const rig = rigOf([a1, a2, a3, a4, listed, open], [link(identifier.link, a1, listed, 'E1'), link(identifier.link, a2, listed, 'E2'), link(identifier.link, a3, open, 'E3'), link(identifier.link, a4, open, 'E4')]);
    const { result, text } = await rig.call('shared_identifiers', { basis: 'node' });
    const groups = listOf((result.output as Output).groups);
    expect(groups).toHaveLength(1);
    expect(JSON.stringify(groups)).not.toContain('"I1"');
    expect(text).toContain('Identifiers left out because they are on a stop list: 1 (exact).');
    const step = stepsOf(rig.events.filter((event) => event.action === STEP_ACTION).map((event) => event.detail)).at(-1);
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'stopListedIdentifiers', count: 1, quality: 'exact' }]));
    const [first = '', ...sentences] = text.split('\n');
    expect(analysisReadOf('shared_identifiers', first, sentences)?.counts).toContainEqual({ name: 'identifiers on a stop list', count: { quality: 'exact', value: 1, scope: 'input' } });
  });

  it.each(stopListed.map((identifier) => [identifier.entityType, identifier] as const))('counts a %s node on the stop list as a lower bound when a reference was not read, since an unread one was never checked', async (_type, identifier) => {
    const listed = flagged(node(identifier.entityType, 'I1'));
    const rig = rigOf([a1, a2, listed], [link(identifier.link, a1, listed, 'E1'), link(identifier.link, a2, listed, 'E2')], {
      reader: (refs) => ({ nodes: [a1, a2, listed].filter((held) => refs.entities.some((ref) => ref.stableId === held.ref.stableId)), edges: [], unresolved: 1, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 }),
    });
    const { text } = await rig.call('shared_identifiers', { basis: 'node' });
    expect(text).toContain('Identifiers left out because they are on a stop list: 1 (lowerBound).');
  });

  it.each(stopListed.map((identifier) => [identifier.entityType, identifier] as const))('counts a %s node on the stop list as a lower bound when an element was left out for export', async (_type, identifier) => {
    const listed = flagged(node(identifier.entityType, 'I1'));
    const rig = rigOf([a1, a2, listed], [link(identifier.link, a1, listed, 'E1'), link(identifier.link, a2, listed, 'E2')], {
      reader: (refs) => ({ nodes: [a1, a2, listed].filter((held) => refs.entities.some((ref) => ref.stableId === held.ref.stableId)), edges: [], unresolved: 0, omitted: true, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 }),
    });
    const { text } = await rig.call('shared_identifiers', { basis: 'node' });
    expect(text).toContain('Identifiers left out because they are on a stop list: 1 (lowerBound).');
  });

  it.each(stopListed.map((identifier) => [identifier.entityType, identifier] as const))('counts a %s node on the stop list as a lower bound when the read limit left references unread', async (_type, identifier) => {
    const listed = flagged(node(identifier.entityType, 'I1'));
    const others = Array.from({ length: 100 }, (_, index) => node(actor, `B${index}`));
    const rig = rigOf([a1, a2, listed, ...others], [link(identifier.link, a1, listed, 'E1'), link(identifier.link, a2, listed, 'E2')], { runCeilings: { reads: 1 } });
    const { text } = await rig.call('shared_identifiers', { basis: 'node' });
    expect(rig.reads).toHaveLength(1);
    expect(text).toContain('Identifiers left out because they are on a stop list: 1 (lowerBound).');
  });

  it.each([['find_cycles', {}], ['rank_and_group', { measure: 'degree' }]] as const)('leaves a node on the stop list in the input of %s', async (tool, args) => {
    const [identifier] = stopListed.length > 0 ? stopListed : identifiers;
    if (identifier === undefined) throw new Error('the pack declares no identifier');
    const listed = flagged(node(identifier.entityType, 'I1'));
    const rig = rigOf([a1, a2, listed], [link(identifier.link, a1, listed, 'E1'), link(identifier.link, a2, listed, 'E2')]);
    const { text } = await rig.call(tool, args);
    expect(text).toContain('3 nodes and 2 links');
    expect(text).not.toContain('stop list');
  });

  it.runIf(stopListed.length > 0)('writes neither the stop-list property nor its value in the result, the sentences or the event', async () => {
    const [identifier] = stopListed;
    if (identifier === undefined) throw new Error('the pack has no stop list');
    const listed = flagged(node(identifier.entityType, 'I1'));
    const rig = rigOf([a1, a2, listed], [link(identifier.link, a1, listed, 'E1'), link(identifier.link, a2, listed, 'E2')]);
    const { text } = await rig.call('shared_identifiers', { basis: 'node' });
    const properties = [...stopListPropertiesOf(packSource(pack).derived).values()].flat();
    for (const written of [text, JSON.stringify(rig.events)]) for (const property of properties) expect(written).not.toContain(property);
  });

  const [listedType] = stopListed;
  const listedOnly = async (reader?: Parameters<typeof analysisRig>[0]['reader']) => {
    if (listedType === undefined) throw new Error('the pack has no stop list');
    const listed = flagged(node(listedType.entityType, 'I1'));
    const edges = [link(listedType.link, a1, listed, 'E1'), link(listedType.link, a2, listed, 'E2')];
    return rigOf([a1, a2, listed], edges, reader === undefined ? {} : { reader }).call('shared_identifiers', { basis: 'node' });
  };

  it.runIf(listedType !== undefined)('lets an answer state the exact stop-list count the finding line labels, and refuses another figure', async () => {
    const kept = keptOn((await listedOnly()).text);
    expect(kept('The analysis found 3 identifiers on a stop list.')).toBe(false);
    expect(kept('The analysis left out 1 identifier on a stop list.')).toBe(true);
  });

  it.runIf(listedType !== undefined)('lets an answer state a lower-bound stop-list count only with its label', async () => {
    const listed = flagged(node(listedType?.entityType ?? '', 'I1'));
    const kept = keptOn((await listedOnly((refs) => ({ nodes: [a1, a2, listed].filter((held) => refs.entities.some((ref) => ref.stableId === held.ref.stableId)), edges: [link(listedType?.link ?? '', a1, listed, 'E1')], unresolved: 1, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 }))).text);
    expect(kept('The analysis left out exactly 1 identifier on a stop list.')).toBe(false);
    expect(kept('The analysis left out 1 identifier on a stop list.')).toBe(false);
    expect(kept('The analysis left out ≥ 1 identifier on a stop list.')).toBe(true);
  });

  it.runIf(listedType !== undefined)('refuses a claim that no identifier is shared when the only shared one was on the stop list', async () => {
    const kept = keptOn((await listedOnly()).text);
    expect(kept('No shared identifier was found.')).toBe(false);
  });

  it('keeps a claim of no shared identifier when the part was examined in full, and refuses one that names no part of the analysis', async () => {
    const [identifier] = identifiers;
    if (identifier === undefined) throw new Error('the pack declares no identifier');
    const own = [node(identifier.entityType, 'I1'), node(identifier.entityType, 'I2')] as const;
    const kept = keptOn((await rigOf([a1, a2, ...own], [link(identifier.link, a1, own[0], 'E1'), link(identifier.link, a2, own[1], 'E2')]).call('shared_identifiers', { basis: 'node' })).text);
    expect(kept('No shared identifiers were found in the input.')).toBe(true);
    // "shared identifier" is the name of the part; a sentence that does not name it is not backed by the analysis, whatever it means
    expect(kept('No identifiers are shared.')).toBe(false);
  });
});
