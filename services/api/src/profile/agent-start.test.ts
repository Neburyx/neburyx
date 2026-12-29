import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AGENT_RUN_SELECTION_MAX, agentCheckedListResponseSchema, agentPlanResponseSchema, agentRunResultResponseSchema, agentRunStatusResponseSchema, parseAuditDetail, entityViewKey, errorBodySchema, errorResponseSchema, ExtensionRefusal, type AuditEvent, type ExtensionRequest, type ExtensionRoute, type PrincipalResolver, type ProfileExtension, type RequestGate } from '@neburyx/contracts';
import { createAgentRunStartRoute, createEnterpriseExtension, createMemoryAgentRunStore, RUN_ANSWER_NOT_KEPT_ACTION, runEventsOf, runTraceOf, type RunAuditReader, type RunEventsReader, type StartResult } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { notingRefusals } from '../seams/refusal-note.js';
import type { PolicyProvider } from '../seams/seams.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, maskingPolicy, revealingPolicy } from '../testing/masking-policy.js';
import { exportWebRoot, gadget, startExportRig, widget } from '../testing/export-rig.js';
import { plainRelationship } from '../testing/normalize-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const SOURCE = 'demo';
const W1 = entityViewKey({ sourceId: SOURCE, entityType: 'widget', stableId: 'W-1' });
const W2 = entityViewKey({ sourceId: SOURCE, entityType: 'widget', stableId: 'W-2' });
const GONE = entityViewKey({ sourceId: SOURCE, entityType: 'widget', stableId: 'W-404' });
const reader: RunAuditReader = async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 });
let sequence = 0;
const newKey = (): string => `agent-start-${String((sequence += 1)).padStart(8, '0')}`;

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

interface RigOptions {
  readonly answer?: (call: ExecuteCall) => ExecuteOutcome | Promise<ExecuteOutcome> | undefined;
  readonly deny?: () => boolean;
  readonly grantsVersion?: () => number;
  /** The durable writer refuses the events of these actions. */
  readonly failDurable?: (action: string) => boolean;
  /** Changes the extension's routes before the application mounts them. */
  readonly wrapRoute?: (route: ExtensionRoute) => ExtensionRoute;
  /** The person the application answers for, by id; absent, the local one. */
  readonly principalId?: () => string | undefined;
  /** Keys merged into the widget type, the gadget type and the relationship type of the mapping. */
  readonly widgetMapping?: Readonly<Record<string, unknown>>;
  readonly gadgetMapping?: Readonly<Record<string, unknown>>;
  readonly linkMapping?: Readonly<Record<string, unknown>>;
  /** The source's patterns in the mapping. */
  readonly patterns?: readonly Readonly<Record<string, unknown>>[];
  /** A policy in place of the one that only allows or denies. */
  readonly policy?: PolicyProvider;
  /** The types a policy may name for the mapping. */
  readonly declaredTypesOf?: DeclaredTypesOf;
  /** Who the application says a person is, and whom work that outlives a request reads again. */
  readonly principals?: PrincipalResolver;
  /** The application's own writer refuses the events of these actions. */
  readonly failAudit?: (action: string) => boolean;
  /** The name each widget holds. */
  readonly name?: (id: string) => string;
}

/** The real application with the real enterprise extension, the agent alone on (no provider, every AI feature off), over the real gate and a scripted source. */
async function agentRig(options: RigOptions = {}) {
  const model = await countingModel();
  const durable: AuditEvent[] = [];
  const runs = createMemoryAgentRunStore();
  /** The run's start, step and closing events as the durable audit holds them, read as the product's reader reads its rows. */
  const eventsOf: RunEventsReader = async (runId, max) =>
    runEventsOf(runId, durable.filter((event) => event.traceId === runTraceOf(runId) && ['agent.run.started', 'agent.run.closed', 'assistant.turn.step'].includes(event.action)).slice(0, max).map((event) => ({ action: event.action, detail: event.detail })));
  const extension = createEnterpriseExtension({
    modelBaseUrl: model.url,
    agentStores: { runStore: () => Object.assign(Object.create(runs) as typeof runs, { close: async () => undefined }), auditReader: () => ({ read: reader, events: eventsOf, close: async () => undefined }) },
  });
  const configured = await extension.configure?.({}, {}, { sourceIds: [SOURCE], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } });
  expect(configured).toEqual({ ok: true });
  const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const sink = { record: async (event: AuditEvent) => {
    if (options.failDurable?.(event.action) === true) throw new Error('the durable writer is down');
    durable.push(event);
  } };
  // wrapped as the application wraps both of its writers, so that a repeated request sees what it would in the product
  extension.attachAudit?.(notingRefusals(sink));
  extension.attachDurableAudit?.(notingRefusals(sink));
  const wrapped = extension.routeGroups.map((group) => ({ routes: group.routes.map((route) => options.wrapRoute?.(route) ?? route) }));
  const mounted = options.wrapRoute === undefined ? extension : new Proxy(extension, { get: (target, name) => (name === 'routeGroups' ? wrapped : Reflect.get(target, name, target)) });
  const rig = await startExportRig({ extension: mounted, previewOn: true, directAudit: true, ...(options.widgetMapping === undefined ? {} : { widgetMapping: options.widgetMapping }), ...(options.gadgetMapping === undefined ? {} : { gadgetMapping: options.gadgetMapping }), ...(options.linkMapping === undefined ? {} : { linkMapping: options.linkMapping }), ...(options.patterns === undefined ? {} : { patterns: options.patterns }), ...(options.policy === undefined ? {} : { policy: options.policy }), ...(options.declaredTypesOf === undefined ? {} : { declaredTypesOf: options.declaredTypesOf }), ...(options.principals === undefined ? {} : { principals: options.principals }), ...(options.failAudit === undefined ? {} : { failAudit: options.failAudit }), ...(options.name === undefined ? {} : { name: options.name }), ...(options.answer === undefined ? {} : { answer: options.answer }), ...(options.deny === undefined ? {} : { deny: options.deny }), ...(options.grantsVersion === undefined ? {} : { grantsVersion: options.grantsVersion }), ...(options.principalId === undefined ? {} : { principal: () => { const id = options.principalId?.(); return id === undefined ? {} : { id }; } }) });
  const investigation = await rig.open();
  const url = `/v1/agent/investigations/${investigation.id}/runs`;
  const start = (payload: unknown = { sourceId: SOURCE, selection: [W1] }, key: string | null = newKey(), id = investigation.id) =>
    rig.app.inject({ method: 'POST', url: `/v1/agent/investigations/${id}/runs`, headers: { 'content-type': 'application/json', ...(key === null ? {} : { 'idempotency-key': key }) }, payload: payload as object });
  const runCount = () => runs.rows.size;
  /** The source reads the run made, by the gate's own events of the run's trace. */
  const runReads = () => rig.events.filter((event) => event.traceId.startsWith('run-') && event.action === 'graph.read_refs');
  const status = async (runId: string) => agentRunStatusResponseSchema.parse((await rig.app.inject({ url: `${url}/${runId}` })).json());
  const ended = async (runId: string) => {
    await vi.waitFor(async () => expect(['running', 'waiting']).not.toContain((await status(runId)).state), { timeout: 5_000, interval: 10 });
    return status(runId);
  };
  const stop = async (): Promise<void> => {
    await stores?.stopRuns?.();
    await rig.stop();
    await stores?.close();
    model.server.closeAllConnections();
    await new Promise<void>((resolve) => model.server.close(() => resolve()));
  };
  return { rig, investigation, url, start, status, ended, durable, runs, runCount, runReads, model, stop };
}

type Rig = Awaited<ReturnType<typeof agentRig>>;

const errorOf = (answer: { json: () => unknown }) => errorBodySchema.parse(answer.json()).error;
const runEvents = (rig: Rig, runId: string) => rig.durable.filter((event) => event.traceId === runTraceOf(runId));
/** The expansions of a run's widening, from its step events. */
const expansionsOf = (rig: Rig, runId: string) => runEvents(rig, runId).filter((event) => parseAuditDetail(event.detail).step?.tool === 'expand');
const actions = (rig: Rig, runId: string) => runEvents(rig, runId).map((event) => event.action);


/** A release the scripted source waits for before it answers a read of elements (with nothing found): a run that reads is held in progress until the test lets it go. */
function heldReads() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const answer = (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => (call.templateId === 'entity-load-many' ? gate.then(() => ({ status: 'rows', rows: [] })) : undefined);
  return { release, answer };
}

const expectRefusal = (answer: { statusCode: number; json: () => unknown }, status: number, code: string, retryable: boolean, details?: Record<string, unknown>) => {
  expect(answer.statusCode).toBe(status);
  // the strict schema the web client reads errors with takes the body too
  expect(errorResponseSchema.safeParse(answer.json()).success).toBe(true);
  const error = errorOf(answer);
  expect(error.code).toBe(code);
  expect(error.retryable).toBe(retryable);
  if (details === undefined) expect(error.details).toBeUndefined();
  else expect(error.details).toEqual(details);
};

