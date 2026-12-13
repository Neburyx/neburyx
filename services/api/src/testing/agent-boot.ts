import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiStatusResponseSchema, AGENT_ENABLED_VARIABLE, type AuditEvent, type ConfigureContext, type PrincipalResolver, type StoreContext } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, type AgentRunDeps, type AgentRunStore, type AssistantThreadStore, type RunAuditReader, type SavedListStore } from '@neburyx/ee-ask';
import pino from 'pino';
import { stringify } from 'yaml';
import { registeredRoutesOf } from '../app.js';
import { AppError } from '../errors.js';
import type { SourceGate } from '../gate/source-gate.js';
import { start, type StartIo } from '../start.js';
import { memoryAppStore, type MemoryAppStore } from './app-store.js';
import { makeAskFolder, removeAskFolders } from './ask-folder.js';
import { makeExportDirectory } from './export-directory.js';
import { baseSource } from './mapping.js';
import { createMemoryAuditStore } from './memory-audit-store.js';
import { makeWebRoot } from './web-root.js';

/** One start of the API with the real extension over stores that open no connection, for the tests of how the agent is loaded: the settings files, the environments and the start itself. */
const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
export const folder = mkdtempSync(join(tmpdir(), 'agent-registration-'));
/** Removes the folders the starts of the agent were given; a test file calls it after all its tests. */
export function removeAgentBootFolders(): void {
  rmSync(folder, { recursive: true, force: true });
  removeAskFolders();
}

