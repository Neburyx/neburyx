import { randomUUID } from 'node:crypto';
import { agentRunStatusResponseSchema, entityViewKey, openInvestigationResponseSchema, type AuditEvent } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, type SavedListStore } from '@neburyx/ee-ask';
import { z } from 'zod';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { memoryReader } from './agent-pack-rig.js';
import { mappingGraph } from './mapping-graph.js';
import type { Answer, Reader } from './saved-work-reads.js';
import { startSearchApp } from './search-app.js';

/** A run that waits for the person more often than this never ends by itself. */
const MOST_STEPS = 200;

type Saved = NonNullable<Awaited<ReturnType<SavedListStore['readShown']>>>;

/** A store of saved checked lists in memory, one list for an investigation: the one person here saves every list. */
function savedListsOf(runs: ReturnType<typeof createMemoryAgentRunStore>): SavedListStore {
  const lists = new Map<string, Saved>();
  const held = { status: 'open', sourceIdentity: 'the-source' } as const;
  return {
    transaction: (work) =>
      work({
        holdInvestigation: async () => held,
        findOwn: async (investigationId) => {
          const own = lists.get(investigationId);
          return own === undefined ? undefined : { listId: own.document.listId, runId: own.document.runId, savedAt: own.document.savedAt };
        },
        runBindings: async (runId) => {
          const row = await runs.get(runId);
          return row === undefined ? undefined : { policyVersion: row.policyVersion, mask: row.mask, mappingVersion: row.mappingVersion, planVersion: row.planVersion };
        },
        replaceOwn: async (investigationId, document) => {
          lists.set(investigationId, { id: randomUUID(), document, saverName: 'Synthetic Person' });
          return {};
        },
        audit: { query: async () => undefined },
      }),
    readInvestigation: async () => held,
    readShown: async (investigationId) => lists.get(investigationId),
    hasShown: async (investigationId) => lists.has(investigationId),
    close: async () => undefined,
  };
}

/**
 * The agent's runs over a mapping as `role` with `hidden` hidden: one run from a record of each type the person may read, confirming whatever it waits for, and everything the run then answers. A run from each of those types is made and its list saved before anything is
 * hidden too, and read once it is.
 */
