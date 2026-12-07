import { randomUUID } from 'node:crypto';
import { AGENT_RUN_SELECTION_MAX, agentRunResultResponseSchema, agentRunStatusResponseSchema, assistantStepAuditDetailSchema, entityViewKey, openInvestigationResponseSchema, type AuditEvent } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, runTraceOf } from '@neburyx/ee-ask';
import { describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { parseMapping } from '../mapping/load.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startSearchApp } from '../testing/search-app.js';

const SOURCE = 'demo';
const TYPE = 'holder';
const LABEL = 'Holder';
const RELATIONSHIP = 'SENDS';
const WHEN = '2026-03-01T10:00:00Z';

/**
 * A source of one entity type and one relationship type between two of its entities with no stable ID, so the relationship is read as an aggregate of its pair, and no analysis role and no pack pattern: the shape of a payment graph whose
 * money moves in cycles. The source holds the two-cycle h-1 ⇄ h-2 and the four-cycle c-1 → c-2 → c-3 → c-4 → c-1, and nothing else.
 */
const mapping = parseMapping(
  fileOf(baseSource({ id: SOURCE, entities: [{ type: TYPE, label: LABEL, stable_id: 'holderId', search: ['holderId'] }], relationships: [{ type: RELATIONSHIP, from: TYPE, to: TYPE, observed_at: 'lastAt' }] })),
  'neburyx.yaml',
);
/**
 * The same source with a second relationship type between holders, and a role on the first only: the widening reads along the roles' type and leaves the second out, so it cannot say the holders have no relationship.
 */
const OTHER = 'KNOWS';
const roleMapping = parseMapping(
  fileOf(baseSource({ id: SOURCE, entities: [{ type: TYPE, label: LABEL, stable_id: 'holderId', search: ['holderId'], analysis_role: 'actor' }], relationships: [{ type: RELATIONSHIP, from: TYPE, to: TYPE, observed_at: 'lastAt', evidence: ['quantity'], analysis: { value_property: 'quantity' } }, { type: OTHER, from: TYPE, to: TYPE }] })),
  'neburyx.yaml',
);
const PAIRS: readonly (readonly [string, string])[] = [
  ['h-1', 'h-2'],
  ['h-2', 'h-1'],
  ['c-1', 'c-2'],
  ['c-2', 'c-3'],
  ['c-3', 'c-4'],
  ['c-4', 'c-1'],
];
const holder = (id: string) => plainNode([LABEL], { holderId: id }, `4:s:${id}`);
const ref = (id: string) => ({ sourceId: SOURCE, entityType: TYPE, stableId: id });
const entityKey = (id: string) => entityViewKey(ref(id));
const aggregateKey = (from: string, to: string) => JSON.stringify(['edge', SOURCE, 'aggregate', RELATIONSHIP, entityKey(from), entityKey(to)]);
const endsOf = (call: ExecuteCall): readonly [string, string] | undefined => {
  const ends = call.parameters['ends'];
  if (!Array.isArray(ends)) return undefined;
  const [from, to] = ends as readonly { readonly stableId?: unknown }[];
  return [String(from?.stableId), String(to?.stableId)];
};
const held = (pair: readonly [string, string] | undefined): boolean => pair !== undefined && PAIRS.some(([from, to]) => from === pair[0] && to === pair[1]);
/** The rows of an expansion of one holder: one aggregate row (one member) for each pair it is an end of, out or in, with the holder at the far end. */
const expansionRows = (anchor: string): Readonly<Record<string, unknown>>[] =>
  PAIRS.flatMap(([from, to]): (readonly [string, 'out' | 'in'])[] => (from === anchor ? [[to, 'out']] : to === anchor ? [[from, 'in']] : [])).map(([far, dir]) => ({ a: holder(anchor), m: holder(far), rel: null, phase: 1, ts: WHEN, id: far, rtype: RELATIONSHIP, dir, ntype: null, flag: null, members: 1, first: WHEN }));

/** The source: every holder asked for exists, a pair of the cycles has its aggregate (one member, one time), any other read answers nothing. */
const respond = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
  if (call.templateId === 'entity-load') return { status: 'rows', rows: [{ n: holder(String(call.parameters['stableId'])) }] };
  if (call.templateId === 'aggregate-sample') {
    const pair = endsOf(call);
    return held(pair) && pair !== undefined ? { status: 'rows', rows: [{ a: holder(pair[0]), b: holder(pair[1]), sample: [{ t: WHEN }] }] } : { status: 'rows', rows: [] };
  }
  if (call.templateId === 'expand-neighbors') return { status: 'rows', rows: expansionRows(String(call.parameters['stableId'])) };
  if (call.templateId === 'expand-count') return { status: 'rows', rows: [{ total: expansionRows(String(call.parameters['stableId'])).length }] };
  if (call.templateId === 'aggregate-summary') return held(endsOf(call)) ? { status: 'rows', rows: [{ members: 1, first: WHEN, last: WHEN }] } : { status: 'rows', rows: [] };
  return { status: 'rows', rows: [] };
};