const DATABASE_ENV = { DATABASE_URL: 'postgres://app_user@db.example.test:5432/neburyx' };
export const withSource = join(folder, 'with-source.yaml');
writeFileSync(withSource, stringify({ sources: [baseSource()] }));
export const noSource = join(folder, 'no-source.yaml');
writeFileSync(noSource, stringify({ sources: [] }));
export const oldSwitch = join(folder, 'old-switch.yaml');
writeFileSync(oldSwitch, stringify({ sources: [baseSource()], ai: { preview: true } }));
export const UNKNOWN_INVESTIGATION = '0192f000-0000-7000-8000-00000000aaaa';
const UNKNOWN_RUN = '0192f000-0000-7000-8000-00000000bbbb';
export const RUN_STATUS_URL = `/v1/agent/investigations/${UNKNOWN_INVESTIGATION}/runs/${UNKNOWN_RUN}`;
export const NO_PROVIDER = { NEBURYX_ASK_API_KEY: '', NEBURYX_ASK_API_KEY_FILE: '' };
export const PROVIDER = { NEBURYX_ASK_API_KEY: 'not-a-real-key' };
export const ALL_OFF = { NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off', NEBURYX_ASSISTANT_ENABLED: 'off' };
export const ASSISTANT_ONLY = { NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off' };
/** The old switch with Ask on: it needs a key and the folder of intents. */
export const OLD_SWITCH_ASK = { NEBURYX_CONFIG: oldSwitch, NEBURYX_PROFILE: 'enterprise', NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) };

const sourceGate = (closed: string[], calls: string[]): SourceGate => ({
  gate: { run: () => (calls.push('run'), Promise.reject(new Error('not used'))), runMany: () => (calls.push('runMany'), Promise.reject(new Error('not used'))), fileQuery: () => (calls.push('fileQuery'), Promise.reject(new Error('not used'))) },
  system: { run: () => (calls.push('system'), Promise.reject(new AppError('SOURCE_UNAVAILABLE', undefined, 'unreachable'))) },
  indexes: { read: () => Promise.resolve('unverified') },
  catalog: { find: () => undefined, isEnabled: () => true },
  close: () => (closed.push('gate'), Promise.resolve()),
});

/** One start with the real extension over stores that open no connection: whether it was loaded, what it configured, which stores it opened, what it logged, and the order things closed in. */
export async function boot(env: Record<string, string>, options: { readonly plan?: Parameters<typeof createEnterpriseExtension>[0] extends infer O ? O extends { agentPlan?: infer P } ? P : never : never; readonly build?: 'with-extension' | 'without-extension'; readonly modelBaseUrl?: string; readonly appStore?: MemoryAppStore; readonly savedListStore?: (context: StoreContext) => SavedListStore; readonly principals?: PrincipalResolver; readonly assistantThreadStore?: () => AssistantThreadStore } = {}) {
  const lines: { event?: string; level?: number }[] = [];
  const errors: string[] = [];
  const opened: string[] = [];
  const order: string[] = [];
  const contexts: ConfigureContext[] = [];
  const composed: AgentRunDeps[] = [];
  const audits: AuditEvent[] = [];
  const memoryRuns: AgentRunStore & { readonly rows: ReadonlyMap<string, unknown> } = createMemoryAgentRunStore();
  const reader: RunAuditReader = async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 });
  const refuse = (name: string) => (): never => {
    opened.push(name);
    throw new Error(`the store ${name} must not be opened`);
  };
  const extension = createEnterpriseExtension({
    ...(options.plan === undefined ? {} : { agentPlan: options.plan }),
    ...(options.modelBaseUrl === undefined ? {} : { modelBaseUrl: options.modelBaseUrl }),
    ...(options.savedListStore === undefined ? {} : { savedListStore: options.savedListStore }),
    agentStores: {
      runStore: (_context: StoreContext) => (opened.push('agent-run-store'), { ...memoryRuns, close: async () => void order.push('agent-run-store') }),
      auditReader: (_context: StoreContext) => (opened.push('agent-audit-reader'), { read: reader, close: async () => void order.push('agent-audit-reader') }),
    },
    onAgentCompose: (deps) => void composed.push(deps),
    ...(env[AGENT_ENABLED_VARIABLE] === 'off' || (env['NEBURYX_ASK_API_KEY'] ?? '') !== '' || options.plan !== undefined
      ? {}
      : { runStore: refuse('ask-run-store'), summaryRunStore: refuse('summary-run-store'), assistantRunStore: refuse('assistant-run-store'), assistantThreadStore: refuse('assistant-thread-store'), assistantPendingStore: refuse('assistant-pending-store') }),
    ...(options.assistantThreadStore === undefined ? {} : { assistantThreadStore: options.assistantThreadStore }),
  });
  const configure = extension.configure?.bind(extension);
  const watched = Object.assign(Object.create(extension) as typeof extension, {
    configure: configure === undefined ? undefined : async (settings: Parameters<typeof configure>[0], given: Parameters<typeof configure>[1], context: ConfigureContext) => (contexts.push(context), configure(settings, given, context)),
    ...(options.principals === undefined ? {} : { principalResolver: () => options.principals }),
  });
  const closed: string[] = [];
  const gateCalls: string[] = [];
  const appStore = options.appStore;
  let loads = 0;
  const io: StartIo = {
    stderr: { write: (text) => errors.push(text) },
    logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line) as (typeof lines)[number]) }),
    defaultWebRoot: webRoot,
    defaultExportDirectory: exportDirectory,
    openStore: appStore === undefined ? memoryAppStore : () => appStore,
    openAuditStore: () => {
      const store = createMemoryAuditStore();
      return { ...store, sink: { record: async (event: AuditEvent, writeOptions?: Parameters<typeof store.sink.record>[1]) => (audits.push(event), event.action === 'agent.run.closed' && order.push('closing-event'), store.sink.record(event, writeOptions)) }, close: async (limit?: number) => (order.push('audit-store'), store.close(limit)) } as typeof store;
    },
    openSourceGate: () => {
      const gate = sourceGate(closed, gateCalls);
      return { ...gate, close: () => (order.push('gate'), gate.close()) };
    },
    startupProblem: () => undefined,
    pingIntervalMs: 3_600_000,
    tasks: [],
    portOverride: 0,
    ...(options.build === 'without-extension' ? { extensionLoader: undefined } : { extensionLoader: { load: async () => ((loads += 1), watched) } }),
  };
  const result = await start({ ...DATABASE_ENV, ...env }, io);
  return { result, gateCalls, lines, errors, opened, order, contexts, composed, audits, extension, memoryRuns, loads: () => loads };
}

export type Booted = Awaited<ReturnType<typeof boot>>;
export const appOf = (booted: Booted) => {
  if (booted.result.exitCode !== 0) throw new Error(`the start failed: ${booted.errors.join('')}`);
  return booted.result.app;
};
export const statusOf = async (booted: Booted) => aiStatusResponseSchema.parse((await appOf(booted).inject({ url: '/v1/ai/status' })).json());
export const agentMounts = (booted: Booted) => registeredRoutesOf(appOf(booted)).filter((entry) => entry.url === '/v1/agent/investigations/:id/runs/:runId').length;
export const providerRoutes = (booted: Booted) => registeredRoutesOf(appOf(booted)).filter((entry) => /^\/v1\/(assistant|ask|summary|investigations\/:id\/(screenings|summary|ai-notes))/.test(entry.url)).map((entry) => `${entry.method} ${entry.url}`);
export const answerOf = async (booted: Booted, url: string, method: 'GET' | 'POST' = 'POST') => {
  const answer = await appOf(booted).inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
  const body = answer.json() as { error?: { code?: string; details?: unknown } };
  return [answer.statusCode, body.error?.code, body.error?.details];
};