describe('the body of a start (failure cases first)', () => {
  it.each([
    ['a limit', { limits: { reads: 1 } }],
    ['a read limit', { reads: 100 }],
    ['a plan', { plan: { version: 'mine', steps: [] } }],
    ['a prompt', { prompt: 'look harder' }],
    ['a tool name', { tool: 'get_elements' }],
    ['an unknown field', { extra: true }],
  ])('refuses %s with INVALID_REQUEST, and nothing starts or is read', async (_name, extra) => {
    const rig = await agentRig();
    const answer = await rig.start({ sourceId: SOURCE, selection: [W1], ...extra });
    expectRefusal(answer, 400, 'INVALID_REQUEST', false);
    expect(rig.runCount()).toBe(0);
    expect(rig.runReads()).toEqual([]);
    await rig.stop();
  });

  it('refuses an empty selection and one above the plan\'s bound, never cutting it', async () => {
    const rig = await agentRig();
    const keys = Array.from({ length: AGENT_RUN_SELECTION_MAX + 1 }, (_unused, index) => entityViewKey({ sourceId: SOURCE, entityType: 'widget', stableId: `W-${index}` }));
    expectRefusal(await rig.start({ sourceId: SOURCE, selection: [] }), 400, 'INVALID_REQUEST', false);
    expectRefusal(await rig.start({ sourceId: SOURCE, selection: keys }), 400, 'INVALID_REQUEST', false);
    expect((await rig.start({ sourceId: SOURCE, selection: keys.slice(0, AGENT_RUN_SELECTION_MAX) })).statusCode).toBe(200);
    await rig.stop();
  });

  it('refuses a key of another source, a repeated key and a derived relationship as INVALID_REQUEST', async () => {
    const rig = await agentRig();
    const derived = JSON.stringify(['edge', SOURCE, 'derived', 'rule-1', W1, W2]);
    for (const selection of [[entityViewKey({ sourceId: 'other', entityType: 'widget', stableId: 'W-1' })], [W1, W1], [derived], ['not a key']]) expectRefusal(await rig.start({ sourceId: SOURCE, selection }), 400, 'INVALID_REQUEST', false);
    expect(rig.runCount()).toBe(0);
    await rig.stop();
  });

  it('refuses a source other than the investigation\'s with agent-source-mismatch before the start and before any read', async () => {
    const rig = await agentRig();
    const before = rig.rig.events.length;
    const answer = await rig.start({ sourceId: 'other', selection: [entityViewKey({ sourceId: 'other', entityType: 'widget', stableId: 'W-1' })] });
    expectRefusal(answer, 400, 'INVALID_REQUEST', false, { reason: 'agent-source-mismatch' });
    expect(errorOf(answer).message).toBe('The source named is not the source of this investigation.');
    expect(rig.runCount()).toBe(0);
    expect(rig.durable).toEqual([]);
    expect(rig.rig.events.slice(before)).toEqual([]);
    await rig.stop();
  });
});

describe('the investigation and the source of a start (failure cases first)', () => {
  it('answers NOT_FOUND for an unknown, a deleted and another person\'s investigation before the handler, and nothing starts', async () => {
    const person = { id: undefined as string | undefined };
    const rig = await agentRig({ principalId: () => person.id });
    expectRefusal(await rig.start(undefined, newKey(), '0192f000-0000-7000-8000-00000000dead'), 404, 'NOT_FOUND', false);
    person.id = '0192f000-0000-7000-8000-0000000000b2';
    expectRefusal(await rig.start(), 404, 'NOT_FOUND', false);
    person.id = undefined;
    const removed = await rig.rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${rig.investigation.id}`, headers: { 'if-match': `"${rig.investigation.version}"` } });
    expect(removed.statusCode).toBe(200);
    expectRefusal(await rig.start(), 404, 'NOT_FOUND', false);
    expect(rig.runCount()).toBe(0);
    expect(rig.durable).toEqual([]);
    await rig.stop();
  });

  it('answers the same SOURCE_UNAVAILABLE run-source-unavailable body for a source the person lost and for one that cannot be read, saying nothing of the login', async () => {
    const denied = { now: false };
    const lost = await agentRig({ deny: () => denied.now });
    denied.now = true;
    const lostAnswer = await lost.start();
    const unreadable = await agentRig({
      wrapRoute: (route) => ({ ...route, handler: (request) => route.handler({ ...request, investigationReadable: () => Promise.reject(new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' })) }) }),
    });
    const unreadableAnswer = await unreadable.start();
    for (const answer of [lostAnswer, unreadableAnswer]) {
      expectRefusal(answer, 503, 'SOURCE_UNAVAILABLE', false, { reason: 'run-source-unavailable' });
      expect(errorOf(answer).message).toBe('The source cannot be read for this run.');
      expect(JSON.stringify(answer.json())).not.toMatch(/login|access|permission/i);
    }
    const { traceId: _one, ...first } = errorOf(lostAnswer);
    const { traceId: _two, ...second } = errorOf(unreadableAnswer);
    expect(first).toEqual(second);
    expect(lost.runCount() + unreadable.runCount()).toBe(0);
    await lost.stop();
    await unreadable.stop();
  });

  it.each(['closed', 'archived'])('answers CONFLICT investigation-read-only with no status for a %s investigation, and nothing starts', async (state) => {
    const rig = await agentRig();
    const changed = await rig.rig.app.inject({ method: 'POST', url: `/v1/investigations/${rig.investigation.id}/status`, payload: { status: state, expectedVersion: rig.investigation.version } });
    expect(changed.statusCode).toBe(200);
    // the run store reads the investigation's status in the same statement as the insert; the memory store is told
    rig.runs.closedInvestigations.add(rig.investigation.id);
    const answer = await rig.start();
    expectRefusal(answer, 409, 'CONFLICT', false, { reason: 'investigation-read-only' });
    expect(rig.runCount()).toBe(0);
    await rig.stop();
  });

  it('counts a selection reference the gate does not return as not read, and it is no error', async () => {
    const rig = await agentRig();
    const answer = await rig.start({ sourceId: SOURCE, selection: [W1, GONE] });
    expect(answer.statusCode).toBe(200);
    const { runId } = answer.json() as { runId: string };
    // the reads return entities and no relationship, so the analyses answer partial for that and the run is finished, partial, never found nothing on exact zeros
    expect((await rig.ended(runId))).toMatchObject({ state: 'finished', partial: true });
    // the selection's read; the analyses after it read again only what it returned
    expect(rig.runReads()[0]?.detail).toEqual({ counts: { nodes: 1, edges: 0, missing: 1 } });
    const step = runEvents(rig, runId).find((event) => event.action === 'assistant.turn.step');
    expect(step).toMatchObject({ result: 'partial', detail: { step: { outcome: 'partial' } } });
    await rig.stop();
  });
});

describe('who may start, and one run at a time', () => {
  it('declares the principal permission, so a call with no person is refused before the handler as every route of a person is', async () => {
    const rig = await agentRig();
    expect(registeredRoutesOf(rig.rig.app).filter((route) => route.url === '/v1/agent/investigations/:id/runs')).toEqual([{ method: 'POST', url: '/v1/agent/investigations/:id/runs', permission: 'principal', capability: expect.objectContaining({ needs: 'ai' }) }]);
    await rig.stop();
  });

  it('refuses a second run of a person with CONFLICT run-in-progress and only that person\'s run ID; the 409 replays under its key and a fresh key is needed', async () => {
    const held = heldReads();
    const rig = await agentRig({ answer: held.answer });
    const first = await rig.start();
    const { runId } = first.json() as { runId: string };
    const key = newKey();
    const second = await rig.start({ sourceId: SOURCE, selection: [W2] }, key);
    expectRefusal(second, 409, 'CONFLICT', false, { reason: 'run-in-progress', runId });
    expect(Object.keys(errorOf(second).details ?? {})).toEqual(['reason', 'runId']);
    expect(rig.runCount()).toBe(1);
    held.release();
    await rig.ended(runId);
    const replayed = await rig.start({ sourceId: SOURCE, selection: [W2] }, key);
    expect(replayed.headers['idempotent-replay']).toBe('true');
    expectRefusal(replayed, 409, 'CONFLICT', false, { reason: 'run-in-progress', runId });
    expect(rig.runCount()).toBe(1);
    expect((await rig.start({ sourceId: SOURCE, selection: [W2] }, newKey())).statusCode).toBe(200);
    expect(rig.runCount()).toBe(2);
    await rig.stop();
  });
});

describe("a run reads through gate members built for the run, never the start request's", () => {
  it("reads with the bound actor, investigation, source and mask and the run's trace after the request's signal was aborted and its answer sent", async () => {
    const calledOnRequest: string[] = [];
    const gateCalls: { traceId: string; aborted: boolean; scope?: unknown }[] = [];
    const aborted = new AbortController();
    aborted.abort();
    const held = heldReads();
    const poisoned = (name: string) => () => {
      calledOnRequest.push(name);
      return Promise.reject(new Error(`the start request's ${name} was called`));
    };
    const rig = await agentRig({
      answer: held.answer,
      wrapRoute: (route) =>
        route.url !== '/v1/agent/investigations/:id/runs'
          ? route
          : {
              ...route,
              handler: (request: ExtensionRequest) => {
                const gateFor = request.gateFor;
                const watched: ExtensionRequest['gateFor'] = gateFor === undefined ? undefined : (context) => {
                  const gate: RequestGate = gateFor(context);
                  const readElements = gate.readElements;
                  return { ...gate, ...(readElements === undefined ? {} : { readElements: (scope, refs) => (gateCalls.push({ traceId: context.traceId, aborted: context.signal.aborted, scope: { investigationId: scope.investigationId, sourceId: scope.sourceId, mask: scope.mask } }), readElements(scope, refs)) }) };
                };
                return route.handler({ ...request, signal: aborted.signal, readElements: poisoned('readElements'), readSourceElements: poisoned('readSourceElements'), askRunner: poisoned('askRunner') as unknown as ExtensionRequest['askRunner'], ...(watched === undefined ? {} : { gateFor: watched }) });
              },
            },
    });
    const answer = await rig.start({ sourceId: SOURCE, selection: [W1], mask: true });
    expect(answer.statusCode).toBe(200);
    const { runId } = answer.json() as { runId: string };
    // the answer is sent and the request's signal is aborted; only now does the source answer the run's read
    held.release();
    const status = await rig.ended(runId);
    expect(status.state).toBe('finished');
    expect(calledOnRequest).toEqual([]);
    expect(gateCalls).toEqual([{ traceId: runTraceOf(runId), aborted: false, scope: { investigationId: rig.investigation.id, sourceId: SOURCE, mask: true } }]);
    const principal = rig.durable[0]?.actorId;
    expect(rig.runReads().map((event) => [event.actorId, event.sourceId, event.traceId])).toEqual([[principal, SOURCE, runTraceOf(runId)]]);
    const step = runEvents(rig, runId).find((event) => event.action === 'assistant.turn.step');
    // the held read answers with nothing found, so the step is partial: the durable step event is there with the bound actor, investigation, source and the run's trace
    expect(step).toMatchObject({ actorId: principal, investigationId: rig.investigation.id, sourceId: SOURCE, traceId: runTraceOf(runId), result: 'partial' });
    expect(runEvents(rig, runId).find((event) => event.action === 'agent.run.started')?.detail).toMatchObject({ run: { versions: { mask: true } } });
    await rig.stop();
  });
});