export async function agentReads(reader: Reader, role: Principal['role'], hidden: readonly string[]): Promise<readonly Answer[]> {
  const [source] = reader.mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const graph = mappingGraph(source);
  const durable: AuditEvent[] = [];
  const memory = createMemoryAgentRunStore();
  const savedLists = savedListsOf(memory);
  const extension = createEnterpriseExtension({
    savedListStore: () => savedLists,
    agentStores: {
      runStore: () => Object.assign(Object.create(memory), { close: async () => undefined }),
      auditReader: () => ({ read: memoryReader(durable), close: async () => undefined }),
    },
  });
  const outcome = await extension.configure?.({}, {}, { sourceIds: [source.id], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } });
  if (outcome?.ok !== true) throw new Error(`the agent was not configured: ${JSON.stringify(outcome)}`);
  const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const audit = { record: (event: AuditEvent) => Promise.resolve(void durable.push(event)) };
  extension.attachAudit?.(audit);
  extension.attachDurableAudit?.(audit);
  const state: { hidden: readonly string[]; person: Principal } = { hidden: [], person: reader.personOf(role) };
  const policy = reader.hiding(() => state.hidden);
  const seams = { ...communitySeams(), policy, audit, principals: { resolve: () => Promise.resolve(state.person) } };
  const mapping = { ...reader.mapping, sources: [{ ...source, budgets: { ...source.budgets, requestsPerMinute: 100_000 } }] };
  const rig = await startSearchApp({ mapping, respond: graph.respond, policy, declaredTypesOf: reader.declaredTypesOf, audit, appOptions: { extension, previewOn: true, seams } });
  await rig.store.syncSources(mapping.sources);

  const answers: Answer[] = [];
  const request = (method: 'GET' | 'POST', url: string, body?: Record<string, unknown>) =>
    rig.app.inject({ method, url, ...(body === undefined ? {} : { payload: body }), ...(method === 'POST' ? { headers: { 'content-type': 'application/json', 'idempotency-key': `agent-run-${randomUUID()}` } } : {}) });
  type Send = (kind: string, method: 'GET' | 'POST', url: string, body?: Record<string, unknown>) => ReturnType<typeof request>;
  const ask: Send = async (kind, method, url, body) => {
    const response = await request(method, url, body);
    answers.push({ request: { kind, method, url, ...(body === undefined ? {} : { body }) }, status: response.statusCode, body: response.body });
    return response;
  };

  const starts = source.entities.map((entity) => entity.type).filter((type) => !hidden.includes(type));
  /** One run from a record of a type, to its end: the investigation it was made in and the address of the run, when one started. */
  const runFrom = async (type: string, send: Send): Promise<{ readonly investigationId: string; readonly run?: string; readonly runId?: string }> => {
    const ref = { sourceId: source.id, entityType: type, stableId: graph.idOf(type) };
    const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: source.id, entity: ref } });
    // a viewer may not open one, and is refused a run by the feature before the investigation is looked at
    const investigationId = opened.statusCode < 300 ? openInvestigationResponseSchema.parse(opened.json()).investigation.id : '0192f000-0000-7000-8000-00000000aaaa';
    const url = `/v1/agent/investigations/${investigationId}/runs`;
    const started = await send(`agent run from ${type}`, 'POST', url, { sourceId: source.id, selection: [entityViewKey(ref)] });
    if (started.statusCode !== 200) return { investigationId };
    const { runId } = z.object({ runId: z.string() }).parse(started.json());
    const run = `${url}/${runId}`;
    for (let step = 0; step < MOST_STEPS; step += 1) {
      const status = agentRunStatusResponseSchema.parse((await rig.app.inject({ url: run })).json());
      if (status.state === 'waiting') {
        const waiting = await send(`agent wait from ${type}`, 'GET', `${run}/continuation`);
        if (waiting.statusCode === 200) await send(`agent decision from ${type}`, 'POST', `${run}/continuation`, { waitId: z.object({ waitId: z.string() }).parse(waiting.json()).waitId, decision: 'confirm' });
      } else if (status.state !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return { investigationId, run, runId };
  };
  const read = async (when: '' | 'earlier ', type: string, { investigationId, run, runId }: Awaited<ReturnType<typeof runFrom>>): Promise<void> => {
    if (run === undefined) return;
    await ask(`${when}agent status from ${type}`, 'GET', run);
    await ask(`${when}agent result from ${type}`, 'GET', `${run}/result`);
    await ask(`${when}agent checked list from ${type}`, 'GET', `${run}/checked-list`);
    await ask(`${when}list save from ${type}`, 'POST', `/v1/investigations/${investigationId}/checked-lists`, { runId });
    await ask(`${when}saved list from ${type}`, 'GET', `/v1/investigations/${investigationId}/checked-list`);
  };

  // made and saved while nothing is hidden; only what is read of them afterwards is answered
  const unrecorded: Send = (_kind, method, url, body) => request(method, url, body);
  const earlier: { readonly type: string; readonly made: Awaited<ReturnType<typeof runFrom>> }[] = [];
  for (const type of starts) {
    const made = await runFrom(type, unrecorded);
    if (made.run !== undefined) await request('POST', `/v1/investigations/${made.investigationId}/checked-lists`, { runId: made.runId });
    earlier.push({ type, made });
  }
  state.hidden = hidden;
  if (hidden.length > 0) state.person = { ...state.person, grantsVersion: 2 };

  await ask('agent plan', 'GET', '/v1/agent/plan');
  for (const { type, made } of earlier) await read('earlier ', type, made);
  for (const type of starts) await read('', type, await runFrom(type, ask));

  await stores?.stopRuns?.();
  await rig.app.close();
  await stores?.close();
  return answers;
}
