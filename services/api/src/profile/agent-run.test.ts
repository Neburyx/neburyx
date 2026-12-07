import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { agentRunAuditDetailSchema, agentRunResultResponseSchema, agentRunStatusResponseSchema, assistantStepAuditDetailSchema, entityViewKey, openInvestigationResponseSchema, type AuditEvent } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, runTraceOf, type RunAuditReader } from '@neburyx/ee-ask';
import { describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { parseMapping } from '../mapping/load.js';
import type { EntityModel, PresetModel, SourceModel } from '../mapping/model.js';
import { lookupAnswer } from '../testing/held-elements.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { PACKS, packMappingText, type Pack } from '../testing/pack-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const STEP_ACTION = 'assistant.turn.step';
/** A value of a title property: it must never appear in a row, an event, a status, a log, an error body or the result. */
const TITLE_VALUE = 'Hn604918273546';
const BUDGET = { reads: 40, entries: 20, timeMs: 60_000 };

type RunsOf = Parameters<NonNullable<Parameters<typeof createEnterpriseExtension>[0]>['onAgentCompose'] & object>[1];

/** A model service that fails the test if it is ever called: the agent's plan makes no model call. */
async function countingModel(): Promise<{ readonly server: Server; readonly url: string; readonly calls: () => number }> {
  let calls = 0;
  const server = createServer((_request, response) => {
    calls += 1;
    response.writeHead(500).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls: () => calls };
}

/** What the durable events of one run say, read as the product's audit reader reads its table: the start, the end and the distinct step IDs. */
const memoryReader =
  (durable: readonly AuditEvent[]): RunAuditReader =>
  async (runId) => {
    let started: Awaited<ReturnType<RunAuditReader>>['started'];
    let closed: Awaited<ReturnType<RunAuditReader>>['closed'];
    const steps = new Set<string>();
    const refused = new Set<string>();
    let rows = 0;
    for (const event of durable.filter((each) => each.traceId === runTraceOf(runId))) {
      if (event.action === 'agent.run.started') started = { atMs: 0 };
      else if (event.action === 'agent.run.closed') {
        const run = agentRunAuditDetailSchema.parse((event.detail as { run?: unknown }).run);
        if (run.phase === 'closed') closed = { atMs: 0, state: run.state, cause: run.cause, steps: run.steps, refusedSteps: run.refusedSteps, unconfirmedSteps: run.unconfirmedSteps ?? 0 };
      } else if (event.action === STEP_ACTION) {
        const step = assistantStepAuditDetailSchema.parse((event.detail as { step?: unknown }).step);
        rows += 1;
        (['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments'].includes(step.outcome) ? refused : steps).add(step.stepId);
      }
    }
    return { started, closed, steps: steps.size, refusedSteps: refused.size, duplicateSteps: rows - new Set([...steps, ...refused]).size };
  };

/** The pack's shape, read from its own mapping: the first shared-attribute pattern, its start type, its attribute type and the relationship between them. No pack word is written here. */
function shapeOf(source: SourceModel) {
  const preset = source.presets.find((each) => each.template === 'shared-attribute') as PresetModel;
  const entity = (type: string | undefined) => source.entities.find((each) => each.type === type) as EntityModel;
  const anchor = entity(preset.bind['anchor']);
  const attribute = entity(preset.bind['attribute']);
  const via = source.relationships.find((each) => each.type === preset.bind['via']);
  if (via === undefined) throw new Error('the pattern names a relationship of the mapping');
  const titled = (model: EntityModel, id: string) => plainNode([model.label], { ...Object.fromEntries(model.titleProperties.filter((name) => name !== model.stableId).map((name) => [name, TITLE_VALUE])), [model.stableId]: id }, `4:s:${model.type}:${id}`);
  const link = (from: ReturnType<typeof titled>, to: ReturnType<typeof titled>, id: string) => plainRelationship(via.type, from, to, via.stableId === undefined ? {} : { [via.stableId]: id }, `5:s:${id}`);
  return { preset, anchor, attribute, via, titled, link };
}

/**
 * The real application over one pack's own mapping, with the real enterprise extension and the agent alone on (no provider, every AI feature off), over the real gate and a source scripted from the mapping: every element asked for
 * exists, and the pack's first shared-attribute pattern matches the selected start and one other start through one shared element. Everything else the source is asked for answers nothing.
 */
async function packRig(pack: Pack, env: Readonly<Record<string, string>> = {}, hold?: Promise<void>) {
  const model = await countingModel();
  const durable: AuditEvent[] = [];
  const store = createMemoryAgentRunStore();
  const mapping = parseMapping(packMappingText(pack), 'neburyx.yaml');
  const source = mapping.sources[0] as SourceModel;
  const shape = shapeOf(source);
  let owner: RunsOf | undefined;
  const extension = createEnterpriseExtension({
    modelBaseUrl: model.url,
    agentStores: { runStore: () => Object.assign(Object.create(store) as typeof store, { close: async () => undefined }), auditReader: () => ({ read: memoryReader(durable), close: async () => undefined }) },
    onAgentCompose: (_deps, runs) => void (owner = runs),
  });
  expect(await extension.configure?.({}, env, { sourceIds: [source.id], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } })).toEqual({ ok: true });
  const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const sink = { record: async (event: AuditEvent) => void durable.push(event) };
  extension.attachAudit?.(sink);
  extension.attachDurableAudit?.(sink);
  const gateCalls: string[] = [];
  /** The hold applies to the run's reads only, never to the opening of the investigation. */
  let armed = false;
  const start = shape.titled(shape.anchor, 'S-1');
  const other = shape.titled(shape.anchor, 'S-2');
  const shared = shape.titled(shape.attribute, 'X-1');
  const scripted = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (call.templateId === 'entity-load') return { status: 'rows', rows: [{ n: shape.titled(shape.anchor, String(call.parameters['stableId'])) }] };
    // the seeded pattern's read names its relationship and its attribute's label in its statement
    const seeded = call.cypher.includes(shape.via.type) && call.cypher.includes(shape.attribute.label);
    // every start the run reads exists: a probe of a pattern answers its row, with one match for the seeded pattern and none for the others
    if (call.templateId.endsWith('-count')) return { status: 'rows', rows: [{ matches: seeded && call.templateId === 'shared-attribute-count' ? 1 : 0, anchorBounded: false, skipped: false, bounded: false, stopListed: false, supernodes: 0, frontierBounded: false, supernodeSkipped: false }] };
    if (call.templateId === 'shared-attribute' && seeded) {
      return { status: 'rows', rows: [{ a: start, skipped: false, bounded: false, b: other, xs: [shared], ras: [shape.link(start, shared, 'L-1')], rbs: [shape.link(other, shared, 'L-2')], shared: 1, evidenceCut: false }] };
    }
    // any other pattern finds its start and nothing from it
    if (['shared-attribute', 'linked-entities', 'pattern'].includes(call.templateId)) {
      return { status: 'rows', rows: [{ a: shape.titled(shape.anchor, String(call.parameters['stableId'] ?? 'S-1')) }] };
    }
    return { status: 'rows', rows: [] };
  };
  const respond = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
    gateCalls.push(call.templateId);
    // the batched read of elements is answered by the rig before this; the first read that reaches the source is held
    if (hold !== undefined && armed) await hold;
    return (await lookupAnswer(call, mapping, scripted)) ?? scripted(call);
  };
  const app = await startSearchApp({ mapping, respond, appOptions: { extension, previewOn: true } });
  const opened = await app.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: source.id, entity: { sourceId: source.id, entityType: shape.anchor.type, stableId: 'S-1' } } });
  const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation;
  const url = `/v1/agent/investigations/${investigation.id}/runs`;
  const selected = entityViewKey({ sourceId: source.id, entityType: shape.anchor.type, stableId: 'S-1' });
  const begin = async (): Promise<string> => {
    gateCalls.length = 0;
    armed = true;
    const answer = await app.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', 'idempotency-key': `agent-run-${randomUUID()}` }, payload: { sourceId: source.id, selection: [selected] } });
    expect(answer.statusCode).toBe(200);
    return (answer.json() as { runId: string }).runId;
  };
  const status = async (runId: string) => agentRunStatusResponseSchema.parse((await app.app.inject({ url: `${url}/${runId}` })).json());
  const ended = async (runId: string) => {
    await vi.waitFor(async () => expect(['running', 'waiting']).not.toContain((await status(runId)).state), { timeout: 10_000, interval: 10 });
    return status(runId);
  };
  const result = async (runId: string) => app.app.inject({ url: `${url}/${runId}/result` });
  /** The investigator's decision on the run's waiting step, through the API: the wait the description names, then the decision on it. */
  const decide = async (runId: string, decision: 'confirm' | 'decline'): Promise<void> => {
    const described = await app.app.inject({ url: `${url}/${runId}/continuation` });
    if (described.statusCode !== 200) return;
    const { waitId } = described.json() as { waitId: string };
    const answer = await app.app.inject({ method: 'POST', url: `${url}/${runId}/continuation`, headers: { 'content-type': 'application/json' }, payload: { waitId, decision } });
    expect(answer.statusCode).toBe(202);
    expect(answer.json()).toEqual({ accepted: true });
  };
  const events = (runId: string) => durable.filter((event) => event.traceId === runTraceOf(runId));
  const runs = (): RunsOf => {
    if (owner === undefined) throw new Error('the agent was not composed');
    return owner;
  };
  const stop = async (): Promise<void> => {
    await stores?.stopRuns?.();
    await app.app.close();
    await stores?.close();
    model.server.closeAllConnections();
    await new Promise<void>((resolve) => model.server.close(() => resolve()));
  };
  return { app, shape, source, store, url, begin, status, ended, result, decide, events, runs, gateCalls, model, durable, stop };
}