describe('a run of a person who changes while it works', () => {
  it('stores nothing of the read under way, reads no more and ends for lost access once the person cannot act any more', async () => {
    const held = heldReads();
    let active = true;
    const rig = await agentRig({ answer: held.answer, principals: { resolve: () => Promise.resolve(LOCAL_PRINCIPAL), current: () => Promise.resolve(active ? LOCAL_PRINCIPAL : undefined), again: () => Promise.resolve(LOCAL_PRINCIPAL) } });
    try {
      const { runId } = (await rig.start()).json() as { runId: string };
      await vi.waitFor(() => expect(rig.runs.rows.get(runId)?.summary.some((entry) => entry.state === 'running')).toBe(true));
      active = false;
      held.release();

      // the run's own row, since a person who cannot act is answered no status either
      await vi.waitFor(() => expect(rig.runs.rows.get(runId)).toMatchObject({ state: 'cancelled', cause: 'access-lost' }));
      active = true;
      await expect(rig.ended(runId)).resolves.toMatchObject({ state: 'cancelled', cause: 'access-lost' });
      expect(rig.runs.rows.get(runId)?.entries).toEqual([]);
      expect(rig.runReads().length).toBeLessThanOrEqual(1);
    } finally {
      await rig.stop();
    }
  });
});

describe('an action on a run by a person whose access changed while the request ran', () => {
  it('starts no run and stops none for them', async () => {
    const held = heldReads();
    let changed = false;
    const rig = await agentRig({ answer: held.answer, principals: { resolve: () => Promise.resolve(LOCAL_PRINCIPAL), current: () => Promise.resolve(changed ? { ...LOCAL_PRINCIPAL, role: 'viewer' } : LOCAL_PRINCIPAL), again: () => Promise.resolve(changed ? { ...LOCAL_PRINCIPAL, role: 'viewer' } : LOCAL_PRINCIPAL) } });
    try {
      const key = newKey();
      changed = true;
      expectRefusal(await rig.start(undefined, key), 409, 'CONFLICT', true, { reason: 'read-access-changed' });
      expect(rig.runCount()).toBe(0);
      expect(rig.durable).toEqual([]);

      // the refusal is of that moment and is not kept under the key: the same request starts the run
      changed = false;
      const retried = await rig.start(undefined, key);
      expect(retried.headers['idempotent-replay']).toBeUndefined();
      const { runId } = retried.json() as { runId: string };
      await vi.waitFor(() => expect(rig.runs.rows.get(runId)?.summary.some((entry) => entry.state === 'running')).toBe(true));
      const cancel = () => rig.rig.app.inject({ method: 'POST', url: `${rig.url}/${runId}/cancel`, headers: { 'content-type': 'application/json' }, payload: {} });
      changed = true;
      expectRefusal(await cancel(), 409, 'CONFLICT', true, { reason: 'read-access-changed' });
      expect(rig.runs.rows.get(runId)?.state).toBe('running');

      changed = false;
      expect((await cancel()).statusCode).toBe(200);
    } finally {
      held.release();
      await rig.stop();
    }
  });
});

describe('a start refused for a run already in progress, to a person whose access changes while the request runs', () => {
  const VIEWER = { ...LOCAL_PRINCIPAL, role: 'viewer' as const };

  /** A rig with one run in progress, whose person is the one the request arrived with until the test says they changed. */
  async function busy() {
    const held = heldReads();
    const person = { changed: false };
    const rig = await agentRig({ answer: held.answer, principals: { resolve: () => Promise.resolve(LOCAL_PRINCIPAL), current: () => Promise.resolve(LOCAL_PRINCIPAL), again: () => Promise.resolve(person.changed ? VIEWER : LOCAL_PRINCIPAL) } });
    const { runId } = (await rig.start()).json() as { runId: string };
    const stop = async () => {
      held.release();
      await rig.stop();
    };
    return { rig, person, runId, stop };
  }

  it('names no run, and keeps nothing under the key', async () => {
    const { rig, person, runId, stop } = await busy();
    try {
      const insert = rig.runs.insert;
      rig.runs.insert = async (...run) => {
        const answer = await insert(...run);
        person.changed = true;
        return answer;
      };
      const key = newKey();
      const refused = await rig.start(undefined, key);
      expectRefusal(refused, 409, 'CONFLICT', true, { reason: 'read-access-changed' });
      expect(refused.body).not.toContain(runId);

      rig.runs.insert = insert;
      person.changed = false;
      const retried = await rig.start(undefined, key);
      expect(retried.headers['idempotent-replay']).toBeUndefined();
      expect(retried.json()).toMatchObject({ error: { details: { reason: 'run-in-progress', runId } } });
    } finally {
      await stop();
    }
  });

  it('withholds a stored one that is sent again, with no header of a repeat', async () => {
    const { rig, person, runId, stop } = await busy();
    try {
      const key = newKey();
      expect((await rig.start(undefined, key)).json()).toMatchObject({ error: { details: { reason: 'run-in-progress', runId } } });
      person.changed = true;
      const replay = await rig.start(undefined, key);
      expectRefusal(replay, 409, 'CONFLICT', true, { reason: 'read-access-changed' });
      expect(replay.headers['idempotent-replay']).toBeUndefined();
      expect(replay.body).not.toContain(runId);
    } finally {
      await stop();
    }
  });
});

describe('an ended run asked to stop by a person whose grant of the source goes while the request runs', () => {
  const HOLDER = { ...LOCAL_PRINCIPAL, ...grantedOn(false) };
  const WITHDRAWN = { ...HOLDER, grantsVersion: (HOLDER.grantsVersion ?? 0) + 1, grants: [] };

  it('is as one that is not there, with one denied event under the action of a cancel', async () => {
    const person = { withdrawn: false };
    // each request has a person of its own, as a signed-in one has
    const own = () => Promise.resolve({ ...HOLDER });
    const rig = await agentRig({ policy: revealingPolicy(), principals: { resolve: own, current: own, again: () => Promise.resolve(person.withdrawn ? WITHDRAWN : HOLDER) } });
    try {
      const { runId } = (await rig.start()).json() as { runId: string };
      await rig.ended(runId);
      const cancel = () => rig.rig.app.inject({ method: 'POST', url: `${rig.url}/${runId}/cancel`, headers: { 'content-type': 'application/json' }, payload: {} });
      expect((await cancel()).json()).toMatchObject({ outcome: 'already-ended' });
      person.withdrawn = true;
      rig.rig.events.length = 0;
      expectRefusal(await cancel(), 404, 'NOT_FOUND', false);
      expect(rig.rig.events.filter((event) => event.result === 'denied').map((event) => [event.action, event.sourceId])).toEqual([['agent.run.cancel', SOURCE]]);
    } finally {
      await rig.stop();
    }
  });
});

describe('a start by a person the policy masks', () => {
  it.each([[{}], [{ mask: false }]])('that asks %j makes a masked run: its reads through the gate and its record carry the mask', async (asked) => {
    const scopes: boolean[] = [];
    const rig = await agentRig({
      policy: maskingPolicy(),
      wrapRoute: (route) =>
        route.url !== '/v1/agent/investigations/:id/runs'
          ? route
          : {
              ...route,
              handler: (request: ExtensionRequest) => {
                const gateFor = request.gateFor;
                const watched: ExtensionRequest['gateFor'] = gateFor === undefined ? undefined : (context) => {
                  const gate: RequestGate = gateFor(context);
                  const readElements = gate.readElements;
                  return { ...gate, ...(readElements === undefined ? {} : { readElements: (scope, refs) => (scopes.push(scope.mask), readElements(scope, refs)) }) };
                };
                return route.handler({ ...request, ...(watched === undefined ? {} : { gateFor: watched }) });
              },
            },
    });
    const answer = await rig.start({ sourceId: SOURCE, selection: [W1], ...asked });
    expect(answer.statusCode, answer.body).toBe(200);
    const { runId } = answer.json() as { runId: string };
    await rig.ended(runId);
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes.every((mask) => mask)).toBe(true);
    expect(runEvents(rig, runId).find((event) => event.action === 'agent.run.started')?.detail).toMatchObject({ run: { versions: { mask: true } } });
    await rig.stop();
  });
});

