import { type AgentCheckedListResponse, agentCheckedListResponseSchema, savedCheckedListResponseSchema, agentRunAuditDetailSchema, agentRunResultResponseSchema, communityDecision, entityViewKey, runShortIdOf } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { packRig } from '../testing/agent-pack-rig.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { withHiddenTypes, type RuledRole } from '../testing/file-rules.js';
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
  const start = preset?.bind['anchor'];
  const link = source.relationships.find((each) => (each.from === start && each.to === hidden.type) || (each.to === start && each.from === hidden.type));
  if (start === undefined || link === undefined) throw new Error('the pack has no relationship from the start of the pattern to the hidden type');
  return { hidden, declared, start, via: link.type };
}

/** The pack's file with one more saved pattern, from the seeded pattern's start to the hidden type and named after it, so that what a run states of it names the type. */
function namingText(pack: Pack): string {
  const { hidden, start, via } = hiddenTypeOf(pack);
  const pattern = `      - { id: hidden-type-links, name: "${hidden.label} links", template: linked-entities, bind: { anchor: ${start}, target: ${hidden.type}, via: ${via} } }\n`;
  const text = packMappingText(pack).replace(/^ {4}patterns:\n/mu, (heading) => `${heading}${pattern}`);
  if (!text.includes(pattern)) throw new Error('the pack file has no list of patterns');
  return text;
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

/** The answer of a route with what differs from one run to another taken out: the run's and the list's ids, the instants and the trace. */
const sameForEitherRun = (body: unknown, runId: string): unknown =>
  JSON.parse(
    JSON.stringify(body)
      .replaceAll(runId, 'RUN')
      .replaceAll(runShortIdOf(runId), 'SHORT')
      .replace(/"(listId|savedListId|traceId|requestId)":"[^"]*"/g, '"$1":"ID"')
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'THEN'),
  );

type Hidden = { readonly entityTypes: readonly string[]; readonly relationshipTypes: readonly string[] };

/** Every relationship type of the pack that joins an entity type to another or to itself, so that nothing is left to widen along from one of it. */
function relationshipsTouching(pack: Pack, entityType: string): Hidden {
  const relationships = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0]?.relationships ?? [];
  return { entityTypes: [], relationshipTypes: relationships.filter((each) => each.from === entityType || each.to === entityType).map((each) => each.type) };
}

/**
 * A run made and saved of the pack's seeded pattern alone or with the pattern after it, with what `hide` names hidden once it is saved, or `from the start`; by default what the second pattern reads. Every route of the run and of its saved list is then
 * asked. The person's own next run is given too.
 */
async function answersOnceHidden(pack: Pack, fewPatterns: 'seeded' | 'seeded-and-next', hide?: (selected: string) => Hidden, since: 'once saved' | 'from the start' = 'once saved') {
  const { declared } = hiddenTypeOf(pack);
  let restricted: Hidden = { entityTypes: [], relationshipTypes: [] };
  const hideNow = (selected: string): void => {
    restricted = hide?.(selected) ?? { entityTypes: [rig.shape.nextReads], relationshipTypes: [] };
  };
  const policy: Seams['policy'] = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve(communityDecision()),
    decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: [...restricted.entityTypes], restrictedRelationshipTypes: [...restricted.relationshipTypes] }),
  };
  const rig = await packRig(pack, {}, undefined, undefined, { policy, declaredTypesOf: () => declared, linksReadBack: true, fewPatterns });
  if (since === 'from the start') hideNow(rig.shape.anchor.type);
  const runId = await rig.begin();
  await rig.ended(runId);
  const investigation = rig.url.replace('/v1/agent/', '/v1/').replace(/\/runs$/, '');
  const ask = async (url: string, payload?: object) => {
    const response = await rig.app.app.inject(payload === undefined ? { url } : { method: 'POST', url, headers: { 'content-type': 'application/json' }, payload });
    return { status: response.statusCode, body: sameForEitherRun(response.json(), runId) };
  };
  const save = () => ask(`${investigation}/checked-lists`, { runId });
  expect((await save()).status).toBe(201);
  const wide = await ask(`${investigation}/checked-list`);
  if (since === 'once saved') hideNow(rig.shape.anchor.type);
  const answers = {
    status: await ask(`${rig.url}/${runId}`),
    result: await ask(`${rig.url}/${runId}/result`),
    checkedList: await ask(`${rig.url}/${runId}/checked-list`),
    savedList: await ask(`${investigation}/checked-list`),
    save: await save(),
    continuation: await ask(`${rig.url}/${runId}/continuation`),
    decision: await ask(`${rig.url}/${runId}/continuation`, { waitId: runId, decision: 'confirm' }),
    cancel: await ask(`${rig.url}/${runId}/cancel`, {}),
  };
  const nextId = await rig.begin();
  await rig.ended(nextId);
  const next = agentCheckedListResponseSchema.parse((await rig.app.app.inject({ url: `${rig.url}/${nextId}/checked-list` })).json());
  await rig.stop();
  return { wide, answers, next };
}