type PackRig = Awaited<ReturnType<typeof packRig>>;

/** No persisted row, event, status, log line or error body holds a title value, and the pack's pattern name is only in the label fields of the result's leads and patterns and of the status's calls that did not run. */
async function expectNoValue(rig: PackRig, runId: string): Promise<void> {
  const label = rig.shape.preset.name;
  const answer = await rig.result(runId);
  const body: unknown = answer.json();
  const parsed = agentRunResultResponseSchema.safeParse(body);
  const unlabelled = parsed.success ? { ...parsed.data, leads: parsed.data.leads.map(({ label: _label, ...rest }) => rest), patterns: parsed.data.patterns.map(({ label: _label, ...rest }) => rest) } : body;
  const status = await rig.status(runId);
  const unlabelledStatus = { ...status, steps: status.steps.map((step) => (step.notRun === undefined ? step : { ...step, notRun: step.notRun.map(({ label: _label, ...rest }) => rest) })) };
  const everything = JSON.stringify([rig.store.rows.get(runId), rig.events(runId), unlabelledStatus, rig.app.lines, unlabelled]);
  expect(everything).not.toContain(TITLE_VALUE);
  expect(everything).not.toContain(label);
}

/** One dispatched call, one step event: the run's entries and its step events name the same steps, each once, and the lifecycle's own check of the audit agrees. */
async function expectOneEventPerCall(rig: PackRig, runId: string): Promise<void> {
  const stepIds = rig.events(runId).filter((event) => event.action === STEP_ACTION).map((event) => assistantStepAuditDetailSchema.parse((event.detail as { step?: unknown }).step).stepId);
  expect(new Set(stepIds).size).toBe(stepIds.length);
  expect([...stepIds].sort()).toEqual(rig.store.rows.get(runId)?.entries.map((entry) => entry.stepId).sort());
  expect(await rig.runs().verify(runId)).toBe('complete');
}