describe('a run under a reveal', () => {
  const VALUE = 'Zed Marker';
  const HOLDER = { ...LOCAL_PRINCIPAL, ...grantedOn(true) };
  const WITHOUT = { ...LOCAL_PRINCIPAL, ...grantedOn(false) };

  /** A rig whose one person the test can change, which keeps what the run's own element reads answered. */
  async function revealRun({ onRead, ...options }: RigOptions & { readonly onRead?: () => void } = {}) {
    const person = { now: HOLDER, failing: false };
    const read: string[] = [];
    const spy = (gate: RequestGate): RequestGate => {
      const { readElements } = gate;
      if (readElements === undefined) return gate;
      return {
        ...gate,
        readElements: async (scope, refs) => {
          const answered = await readElements(scope, refs);
          read.push(JSON.stringify(answered));
          onRead?.();
          return answered;
        },
      };
    };
    const rig = await agentRig({
      policy: revealingPolicy(),
      principals: { resolve: () => Promise.resolve(person.now), current: () => Promise.resolve(person.now), again: () => Promise.resolve(person.now) },
      name: (id) => `${VALUE} ${id}`,
      failAudit: (action) => person.failing && action === 'sensitive.access',
      wrapRoute: (route) => {
        if (route.method !== 'POST' || route.url !== '/v1/agent/investigations/:id/runs') return route;
        return {
          ...route,
          handler: (request) => {
            const { gateFor } = request;
            return route.handler(gateFor === undefined ? request : { ...request, gateFor: (context) => spy(gateFor(context)) });
          },
        };
      },
      ...options,
    });
    const start = (extra: object = {}) => rig.start({ sourceId: SOURCE, selection: [W1], ...extra });
    const started = async (extra: object = {}): Promise<string> => {
      const answer = await start(extra);
      expect(answer.statusCode, answer.body).toBe(200);
      return (answer.json() as { readonly runId: string }).runId;
    };
    const stored = (runId: string) => rig.runs.rows.get(runId);
    const over = async (runId: string): Promise<void> => {
      await vi.waitFor(() => expect(['running', 'waiting']).not.toContain(stored(runId)?.state), { timeout: 5_000, interval: 10 });
    };
    const reveals = () => rig.rig.events.filter((event) => event.action === 'sensitive.access').map((event) => event.result);
    const get = (path: string) => rig.rig.app.inject({ url: `${rig.url}${path}` });
    return { rig, person, read, start, started, over, stored, reveals, get };
  }

  it('reads with values for a person who may reveal and asks for them, and each delivery asks again', async () => {
    const held = await revealRun();
    const runId = await held.started({ mask: false });
    await held.over(runId);
    expect(held.read.join()).toContain(VALUE);
    // without the request a run that read without the mask is withheld, each route as it withholds from a person the policy now masks
    for (const [path, withheld] of [[`/${runId}`, 404], [`/${runId}/result`, 409], [`/${runId}/checked-list`, 404]] as const) {
      expect((await held.get(path)).statusCode, path).toBe(withheld);
      expect((await held.get(`${path}?mask=false`)).statusCode, path).toBe(200);
    }
    expect(held.reveals()).toContain('success');
    await held.rig.stop();
  });

  it('refuses every delivery once the grant is gone', async () => {
    const held = await revealRun();
    const runId = await held.started({ mask: false });
    await held.over(runId);
    held.person.now = WITHOUT;
    for (const [path, withheld] of [[`/${runId}`, 404], [`/${runId}/result`, 409], [`/${runId}/checked-list`, 404]] as const) expect((await held.get(`${path}?mask=false`)).statusCode, path).toBe(withheld);
    await held.rig.stop();
  });

  it('is cancelled without any reveal, also when an event of a reveal could not be stored', async () => {
    const reading = heldReads();
    const held = await revealRun({ answer: reading.answer });
    const runId = await held.started({ mask: false });
    held.person.failing = true;
    const cancelled = await held.rig.rig.app.inject({ method: 'POST', url: `${held.rig.url}/${runId}/cancel`, payload: {} });
    expect(cancelled.json()).toEqual({ runId, outcome: 'cancelled', state: 'cancelled' });
    reading.release();
    await held.rig.stop();
  });

  it('makes no further read and keeps no result once the grant is withdrawn between its reads', async () => {
    const reading = heldReads();
    const held = await revealRun({ answer: reading.answer });
    const runId = await held.started({ mask: false });
    await vi.waitFor(() => expect(held.rig.rig.executor.calls.some((call) => call.templateId === 'entity-load-many')).toBe(true));
    held.person.now = WITHOUT;
    const reads = held.rig.rig.executor.calls.length;
    reading.release();
    await held.over(runId);
    expect(held.rig.rig.executor.calls).toHaveLength(reads);
    expect(held.stored(runId)).toMatchObject({ state: 'cancelled' });
    expect(JSON.stringify(held.stored(runId))).not.toContain(VALUE);
    await held.rig.stop();
  });

  it('describes and takes the decision on a waiting step of such a run only for a request that asks for the values', async () => {
    const held = await revealRun();
    const runId = await held.started({ mask: false });
    await held.over(runId);
    // the step is made to wait in the store: what is asserted is what the two routes ask before they answer
    const later = Date.now() + 60_000;
    Object.assign(held.stored(runId) ?? {}, { state: 'waiting', wait: { id: '0192f000-0000-7000-8000-0000000000aa', stepKey: 's1', readsLeft: 3 }, waitExpiresAtMs: later, waitStartedAtMs: Date.now(), leaseUntilMs: later, deadlineAtMs: later, closing: undefined, waitDecision: undefined });
    const path = `/${runId}/continuation`;
    expect((await held.get(path)).statusCode).toBe(409);
    const before = held.reveals().length;
    expect((await held.get(`${path}?mask=false`)).statusCode).toBe(200);
    expect(held.reveals()).toHaveLength(before + 1);
    held.person.failing = true;
    expect((await held.get(`${path}?mask=false`)).statusCode).toBe(503);
    const decide = (extra: object) => held.rig.rig.app.inject({ method: 'POST', url: `${held.rig.url}${path}`, payload: { waitId: '0192f000-0000-7000-8000-0000000000aa', decision: 'decline', ...extra } });
    expect((await decide({ mask: false })).statusCode).toBe(503);
    expect(held.stored(runId)?.waitDecision).toBeUndefined();
    held.person.failing = false;
    const asked = await decide({ mask: false });
    expect(asked.statusCode, asked.body).toBe(202);
    await held.rig.stop();
  });

  it('keeps no result of a run whose grant is withdrawn after its last read, before the result is stored', async () => {
    const held = await revealRun({ onRead: () => void (held.person.now = WITHOUT) });
    const runId = await held.started({ mask: false });
    await held.over(runId);
    expect(held.read.join()).toContain(VALUE);
    expect(JSON.stringify(held.stored(runId))).not.toContain(VALUE);
    expect(held.stored(runId)).toMatchObject({ state: 'cancelled', cause: 'access-lost', entries: [], leads: [] });
    await held.rig.stop();
  });

  it.each([
    ['a person who asks for nothing', HOLDER, {}],
    ['a person without the grant', WITHOUT, { mask: false }],
  ])('reads masked for %s', async (_name, person, extra) => {
    const held = await revealRun();
    held.person.now = person;
    const runId = await held.started(extra);
    await held.over(runId);
    expect(held.read.length).toBeGreaterThan(0);
    expect(held.read.join()).not.toContain(VALUE);
    expect(held.reveals()).not.toContain('success');
    await held.rig.stop();
  });

  it('starts no run when the event of the reveal cannot be stored', async () => {
    const held = await revealRun();
    held.person.failing = true;
    expect((await held.start({ mask: false })).statusCode).toBe(503);
    expect(held.rig.runCount()).toBe(0);
    expect(held.read).toEqual([]);
    await held.rig.stop();
  });
});

