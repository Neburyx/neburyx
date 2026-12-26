import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { agentRunAuditDetailSchema, agentRunStatusResponseSchema, assistantStepAuditDetailSchema, entityViewKey, openInvestigationResponseSchema, type AuditEvent } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, runTraceOf, type AgentRunDeps, type AgentRunStore, type RunAuditReader, type SavedListStore } from '@neburyx/ee-ask';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { expect, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { parseMapping } from '../mapping/load.js';
import type { EntityModel, PresetModel, SourceModel } from '../mapping/model.js';
import type { ReadRecordedRules } from '../type-rules/against-record.js';
import { fileRules, storeOf, type RuledRole } from './file-rules.js';
import { lookupAnswer } from './held-elements.js';
import { plainNode, plainRelationship } from './normalize-fixtures.js';
import { packMappingText, type Pack } from './pack-fixtures.js';
import { startSearchApp, type SearchAppOptions } from './search-app.js';

export const STEP_ACTION = 'assistant.turn.step';
/** A value of a title property: it must never appear in a row, an event, a status, a log, an error body or the result. */
export const TITLE_VALUE = 'Hn604918273546';

/** The agent's run store in memory, with its rows by run ID. */
type RunRowOf = NonNullable<ReturnType<ReturnType<typeof createMemoryAgentRunStore>['rows']['get']>>;
export type RunsOf = Parameters<NonNullable<Parameters<typeof createEnterpriseExtension>[0]>['onAgentCompose'] & object>[1];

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
export const memoryReader =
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
  const titled = (model: EntityModel, id: string) =>
    plainNode(
      [model.label],
      { ...Object.fromEntries(model.titleProperties.filter((name) => name !== model.stableId).map((name) => [name, TITLE_VALUE])), [model.stableId]: id },
      `4:s:${model.type}:${id}`,
    );
  const link = (from: ReturnType<typeof titled>, to: ReturnType<typeof titled>, id: string) =>
    plainRelationship(via.type, from, to, via.stableId === undefined ? {} : { [via.stableId]: id }, `5:s:${id}`);
  // the pattern after the seeded one, and the type it reads besides where it starts: one the seeded pattern does not read
  const next = source.presets.find((each) => each.id !== preset.id) as PresetModel;
  const nextReads = String(next.bind['attribute'] ?? next.bind['target']);
  return { preset, next, nextReads, anchor, attribute, via, titled, link };
}

/**
 * The real application over one pack's own mapping, with the real enterprise extension and the agent alone on (no provider, every AI feature off), over the real gate and a source scripted from the mapping: every element asked for
 * exists, and the pack's first shared-attribute pattern matches the selected start and one other start through one shared element. Everything else the source is asked for answers nothing.
 */
