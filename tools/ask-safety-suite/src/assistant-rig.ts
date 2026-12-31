import type { AuditEvent } from '@neburyx/contracts';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { startAssistantApp, type AssistantApp, type AssistantAppOptions } from '../../../services/api/src/testing/assistant-turns.js';
import type { ModelStub } from './stub.js';

export interface AssistantRigOptions {
  readonly stub: ModelStub;
  readonly respond: (call: ExecuteCall) => ExecuteOutcome | Promise<ExecuteOutcome> | undefined;
  /** The name the source gives an entity read by its stable id. */
  readonly name?: (id: string) => string;
  /** The most steps a turn may make; the loop is on from two. */
  readonly maxSteps?: number;
  /** The most model calls a turn may make. */
  readonly maxCalls?: number;
  /** Settings of the assistant, by name (`NEBURYX_ASSISTANT_*`). */
  readonly settings?: Readonly<Record<string, string>>;
  /** Mounts the stores of the extension, for a turn that may wait for a confirmation. */
  readonly stores?: boolean;
  /** A description for a type of the source's mapping, by the name of the type. */
  readonly descriptions?: Readonly<Record<string, string>>;
  /** Turns the AI case summary on. */
  readonly summary?: boolean;
  /** The `synthetic` flag of the source in the mapping; absent, the mapping does not set it. */
  readonly synthetic?: boolean;
  /** Whether the preview is on for the application; it is, unless a case turns it off. */
  readonly previewOn?: boolean;
  /** The person each request is made by; a function so a test can change the person between requests. */
  readonly principalId?: () => string;
  /** The clock of the extension, which a token's lifetime is read from. */
  readonly now?: () => number;
  /** Keeps the person's thread, so a follow-up has earlier turns. */
  readonly threads?: boolean;
  /** The elements the scripted source holds for the lookup of a written value, as `type/id`; absent, it holds every one asked for. */
  readonly held?: readonly string[];
  /** The widget whose element the person may not export. */
  readonly unexportable?: string;
  /** A mapping file's further types and its `hidden_types`, the role the person signs in with, and further questions of the folder. */
  readonly moreEntities?: AssistantAppOptions['moreEntities'];
  readonly moreRelationships?: AssistantAppOptions['moreRelationships'];
  readonly hiddenTypes?: AssistantAppOptions['hiddenTypes'];
  readonly role?: AssistantAppOptions['role'];
  readonly moreIntents?: AssistantAppOptions['moreIntents'];
  readonly classification?: AssistantAppOptions['classification'];
}


export interface AssistantRig {
  /** The application's in-memory stores: a test seeds a person's own notes here. */
  readonly store: AssistantApp['store'];
  readonly stub: ModelStub;
  events(): AuditEvent[];
  readonly logs: string[];
  /** The reads that reached the source, without the schema reads of its start. */
  reads(): ExecuteCall[];
  /** The investigation the turns are made in. */
  readonly investigationId: string;
  /** One streamed turn (`Accept: application/x-ndjson`): the replies as for `turn`, and every line the stream wrote. */
  stream(message: string, replies: readonly string[], over?: Record<string, unknown>): Promise<{ readonly status: number; readonly contentType: string | null; readonly headers: Record<string, string>; readonly lines: Record<string, unknown>[]; readonly text: string }>;
  /** The application itself, for a request to another route than the turn's. */
  readonly app: AssistantApp['app'];
  /** The scripted source's executor: a call made on it directly is a read around the gate. */
  readonly executor: AssistantApp['executor'];
  /** Opens another investigation of the same person on the same source. */
  openInvestigation(): Promise<string>;
  /** A request of any form, as given: a choice, a continue or a decision carries no message. */
  post(payload: Record<string, unknown>): Promise<{ readonly status: number; readonly body: Record<string, unknown>; readonly headers: Record<string, unknown> }>;
  /** What the person's thread holds, as stored. */
  threadRows(): string;
  threadText(): string;
  runRows(): string;
  /** What the run records hold of the text of each model call. */
  callText(): string;
  /** The same for the case summaries. */
  summaryCallText(): string;
  /** The call that clears the person's own thread. */
  clearChat: AssistantApp['clearChat'];
  exportText(entities: readonly { readonly sourceId: string; readonly entityType: string; readonly stableId: string }[]): Promise<string>;
  /** Waits until the thread holds this many turns. */
  threadWritten(count: number): Promise<void>;
  /** One turn: the replies the model gives in order (the router's, then each step's, then the answer's), then the message. */
  turn(message: string, replies: readonly string[], over?: Record<string, unknown>): Promise<{ readonly status: number; readonly body: Record<string, unknown>; readonly headers: Record<string, unknown> }>;
  close(): Promise<void>;
}

/** The real application with the assistant on and its tool loop, the real enterprise extension over the suite's stand-in of the model service, and the real gate over a scripted source. */
export async function startAssistantRig(options: AssistantRigOptions): Promise<AssistantRig> {
  const { stub } = options;
  stub.reset();
  const app: AssistantApp = await startAssistantApp({ model: stub, ...(options.descriptions === undefined ? {} : { descriptions: options.descriptions }), ...(options.held === undefined ? {} : { held: options.held }), ...(options.unexportable === undefined ? {} : { unexportable: options.unexportable }), respond: options.respond, ...(options.name === undefined ? {} : { name: options.name }), ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }), ...(options.maxCalls === undefined ? {} : { maxCalls: options.maxCalls }), ...(options.settings === undefined ? {} : { settings: options.settings }), ...(options.stores === true ? { stores: true } : {}), ...(options.summary === true ? { summary: true } : {}), ...(options.synthetic === undefined ? {} : { synthetic: options.synthetic }), ...(options.previewOn === undefined ? {} : { previewOn: options.previewOn }), ...(options.principalId === undefined ? {} : { principalId: options.principalId }), ...(options.now === undefined ? {} : { now: options.now }), ...(options.threads === true ? { threads: true } : {}), ...(options.moreEntities === undefined ? {} : { moreEntities: options.moreEntities }), ...(options.moreRelationships === undefined ? {} : { moreRelationships: options.moreRelationships }), ...(options.hiddenTypes === undefined ? {} : { hiddenTypes: options.hiddenTypes }), ...(options.role === undefined ? {} : { role: options.role }), ...(options.moreIntents === undefined ? {} : { moreIntents: options.moreIntents }), ...(options.classification === undefined ? {} : { classification: options.classification }) });
  return {
    stub,
    app: app.app,
    store: app.store,
    events: app.events,
    logs: app.logs,
    reads: app.reads,
    investigationId: app.investigationId,
    openInvestigation: app.openInvestigation,
    executor: app.executor,
    post: app.post,
    threadWritten: app.threadWritten,
    threadRows: app.threadRows,
    threadText: app.threadText,
    runRows: app.runRows,
    callText: app.callText,
    summaryCallText: app.summaryCallText,
    clearChat: app.clearChat,
    exportText: app.exportText,
    turn: (message, replies, over) => {
      stub.replies.push(...replies);
      return app.turn(message, over);
    },
    stream: async (message, replies, over) => {
      stub.replies.push(...replies);
      const response = await app.sendTurn(message, new AbortController().signal, over, { accept: 'application/x-ndjson' });
      if (response === undefined) throw new Error('the stream did not open');
      const text = await response.text();
      return { status: response.status, contentType: response.headers.get('content-type'), headers: Object.fromEntries(response.headers.entries()), lines: text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as Record<string, unknown>), text };
    },
    close: app.close,
  };
}