describe('a retried start never runs twice (failure cases first)', () => {
  it('refuses a missing and a malformed key with INVALID_REQUEST, and nothing starts', async () => {
    const rig = await agentRig();
    expectRefusal(await rig.start(undefined, null), 400, 'INVALID_REQUEST', false);
    expectRefusal(await rig.start(undefined, 'short'), 400, 'INVALID_REQUEST', false);
    expectRefusal(await rig.start(undefined, 'not a key at all, it has spaces'), 400, 'INVALID_REQUEST', false);
    expect(rig.runCount()).toBe(0);
    await rig.stop();
  });

  it('answers CONFLICT for the same key with another body and for a repeat while the first call is still running', async () => {
    const rig = await agentRig();
    const key = newKey();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const insert = rig.runs.insert.bind(rig.runs);
    const inserting = vi.spyOn(rig.runs, 'insert').mockImplementationOnce(async (...args) => {
      await held;
      return insert(...args);
    });
    const first = rig.start(undefined, key);
    await vi.waitFor(() => expect(inserting).toHaveBeenCalled());
    expectRefusal(await rig.start(undefined, key), 409, 'CONFLICT', false);
    release();
    expect((await first).statusCode).toBe(200);
    expectRefusal(await rig.start({ sourceId: SOURCE, selection: [W2] }, key), 409, 'CONFLICT', false);
    expect(rig.runCount()).toBe(1);
    await rig.stop();
  });

  it('replays the first answer with Idempotent-Replay, also after the run has ended, and one run is stored', async () => {
    const rig = await agentRig();
    const key = newKey();
    const first = await rig.start(undefined, key);
    const { runId } = first.json() as { runId: string };
    await rig.ended(runId);
    const again = await rig.start(undefined, key);
    expect(again.statusCode).toBe(200);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual({ runId });
    expect(rig.runCount()).toBe(1);
    await rig.stop();
  });

  it('keeps nothing of a refused step of the run on the stored answer, though the run writes it while the start is being answered', async () => {
    const gone = { now: false };
    let rig: Rig | undefined;
    const refusedStep = () => rig?.durable.find((event) => event.action === 'assistant.turn.step' && event.result === 'denied');
    rig = await agentRig({
      // the run's expansion finds no record to start from, which the step records as denied
      answer: (call) => (gone.now && call.templateId !== 'entity-load-many' ? { status: 'rows', rows: [] } : undefined),
      wrapRoute: (route) => ({
        ...route,
        handler: async (request) => {
          gone.now = true;
          const answer = await route.handler(request);
          await vi.waitFor(() => expect(refusedStep()).toBeDefined(), { timeout: 5_000, interval: 10 });
          return answer;
        },
      }),
    });
    const key = newKey();
    expect((await rig.start(undefined, key)).statusCode).toBe(200);
    expect(refusedStep()?.traceId).toMatch(/^run-/);
    const [row, ...others] = rig.rig.store.exports.keys;
    expect(others).toEqual([]);
    expect(row?.denied).toBeUndefined();
    expect(JSON.stringify(row)).not.toMatch(/widget|gadget|assistant\.turn|get_elements|expand/);
    const recorded = () => [...(rig?.durable ?? []), ...(rig?.rig.events ?? [])].filter((event) => event.result === 'denied').length;
    const before = recorded();
    expect((await rig.start(undefined, key)).headers['idempotent-replay']).toBe('true');
    expect(recorded()).toBe(before);
    await rig.stop();
  });

  it('builds every gate of the run under the run\'s own trace, so nothing the run records later counts as the start\'s', async () => {
    const traces: string[] = [];
    const rig = await agentRig({
      wrapRoute: (route) => ({
        ...route,
        handler: (request) => {
          const { gateFor } = request;
          return route.handler(gateFor === undefined ? request : { ...request, gateFor: (context) => (traces.push(context.traceId), gateFor(context)) });
        },
      }),
    });
    const { runId } = (await rig.start()).json<{ runId: string }>();
    await rig.ended(runId);
    expect(traces.length).toBeGreaterThan(1);
    expect(new Set(traces)).toEqual(new Set([runTraceOf(runId)]));
    await rig.stop();
  });

  it('answers the result of a run made under other access with what the run view is tested against', async () => {
    const policy = { now: 1 };
    const rig = await agentRig({ grantsVersion: () => policy.now });
    const { runId } = (await rig.start()).json() as { runId: string };
    await rig.ended(runId);
    policy.now = 2;
    const answer = await rig.rig.app.inject({ url: `${rig.url}/${runId}/result` });
    const shared = JSON.parse(readFileSync(new URL('../../../../apps/web/src/agent-run/result-no-longer-valid.fixture.json', import.meta.url), 'utf8')) as { readonly status: number; readonly error: object };
    const { traceId, ...error } = answer.json<{ error: { traceId: string } }>().error;
    expect(traceId).toBeTruthy();
    expect({ status: answer.statusCode, error }).toEqual(shared);
    await rig.stop();
  });

  it('stores the version of the decision on the source with the run', async () => {
    const rig = await agentRig({ grantsVersion: () => 4 });
    const started = await rig.start();
    expect(started.statusCode).toBe(200);
    expect(rig.runs.rows.get(started.json<{ runId: string }>().runId)).toMatchObject({ policyVersion: 'investigator.g4.s0.m0' });
    await rig.stop();
  });

  it('keeps apart a replay after the investigation was lost (NOT_FOUND), after the source was lost (NOT_FOUND) and after the policy changed (CONFLICT), and runs nothing', async () => {
    const denied = { now: false };
    const policy = { now: 1 };
    const lostSource = await agentRig({ deny: () => denied.now, grantsVersion: () => policy.now });
    const key = newKey();
    await lostSource.start(undefined, key);
    denied.now = true;
    const denials = () => [...lostSource.durable, ...lostSource.rig.events].filter((event) => event.result === 'denied').map((event) => event.action);
    const before = denials().length;
    const replay = await lostSource.start(undefined, key);
    expectRefusal(replay, 404, 'NOT_FOUND', false);
    expect(replay.headers['idempotent-replay']).toBeUndefined();
    expect(denials().slice(before)).toEqual(['request.replay']);
    denied.now = false;
    policy.now = 2;
    expectRefusal(await lostSource.start(undefined, key), 409, 'CONFLICT', false);
    expect(lostSource.runCount()).toBe(1);
    await lostSource.stop();

    const lostInvestigation = await agentRig();
    const other = newKey();
    const { runId } = (await lostInvestigation.start(undefined, other)).json() as { runId: string };
    await lostInvestigation.ended(runId);
    const removed = await lostInvestigation.rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${lostInvestigation.investigation.id}`, headers: { 'if-match': `"${lostInvestigation.investigation.version}"` } });
    expect(removed.statusCode).toBe(200);
    expectRefusal(await lostInvestigation.start(undefined, other), 404, 'NOT_FOUND', false);
    expect(lostInvestigation.runCount()).toBe(1);
    await lostInvestigation.stop();
  });

  it('does not keep an answer of 500 when no run was accepted, so a retry with the key starts', async () => {
    const rig = await agentRig();
    const key = newKey();
    vi.spyOn(rig.runs, 'insert').mockRejectedValueOnce(new Error('the run store is down'));
    expectRefusal(await rig.start(undefined, key), 500, 'INTERNAL_ERROR', false);
    expect(rig.runCount()).toBe(0);
    const retried = await rig.start(undefined, key);
    expect(retried.statusCode).toBe(200);
    expect(retried.headers['idempotent-replay']).toBeUndefined();
    expect(rig.runCount()).toBe(1);
    await rig.stop();
  });

  it('records on the first run that its answer was not kept, and a retry with the key while that run is in progress is its run-in-progress refusal', async () => {
    const held = heldReads();
    const rig = await agentRig({ answer: held.answer });
    const key = newKey();
    vi.spyOn(rig.rig.store, 'finishIdempotent').mockRejectedValueOnce(new Error('the store of keys is down'));
    expectRefusal(await rig.start(undefined, key), 500, 'INTERNAL_ERROR', false);
    const [firstRun] = [...rig.runs.rows.keys()];
    if (firstRun === undefined) throw new Error('the first run was accepted');
    const notKept = rig.durable.filter((event) => event.action === RUN_ANSWER_NOT_KEPT_ACTION);
    expect(notKept).toEqual([expect.objectContaining({ traceId: runTraceOf(firstRun), investigationId: rig.investigation.id, sourceId: SOURCE, result: 'failed', detail: { run: { phase: 'answer-not-kept', runId: firstRun, reason: 'idempotency-save-failed' } } })]);
    expect(JSON.stringify(notKept)).not.toContain(key);
    expectRefusal(await rig.start(undefined, key), 409, 'CONFLICT', false, { reason: 'run-in-progress', runId: firstRun });
    expect(rig.runCount()).toBe(1);
    held.release();
    await rig.ended(firstRun);
    await rig.stop();
  });

  it('may start a second run on a retry with the key once the first run has ended, when the first answer was not kept, and the audit tells the two apart', async () => {
    const rig = await agentRig();
    const key = newKey();
    vi.spyOn(rig.rig.store, 'finishIdempotent').mockRejectedValueOnce(new Error('the store of keys is down'));
    expectRefusal(await rig.start(undefined, key), 500, 'INTERNAL_ERROR', false);
    const [firstRun] = [...rig.runs.rows.keys()];
    if (firstRun === undefined) throw new Error('the first run was accepted');
    await rig.ended(firstRun);
    const second = await rig.start(undefined, key);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replay']).toBeUndefined();
    const { runId: secondRun } = second.json() as { runId: string };
    expect(secondRun).not.toBe(firstRun);
    expect(rig.runCount()).toBe(2);
    expect(rig.durable.filter((event) => event.action === RUN_ANSWER_NOT_KEPT_ACTION).map((event) => event.traceId)).toEqual([runTraceOf(firstRun)]);
    // the second answer was kept: a further retry replays it
    const third = await rig.start(undefined, key);
    expect(third.headers['idempotent-replay']).toBe('true');
    expect(third.json()).toEqual({ runId: secondRun });
    await rig.stop();
  });

  it('cancels the first run when its answer was not kept and that record cannot be written either', async () => {
    const held = heldReads();
    const rig = await agentRig({ answer: held.answer, failDurable: (action) => action === RUN_ANSWER_NOT_KEPT_ACTION });
    vi.spyOn(rig.rig.store, 'finishIdempotent').mockRejectedValueOnce(new Error('the store of keys is down'));
    expectRefusal(await rig.start(), 500, 'INTERNAL_ERROR', false);
    const [firstRun] = [...rig.runs.rows.keys()];
    if (firstRun === undefined) throw new Error('the first run was accepted');
    held.release();
    expect((await rig.ended(firstRun)).state).toBe('cancelled');
    await rig.stop();
  });
});

describe('the public error contract of a start', () => {
  /** The real application over a start route whose lifecycle answers what the test says. */
  async function mapped(result: StartResult) {
    const route = createAgentRunStartRoute({ start: async () => result, refuseUnplanned: async () => undefined, cancel: async () => undefined, descriptor: { version: 'look-for-me.1', steps: [{ key: 'read-selection', producesLeads: false }] }, keysInView: (selection) => selection, planOf: () => ({ plan: async () => 'finished', patterns: 0, patternListVersion: 'none' }), durable: () => undefined });
    const extension: ProfileExtension = { name: 'agent-start-contract', routeGroups: [{ routes: [route] }] };
    const rig = await startExportRig({ extension, previewOn: true });
    const investigation = await rig.open();
    const answer = await rig.app.inject({ method: 'POST', url: `/v1/agent/investigations/${investigation.id}/runs`, headers: { 'idempotency-key': newKey() }, payload: { sourceId: SOURCE, selection: [W1] } });
    await rig.stop();
    return answer;
  }
  const RUN = '0192f000-0000-7000-8000-0000000000c3';

  it.each([
    [{ ok: false, code: 'NOT_AVAILABLE' }, 503, 'SOURCE_UNAVAILABLE', false, { reason: 'run-source-unavailable' }],
    [{ ok: false, code: 'INVESTIGATION_CLOSED' }, 409, 'CONFLICT', false, { reason: 'investigation-read-only' }],
    [{ ok: false, code: 'RUN_IN_PROGRESS', runId: RUN }, 409, 'CONFLICT', false, { reason: 'run-in-progress', runId: RUN }],
    [{ ok: false, code: 'AUDIT_UNAVAILABLE' }, 503, 'AUDIT_UNAVAILABLE', true, undefined],
    [{ ok: false, code: 'INVALID_PLAN' }, 500, 'INTERNAL_ERROR', false, undefined],
    [{ ok: false, code: 'STORE_UNAVAILABLE' }, 500, 'INTERNAL_ERROR', false, undefined],
  ] as const)('maps the lifecycle\'s %o to its exact public answer, whose body passes the error schema and holds no value', async (result, status, code, retryable, details) => {
    const answer = await mapped(result as StartResult);
    expectRefusal(answer, status, code, retryable, details);
    expect(errorBodySchema.safeParse(answer.json()).success).toBe(true);
    expect(JSON.stringify(answer.json())).not.toMatch(/W-1|widget/);
  });

  it('names the new reasons and the run detail in the error table of the docs', () => {
    const docs = readFileSync(fileURLToPath(new URL('../../../../docs/api-conventions.md', import.meta.url)), 'utf8');
    for (const reason of ['agent-source-mismatch', 'run-in-progress', 'run-source-unavailable']) expect(docs).toContain(`\`${reason}\``);
    expect(docs).toContain('details.runId');
  });
});