/** The real application with the real enterprise extension and the agent alone on, over the real gate and the scripted source. */
async function cycleRig(source = mapping) {
  const durable: AuditEvent[] = [];
  const store = createMemoryAgentRunStore();
  const extension = createEnterpriseExtension({
    modelBaseUrl: 'http://127.0.0.1:9',
    agentStores: { runStore: () => Object.assign(Object.create(store) as typeof store, { close: async () => undefined }), auditReader: () => ({ read: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }), close: async () => undefined }) },
  });
  expect(await extension.configure?.({}, {}, { sourceIds: [SOURCE], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } })).toEqual({ ok: true });
  const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const sink = { record: async (event: AuditEvent) => void durable.push(event) };
  extension.attachAudit?.(sink);
  extension.attachDurableAudit?.(sink);
  const app = await startSearchApp({ mapping: source, respond, appOptions: { extension, previewOn: true } });
  const opened = await app.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: SOURCE, entity: ref('h-1') } });
  const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation;
  const url = `/v1/agent/investigations/${investigation.id}/runs`;
  const status = async (runId: string) => agentRunStatusResponseSchema.parse((await app.app.inject({ url: `${url}/${runId}` })).json());
  const run = async (selection: readonly string[]) => {
    const started = await app.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', 'idempotency-key': `agent-run-${randomUUID()}` }, payload: { sourceId: SOURCE, selection } });
    expect(started.statusCode).toBe(200);
    const { runId } = started.json() as { runId: string };
    await vi.waitFor(async () => expect(['running', 'waiting']).not.toContain((await status(runId)).state), { timeout: 10_000, interval: 10 });
    const result = await app.app.inject({ url: `${url}/${runId}/result` });
    const steps = (store.rows.get(runId)?.summary ?? []).map((entry) => ({ key: entry.key, state: entry.state, codes: (entry.outcomes ?? []).map((outcome) => outcome.code) }));
    const events = durable.filter((event) => event.traceId === runTraceOf(runId) && event.action === 'assistant.turn.step').map((event) => assistantStepAuditDetailSchema.parse((event.detail as { step?: unknown }).step));
    return { runId, status: await status(runId), result: result.statusCode === 200 ? agentRunResultResponseSchema.parse(result.json()) : undefined, steps, events, row: store.rows.get(runId) };
  };
  const stop = async (): Promise<void> => {
    await stores?.stopRuns?.();
    await app.app.close();
    await stores?.close();
  };
  return { app, run, stop };
}

