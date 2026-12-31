import { rmSync } from 'node:fs';
import { expect } from 'vitest';
import { Agent, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { buildApp, registeredRoutesOf } from '../../../services/api/src/app.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import type { SavedLimitsReader } from '../../../services/api/src/mapping/limits-in-force.js';
import { edgeRefSegmentOf, sourceLinkSegmentOf, type AskClassifier, type CaseSummarizer, type ProfileExtension } from '@neburyx/contracts';
import { DERIVED_EDGE_SUPPORT_ID } from '../../../services/api/src/gate/templates/derived-edge-support.js';
import { DERIVED_RULE_RUN_ID } from '../../../services/api/src/gate/templates/derived-rule-run.js';
import { EDGE_LOAD_ID } from '../../../services/api/src/gate/templates/edge-load.js';
import { EXPAND_NEIGHBORS_ID } from '../../../services/api/src/gate/templates/expand-neighbors.js';
import { ENTITY_LOAD_ID } from '../../../services/api/src/gate/templates/entity-load.js';
import { ENTITY_LOAD_MANY_ID } from '../../../services/api/src/gate/templates/entity-load-many.js';
import type { Gate } from '../../../services/api/src/gate/types.js';
import { createLogger } from '../../../services/api/src/logger.js';
import { parseMapping } from '../../../services/api/src/mapping/load.js';
import { createRequestLimiter, type RequestLimiter } from '../../../services/api/src/rate/request-limiter.js';
import { withBreaker } from '../../../services/api/src/seams/breaker.js';
import { createReadSlots, type ReadSlots, type SetTimer } from '../../../services/api/src/seams/read-slots.js';
import type { Coordinator, Principal, ReadAccessRequest, ReadAdmission, Seams } from '../../../services/api/src/seams/seams.js';
import { communityAudit, communityPolicy } from '../../../services/api/src/seams/community-seams.js';
import { memoryAppStore } from '../../../services/api/src/testing/app-store.js';
import { entityRows } from '../../../services/api/src/testing/entity-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor, gateRequest } from '../../../services/api/src/testing/gate.js';
import { baseSource, fileOf } from '../../../services/api/src/testing/mapping.js';
import { plainNode, plainRelationship } from '../../../services/api/src/testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../../../services/api/src/testing/search-fixtures.js';
import { testSourceGate } from '../../../services/api/src/testing/source-gate.js';
import { makeWebRoot } from '../../../services/api/src/testing/web-root.js';

export const SOURCE = 'demo';
/** A rule over the two entity types: two node_a entities are related when they link to the same node_b. */
const DERIVED_RULE = { id: 'shared-b', from: 'node_a', to: 'node_a', via: ['LINKS', 'node_b', 'LINKS'], rule_version: 1 };
const derivedEdgePathOf = (sourceId: string): string =>
  `/v1/edges/${edgeRefSegmentOf({ sourceId, derived: { ruleId: 'shared-b', from: { sourceId, entityType: 'node_a', stableId: 'H-1' }, to: { sourceId, entityType: 'node_a', stableId: 'H-2' } } })}`;
const DERIVED_NEIGHBORS_PATH = '/v1/graph/derived-neighbors';
const edgePathOf = (sourceId: string): string => `/v1/edges/${edgeRefSegmentOf({ sourceId, type: 'LINKS', from: 'node_a', to: 'node_b', stableId: 'L-1' })}`;
export const OTHER_SOURCE = 'other';
const LINKED_ENTITIES = [
  { type: 'node_a', label: 'NodeA', stable_id: 'id', link: 'https://records.example.test/{id}' },
  { type: 'node_b', label: 'NodeB', stable_id: 'key' },
];
const linkPathOf = (sourceId: string): string => `/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: { sourceId, entityType: 'node_a', stableId: 'H-1' } })}`;
const START = 1_000_000;

/** The body of an answer, empty for a redirect. */
const parsedBody = (text: string): HttpAnswer['body'] => (text === '' ? {} : JSON.parse(text));

/** What the scripted source does with a data read: keep it until the test says, or answer at once. */
type Mode = 'hold' | 'answer' | 'timeout';

interface HeldRead {
  readonly sourceId: string;
  readonly traceId: string;
  answer(): void;
  timeOut(): void;
  fail(): void;
}

export interface HttpAnswer {
  readonly status: number;
  readonly body: { readonly error?: { readonly code: string; readonly retryable?: boolean; readonly details?: { readonly reason?: string; readonly retryAfterMs?: number; readonly timeoutMs?: number } } } & Record<string, unknown>;
  readonly retryAfter: string | null;
}

export interface Rig {
  readonly now: () => number;
  readonly slots: ReadSlots;
  readonly limiter: RequestLimiter;
  readonly gate: Gate;
  readonly executor: TestExecutor;
  mode: Mode;
  readonly held: HeldRead[];
  readonly data: { started: number; inFlight: number; peak: number };
  startedAt(sourceId: string): number;
  /** The routes the API registered, as `METHOD pattern`. */
  readonly routes: readonly string[];
  /** `viewElementKeys` are the keys of the elements in view that an assistant turn carries. */
  http(sourceId?: string, route?: Route, viewElementKeys?: readonly string[]): Promise<HttpAnswer>;
  asPerson(person: Principal, sourceId?: string, signal?: AbortSignal): Promise<unknown>;
  get(path: string): Promise<number>;
  advance(ms: number): Promise<void>;
  settle(): Promise<void>;
  until(check: () => boolean, what: string): Promise<void>;
  personHolds(person?: Principal, sourceId?: string): { held: number; waiting: number };
  readonly roles: string[];
  close(): Promise<void>;
}

export interface RigOptions {
  readonly budgets?: Record<string, number>;
  readonly otherBudgets?: Record<string, number>;
  /** An extension to mount and the summarizer its seams hold; with `summary` the rig opens the investigation that `http(…, 'summary')` names, before the case starts. */
  readonly extension?: ProfileExtension;
  readonly caseSummarizer?: CaseSummarizer;
  /** The classifier Ask's questions are answered with, for the route `ask`. */
  readonly askClassifier?: AskClassifier;
  readonly summary?: boolean;
  /** The limits saved for the sources; absent, the mapping's alone. */
  readonly savedLimits?: SavedLimitsReader;
  /** Wraps the coordinator, for a read that never releases. */
  readonly wrap?: (inner: Coordinator) => Coordinator;
  /** The share of each pool of slots that AI reads may hold; absent, they may hold all of it. */
  readonly aiShare?: number;
}

/** A person other than the local one; the Community policy allows everyone. */
export const personNumber = (n: number): Principal => ({ ...LOCAL_PRINCIPAL, id: `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`, displayName: `Person ${n}` });

const NODE = plainNode(['NodeA'], { id: 'H-1' });
const NODE_B = plainNode(['NodeB'], { key: 'K-1' }, '4:fixture:2');
const NODE_2 = plainNode(['NodeA'], { id: 'H-2' }, '4:fixture:3');
/** The chain the rule finds: H-1 and H-2 both link to K-1. */
const CHAIN_ROWS: ExecuteOutcome = {
  status: 'rows',
  rows: [{ p: { $type: 'path', start: NODE, segments: [{ relationship: plainRelationship('LINKS', NODE, NODE_B, { relId: 'L-1' }, '4:fixture:r1'), end: NODE_B }, { relationship: plainRelationship('LINKS', NODE_2, NODE_B, { relId: 'L-2' }, '4:fixture:r2'), end: NODE_2 }] } }],
};
/** The nodes the scripted source holds, by entity type and stable ID. */
const NODES: ReadonlyMap<string, typeof NODE> = new Map([['node_a:H-1', NODE], ['node_a:H-2', NODE_2], ['node_b:K-1', NODE_B]]);
const SINGLE_READ_TYPE = 'node_a';
/** The node a single entity read is for, which names its stable ID (the entity type is the template's); a node the source does not hold has no row. */
export function singleRows(parameters: ExecuteCall['parameters']): ExecuteOutcome {
  const node = typeof parameters['stableId'] === 'string' ? NODES.get(`${SINGLE_READ_TYPE}:${parameters['stableId']}`) : undefined;
  return node === undefined ? NO_ROWS : entityRows(node);
}
/** A batched read answers a row for each reference it was asked for that the source holds, with its position in the list, as the real statement does; a reference the source does not hold has no row. */
export function manyRows(parameters: ExecuteCall['parameters']): ExecuteOutcome {
  const refs: readonly unknown[] = Array.isArray(parameters['refs']) ? parameters['refs'] : [];
  const rows = refs.flatMap((ref, position) => {
    const named = typeof ref === 'object' && ref !== null && 'entityType' in ref && 'stableId' in ref ? ref : undefined;
    const node = typeof named?.entityType === 'string' && typeof named.stableId === 'string' ? NODES.get(`${named.entityType}:${named.stableId}`) : undefined;
    return node === undefined ? [] : [{ i: position, dup: false, n: node }];
  });
  return { status: 'rows', rows };
}
/** An expansion that finds no neighbor. */
const NO_ROWS: ExecuteOutcome = { status: 'rows', rows: [] };
const EDGE_ROWS: ExecuteOutcome = { status: 'rows', rows: [{ r: plainRelationship('LINKS', NODE, NODE_B, { relId: 'L-1' }), a: NODE, b: NODE_B }] };

const READS = [ENTITY_LOAD_ID, ENTITY_LOAD_MANY_ID, EDGE_LOAD_ID, DERIVED_EDGE_SUPPORT_ID, DERIVED_RULE_RUN_ID, EXPAND_NEIGHBORS_ID];

/** Which read route `http` calls: the entity read, the stored edge read, or the source link of the entity. */
export type Route = 'entity' | 'edge' | 'link' | 'derived-edge' | 'derived-neighbors' | 'summary' | 'expand' | 'ask' | 'assistant';

/** Fake timers: set at a time of the shared clock, fired in order of time and then of setting. */
function timers(clock: { now: number }) {
  interface Entry { at: number; order: number; run: () => void; live: boolean }
  const entries: Entry[] = [];
  let order = 0;
  const setTimer: SetTimer = (run, ms) => {
    const entry: Entry = { at: clock.now + ms, order: order++, run, live: true };
    entries.push(entry);
    return { cancel: () => void (entry.live = false) };
  };
  const next = (limit: number): Entry | undefined => entries.filter((entry) => entry.live && entry.at <= limit).sort((a, b) => a.at - b.at || a.order - b.order)[0];
  return { setTimer, next };
}

/** Lets pending I/O and promise steps land: a fixed number of turns of the event loop, not a wait for time. */
const flush = async (turns = 20): Promise<void> => {
  for (let i = 0; i < turns; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

/**
 * The real API on a loopback port with the real gate, read slots, request limiter and circuit breaker, composed as the Community seams are, over a scripted source. The one clock of the gate, the slots'
 * timers, the breaker and the limiter is the test's: a wait, a lease's expiry, a window and a cool-down pass only when the test advances it.
 */
export async function startRig(options: RigOptions = {}): Promise<Rig> {
  const mapping = parseMapping(
    fileOf(baseSource({ id: SOURCE, entities: LINKED_ENTITIES, relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_b', stable_id: 'relId' }], derived: [DERIVED_RULE], ...(options.budgets === undefined ? {} : { budgets: options.budgets }) }), baseSource({ id: OTHER_SOURCE, entities: LINKED_ENTITIES, relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_b', stable_id: 'relId' }], derived: [DERIVED_RULE], ...(options.otherBudgets === undefined ? {} : { budgets: options.otherBudgets }) })),
    'neburyx.yaml',
  );
  const clock = { now: START };
  const { setTimer, next } = timers(clock);
  const slots = createReadSlots({ setTimer, ...(options.aiShare === undefined ? {} : { aiShare: options.aiShare }) });
  const breaker = withBreaker(slots, { clock: () => clock.now, setTimer });
  const roles: string[] = [];
  const recording: Coordinator = { acquireRead: (request: ReadAccessRequest): Promise<ReadAdmission> => (roles.push(request.role), breaker.acquireRead(request)) };
  const coordinator = options.wrap === undefined ? recording : options.wrap(recording);
  const seams: Seams = { policy: communityPolicy, audit: communityAudit, readAudit: communityAudit, coordinator };
  const limiter = createRequestLimiter({ clock: () => clock.now, startSweep: () => () => undefined });

  const held: HeldRead[] = [];
  const data = { started: 0, inFlight: 0, peak: 0 };
  const startedBySource = new Map<string, number>();
  const rig = { mode: 'hold' as Mode };
  const schemaOf = (sourceId: string) => {
    const source = mapping.sources.find((each) => each.id === sourceId);
    if (source === undefined) throw new Error(`no source ${sourceId}`);
    return source;
  };
  const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (!READS.includes(call.templateId)) return Promise.resolve({ status: 'rows', rows: [] });
    data.started += 1;
    data.inFlight += 1;
    data.peak = Math.max(data.peak, data.inFlight);
    startedBySource.set(call.sourceId, (startedBySource.get(call.sourceId) ?? 0) + 1);
    const answered = call.templateId === EXPAND_NEIGHBORS_ID ? NO_ROWS : call.templateId === ENTITY_LOAD_MANY_ID ? manyRows(call.parameters) : call.templateId === EDGE_LOAD_ID ? EDGE_ROWS : call.templateId === DERIVED_EDGE_SUPPORT_ID || call.templateId === DERIVED_RULE_RUN_ID ? CHAIN_ROWS : singleRows(call.parameters);
    const done = (outcome: ExecuteOutcome): ExecuteOutcome => (data.inFlight -= 1, outcome);
    if (rig.mode === 'answer') return Promise.resolve(done(answered));
    if (rig.mode === 'timeout') return Promise.resolve(done({ status: 'timeout' }));
    return new Promise<ExecuteOutcome>((resolve) => {
      const entry: HeldRead = {
        sourceId: call.sourceId,
        traceId: call.traceId,
        answer: () => resolve(done(answered)),
        timeOut: () => resolve(done({ status: 'timeout' })),
        fail: () => resolve(done({ status: 'unavailable', reason: 'unreachable' })),
      };
      held.push(entry);
    });
  };
  const executor = new TestExecutor((call) => withSchema(() => schemaAnswer(onlineIndexesOf(schemaOf(call.sourceId))), respond)(call));
  const parts = testSourceGate(mapping, { executor, seams, clock: () => clock.now, ...(options.savedLimits === undefined ? {} : { savedLimits: options.savedLimits }) });
  const webRoot = makeWebRoot();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams: { ...seams, ...(options.caseSummarizer === undefined ? {} : { caseSummarizer: options.caseSummarizer }), ...(options.askClassifier === undefined ? {} : { askClassifier: options.askClassifier }) }, limiter, ...(options.extension === undefined ? {} : { extension: options.extension, previewOn: true }), sourceTester: { run: () => Promise.resolve({ sourceId: SOURCE } as never) } });
  // a Unix socket, not a port: a port a run has just used can be given out again while its old connections are still closing, and a connect to it then stalls
  const socketPath = join(webRoot, 'api.sock');
  await app.listen({ path: socketPath });
  /** A burst of simultaneous connections can overrun a loopback listener's backlog, so the client holds at most 64 sockets open and the rest of a burst queues behind them. */
  const sockets = new Agent({ keepAlive: true, maxSockets: 64 });

  let summaryInvestigation = '';
  if (options.summary === true) {
    rig.mode = 'answer';
    const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: SOURCE, entity: { sourceId: SOURCE, entityType: 'node_a', stableId: 'H-1' } } });
    summaryInvestigation = (opened.json() as { investigation: { id: string } }).investigation.id;
    rig.mode = 'hold';
    data.started = 0;
    data.inFlight = 0;
    data.peak = 0;
    startedBySource.clear();
    roles.length = 0;
  }
  let keys = 0;
  let closed = false;
  const api: Rig = {
    now: () => clock.now,
    slots,
    limiter,
    gate: parts.gate,
    executor,
    get mode() {
      return rig.mode;
    },
    set mode(value: Mode) {
      rig.mode = value;
    },
    held,
    data,
    roles,
    startedAt: (sourceId) => startedBySource.get(sourceId) ?? 0,
    routes: registeredRoutesOf(app).filter((each) => each.method !== 'HEAD').map((each) => `${each.method} ${each.url}`),
    http: (sourceId = SOURCE, route = 'entity', viewElementKeys = []) =>
      new Promise<HttpAnswer>((resolve, reject) => {
        const path =
          route === 'edge' ? edgePathOf(sourceId) : route === 'link' ? linkPathOf(sourceId) : route === 'derived-edge' ? derivedEdgePathOf(sourceId) : route === 'derived-neighbors' ? DERIVED_NEIGHBORS_PATH : route === 'summary' ? '/v1/summary' : route === 'expand' ? '/v1/graph/expand' : route === 'ask' ? '/v1/ask' : route === 'assistant' ? '/v1/assistant/turns' : `/v1/entities/${sourceId}/node_a/H-1`;
        const body =
          route === 'derived-neighbors'
            ? JSON.stringify({ sourceId, ref: { entityType: 'node_a', stableId: 'H-1' } })
            : route === 'ask'
              ? JSON.stringify({ sourceId, question: 'Show the node H-1' })
              : route === 'assistant'
                ? JSON.stringify({ sourceId, investigationId: summaryInvestigation, message: 'Show the node H-1 and then the node H-2', viewElementKeys })
              : route === 'expand'
                ? JSON.stringify({ sourceId, ref: { entityType: 'node_a', stableId: 'H-1' }, neighborTypes: ['node_b'] })
            : route === 'summary'
              ? JSON.stringify({ investigationId: summaryInvestigation, sourceId, entities: [{ sourceId, entityType: 'node_a', stableId: 'H-1' }] })
              : undefined;
        const call = httpRequest({ socketPath, path, agent: sockets, method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(route === 'summary' ? { 'idempotency-key': `concurrency-key-${String((keys += 1)).padStart(8, '0')}` } : {}) } }) }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const retryAfter = response.headers['retry-after'];
            resolve({ status: response.statusCode ?? 0, body: parsedBody(Buffer.concat(chunks).toString('utf8')), retryAfter: typeof retryAfter === 'string' ? retryAfter : null });
          });
        });
        call.on('error', reject);
        call.end(body);
      }),
    get: (path) =>
      new Promise<number>((resolve, reject) => {
        const call = httpRequest({ socketPath, path, agent: sockets }, (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode ?? 0));
        });
        call.on('error', reject);
        call.end();
      }),
    asPerson: (person, sourceId = SOURCE, signal) => parts.gate.run(gateRequest({ ...(signal === undefined ? {} : { signal }), principal: person, sourceId, templateId: ENTITY_LOAD_ID, params: { entityType: 'node_a', stableId: 'H-1' }, limit: 1, traceId: `tr-${person.id}` })),
    advance: async (ms) => {
      const target = clock.now + ms;
      await flush();
      for (let due = next(target); due !== undefined; due = next(target)) {
        clock.now = Math.max(clock.now, due.at);
        due.live = false;
        due.run();
        await flush();
      }
      clock.now = target;
      await flush();
    },
    settle: () => flush(),
    until: async (check, what) => {
      // a ceiling for loopback I/O to arrive, not a time any case depends on: the loop ends the moment the state holds
      for (let turn = 0; turn < 10_000 && !check(); turn += 1) await new Promise<void>((resolve) => setTimeout(resolve, 1));
      if (!check()) throw new Error(`never held: ${what}`);
      await flush();
    },
    personHolds: (person = LOCAL_PRINCIPAL, sourceId = SOURCE) => slots.inspect().users.get(JSON.stringify([sourceId, person.id])) ?? { held: 0, waiting: 0 },
    close: async () => {
      if (closed) return;
      closed = true;
      sockets.destroy();
      app.server.closeAllConnections();
      await app.close();
      rmSync(webRoot, { recursive: true, force: true });
    },
  };
  return api;
}

/** Ends every read still held or yet to come, so that no request is left waiting at the end of a case. */
export async function finishAll(rig: Rig, pending: readonly Promise<unknown>[]): Promise<void> {
  rig.mode = 'answer';
  let settled = false;
  void Promise.allSettled(pending).then(() => void (settled = true));
  await rig.until(() => {
    for (const entry of rig.held.splice(0)) entry.answer();
    return settled;
  }, 'every pending request ended');
}

/** What a case leaves behind: a slot held or waited for, or a read still held at the source. */
export function expectNothingLeft(rig: Rig): void {
  expect(rig.slots.inspect().users.size).toBe(0);
  expect(rig.slots.inspect().sources.size).toBe(0);
  expect(rig.held).toEqual([]);
}