describe('the widening of a run', () => {
  const roles = { widgetMapping: { analysis_role: 'actor' }, gadgetMapping: { analysis_role: 'identifier' }, linkMapping: { evidence: ['quantity'], analysis: { value_property: 'quantity' } } } as const;
  const expansions = (rig: Rig, runId: string) => runEvents(rig, runId).flatMap((event) => {
    const step = parseAuditDetail(event.detail).step;
    return step?.tool === 'expand' ? [step] : [];
  });

  it('reads through the gate along the relationship types the mapping gives a role, one expansion for each neighbour type a relationship joins, as steps of the run that make no model call', async () => {
    const rig = await agentRig(roles);
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    const status = await rig.ended(runId);
    // the widening read every relationship type of the selected entity to the end and each expansion counted none exactly: it widened to none, so the analyses' zeros are exact and the run found nothing
    expect(status).toMatchObject({ state: 'found-nothing', partial: false });
    expect(status.steps.find((step) => step.key === 'widen')?.state).toBe('done');
    // the widget joins only the gadget: one read of the gadgets, none of other widgets, and the gate read it
    expect(expansions(rig, runId)).toEqual([expect.objectContaining({ operation: 'expand_neighbours', outcome: 'ok', parameters: expect.arrayContaining([{ name: 'neighbourType', names: ['gadget'] }]) })]);
    expect(rig.rig.events.some((event) => event.traceId === runTraceOf(runId) && event.action.startsWith('graph.expand'))).toBe(true);
    expect(rig.model.calls()).toBe(0);
    await rig.stop();
  });

  it('expands along the relationship types the mapping lists when it gives no role and the pack no pattern, as steps of the run that make no model call', async () => {
    const rig = await agentRig();
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    await rig.ended(runId);
    expect(expansions(rig, runId).length).toBeGreaterThan(0);
    expect(rig.model.calls()).toBe(0);
    await rig.stop();
  });
});

describe('the pack\'s patterns in a run', () => {
  const PRESET = { id: 'shared', name: 'Shared', template: 'shared-attribute', bind: { anchor: 'widget', attribute: 'gadget', via: 'MADE_FROM' } };
  // the template's count probe finds one match, and its page holds it: the widget W-2 made from the same gadget as the selected W-1
  const sharedAnswer = (call: ExecuteCall): ExecuteOutcome | undefined => {
    if (call.templateId === 'shared-attribute-count') return { status: 'rows', rows: [{ matches: 1, anchorBounded: false, skipped: false }] };
    if (call.templateId !== 'shared-attribute') return undefined;
    const made = (from: string, id: string) => plainRelationship('MADE_FROM', widget(from), gadget(), { linkId: id }, `5:s:${id}`);
    return { status: 'rows', rows: [{ a: widget('W-1'), skipped: false, bounded: false, b: widget('W-2'), xs: [gadget()], ras: [made('W-1', 'L-1')], rbs: [made('W-2', 'L-2')], shared: 1, evidenceCut: false }] };
  };
  const patternSteps = (rig: Rig, runId: string) => runEvents(rig, runId).flatMap((event) => {
    const step = parseAuditDetail(event.detail).step;
    return step?.tool.startsWith('pack_pattern_') === true ? [step] : [];
  });

  it('runs each of the mapping\'s patterns through the gate from the selection, as a step of kind pattern the run links to its position, and makes no model call', async () => {
    const rig = await agentRig({ patterns: [PRESET], answer: sharedAnswer });
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    const status = await rig.ended(runId);
    expect(status.state).toBe('finished');
    expect(status.steps.find((step) => step.key === 'run-patterns')?.state).toBe('done');
    const steps = patternSteps(rig, runId);
    expect(steps).toEqual([expect.objectContaining({ tool: 'pack_pattern_0', kind: 'pattern', operation: 'pack_pattern_0_run', outcome: 'ok' })]);
    expect(steps[0]?.cost.reads).toBeGreaterThan(0);
    // the gate ran the preset's template under the run's trace; the pack's name and label never reached a record
    expect(rig.rig.events.some((event) => event.traceId === runTraceOf(runId) && event.action === 'entity.shared_attribute_run')).toBe(true);
    expect(JSON.stringify(runEvents(rig, runId))).not.toContain('Shared');
    expect(rig.model.calls()).toBe(0);
    await rig.stop();
  });

  it('makes no pattern call for a mapping with no pattern', async () => {
    const rig = await agentRig();
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    await rig.ended(runId);
    expect(patternSteps(rig, runId)).toEqual([]);
    await rig.stop();
  });
});

describe('a run by a person a type is hidden from', () => {
  const PRESET = { id: 'shared', name: 'Shared made', template: 'shared-attribute', bind: { anchor: 'widget', attribute: 'gadget', via: 'MADE_FROM' } };
  const roles = { widgetMapping: { analysis_role: 'actor' }, gadgetMapping: { analysis_role: 'identifier' } } as const;

  /** A run over the preset that names the gadget, and everything a person or a record is told of it. */
  async function runBy(hidden: readonly string[]) {
    const rig = await agentRig({ ...roles, patterns: [PRESET], policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: hidden } }), declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) }) });
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    const { state } = await rig.ended(runId);
    const read = async (path: string): Promise<string> => {
      const answer = await rig.rig.app.inject({ url: `${rig.url}/${runId}${path}` });
      expect(answer.statusCode, answer.body).toBe(200);
      return answer.body;
    };
    const said = [await read(''), await read('/result'), await read('/checked-list'), JSON.stringify(runEvents(rig, runId))].join('\n');
    const patterns = runEvents(rig, runId).filter((event) => parseAuditDetail(event.detail).step?.tool.startsWith('pack_pattern_') === true);
    const calls = rig.model.calls();
    await rig.stop();
    return { state, said, patterns: patterns.length, calls };
  }

  it('gives a retried start the ID of the run it made, and starts no other', async () => {
    const rig = await agentRig({ policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['gadget'] } }), declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) }) });
    const key = newKey();
    const first = await rig.start({ sourceId: SOURCE, selection: [W1] }, key);
    await rig.ended((first.json() as { runId: string }).runId);
    const again = await rig.start({ sourceId: SOURCE, selection: [W1] }, key);
    expect(again.statusCode, again.body).toBe(first.statusCode);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual(first.json());
    expect(rig.runCount()).toBe(1);
    await rig.stop();
  });

  it('completes on the visible types with no model, and its status, checked list, result and record name nothing hidden', async () => {
    const cut = await runBy(['gadget']);
    expect(cut.patterns).toBe(0);
    expect(cut).toMatchObject({ state: 'finished', patterns: 0, calls: 0 });
    expect(cut.said).not.toMatch(/gadget|MADE_FROM|Shared made/iu);
    const whole = await runBy([]);
    expect(whole).toMatchObject({ state: 'finished', patterns: 1, calls: 0 });
    expect(whole.said).toMatch(/gadget|MADE_FROM|Shared made/iu);
  });
});