describe('a run of the fixed plan over cycles of aggregate relationships, with no analysis role and no pack pattern (failure cases first)', () => {
  it('finds the two-cycle of two selected holders and the two aggregates between them, and leads with it', async () => {
    const rig = await cycleRig();
    const done = await rig.run([entityKey('h-1'), entityKey('h-2'), aggregateKey('h-1', 'h-2'), aggregateKey('h-2', 'h-1')]);
    expect(done.steps.find((step) => step.key === 'find-cycles')?.state).toBe('done');
    expect(done.steps.find((step) => step.key === 'rank-and-group')?.state).toBe('done');
    expect(done.status.state).toBe('finished');
    expect(done.result?.leads.some((lead) => lead.reason === 'connecting-path')).toBe(true);
    expect(done.events.filter((step) => step.outcome === 'failed').map((step) => step.codes)).toEqual([]);
    await rig.stop();
  });

  it('reads the ends of four selected aggregates of a closed cycle, finds the cycle and leads with it, never an exact nothing', async () => {
    const rig = await cycleRig();
    const done = await rig.run([aggregateKey('c-1', 'c-2'), aggregateKey('c-2', 'c-3'), aggregateKey('c-3', 'c-4'), aggregateKey('c-4', 'c-1')]);
    expect(done.status.state).not.toBe('found-nothing');
    expect(done.steps.find((step) => step.key === 'find-cycles')?.state).toBe('done');
    const lead = done.result?.leads.find((each) => each.reason === 'connecting-path');
    expect(lead?.references).toEqual(expect.arrayContaining([entityKey('c-1'), entityKey('c-2'), entityKey('c-3'), entityKey('c-4')]));
    expect(done.events.flatMap((step) => step.codes ?? [])).not.toContain('edges-without-end');
    await rig.stop();
  });

  it('widens four selected holders of a closed cycle along the mapping\'s relationship type, with no analysis role and no pack pattern, finds the cycle and leads with it', async () => {
    const rig = await cycleRig();
    const done = await rig.run(['c-1', 'c-2', 'c-3', 'c-4'].map(entityKey));
    expect(['done', 'partial']).toContain(done.steps.find((step) => step.key === 'widen')?.state);
    expect(done.steps.find((step) => step.key === 'find-cycles')?.state).toBe('done');
    expect(done.status.state).toBe('finished');
    const lead = done.result?.leads.find((each) => each.reason === 'connecting-path');
    expect(lead?.references).toEqual(expect.arrayContaining([aggregateKey('c-1', 'c-2'), aggregateKey('c-2', 'c-3'), aggregateKey('c-3', 'c-4'), aggregateKey('c-4', 'c-1')]));
    await rig.stop();
  });

  it('widens the most holders a selection names on the mapping\'s relationship type until the run\'s reads run short, and says it stopped, its count a lower bound', async () => {
    const rig = await cycleRig();
    const many = ['c-1', 'c-2', 'c-3', 'c-4', 'h-1', 'h-2', ...Array.from({ length: AGENT_RUN_SELECTION_MAX - 6 }, (_unused, index) => `x-${index}`)];
    const done = await rig.run(many.map(entityKey));
    const widen = done.steps.find((step) => step.key === 'widen');
    expect(widen).toEqual({ key: 'widen', state: 'partial', codes: ['widening-stopped-at-budget'] });
    expect(done.result?.steps.find((step) => step.key === 'widen')).toMatchObject({ state: 'partial', count: { quality: 'lowerBound' }, outcomes: [{ code: 'widening-stopped-at-budget' }] });
    expect(done.status.partial).toBe(true);
    await rig.stop();
  });

  it('finds nothing, an exact nothing, for holders with no relationship when the widening read every relationship type of theirs to the end and each expansion counted none', async () => {
    const rig = await cycleRig();
    const done = await rig.run(['z-1', 'z-2'].map(entityKey));
    expect(done.steps.find((step) => step.key === 'widen')).toEqual({ key: 'widen', state: 'done', codes: ['widened-to-none'] });
    expect(done.status.state).toBe('found-nothing');
    expect(done.status.partial).toBe(false);
    for (const key of ['find-cycles', 'rank-and-group']) expect(done.result?.steps.find((step) => step.key === key)).toMatchObject({ state: 'done', count: { quality: 'exact', value: 0 } });
    expect(done.events.flatMap((step) => step.codes ?? [])).not.toContain('no-relationship-read');
    await rig.stop();
  });

  it('never finds an exact nothing for the same holders when the widening left a relationship type of theirs out', async () => {
    const rig = await cycleRig(roleMapping);
    const done = await rig.run(['z-1', 'z-2'].map(entityKey));
    expect(done.steps.find((step) => step.key === 'widen')?.codes).not.toContain('widened-to-none');
    expect(done.status.state).not.toBe('found-nothing');
    expect(done.status.partial).toBe(true);
    expect(done.result?.steps.find((step) => step.key === 'find-cycles')).toMatchObject({ state: 'partial', count: { quality: 'lowerBound', value: 0 } });
    await rig.stop();
  });

  it('never finds an exact nothing for holders with no relationship when the widening stopped at the budget', async () => {
    const rig = await cycleRig();
    const done = await rig.run(Array.from({ length: AGENT_RUN_SELECTION_MAX }, (_unused, index) => entityKey(`z-${index}`)));
    expect(done.steps.find((step) => step.key === 'widen')).toEqual({ key: 'widen', state: 'partial', codes: ['widening-stopped-at-budget'] });
    expect(done.status.state).not.toBe('found-nothing');
    expect(done.result?.steps.find((step) => step.key === 'find-cycles')).toMatchObject({ state: 'partial', count: { quality: 'lowerBound', value: 0 } });
    await rig.stop();
  });

  it('says why the widening did not run when the selection read returned no entity to widen from', async () => {
    const rig = await cycleRig();
    const done = await rig.run([aggregateKey('h-1', 'h-2'), aggregateKey('h-2', 'h-1')]);
    const widen = done.steps.find((step) => step.key === 'widen');
    expect(widen?.state).toBe('not run');
    expect(widen?.codes).toEqual(['no-entity-to-widen-from']);
    expect(done.result?.steps.find((step) => step.key === 'widen')).toMatchObject({ state: 'not run', outcomes: [{ code: 'no-entity-to-widen-from' }] });
    await rig.stop();
  });
});