/** The items of a saved list's body, whose ids and instants were taken out. */
const itemsOf = (body: unknown) => (body as { readonly list: AgentCheckedListResponse }).list.items;

/** Which checks a list has, which of them the view maps no role for, and the version each names: what a saved list and the reader's own run have to agree on. */
const asked = (items: AgentCheckedListResponse['items']) => items.map((item) => [item.checkId, item.reason === 'not-mapped', item.version.plan]);

describe.each(PACKS.map((pack) => [pack] as const))('every route of a run on the %s pack, once what its second pattern reads is hidden', (pack) => {
  it('answers the same whether the pack had that pattern or not, and lists of the saved checks what a run of theirs would', async () => {
    const held = await answersOnceHidden(pack, 'seeded-and-next');
    const absent = await answersOnceHidden(pack, 'seeded');
    // every check of both runs finished: one a ceiling cut short is compared on stored lists, in the extension's own tests
    expect([held, absent].flatMap(({ wide }) => itemsOf(wide.body).filter((item) => item.state !== 'completed' && item.reason !== 'not-mapped'))).toEqual([]);

    // while nothing was hidden the two told apart, or the rest proves nothing
    expect(held.wide).not.toEqual(absent.wide);
    expect(held.answers).toEqual(absent.answers);
    expect(Object.fromEntries(Object.entries(held.answers).map(([route, { status }]) => [route, status]))).toEqual({ status: 404, result: 409, checkedList: 404, savedList: 200, save: 409, continuation: 409, decision: 409, cancel: 404 });
    expect(asked(itemsOf(held.answers.savedList.body))).toEqual(asked(held.next.items));
  });
});

describe.each(PACKS.map((pack) => [pack] as const))('every route of a run on the %s pack, made with what its second pattern reads hidden', (pack) => {
  it('is answered, and answers the same whether the pack had that pattern or not: its status and its checked list among them', async () => {
    const held = await answersOnceHidden(pack, 'seeded-and-next', undefined, 'from the start');
    const absent = await answersOnceHidden(pack, 'seeded', undefined, 'from the start');

    expect([held.answers.status.status, held.answers.checkedList.status, held.answers.savedList.status]).toEqual([200, 200, 200]);
    // the run did run a pattern, or the two would be equal for want of any
    expect((held.answers.checkedList.body as AgentCheckedListResponse).items.map((item) => item.checkId)).toContain('run-patterns:0');
    expect(held.answers).toEqual(absent.answers);
    expect(held.wide).toEqual(absent.wide);
  });
});

describe.each(PACKS.map((pack) => [pack] as const))('the saved list of a run on the %s pack, once every relationship of what it started from is hidden', (pack) => {
  it('says of the widening what a run of theirs would: the view maps nothing to widen along', async () => {
    const { wide, answers, next } = await answersOnceHidden(pack, 'seeded-and-next', (selected) => relationshipsTouching(pack, selected));
    const saved = itemsOf(answers.savedList.body);
    const widen = (items: AgentCheckedListResponse['items']) => items.find((item) => item.checkId === 'widen');

    expect(widen(itemsOf(wide.body))?.state).toBe('completed');
    expect(widen(saved)).toMatchObject({ state: 'not-run', reason: 'not-mapped' });
    expect(asked(saved)).toEqual(asked(next.items));
  });
});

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

describe.each(PACKS.map((pack) => [pack] as const))('an agent run under a type rule of the mapping file, on the %s pack', (pack) => {
  const { hidden } = hiddenTypeOf(pack);
  const named = new RegExp(`\\b(${hidden.type}|${hidden.label})\\b`, 'u');
  const excluded = new RegExp(`NOT \\w+:\`${hidden.label}\``);

  /** One finished run of a person of the role: what the model service received, what the run states and the statements it sent. */
  async function ruled(role: RuledRole) {
    const rig = await packRig(pack, {}, undefined, undefined, { file: { text: withHiddenTypes(namingText(pack), { investigator: { entities: [hidden.type] } }), role } });
    const runId = await rig.begin();
    const status = await rig.ended(runId);
    const result = (await rig.result(runId)).body;
    const statements = rig.app.executor.calls.filter((call) => call.templateId !== 'schema-indexes').map((call) => call.cypher);
    const calls = rig.model.calls();
    await rig.stop();
    return { calls, state: status.state, answered: `${JSON.stringify(status)}${result}`, statements };
  }

  it('sends a model service nothing, states no hidden type and reads every step under the rule, which another role is not held to', async () => {
    const restricted = await ruled('investigator');
    expect(restricted.state).toBe('finished');
    expect(restricted.calls).toBe(0);
    expect(restricted.answered).not.toMatch(named);
    expect(restricted.statements.length).toBeGreaterThan(0);
    expect(restricted.statements.filter((statement) => !excluded.test(statement))).toEqual([]);

    const free = await ruled('administrator');
    expect(free.state).toBe('finished');
    // canary: the same run states the hidden type by name, so its absence above is the rule's doing
    expect(free.answered).toMatch(named);
    expect(free.statements.filter((statement) => excluded.test(statement))).toEqual([]);
  });
});