describe('the analyses of a run', () => {
  // the widget is an actor and the gadget an identifier; the relationship carries a value but no time, so the flow analysis has nothing to read
  const roles = { widgetMapping: { analysis_role: 'actor' }, gadgetMapping: { analysis_role: 'identifier' }, linkMapping: { evidence: ['quantity'], analysis: { value_property: 'quantity' } } } as const;
  const analysisSteps = (rig: Rig, runId: string) => runEvents(rig, runId).flatMap((event) => {
    const step = parseAuditDetail(event.detail).step;
    return step?.kind === 'analysis' ? [step] : [];
  });

  it('runs the analyses the mapping\'s roles allow on what the run read, each a step under its own key whose count is its findings, notes the one it does not allow, and makes no model call', async () => {
    const rig = await agentRig(roles);
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    const status = await rig.ended(runId);
    // the widening read every relationship type of the selected entity to the end and each expansion counted none exactly: it widened to none, so the analyses' zeros are exact and the run found nothing
    expect(status).toMatchObject({ state: 'found-nothing', partial: false });
    expect(analysisSteps(rig, runId).map((step) => step.tool)).toEqual(['find_cycles', 'rank_and_group', 'shared_identifiers']);
    const steps = new Map(status.steps.map((step) => [step.key, step]));
    // one widget the widening showed has no relationship: each analysis ran and measured nothing, an exact zero
    for (const key of ['find-cycles', 'rank-and-group', 'shared-identifiers']) expect(steps.get(key)).toMatchObject({ state: 'done', count: { quality: 'exact', value: 0 } });
    expect(steps.get('flow-summary')?.count).toBeUndefined();
    expect(steps.get('flow-summary')?.state).not.toBe('done');
    const row = rig.runs.rows.get(runId);
    expect(row?.summary.find((entry) => entry.key === 'flow-summary')?.outcomes).toEqual([{ code: 'not-mapped' }]);
    // the input was read again through the gate under the run's trace; no value of it is in the run's row or its events
    expect(rig.rig.events.filter((event) => event.traceId === runTraceOf(runId) && event.action === 'graph.read_refs').length).toBeGreaterThan(1);
    expect(JSON.stringify([row, runEvents(rig, runId)])).not.toContain('Ana Silva');
    expect(rig.model.calls()).toBe(0);
    await rig.stop();
  });

  it('reads as input only what the gate returned to the run: a selected key it did not return is never asked for again', async () => {
    const rig = await agentRig();
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1, GONE] })).json() as { runId: string };
    await rig.ended(runId);
    const reads = rig.rig.events.filter((event) => event.traceId === runTraceOf(runId) && event.action === 'graph.read_refs').map((event) => (event.detail as { counts?: { missing?: number } }).counts);
    // the selection read asked for both and missed one; each analysis read asked only for the widget the gate returned
    expect(reads[0]).toMatchObject({ missing: 1 });
    expect(reads.slice(1)).toHaveLength(2);
    for (const counts of reads.slice(1)) expect(counts).toMatchObject({ nodes: 1, missing: 0 });
    await rig.stop();
  });

  it('runs only the shape analyses when the mapping gives no role', async () => {
    const rig = await agentRig();
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    await rig.ended(runId);
    expect(analysisSteps(rig, runId).map((step) => step.tool)).toEqual(['find_cycles', 'rank_and_group']);
    await rig.stop();
  });
});

describe('a start with no AI provider and every AI feature off', () => {
  it('runs, takes its step and ends with zero model calls, and the run record says none were made', async () => {
    const rig = await agentRig();
    const answer = await rig.start({ sourceId: SOURCE, selection: [W1, W2] });
    expect(answer.statusCode).toBe(200);
    const { runId } = answer.json() as { runId: string };
    const status = await rig.ended(runId);
    // the widening read every relationship type of the selected entity to the end and each expansion counted none exactly: it widened to none, so the analyses' zeros are exact and the run found nothing
    expect(status).toMatchObject({ state: 'found-nothing', partial: false });
    expect(status.usage.reads.used).toBeGreaterThan(0);
    expect(status.usage.modelCalls).toBe(0);
    // the rig's source has no pattern and no role: it widens along every relationship type the mapping lists, the pattern step is noted, not run, and only the two shape analyses, which need no role, run on what was read
    expect(status.steps).toEqual([
      expect.objectContaining({ key: 'read-selection', state: 'done' }),
      expect.objectContaining({ key: 'widen', state: 'done' }),
      expect.objectContaining({ key: 'run-patterns', state: 'not run' }),
      expect.objectContaining({ key: 'find-cycles', state: 'done' }),
      expect.objectContaining({ key: 'rank-and-group', state: 'done' }),
      expect.objectContaining({ key: 'flow-summary', state: 'not run' }),
      expect.objectContaining({ key: 'shared-identifiers', state: 'not run' }),
    ]);
    // the selection's read, the expansions of the widening and the two analyses, each a step
    expect(actions(rig, runId)).toEqual(['agent.run.started', ...Array.from({ length: 3 + expansionsOf(rig, runId).length }, () => 'assistant.turn.step'), 'agent.run.closed']);
    expect(expansionsOf(rig, runId).length).toBeGreaterThan(0);
    expect(runEvents(rig, runId).at(-1)?.detail).toMatchObject({ run: { cost: { modelCalls: 0 } } });
    expect(rig.model.calls()).toBe(0);
    await rig.stop();
  });
});

describe('the result of a run', () => {
  const PRESET = { id: 'shared', name: 'Shared made', template: 'shared-attribute', bind: { anchor: 'widget', attribute: 'gadget', via: 'MADE_FROM' } };
  const sharedAnswer = (call: ExecuteCall): ExecuteOutcome | undefined => {
    if (call.templateId === 'shared-attribute-count') return { status: 'rows', rows: [{ matches: 1, anchorBounded: false, skipped: false }] };
    if (call.templateId !== 'shared-attribute') return undefined;
    const made = (from: string, id: string) => plainRelationship('MADE_FROM', widget(from), gadget(), { linkId: id }, `5:s:${id}`);
    return { status: 'rows', rows: [{ a: widget('W-1'), skipped: false, bounded: false, b: widget('W-2'), xs: [gadget()], ras: [made('W-1', 'L-1')], rbs: [made('W-2', 'L-2')], shared: 1, evidenceCut: false }] };
  };

  it('answers CONFLICT record-no-longer-valid, not retryable and with no other detail, once the policy changed, and NOT_FOUND for an unknown run', async () => {
    let policy = 1;
    const rig = await agentRig({ patterns: [PRESET], answer: sharedAnswer, grantsVersion: () => policy });
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    await rig.ended(runId);
    policy = 2;
    const changed = await rig.rig.app.inject({ url: `${rig.url}/${runId}/result` });
    expectRefusal(changed, 409, 'CONFLICT', false, { reason: 'record-no-longer-valid' });
    expect(JSON.stringify(changed.json())).not.toMatch(/W-1|widget|Shared made/);
    expectRefusal(await rig.rig.app.inject({ url: `${rig.url}/0192f000-0000-7000-8000-0000000000c9/result` }), 404, 'NOT_FOUND', false);
    await rig.stop();
  });

  it('answers the ranked leads of a finished run with the pack label rendered at the route only, every reference read again through the gate, and no value in the row or the events', async () => {
    const rig = await agentRig({ patterns: [PRESET], answer: sharedAnswer });
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    expect((await rig.ended(runId)).state).toBe('finished');
    const before = rig.rig.events.length;
    const answer = await rig.rig.app.inject({ url: `${rig.url}/${runId}/result` });
    expect(answer.statusCode).toBe(200);
    expect(answer.headers['idempotent-replay']).toBeUndefined();
    const result = agentRunResultResponseSchema.parse(answer.json());
    const lead = result.leads.find((each) => each.reason === 'repeated-structure');
    expect(lead).toMatchObject({ rank: 1, position: 0, label: 'Shared made', partial: false, count: { quality: 'lowerBound' } });
    expect(lead?.references).toContain(W2);
    expect(lead?.subject).toBe([...(lead?.references ?? [])].sort()[0]);
    expect(result.patterns[0]).toMatchObject({ position: 0, label: 'Shared made', code: 'pattern-called', call: { outcome: 'ok' } });
    // the route read the references again through the gate, as reads of the person's own request, not of the run
    expect(rig.rig.events.slice(before).some((event) => event.action === 'graph.read_refs' && !event.traceId.startsWith('run-'))).toBe(true);
    // a label only in the label fields of the authenticated answer; no value anywhere
    const unlabelled = { ...result, leads: result.leads.map(({ label: _label, ...rest }) => rest), patterns: result.patterns.map(({ label: _label, ...rest }) => rest) };
    expect(JSON.stringify(unlabelled)).not.toContain('Shared made');
    const row = rig.runs.rows.get(runId);
    expect(JSON.stringify([row, runEvents(rig, runId)])).not.toMatch(/Shared made|Ana Silva/);
    expect(JSON.stringify(answer.json())).not.toContain('Ana Silva');
    await rig.stop();
  });

  it('reads the result again with the mask the run was bound to: a run started masked is never read again unmasked', async () => {
    const reads: unknown[] = [];
    const rig = await agentRig({
      patterns: [PRESET],
      answer: sharedAnswer,
      wrapRoute: (route) =>
        route.url !== '/v1/agent/investigations/:id/runs/:runId/result'
          ? route
          : {
              ...route,
              handler: (request: ExtensionRequest) => {
                const readElements = request.readElements;
                return route.handler({ ...request, ...(readElements === undefined ? {} : { readElements: (scope, refs) => (reads.push(scope.mask), readElements(scope, refs)) }) });
              },
            },
    });
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1], mask: true })).json() as { runId: string };
    expect((await rig.ended(runId)).state).toBe('finished');
    expect((await rig.rig.app.inject({ url: `${rig.url}/${runId}/result` })).statusCode).toBe(200);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((mask) => mask === true)).toBe(true);
    await rig.stop();
  });

  it('answers the checked list of the owner\'s finished run in the plan\'s order, its references read again through the gate on every display, and the one NOT_FOUND on an unknown run', async () => {
    const rig = await agentRig({ patterns: [PRESET], answer: sharedAnswer });
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    expect((await rig.ended(runId)).state).toBe('finished');
    const before = rig.rig.events.length;
    const answer = await rig.rig.app.inject({ url: `${rig.url}/${runId}/checked-list` });
    expect(answer.statusCode).toBe(200);
    const list = agentCheckedListResponseSchema.parse(answer.json());
    expect(list.items[0]?.checkId).toBe('read-selection');
    expect(list.items.find((item) => item.checkId === 'run-patterns:0')).toMatchObject({ label: 'Shared made', version: { plan: list.planVersion } });
    const readsOnce = rig.rig.events.slice(before).filter((event) => event.action === 'graph.read_refs').length;
    expect(readsOnce).toBeGreaterThan(0);
    const again = rig.rig.events.length;
    expect((await rig.rig.app.inject({ url: `${rig.url}/${runId}/checked-list` })).statusCode).toBe(200);
    expect(rig.rig.events.slice(again).filter((event) => event.action === 'graph.read_refs').length).toBe(readsOnce);
    expect(JSON.stringify(answer.json())).not.toMatch(/W-1|widget|Ana Silva/);
    expectRefusal(await rig.rig.app.inject({ url: `${rig.url}/0192f000-0000-7000-8000-0000000000c9/checked-list` }), 404, 'NOT_FOUND', false);
    expectRefusal(await rig.rig.app.inject({ url: `${rig.url}/${runId}/checked-list?x=1` }), 400, 'INVALID_REQUEST', false);
    await rig.stop();
  });

  it('answers the checked list of a cancelled run whose record the store cleared from its audit events, labelled with the run\'s own plan and no plan change', async () => {
    const held = heldReads();
    const rig = await agentRig({ answer: held.answer });
    const { runId } = (await rig.start()).json() as { runId: string };
    expect((await rig.rig.app.inject({ method: 'POST', url: `${rig.url}/${runId}/cancel`, headers: { 'content-type': 'application/json' }, payload: {} })).statusCode).toBe(200);
    held.release();
    expect((await rig.ended(runId)).state).toBe('cancelled');
    expect(rig.runs.rows.get(runId)).toMatchObject({ recordCleared: true, planVersion: '' });
    const answer = await rig.rig.app.inject({ url: `${rig.url}/${runId}/checked-list` });
    expect(answer.statusCode).toBe(200);
    const list = agentCheckedListResponseSchema.parse(answer.json());
    expect(list.source).toBe('audit');
    expect(list.planChanged).toBeUndefined();
    expect(list.planVersion).toMatch(/^look-for-me/);
    expect(list.items.every((item) => item.figures.every((figure) => figure.kind === 'fixed'))).toBe(true);
    await rig.stop();
  });

  it('names the route and the run-not-ended reason in the docs', () => {
    const docs = readFileSync(fileURLToPath(new URL('../../../../docs/api-conventions.md', import.meta.url)), 'utf8');
    expect(docs).toContain('`GET /v1/agent/investigations/{id}/runs/{runId}/checked-list`');
    expect(docs).toContain('`run-not-ended`');
  });
  it('names the new reason in the error table of the docs', () => {
    const docs = readFileSync(fileURLToPath(new URL('../../../../docs/api-conventions.md', import.meta.url)), 'utf8');
    expect(docs).toContain('`record-no-longer-valid`');
  });
});

