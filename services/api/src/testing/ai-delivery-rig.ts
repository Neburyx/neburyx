import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AskClassifier, AuditEvent, AuditSink, PolicyProvider, PrincipalResolver, RecordJob } from '@neburyx/contracts';
import type { AppStore } from '../app-store.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { createEnterpriseExtension, createInlineCheckRunner, createMemoryAssistantPendingStore, createMemoryAssistantRunStore, createMemoryAssistantThreadStore, createMemorySummaryRunStore, createMemoryAgentRunStore, type AgentRunStore, type RunEventsReader, type SavedListStore } from '@neburyx/ee-ask';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { createEventQueue } from '../audit/queue.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { fileQueryDepsOf } from '../gate/file-query.js';
import { createAgentScript } from './agent-script.js';
import { makeAskFolder } from './ask-folder.js';
import { el, startExportRig, widget as widgetRow } from './export-rig.js';
import { plainNode, plainRelationship } from './normalize-fixtures.js';
import { typologyFile } from './assistant-turns.js';
import type { WatchlistRegistry } from '../watchlists/registry.js';
import type { SwitchLook } from '../settings/switches.js';

/** The events the AI routes write as the delivery of an answer: the ones a selective failure rejects. */
export const DELIVERY_ACTIONS: readonly string[] = [
  'ask.question',
  'ask.continue',
  'assistant.ask',
  'assistant.continue',
  'assistant.turn.closed',
  'assistant.turn.part',
  'assistant.turn.step',
  'assistant.thread.read',
  'assistant.thread.listed',
  'assistant.thread.context',
  'ai.notes.read',
  'ai.case-summary.copy_attempted',
];

/** The events the model calls write. */
export const MODEL_CALL_ACTIONS: readonly string[] = ['ask.classify', 'ai.case-summary', 'assistant.route', 'assistant.view', 'assistant.agent', 'assistant.overview'];

export interface SelectiveWriter {
  readonly sink: AuditSink;
  /** The events that were stored. */
  readonly stored: AuditEvent[];
  /** The actions of the events that were refused. */
  readonly refused: string[];
  /** From now on rejects the events of these actions and stores every other. */
  rejectOnly(actions: readonly string[]): void;
  /** From now on stores every event. */
  healthy(): void;
}

export function selectiveWriter(): SelectiveWriter {
  const stored: AuditEvent[] = [];
  const refused: string[] = [];
  let rejected: ReadonlySet<string> = new Set();
  return {
    stored,
    refused,
    sink: checkedAuditSink({
      record: (event) => {
        if (rejected.has(event.action)) {
          refused.push(event.action);
          return Promise.reject(new Error('the store is down'));
        }
        stored.push(event);
        return Promise.resolve();
      },
    }),
    rejectOnly: (actions) => {
      rejected = new Set(actions);
    },
    healthy: () => {
      rejected = new Set();
    },
  };
}

interface ModelStub {
  readonly url: string;
  /** The bodies of every request the provider received. */
  readonly bodies: string[];
  /** The replies of the next requests, in order; the last one is repeated. */
  script(...replies: string[]): void;
  /** Answers this many of the next requests as a provider that failed. */
  failNext(count: number): void;
  /** Does this once, while the next request waits for its reply. */
  duringNext(work: () => Promise<unknown>): void;
  /** Forgets the agent loop it is answering, for a resumed turn that is sent again. */
  restartLoop(): void;
  close(): Promise<void>;
}

/** A stand-in for the model service on the loopback address, which answers with the replies a test scripts. */
export async function startModelStub(): Promise<ModelStub> {
  const bodies: string[] = [];
  let agent = createAgentScript();
  let replies: string[] = ['{"done":true}'];
  let next = 0;
  let failing = 0;
  let meanwhile: (() => Promise<unknown>) | undefined;
  const reply = (): string => replies[Math.min(next++, replies.length - 1)] ?? '{"done":true}';
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    const answer = (): void => {
      if (failing > 0) {
        failing -= 1;
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'the stub was told to fail' } }));
        return;
      }
      const content = agent.content(body, reply);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content, stop_reason: content.some((block) => block['type'] === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }));
    };
    request.on('end', () => {
      bodies.push(body);
      const work = meanwhile;
      meanwhile = undefined;
      if (work === undefined) return answer();
      void work().then(answer, () => response.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bodies,
    script: (...texts) => {
      replies = texts;
      next = 0;
    },
    failNext: (count) => {
      failing = count;
    },
    duringNext: (work) => {
      meanwhile = work;
    },
    restartLoop: () => void (agent = createAgentScript()),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const INTENTS = {
  widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } },
  sharedGadget: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'gadget', via: 'MADE_FROM' } },
};

function tokenKeyFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), 'nbx-delivery-key-')), 'token.key');
  writeFileSync(file, `${'7'.repeat(64)}\n`);
  chmodSync(file, 0o600);
  return file;
}

const gadgetRow = plainNode(['Gadget'], { gadgetId: 'GT-1' }, '4:s:GT-1');

/** A source that counts a shared-gadget read of W-1 far above the threshold (so it stops and asks) and pages it when it is confirmed or continued. */
function heavySource(call: ExecuteCall): ExecuteOutcome | undefined {
  if (call.templateId === 'shared-attribute-count') return { status: 'rows', rows: [{ matches: 1_000_000, anchorBounded: false, skipped: false }] };
  if (call.templateId !== 'shared-attribute') return undefined;
  const row = (match: string) => ({
    a: widgetRow('W-1'),
    b: widgetRow(match),
    xs: [gadgetRow],
    ras: [plainRelationship('MADE_FROM', widgetRow('W-1'), gadgetRow, { linkId: 'L-1' }, '5:s:L-1')],
    rbs: [plainRelationship('MADE_FROM', widgetRow(match), gadgetRow, { linkId: `L-${match}` }, `5:s:L-${match}`)],
    skipped: false,
    bounded: false,
    shared: 1,
    evidenceCut: false,
  });
  return { status: 'rows', rows: [row('W-2'), row('W-3')] };
}

export interface DeliveryRigOptions {
  readonly maxSteps?: number;
  /** The application's own queue, as the extension's counter of an event it could not build; absent, a queue that takes everything. */
  readonly queued?: AuditSink;
  /** Who each request is made by, and the policy that judges them. */
  readonly principals?: PrincipalResolver;
  readonly policy?: PolicyProvider;
  /** Keeps what the features keep in this migrated Postgres database, in place of the memory stores. */
  readonly databaseUrl?: string;
  /** Composes the agent beside the other features, over runs kept in memory. */
  readonly agent?: boolean;
  /** Which features are switched on, in place of all three. */
  readonly features?: { readonly ask: boolean; readonly summary: boolean; readonly assistant: boolean };
  /** A second source, `second`, mapped and asked about as `demo` is. */
  readonly secondSource?: boolean;
  /** The types a policy may name for the mapping. */
  readonly declaredTypesOf?: DeclaredTypesOf;
  /** What the console says of the AI features; without it nothing was saved. */
  readonly switchLook?: SwitchLook;
  /** More of the first entity type's mapping. */
  readonly widgetMapping?: Readonly<Record<string, unknown>>;
  /** The approved lists a screening compares against; none without it. */
  readonly watchlists?: WatchlistRegistry;
  /** More of the second entity type's mapping. */
  readonly gadgetMapping?: Readonly<Record<string, unknown>>;
  /** Reads a run's events back, as the list of a run whose record was not kept is built from them; without it that list is refused. */
  readonly runEvents?: RunEventsReader;
  /** Waited for after each change of a run that is kept in memory. */
  readonly runWritten?: () => Promise<void>;
  /** What the source makes of an answer before it sends it, once the investigation is open. */
  readonly tamper?: (outcome: ExecuteOutcome, call: ExecuteCall) => ExecuteOutcome | Promise<ExecuteOutcome>;
  /** The mapping declares the types `vault` and `STORED_IN` beside its own. */
  readonly vault?: boolean;
  /** Answers a read of the source in place of the scripted answer, once the investigation is open. */
  readonly answer?: (call: ExecuteCall) => Promise<ExecuteOutcome> | undefined;
  /** In place of the classifier the extension brings, which asks the model. */
  readonly askClassifier?: AskClassifier;
  /** The application's audit member, in place of the list the rig keeps the events in. */
  readonly auditMember?: AuditSink;
  /** The name each widget holds. */
  readonly name?: (id: string) => string;
  /** Intents of the Ask folder beside the two the rig always has. */
  readonly moreIntents?: Readonly<Record<string, unknown>>;
  /** The identity of the connection the investigation was opened on, as a checked list is bound to it. */
  readonly sourceIdentity?: string;
  /** Called as a save of a checked list takes the investigation's row. */
  readonly whileHeld?: () => void;
  readonly logLines?: string[];
  /** Receives every line the gate logs; without it they are dropped. */
  readonly gateLogLines?: string[];
  readonly store?: AppStore;
  /** The queue of records writes nothing until this has settled, so that a test can act between an answer and the writes that follow it. */
  readonly recordsAfter?: Promise<unknown>;
  /** What the operator wrote for the model about each source, in place of the line the rig's folder has. */
  readonly instructions?: string;
  /** Settings of the extension beside the rig's own, or in place of them. */
  readonly env?: Readonly<Record<string, string>>;
}