/** `compose` sees the lifecycle's members and runs as they are composed, after the rig takes them: a test hook of the extension's own. */
/** `gate` sets the gate's own options: the schema read reuse and the count of schema reads, which a canary switches off, and a policy that restricts the person. With `file`, the pack's mapping is that text, and a person signed in with the role is answered under the shipped role policy and the text's type rules; with its `record`, each decision also asks that record of the rules. */
export async function packRig(pack: Pack, env: Readonly<Record<string, string>> = {}, hold?: Promise<void>, compose?: (deps: AgentRunDeps, runs: RunsOf) => void, gate: Pick<SearchAppOptions, 'schemaReadReuseMs' | 'schemaReadTally' | 'policy' | 'declaredTypesOf'> & { readonly file?: { readonly text: string; readonly role: RuledRole; readonly record?: ReadRecordedRules }; readonly linksReadBack?: boolean; readonly fewPatterns?: 'seeded' | 'seeded-and-next' } = {}) {
  const { linksReadBack = false, fewPatterns, file, ...options } = gate;
  const model = await countingModel();
  const durable: AuditEvent[] = [];
  const memory = createMemoryAgentRunStore();
  const store: AgentRunStore & { readonly rows: ReadonlyMap<string, RunRowOf> } = memory;
  const whole = parseMapping(file?.text ?? packMappingText(pack), 'neburyx.yaml');
  const source = whole.sources[0] as SourceModel;
  const shape = shapeOf(source);
  // the pack with few enough patterns that a run's ceilings cut none: the seeded one, with or without the pattern after it
  const kept = new Set(fewPatterns === 'seeded' ? [shape.preset.id] : [shape.preset.id, shape.next.id]);
  const short = (each: SourceModel): SourceModel => ({ ...each, presets: each.presets.filter(({ id }) => kept.has(id)), ...(each.patternOrder === undefined ? {} : { patternOrder: each.patternOrder.filter(({ id }) => kept.has(id)) }) });
  const mapping = fewPatterns === undefined ? whole : { ...whole, sources: whole.sources.map(short) };
  let owner: RunsOf | undefined;
  let savedList: Awaited<ReturnType<SavedListStore['readShown']>>;
  const held = { status: 'open', sourceIdentity: 'the-source' } as const;
  const savedLists: SavedListStore = {
    transaction: (work) =>
      work({
        holdInvestigation: async () => held,
        findOwn: async () => undefined,
        runBindings: async (runId) => memory.get(runId),
        replaceOwn: async (_investigationId, document) => {
          savedList = { id: document.listId, document, saverName: 'Synthetic Person' };
          return {};
        },
        audit: { query: async () => undefined },
      }),
    readInvestigation: async () => held,
    readShown: async () => savedList,
    hasShown: async () => savedList !== undefined,
    close: async () => undefined,
  };
  const extension = createEnterpriseExtension({
    modelBaseUrl: model.url,
    savedListStore: () => savedLists,
    agentStores: {
      runStore: () => Object.assign(Object.create(memory) as typeof memory, { close: async () => undefined }),
      auditReader: () => ({ read: memoryReader(durable), close: async () => undefined }),
    },
    onAgentCompose: (deps, runs) => {
      owner = runs;
      compose?.(deps, runs);
    },
  });
  expect(await extension.configure?.({}, env, { sourceIds: [source.id], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } })).toEqual({
    ok: true,
  });
  const stores = extension.openStores?.({
    databaseUrl: 'postgres://app@db.example.test:5432/neburyx',
    poolSize: 1,
    connectionTimeoutMs: 100,
    statementTimeoutMs: 100,
    queryTimeoutMs: 100,
    newId: () => randomUUID(),
    onConnectionError: () => undefined,
  });
  const sink = checkedAuditSink({ record: async (event: AuditEvent) => void durable.push(event) });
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
    if (call.templateId.endsWith('-count'))
      return {
        status: 'rows',
        rows: [
          {
            matches: seeded && call.templateId === 'shared-attribute-count' ? 1 : 0,
            anchorBounded: false,
            skipped: false,
            bounded: false,
            stopListed: false,
            supernodes: 0,
            frontierBounded: false,
            supernodeSkipped: false,
          },
        ],
      };
    if (call.templateId === 'shared-attribute' && seeded) {
      return {
        status: 'rows',
        rows: [{ a: start, skipped: false, bounded: false, b: other, xs: [shared], ras: [shape.link(start, shared, 'L-1')], rbs: [shape.link(other, shared, 'L-2')], shared: 1, evidenceCut: false }],
      };
    }
    // what a check of references reads again: the two scripted links, as stored relationships or as aggregates of the mapping
    if (linksReadBack && call.templateId === 'edge-load-many') {
      const refs = call.parameters['refs'] as readonly { readonly stableId: string }[];
      return {
        status: 'rows',
        rows: refs.map(({ stableId }, i) => {
          const from = stableId === 'L-1' ? start : other;
          return { i, dup: false, a: from, r: shape.link(from, shared, stableId), b: shared };
        }),
      };
    }
    if (linksReadBack && call.templateId === 'aggregate-sample') {
      const [from, to] = call.parameters['ends'] as readonly { readonly stableId: string }[];
      return { status: 'rows', rows: [{ a: shape.titled(shape.anchor, String(from?.stableId)), b: shape.titled(shape.attribute, String(to?.stableId)), sample: [{}] }] };
    }
    if (linksReadBack && call.templateId === 'aggregate-summary') return { status: 'rows', rows: [{ members: 1, first: null, last: null }] };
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
  const app = await startSearchApp({ mapping, respond, ...options, ...(file === undefined ? {} : fileRules(mapping, file.record)), appOptions: { extension, previewOn: true, ...(file === undefined ? {} : { store: storeOf(file.role, source.id) }) } });
  const opened = await app.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: source.id, entity: { sourceId: source.id, entityType: shape.anchor.type, stableId: 'S-1' } } });
  const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation;
  const url = `/v1/agent/investigations/${investigation.id}/runs`;
  const selected = entityViewKey({ sourceId: source.id, entityType: shape.anchor.type, stableId: 'S-1' });
  const begin = async (): Promise<string> => {
    gateCalls.length = 0;
    armed = true;
    const answer = await app.app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json', 'idempotency-key': `agent-run-${randomUUID()}` },
      payload: { sourceId: source.id, selection: [selected] },
    });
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

export type PackRig = Awaited<ReturnType<typeof packRig>>;
