import { savedCheckedListResponseSchema, agentRunAuditDetailSchema, agentRunResultResponseSchema, communityDecision, entityViewKey } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { packRig } from '../testing/agent-pack-rig.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { PACKS, packMappingText, type Pack } from '../testing/pack-fixtures.js';
import type { Seams } from '../seams/seams.js';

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

/** One finished run: what its closing event says it did, what its status tells the person of it and what it found, and the text of every statement it sent, the schema read apart. */
async function statementsOf(pack: Pack, restriction: Parameters<typeof packRig>[4]) {
  const rig = await packRig(pack, {}, undefined, undefined, restriction);
  const runId = await rig.begin();
  const { state, usage } = await rig.ended(runId);
  const result = agentRunResultResponseSchema.parse((await rig.result(runId)).json());
  const repeated = result.leads.find((lead) => lead.reason === 'repeated-structure');
  const found = entityViewKey({ sourceId: rig.source.id, entityType: rig.shape.anchor.type, stableId: 'S-2' });
  const closing = rig.events(runId).find((event) => event.action === 'agent.run.closed');
  const closed = agentRunAuditDetailSchema.parse((closing?.detail as { run: unknown }).run);
  if (closed.phase !== 'closed') throw new Error('the run has no closing event');
  const figures = { steps: closed.steps, rows: closed.cost.rows, lead: repeated?.count, namesTheOtherStart: repeated?.references.includes(found) };
  const told = [usage.steps.used, usage.rows.used];
  const resultTold = { reads: result.usage.reads.used !== undefined, coverage: result.steps.some((step) => step.coverage !== undefined), cost: result.patterns.some((pattern) => pattern.call?.cost !== undefined) };
  const statements = rig.app.executor.calls.filter((call) => call.templateId !== 'schema-indexes').map((call) => call.cypher);
  const reads = [...rig.gateCalls];
  await rig.stop();
  return { state, figures, told, resultTold, statements, reads };
}

describe.each(PACKS.map((pack) => [pack] as const))('an agent run for a person a type is hidden from, on the %s pack', (pack) => {
  it('reads every step under the restriction, so its figures are counted from what that person may see', async () => {
    const { hidden, declared } = hiddenTypeOf(pack);
    const excluded = new RegExp(`NOT \\w+:\`${hidden.label}\``);
    const restricted = await statementsOf(pack, { policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: [hidden.type] } }), declaredTypesOf: () => declared });
    const free = await statementsOf(pack, {});
    expect([restricted.state, free.state]).toEqual(['finished', 'finished']);
    // the seeded pattern's one match, of two starts and what they share, is found and counted
    expect(restricted.told).toEqual([undefined, undefined]);
    expect(restricted.resultTold).toEqual({ reads: false, coverage: false, cost: false });
    expect(free.resultTold).toEqual({ reads: true, coverage: true, cost: true });
    expect(free.told).toEqual([free.figures.steps, free.figures.rows]);
    expect(restricted.figures.steps).toBeGreaterThan(0);
    expect(restricted.figures.rows).toBeGreaterThan(0);
    expect(restricted.figures).toMatchObject({ lead: { value: 3 }, namesTheOtherStart: true });
    // the plan takes no step towards the hidden type, so it may take fewer; what it finds is the same
    expect(restricted.figures.steps).toBeLessThanOrEqual(free.figures.steps);
    expect({ ...restricted.figures, steps: undefined }).toStrictEqual({ ...free.figures, steps: undefined });
    expect(restricted.reads).toContain('shared-attribute');
    expect(restricted.statements.length).toBeGreaterThan(0);
    expect(restricted.statements.filter((statement) => !excluded.test(statement))).toEqual([]);
    expect(free.statements.filter((statement) => excluded.test(statement))).toEqual([]);
  });

  it('cancels a run whose restriction changes between two of its reads, and keeps no result of it', async () => {
    const { hidden, declared } = hiddenTypeOf(pack);
    let restricted: readonly string[] = [];
    const policy: Seams['policy'] = {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve(communityDecision()),
      decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: [...restricted], restrictedRelationshipTypes: [] }),
    };
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const rig = await packRig(pack, {}, hold, undefined, { policy, declaredTypesOf: () => declared });
    const runId = await rig.begin();
    // the run's first read is at the source, made with nothing hidden
    await vi.waitFor(() => expect(rig.gateCalls.length).toBeGreaterThan(0));
    restricted = [hidden.type];
    release();
    const closed = () => rig.events(runId).find((event) => event.action === 'agent.run.closed');
    // the run's status is not for a person narrowed since its start, so its end is read from the trail
    await vi.waitFor(() => expect(closed()).toBeDefined(), { timeout: 4000, interval: 10 });
    const closing = closed();
    const status = await rig.app.app.inject({ url: `${rig.url}/${runId}` });
    const answer = await rig.result(runId);
    await rig.stop();

    expect(status.statusCode).toBe(404);
    expect(agentRunAuditDetailSchema.parse((closing?.detail as { run: unknown }).run)).toMatchObject({ phase: 'closed', state: 'cancelled', cause: 'access-lost' });
    expect(answer.statusCode).not.toBe(200);
  });

  it('gives no checked list of the run once a type its checks found is hidden, and on the saved one no work figure and no count over what may no longer be read', async () => {
    const { declared } = hiddenTypeOf(pack);
    let restricted: readonly string[] = [];
    const policy: Seams['policy'] = {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve(communityDecision()),
      decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: [...restricted], restrictedRelationshipTypes: [] }),
    };
    const rig = await packRig(pack, {}, undefined, undefined, { policy, declaredTypesOf: () => declared, linksReadBack: true });
    const runId = await rig.begin();
    await rig.ended(runId);
    const investigation = rig.url.replace('/v1/agent/', '/v1/').replace(/\/runs$/, '');
    const ofRun = () => rig.app.app.inject({ url: `${rig.url}/${runId}/checked-list` });
    const saved = await rig.app.app.inject({ method: 'POST', url: `${investigation}/checked-lists`, headers: { 'content-type': 'application/json' }, payload: { runId } });
    expect(saved.statusCode, saved.body).toBe(201);
    const readSaved = async () => savedCheckedListResponseSchema.parse((await rig.app.app.inject({ url: `${investigation}/checked-list` })).json()).list.items.flatMap((item) => item.figures);
    expect((await ofRun()).statusCode).toBe(200);
    const whole = await readSaved();
    // the type the checks reached through, which the source now hides
    restricted = [rig.shape.attribute.type];
    const gone = await ofRun();
    const narrowed = await readSaved();
    await rig.stop();

    expect(gone.statusCode).toBe(404);

    const counted = (figures: typeof whole) => figures.filter((figure) => figure.kind === 'read').reduce((sum, figure) => sum + (figure.count.quality === 'unknown' ? 0 : figure.count.value), 0);
    expect(whole.some((figure) => figure.kind === 'work')).toBe(true);
    expect(narrowed.filter((figure) => figure.kind !== 'read' && figure.kind !== 'fixed')).toEqual([]);
    expect(counted(narrowed)).toBeLessThan(counted(whole));
  });
});