describe('the plan a start hands its run', () => {
  it('is the plan the plan route answers before any start: the same version and the same steps in order, the one producing the leads included', async () => {
    const rig = await agentRig();
    const plan = agentPlanResponseSchema.parse((await rig.rig.app.inject({ url: '/v1/agent/plan' })).json());
    const { runId } = (await rig.start({ sourceId: SOURCE, selection: [W1] })).json() as { runId: string };
    await rig.ended(runId);
    const row = rig.runs.rows.get(runId);
    expect(row?.planVersion).toBe(plan.version);
    expect(row?.summary.map((entry) => ({ key: entry.key, producesLeads: entry.producesLeads }))).toEqual(plan.steps);
    await rig.stop();
  });
});

describe('the agent\'s routes in the API conventions', () => {
  it('lists each route with its codes, statuses, reasons, retry notes and key rules, in neutral words', () => {
    const docs = readFileSync(fileURLToPath(new URL('../../../../docs/api-conventions.md', import.meta.url)), 'utf8');
    for (const path of ['POST /v1/agent/investigations/{id}/runs', 'GET /v1/agent/investigations/{id}/runs/{runId}', 'GET /v1/agent/investigations/{id}/runs/{runId}/result', 'POST /v1/agent/investigations/{id}/runs/{runId}/cancel', 'GET /v1/agent/plan']) expect(docs).toContain(`\`${path}\``);
    for (const entry of ['`INVALID_REQUEST` (400)', '`NOT_FOUND` (404)', '`ACCESS_DENIED` (403)', '`SOURCE_UNAVAILABLE` (503)', '`CONFLICT` (409)', '`AUDIT_UNAVAILABLE` (503)', '`INTERNAL_ERROR` (500)']) expect(docs).toContain(entry);
    for (const reason of ['agent-source-mismatch', 'run-source-unavailable', 'investigation-read-only', 'run-in-progress', 'record-no-longer-valid']) expect(docs).toContain(`\`${reason}\``);
    expect(docs).toContain('If the stored answer could not be saved, a retry after the first run has ended may start a new run.');
    expect(docs).toContain('`agent.run.answer-not-kept`');
    expect(docs).toContain('a `run-in-progress` refusal is kept like any other answer, so a later start needs a fresh key');
    expect(docs).toContain('summary runs, the start of an agent run |');
    expect(docs).toContain('None of these takes an `Idempotency-Key`');
    expect(docs).not.toMatch(/EP-\d+/);
  });
});

describe('the routes of a run already started, under the access of now', () => {
  const deniedOf = (rig: Rig) => rig.rig.events.filter((event) => event.result === 'denied').map((event) => event.action);

  it('answers status, result, cancel and continuation with NOT_FOUND and one denied event each once the grant of the source is gone', async () => {
    const denied = { now: false };
    const rig = await agentRig({ deny: () => denied.now });
    const { runId } = (await rig.start()).json() as { runId: string };
    await rig.ended(runId);
    denied.now = true;
    const asked = [
      { method: 'GET' as const, path: '', action: 'agent.run.status.read' },
      { method: 'GET' as const, path: '/result', action: 'agent.run.result.read' },
      { method: 'GET' as const, path: '/continuation', action: 'agent.run.continuation.read' },
      { method: 'POST' as const, path: '/cancel', action: 'agent.run.cancel' },
    ];
    for (const { method, path, action } of asked) {
      const before = deniedOf(rig).length;
      const answer = await rig.rig.app.inject({ method, url: `${rig.url}/${runId}${path}`, ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, payload: {} } : {}) });
      expectRefusal(answer, 404, 'NOT_FOUND', false);
      await vi.waitFor(() => expect(deniedOf(rig).slice(before)).toEqual([action]));
    }
    await rig.stop();
  });

  it('answers the states and the configured limits of a run made under another version of the access, with no figure', async () => {
    let version = 1;
    const rig = await agentRig({ grantsVersion: () => version });
    const { runId } = (await rig.start()).json() as { runId: string };
    const made = await rig.ended(runId);
    expect(made.usage.reads.used).toBeGreaterThan(0);
    version = 2;
    const now = await rig.status(runId);
    expect(now).not.toHaveProperty('elapsedMs');
    expect(now).not.toHaveProperty('notRead');
    expect(JSON.stringify(now)).not.toMatch(/"used"|"count"|refusedSteps|modelCalls/);
    expect(now.usage.reads.limit).toBe(made.usage.reads.limit);
    expect(now.steps.map((step) => [step.key, step.state])).toEqual(made.steps.map((step) => [step.key, step.state]));
    await rig.stop();
  });

  it('answers no figure once the source of the investigation was re-pointed, reading nothing from it', async () => {
    const rig = await agentRig({ grantsVersion: () => 1 });
    const { runId } = (await rig.start()).json() as { runId: string };
    const made = await rig.ended(runId);
    expect(made.usage.reads.used).toBeGreaterThan(0);
    Object.assign(rig.rig.store.investigations[0] as object, { sourceIdentityHash: 'another-database' });
    const before = rig.rig.events.length;
    const calls = rig.rig.executor.calls.length;
    const answer = await rig.rig.app.inject({ url: `${rig.url}/${runId}` });
    expect(answer.statusCode).toBe(200);
    expect(JSON.stringify(answer.json())).not.toMatch(/"used"|"count"|elapsedMs/);
    expect(agentRunStatusResponseSchema.parse(answer.json()).state).toBe(made.state);
    expect(rig.rig.events.slice(before)).toEqual([]);
    await rig.stop();
  });
});

describe('a start replayed once the masking policy holds for the person', () => {
  it('never hands back the run stored without it, and starts no second run', async () => {
    const floor = { on: false };
    const rig = await agentRig({ policy: maskingPolicy(() => floor.on) });
    const key = newKey();
    const asked = { sourceId: SOURCE, selection: [W1], mask: true };
    const first = await rig.start(asked, key);
    expect(first.statusCode, first.body).toBe(200);
    await rig.ended((first.json() as { runId: string }).runId);
    expect((await rig.start(asked, key)).headers['idempotent-replay']).toBe('true');
    floor.on = true;
    const again = await rig.start(asked, key);
    expectRefusal(again, 409, 'CONFLICT', false);
    expect(again.headers['idempotent-replay']).toBeUndefined();
    expect(rig.runCount()).toBe(1);
    await rig.stop();
  });
});