describe.each(PACKS.map((pack) => [pack] as const))('a full run of the fixed plan on the %s pack, through the real application with no provider (failure cases first)', (pack) => {
  it('stops at Cancel mid-run: cancelled, no lead released and no further gate call', async () => {
    let release: () => void = () => undefined;
    const rig = await packRig(pack, {}, new Promise<void>((resolve) => (release = resolve)));
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.gateCalls.length).toBeGreaterThan(0));
    const cancelled = await rig.app.app.inject({ method: 'POST', url: `${rig.url}/${runId}/cancel`, headers: { 'content-type': 'application/json' }, payload: {} });
    expect(cancelled.statusCode).toBe(200);
    const calls = rig.gateCalls.length;
    release();
    expect((await rig.ended(runId)).state).toBe('cancelled');
    expect(rig.gateCalls).toHaveLength(calls);
    expect(rig.store.rows.get(runId)?.leads ?? []).toEqual([]);
    expect((await rig.result(runId)).statusCode).toBe(404);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('ends within a budget lowered to a few reads with its partial coverage labelled, or limit-reached, and releases no lead before the lead call', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_RUN_READS: '3' });
    const runId = await rig.begin();
    const status = await rig.ended(runId);
    // the plan's own end, with what it did not run named in the record (.9), or the lifecycle's limit
    expect(['finished', 'found-nothing', 'limit-reached']).toContain(status.state);
    expect(status.usage.reads.used).toBeLessThanOrEqual(3);
    const row = rig.store.rows.get(runId);
    // a lowered budget leaves the patterns noted over-allowance with their positions, never as checked
    expect(row?.summary.find((step) => step.key === 'run-patterns')?.outcomes?.some((outcome) => outcome.code === 'over-allowance')).toBe(true);
    expect(row?.leads).toEqual([]);
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('declines a heavy pattern call through the continuation route: not run, declined, no step event for the wait, no model call, and the run goes on', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' });
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.runs().waiting(runId)).toBeDefined(), { timeout: 10_000, interval: 10 });
    expect(JSON.stringify(rig.runs().waiting(runId))).not.toMatch(new RegExp(`${TITLE_VALUE}|${rig.shape.preset.name}`));
    const before = rig.events(runId).filter((event) => event.action === STEP_ACTION).length;
    await rig.decide(runId, 'decline');
    // every later pattern call is heavy too: each is declined as it comes, through the same route
    await vi.waitFor(
      async () => {
        if ((await rig.status(runId)).state === 'waiting') await rig.decide(runId, 'decline');
        expect(['running', 'waiting']).not.toContain((await rig.status(runId)).state);
      },
      { timeout: 10_000, interval: 10 },
    );
    const status = await rig.status(runId);
    expect(['finished', 'found-nothing']).toContain(status.state);
    expect(rig.gateCalls.filter((call) => call.startsWith('shared-attribute'))).toEqual([]);
    const patterns = rig.store.rows.get(runId)?.summary.find((step) => step.key === 'run-patterns');
    expect(patterns).toMatchObject({ state: 'not run', reason: 'declined' });
    expect(patterns?.outcomes?.filter((outcome) => outcome.code === 'declined').length).toBeGreaterThan(0);
    expect(rig.events(runId).filter((event) => event.action === STEP_ACTION).length).toBeGreaterThanOrEqual(before);
    expect(rig.events(runId).filter((event) => event.action === 'agent.run.decision').length).toBeGreaterThan(0);
    expect(status.usage.modelCalls).toBe(0);
    expect(rig.model.calls()).toBe(0);
    // while the pack's list is the run's, the declined call is named by its pattern
    expect(status.steps.find((step) => step.key === 'run-patterns')?.notRun?.find((call) => call.position === 0)).toEqual({ position: 0, reason: 'declined', label: rig.shape.preset.name });
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('confirms a heavy pattern call through the continuation route: it runs once, no model call, and its lead is in the result', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' });
    const runId = await rig.begin();
    await vi.waitFor(
      async () => {
        if ((await rig.status(runId)).state === 'waiting') await rig.decide(runId, 'confirm');
        expect(['running', 'waiting']).not.toContain((await rig.status(runId)).state);
      },
      { timeout: 10_000, interval: 10 },
    );
    const confirmed = await rig.status(runId);
    expect(confirmed.state).toBe('finished');
    expect(confirmed.usage.modelCalls).toBe(0);
    expect(rig.model.calls()).toBe(0);
    expect(rig.events(runId).filter((event) => event.action === 'agent.run.decision').length).toBeGreaterThan(0);
    const result = agentRunResultResponseSchema.parse((await rig.result(runId)).json());
    expect(result.leads.some((lead) => lead.reason === 'repeated-structure')).toBe(true);
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('returns ranked leads citing only what the run read, with zero model calls, within the plan\'s budget, every call with its one step event', async () => {
    const rig = await packRig(pack);
    const runId = await rig.begin();
    const status = await rig.ended(runId);
    expect(status.state).toBe('finished');
    expect(status.usage.modelCalls).toBe(0);
    expect(rig.events(runId).at(-1)?.detail).toMatchObject({ run: { phase: 'closed', cost: { modelCalls: 0 } } });
    expect(rig.model.calls()).toBe(0);
    const answer = await rig.result(runId);
    expect(answer.statusCode).toBe(200);
    const result = agentRunResultResponseSchema.parse(answer.json());
    expect(result.leads.length).toBeGreaterThan(0);
    expect(result.leads.map((lead) => lead.rank)).toEqual(result.leads.map((_lead, index) => index + 1));
    const lead = result.leads.find((each) => each.reason === 'repeated-structure');
    expect(lead).toMatchObject({ position: 0, label: rig.shape.preset.name, partial: false });
    // every lead cites only keys a step of the run returned
    const row = rig.store.rows.get(runId);
    const read = new Set(row?.entries.flatMap((entry) => entry.references));
    for (const each of result.leads) for (const reference of each.references) expect(read.has(reference)).toBe(true);
    expect(lead?.references).toContain(entityViewKey({ sourceId: rig.source.id, entityType: rig.shape.anchor.type, stableId: 'S-2' }));
    // the plan's budget: charged read units, entries, references and time, never ended by the run's limits
    expect(row?.usage.reads).toBeLessThanOrEqual(BUDGET.reads);
    expect(row?.entries.length).toBeLessThanOrEqual(BUDGET.entries);
    expect(read.size).toBeLessThan(row?.limits.references ?? 0);
    expect((row?.endedAtMs ?? 0) - (row?.startedAtMs ?? 0)).toBeLessThan(BUDGET.timeMs);
    expect(row?.cause).toBeUndefined();
    // the plan widens around the selection at the default limits, however many patterns the pack defines
    expect(row?.entries.filter((entry) => entry.stepKey === 'widen' && entry.tool === 'expand').length).toBeGreaterThan(0);
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });
});