/** The store of runs, telling after each call that changed what a run holds; a renewed lease changes nothing a person is answered. */
function watched<T extends { readonly rows: ReadonlyMap<string, unknown> }>(store: T, written: (() => Promise<void>) | undefined): T {
  if (written === undefined) return store;
  let seen = '';
  return new Proxy(store, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        const result: unknown = await Reflect.apply(value, target, args);
        const held = JSON.stringify([...target.rows.values()], (name, field: unknown) => (name === 'leaseUntilMs' ? undefined : field));
        if (held !== seen) {
          seen = held;
          await written();
        }
        return result;
      };
    },
  });
}

/** The real application, mounted through the real profile mount with the real enterprise extension (Ask, the summary and the assistant on), a stub provider, and the writer the test gives as the durable writer of the extension. */
export async function startDeliveryRig(writer: { readonly sink: AuditSink }, options: DeliveryRigOptions = {}) {
  const stub = await startModelStub();
  const threads = createMemoryAssistantThreadStore();
  const askRuns: unknown[] = [];
  const assistantRuns = createMemoryAssistantRunStore();
  const pending = createMemoryAssistantPendingStore();
  const summaryRuns = createMemorySummaryRunStore();
  const turnRunsKept: readonly { readonly callEnds: readonly { readonly replyText?: string }[] }[] = assistantRuns.runs;
  const summaryRunsKept: readonly { readonly outcome?: string | undefined; readonly callEnds: readonly { readonly replyText?: string }[]; readonly removals: readonly unknown[] }[] = summaryRuns.runs;
  const agentRuns: AgentRunStore & { readonly rows: ReadonlyMap<string, unknown>; readonly drop: (id: string) => void } = createMemoryAgentRunStore();
  const savedListCalls: string[] = [];
  let savedList: Awaited<ReturnType<SavedListStore['readShown']>>;
  const held = { status: 'open', sourceIdentity: options.sourceIdentity ?? 'the-source' } as const;
  const savedLists: SavedListStore = {
    transaction: (work) => {
      savedListCalls.push('write');
      return work({
        holdInvestigation: async () => {
          options.whileHeld?.();
          return held;
        },
        findOwn: async () => (savedList === undefined ? undefined : { listId: savedList.document.listId, runId: savedList.document.runId, savedAt: savedList.document.savedAt }),
        runBindings: async (runId) => {
          const row = await agentRuns.get(runId);
          return row === undefined ? undefined : { policyVersion: row.policyVersion, mask: row.mask, mappingVersion: row.mappingVersion, planVersion: row.planVersion };
        },
        replaceOwn: async (_investigationId, document) => {
          savedList = { id: '0192f000-0000-7000-8000-00000000cc02', document, saverName: 'Synthetic Person' };
          return {};
        },
        audit: { query: async () => undefined },
      });
    },
    readInvestigation: async () => {
      savedListCalls.push('readInvestigation');
      return held;
    },
    readShown: async () => {
      savedListCalls.push('readShown');
      return savedList;
    },
    hasShown: async () => {
      savedListCalls.push('hasShown');
      return savedList !== undefined;
    },
    close: async () => undefined,
  };
  const sourceIds = options.secondSource === true ? ['demo', 'second'] : ['demo'];
  const memory = {
    savedListStore: () => savedLists,
    assistantRunStore: () => assistantRuns,
    assistantThreadStore: () => threads,
    assistantPendingStore: () => pending,
    summaryRunStore: () => summaryRuns,
    runStore: () => ({ record: async (run: unknown) => void askRuns.push(run), close: async () => undefined }),
    agentStores: {
      runStore: () => ({ ...watched(agentRuns, options.runWritten), close: async () => undefined }),
      auditReader: () => ({ read: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }), ...(options.runEvents === undefined ? {} : { events: options.runEvents }), close: async () => undefined }),
    },
  };
  const extension = createEnterpriseExtension({
    ...(options.databaseUrl === undefined ? memory : {}),
    checks: createInlineCheckRunner(),
    modelBaseUrl: stub.url,
  });
  const folder = makeAskFolder(sourceIds, { ...INTENTS, ...options.moreIntents });
  if (options.instructions !== undefined) for (const sourceId of sourceIds) writeFileSync(join(folder, sourceId, 'classification.md'), options.instructions);
  const configured = await extension.configure?.(
    {},
    {
      NEBURYX_ASK_API_KEY: 'not-a-real-key',
      NEBURYX_ASK_MAPPING_FOLDER: folder,
      NEBURYX_ASK_MAX_RETRIES: '0',
      NEBURYX_ASSISTANT_MAX_STEPS: String(options.maxSteps ?? 4),
      NEBURYX_ASSISTANT_TYPOLOGY_FILE: typologyFile(),
      NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKeyFile(),
      NEBURYX_SUMMARY_MAX_INPUT_TOKENS: '100000',
      ...options.env,
    },
    { sourceIds, features: options.features ?? { ask: true, summary: true, assistant: true }, ...(options.agent === true ? { agent: { wanted: true, explicit: true, only: false } } : {}) },
  );
  if (configured?.ok !== true) throw new Error('the extension was not configured');
  const real = options.databaseUrl !== undefined;
  const waitMs = real ? 5000 : 100;
  const opened = extension.openStores?.({ databaseUrl: options.databaseUrl ?? 'postgres://app@db.example.test:5432/neburyx', poolSize: real ? 4 : 1, connectionTimeoutMs: waitMs, statementTimeoutMs: waitMs, queryTimeoutMs: waitMs, newId: () => randomUUID(), onConnectionError: () => undefined });
  const records = createEventQueue<RecordJob>({ sinks: [{ name: 'run-records', sink: { record: async (job) => void (await options.recordsAfter, await job.write()) } }], idFields: (job) => job.ids, settings: { queueSize: 100, retryLimit: 0, retryWaitMs: 10, writeTimeoutMs: options.recordsAfter === undefined ? 1000 : 30_000 }, logger: { warn: () => undefined } });
  extension.attachRecordQueue?.({ enqueue: (job) => void records.sink.record(job) });
  extension.attachAudit?.(checkedAuditSink(options.queued ?? { record: async () => undefined }));
  extension.attachDurableAudit?.(writer.sink);
  const armed = { open: false };
  const rig = await startExportRig({
    extension,
    previewOn: true,
    directAudit: true,
    ...(options.switchLook === undefined ? {} : { switchLook: options.switchLook }),
    ...(options.secondSource === true ? { secondSource: true } : {}),
    ...(options.principals === undefined ? {} : { principals: options.principals }),
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(options.declaredTypesOf === undefined ? {} : { declaredTypesOf: options.declaredTypesOf }),
    ...(options.gadgetMapping === undefined ? {} : { gadgetMapping: options.gadgetMapping }),
    ...(options.widgetMapping === undefined ? {} : { widgetMapping: options.widgetMapping }),
    ...(options.watchlists === undefined ? {} : { watchlists: options.watchlists }),
    ...(options.auditMember === undefined ? {} : { auditMember: options.auditMember }),
    ...(options.askClassifier === undefined ? {} : { askClassifier: options.askClassifier }),
    links: ['L-1'],
    widgets: ['W-1', 'W-2'],
    fileQueries: fileQueryDepsOf(() => extension.askFolder()),
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.logLines === undefined ? {} : { logLines: options.logLines }),
    ...(options.gateLogLines === undefined ? {} : { gateLogLines: options.gateLogLines }),
    ...(options.store === undefined ? {} : { store: options.store }),
    answer: (call) => (armed.open ? (options.answer?.(call) ?? heavySource(call)) : undefined),
    ...(options.vault === true ? { vault: true } : {}),
    tamper: (outcome, call) => (armed.open ? (options.tamper?.(outcome, call) ?? outcome) : outcome),
  });
  const investigation = await rig.open();
  armed.open = true;
  const json = { 'content-type': 'application/json' };
  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => rig.app.inject({ method: 'POST', url, payload: JSON.stringify(payload), headers: { ...json, ...headers } });
  const get = (url: string) => rig.app.inject({ method: 'GET', url });
  let key = 0;
  return {
    app: rig.app,
    stub,
    /** The events of the gate and the routes. */
    events: rig.events,
    executor: rig.executor,
    askRuns,
    agentRuns,
    /** The records of the assistant's turns and of the case summaries as stored; what the queue of records still holds is in them once the rig has stopped. */
    turnRuns: turnRunsKept,
    summaryRuns: summaryRunsKept,
    savedListCalls,
    /** The checked list as stored. */
    savedList: (): unknown => savedList,
    investigationId: investigation.id,
    /** What the features keep beside the threads, when the memory stores serve them. */
    kept: (): Readonly<Record<string, unknown>> => ({ assistantRuns: assistantRuns.runs, pendingSteps: [...pending.rows.values()], summaryRuns: summaryRuns.runs, savedList: savedList?.document }),
    /** The assistant's threads as stored. */
    threadsKept: (): string => JSON.stringify([...threads.threads.values()]),
    turnsKept: (): number => [...threads.threads.values()].reduce((sum, thread) => sum + thread.turns.length, 0),
    post,
    get,
    /** One Assistant turn in the investigation, JSON by default or the NDJSON stream. */
    turn: (message: string, over: Record<string, unknown> = {}, stream = false) =>
      post('/v1/assistant/turns', { sourceId: 'demo', investigationId: investigation.id, message, viewElementKeys: [], ...over }, stream ? { accept: 'application/x-ndjson' } : {}),
    ask: (question: string) => post('/v1/ask', { sourceId: 'demo', question }),
    /** A draft of the case summary, under a new replay key unless the test gives the one of an earlier call. */
    summary: (replayKey = `delivery-key-${String(++key).padStart(16, '0')}`) => post('/v1/summary', { investigationId: investigation.id, sourceId: 'demo', entities: [el('widget', 'W-1'), el('widget', 'W-2')], mask: false }, { 'idempotency-key': replayKey }),
    threadUrl: `/v1/assistant/investigations/${investigation.id}/thread`,
    notesUrl: `/v1/investigations/${investigation.id}/draft/ai-notes?mask=false`,
    copy: (summaryToken: string, version: number, over: Record<string, unknown> = {}) => post(`/v1/investigations/${investigation.id}/draft/ai-notes`, { summaryToken, version, ...over }),
    /** Waits until the queue of the records has written at least `count` and has none left to write: a store that takes its time may have written the run's record and not yet the turn. */
    threadWritten: async (count: number): Promise<void> => {
      for (let wait = 0; wait < 500 && (records.counts().written < count || records.counts().queued > 0); wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      const { written, queued } = records.counts();
      if (written < count || queued > 0) throw new Error(`the records are not all written: ${written} written, at least ${count} expected, ${queued} still queued`);
    },
    /** Waits for every record the features queued to be written, takes no more, and says how many writes failed. */
    recordsWritten: async (): Promise<number> => {
      await records.stop(10_000);
      const { failed, dropped, queued } = records.counts();
      return failed + dropped + queued;
    },
    stop: async (): Promise<void> => {
      await rig.stop();
      // what the queue of records still holds is written before a test reads that something was not kept
      await records.stop(1000);
      await opened?.close();
      await stub.close();
    },
  };
}

export type DeliveryRig = Awaited<ReturnType<typeof startDeliveryRig>>;
