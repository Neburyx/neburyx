import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentPlanResponseSchema, aiStatusResponseSchema, AGENT_ENABLED_VARIABLE, HEAVY_STEP_PERCENT_VARIABLE, RUN_RANGES, RUN_VARIABLES, type AuditEvent, type ConfigureContext, type StoreContext } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, RUN_RANGES as EE_RUN_RANGES, RUN_VARIABLES as EE_RUN_VARIABLES, type AgentRunDeps, type RunAuditReader } from '@neburyx/ee-ask';
import pino from 'pino';
import { stringify } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { AppError } from '../errors.js';
import type { SourceGate } from '../gate/source-gate.js';
import { start, type StartIo } from '../start.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { baseSource } from '../testing/mapping.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { makeWebRoot } from '../testing/web-root.js';
import { extensionWanted, providerFeaturesWanted, type AiEnablement } from './ai-enablement.js';

const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
const folder = mkdtempSync(join(tmpdir(), 'agent-registration-'));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
  removeAskFolders();
});

const DATABASE_ENV = { DATABASE_URL: 'postgres://app_user@db.example.test:5432/neburyx' };
const withSource = join(folder, 'with-source.yaml');
writeFileSync(withSource, stringify({ sources: [baseSource()] }));
const noSource = join(folder, 'no-source.yaml');
writeFileSync(noSource, stringify({ sources: [] }));
const oldSwitch = join(folder, 'old-switch.yaml');
writeFileSync(oldSwitch, stringify({ sources: [baseSource()], ai: { preview: true } }));
const UNKNOWN_INVESTIGATION = '0192f000-0000-7000-8000-00000000aaaa';
const UNKNOWN_RUN = '0192f000-0000-7000-8000-00000000bbbb';
const RUN_STATUS_URL = `/v1/agent/investigations/${UNKNOWN_INVESTIGATION}/runs/${UNKNOWN_RUN}`;
const NO_PROVIDER = { NEBURYX_ASK_API_KEY: '', NEBURYX_ASK_API_KEY_FILE: '' };
const PROVIDER = { NEBURYX_ASK_API_KEY: 'not-a-real-key' };
const ALL_OFF = { NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off', NEBURYX_ASSISTANT_ENABLED: 'off' };
const ASSISTANT_ONLY = { NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off' };
/** The old switch with Ask on: it needs a key and the folder of intents. */
const OLD_SWITCH_ASK = { NEBURYX_CONFIG: oldSwitch, NEBURYX_PROFILE: 'enterprise', NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) };

const sourceGate = (closed: string[]): SourceGate => ({
  gate: { run: () => Promise.reject(new Error('not used')), runMany: () => Promise.reject(new Error('not used')), fileQuery: () => Promise.reject(new Error('not used')) },
  system: { run: () => Promise.reject(new AppError('SOURCE_UNAVAILABLE', undefined, 'unreachable')) },
  indexes: { read: () => Promise.resolve('unverified') },
  catalog: { find: () => undefined, isEnabled: () => true },
  close: () => (closed.push('gate'), Promise.resolve()),
});

/** One start with the real extension over stores that open no connection: what it configured, which stores it opened, what it logged, and the order things closed in. */
async function boot(env: Record<string, string>, options: { readonly plan?: Parameters<typeof createEnterpriseExtension>[0] extends infer O ? O extends { agentPlan?: infer P } ? P : never : never; readonly build?: 'with-extension' | 'without-extension'; readonly modelBaseUrl?: string } = {}) {
  const lines: { event?: string; level?: number }[] = [];
  const errors: string[] = [];
  const opened: string[] = [];
  const order: string[] = [];
  const contexts: ConfigureContext[] = [];
  const composed: AgentRunDeps[] = [];
  const audits: AuditEvent[] = [];
  const memoryRuns = createMemoryAgentRunStore();
  const reader: RunAuditReader = async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 });
  const refuse = (name: string) => (): never => {
    opened.push(name);
    throw new Error(`the store ${name} must not be opened`);
  };
  const extension = createEnterpriseExtension({
    ...(options.plan === undefined ? {} : { agentPlan: options.plan }),
    ...(options.modelBaseUrl === undefined ? {} : { modelBaseUrl: options.modelBaseUrl }),
    agentStores: {
      runStore: (_context: StoreContext) => (opened.push('agent-run-store'), { ...memoryRuns, close: async () => void order.push('agent-run-store') }),
      auditReader: (_context: StoreContext) => (opened.push('agent-audit-reader'), { read: reader, close: async () => void order.push('agent-audit-reader') }),
    },
    onAgentCompose: (deps) => void composed.push(deps),
    ...(env[AGENT_ENABLED_VARIABLE] === 'off' || (env['NEBURYX_ASK_API_KEY'] ?? '') !== '' || options.plan !== undefined
      ? {}
      : { runStore: refuse('ask-run-store'), summaryRunStore: refuse('summary-run-store'), assistantRunStore: refuse('assistant-run-store'), assistantThreadStore: refuse('assistant-thread-store'), assistantPendingStore: refuse('assistant-pending-store') }),
  });
  const configure = extension.configure?.bind(extension);
  const watched = Object.assign(Object.create(extension) as typeof extension, {
    configure: configure === undefined ? undefined : async (settings: Parameters<typeof configure>[0], given: Parameters<typeof configure>[1], context: ConfigureContext) => (contexts.push(context), configure(settings, given, context)),
  });
  const closed: string[] = [];
  const io: StartIo = {
    stderr: { write: (text) => errors.push(text) },
    logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line) as (typeof lines)[number]) }),
    defaultWebRoot: webRoot,
    defaultExportDirectory: exportDirectory,
    openStore: memoryAppStore,
    openAuditStore: () => {
      const store = createMemoryAuditStore();
      return { ...store, sink: { record: async (event: AuditEvent, writeOptions?: Parameters<typeof store.sink.record>[1]) => (audits.push(event), event.action === 'agent.run.closed' && order.push('closing-event'), store.sink.record(event, writeOptions)) }, close: async (limit?: number) => (order.push('audit-store'), store.close(limit)) } as typeof store;
    },
    openSourceGate: () => {
      const gate = sourceGate(closed);
      return { ...gate, close: () => (order.push('gate'), gate.close()) };
    },
    startupProblem: () => undefined,
    pingIntervalMs: 3_600_000,
    tasks: [],
    portOverride: 0,
    ...(options.build === 'without-extension' ? { extensionLoader: undefined } : { extensionLoader: { load: async () => watched } }),
  };
  const result = await start({ ...DATABASE_ENV, ...env }, io);
  return { result, lines, errors, opened, order, contexts, composed, audits, extension, memoryRuns };
}

type Booted = Awaited<ReturnType<typeof boot>>;
const appOf = (booted: Booted) => {
  if (booted.result.exitCode !== 0) throw new Error(`the start failed: ${booted.errors.join('')}`);
  return booted.result.app;
};
const statusOf = async (booted: Booted) => aiStatusResponseSchema.parse((await appOf(booted).inject({ url: '/v1/ai/status' })).json());
const agentMounts = (booted: Booted) => registeredRoutesOf(appOf(booted)).filter((entry) => entry.url === '/v1/agent/investigations/:id/runs/:runId').length;
const providerRoutes = (booted: Booted) => registeredRoutesOf(appOf(booted)).filter((entry) => /^\/v1\/(assistant|ask|summary|investigations\/:id\/(screenings|summary|ai-notes))/.test(entry.url)).map((entry) => `${entry.method} ${entry.url}`);
const answerOf = async (booted: Booted, url: string, method: 'GET' | 'POST' = 'POST') => {
  const answer = await appOf(booted).inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
  const body = answer.json() as { error?: { code?: string; details?: unknown } };
  return [answer.statusCode, body.error?.code, body.error?.details];
};

describe('the agent is composed inside the one extension and loaded by its own rule', () => {
  it('stops at a bad switch value with or without a provider, naming the key and never the value; unset or empty is silent', async () => {
    for (const env of [{ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'SENTINEL-AGENT' }, { ...PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'SENTINEL-AGENT' }]) {
      const booted = await boot(env);
      expect(booted.result).toEqual({ exitCode: 1 });
      expect(booted.errors.join('')).toBe(`invalid configuration: ${AGENT_ENABLED_VARIABLE} must be on or off\n`);
      expect(booted.contexts).toEqual([]);
    }
    for (const value of ['', undefined]) {
      const booted = await boot({ NEBURYX_CONFIG: withSource, ...(value === undefined ? {} : { [AGENT_ENABLED_VARIABLE]: value }) });
      expect(booted.errors.join('')).toBe('');
      await appOf(booted).close();
    }
  });

  it('checks the one table of names and ranges the extension\'s reader uses', () => {
    expect(EE_RUN_VARIABLES).toBe(RUN_VARIABLES);
    expect(EE_RUN_RANGES).toBe(RUN_RANGES);
  });

  it('stops at an agent setting outside its range, below its floor or not whole, with the agent off and no extension loaded, naming the key and its range', async () => {
    const cases: [string, string, string][] = [
      [RUN_VARIABLES.reads, '101', `${RUN_VARIABLES.reads} must be a whole number from ${RUN_RANGES.reads.min} to ${RUN_RANGES.reads.max}`],
      [RUN_VARIABLES.steps, '0', `${RUN_VARIABLES.steps} must be a whole number from ${RUN_RANGES.steps.min} to ${RUN_RANGES.steps.max}`],
      [RUN_VARIABLES.timeMs, '1500.5', `${RUN_VARIABLES.timeMs} must be a whole number from ${RUN_RANGES.timeMs.min} to ${RUN_RANGES.timeMs.max}`],
      [RUN_VARIABLES.waitExpiryMs, 'SENTINEL', `${RUN_VARIABLES.waitExpiryMs} must be a whole number from ${RUN_RANGES.waitExpiryMs.min} to ${RUN_RANGES.waitExpiryMs.max}`],
      [HEAVY_STEP_PERCENT_VARIABLE, '0', `${HEAVY_STEP_PERCENT_VARIABLE} must be a whole number from 1 to 100`],
      [HEAVY_STEP_PERCENT_VARIABLE, '101', `${HEAVY_STEP_PERCENT_VARIABLE} must be a whole number from 1 to 100`],
    ];
    for (const [name, value, message] of cases) {
      const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off', [name]: value });
      expect(booted.result).toEqual({ exitCode: 1 });
      expect(booted.errors.join('')).toBe(`invalid configuration: ${message}\n`);
      expect(booted.errors.join('')).not.toContain(value === '0' ? 'from 0' : value);
      expect(booted.contexts).toEqual([]);
    }
  });

  it('stops at a bad analysis setting with the assistant\'s own message wherever the agent is composed, and does not read it where the extension is not loaded', async () => {
    const bad = { NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS: 'SENTINEL-WORKERS' };
    const composedLoads = [
      { ...NO_PROVIDER, NEBURYX_CONFIG: withSource },
      { ...PROVIDER, NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off', NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: '/nonexistent-ask-folder' },
      { ...OLD_SWITCH_ASK, NEBURYX_ASSISTANT_ENABLED: 'off' },
    ];
    for (const env of composedLoads) {
      const booted = await boot({ ...env, ...bad });
      expect(booted.result).toEqual({ exitCode: 1 });
      expect(booted.errors.join('')).toContain('invalid configuration: NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS must be');
      expect(booted.errors.join('')).not.toContain('SENTINEL-WORKERS');
    }
    const notLoaded = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off', ...bad });
    expect(notLoaded.errors.join('')).toBe('');
    expect(notLoaded.contexts).toEqual([]);
    await appOf(notLoaded).close();
  });

  it('is unavailable as not configured, logged once, with no source, with no plan and with a steps setting below the plan\'s keys; the same with the switch on stops the start', async () => {
    const twoKeys = { descriptor: () => ({ version: 'probe.1', steps: [{ key: 'a', producesLeads: false }, { key: 'b', producesLeads: true }] }) };
    const cases: { env: Record<string, string>; plan?: typeof twoKeys | { descriptor: () => undefined }; cause: string }[] = [
      { env: { NEBURYX_CONFIG: noSource }, cause: 'no-source' },
      { env: { NEBURYX_CONFIG: withSource }, plan: { descriptor: () => undefined }, cause: 'no-plan' },
      { env: { NEBURYX_CONFIG: withSource, [RUN_VARIABLES.steps]: '1' }, plan: twoKeys, cause: 'steps' },
    ];
    for (const { env, plan, cause } of cases) {
      const booted = await boot({ ...NO_PROVIDER, ...env }, plan === undefined ? {} : { plan });
      expect(booted.errors.join('')).toBe('');
      expect(booted.lines.filter((line) => line.event === 'agent.not_configured')).toEqual([expect.objectContaining({ cause, level: 40 })]);
      expect(booted.extension.agentState()).toEqual({ status: 'not-configured', cause });
      expect((await statusOf(booted)).agent).toEqual({ available: false, reason: 'not configured' });
      expect(agentMounts(booted)).toBe(0);
      expect((await appOf(booted).inject({ url: RUN_STATUS_URL })).statusCode).toBe(404);
      expect(booted.opened).toEqual([]);
      await appOf(booted).close();
      const required = await boot({ ...NO_PROVIDER, ...env, [AGENT_ENABLED_VARIABLE]: 'on' }, plan === undefined ? {} : { plan });
      expect(required.result).toEqual({ exitCode: 1 });
      expect(required.errors.join('')).toBe(`invalid configuration: ${AGENT_ENABLED_VARIABLE} is on but the agent cannot be configured\n`);
    }
  });

  it('starts with no agent in a build without the extension when the switch is unset, and stops when it is on', async () => {
    const plain = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }, { build: 'without-extension' });
    expect(plain.errors.join('')).toBe('');
    expect(plain.lines.filter((line) => (line.level ?? 0) >= 50)).toEqual([]);
    expect((await appOf(plain).inject({ url: RUN_STATUS_URL })).statusCode).toBe(404);
    expect(await statusOf(plain)).toEqual({ ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: false, reason: 'not in this build' } });
    await appOf(plain).close();
    const required = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'on' }, { build: 'without-extension' });
    expect(required.result).toEqual({ exitCode: 1 });
    expect(required.errors.join('')).toBe(`invalid configuration: ${AGENT_ENABLED_VARIABLE} is on but this build has no agent code\n`);
  });

  it('loads the extension for the agent alone with no provider: the provider features passed as off and not mounted, no model client, only the agent\'s stores, its routes mounted', async () => {
    let modelCalls = 0;
    const model = createServer((request, response) => {
      modelCalls += 1;
      response.statusCode = 500;
      response.end();
    });
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
    try {
      const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [RUN_VARIABLES.reads]: '30', [HEAVY_STEP_PERCENT_VARIABLE]: '40' }, { modelBaseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}` });
      expect(booted.errors.join('')).toBe('');
      expect(booted.contexts).toEqual([expect.objectContaining({ features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: false, only: true } })]);
      expect(booted.extension.model()).toBeUndefined();
      expect(booted.extension.askClassifier()).toBeUndefined();
      expect(booted.extension.caseSummarizer?.()).toBeUndefined();
      expect(booted.opened).toEqual(['agent-run-store', 'agent-audit-reader']);
      const absent = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off' });
      expect(providerRoutes(booted)).toEqual(providerRoutes(absent));
      expect(await answerOf(booted, '/v1/assistant/turns')).toEqual(await answerOf(absent, '/v1/assistant/turns'));
      expect(await answerOf(booted, '/v1/assistant/turns')).toEqual([403, 'ACCESS_DENIED', { reason: 'ai-off' }]);
      await appOf(absent).close();
      expect(await statusOf(booted)).toEqual({ ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: true } });
      expect(agentMounts(booted)).toBe(1);
      expect(await answerOf(booted, RUN_STATUS_URL, 'GET')).toEqual([404, 'NOT_FOUND', undefined]);
      expect(await answerOf(booted, `${RUN_STATUS_URL}/cancel`)).toEqual([404, 'NOT_FOUND', undefined]);
      const state = booted.extension.agentState();
      expect(state.status === 'configured' ? [state.configuration.settings.limits.reads, state.configuration.settings.heavyStepPercent, state.configuration.analysis.maxWorkers > 0] : state).toEqual([30, 40, true]);
      await appOf(booted).close();
      expect(modelCalls).toBe(0);
    } finally {
      await new Promise<void>((resolve) => model.close(() => resolve()));
    }
  });

  it('composes the lifecycle over the shared durable writer and its own run store and reader, each member the configured one', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '4321', [RUN_VARIABLES.waitExpiryMs]: '5000', [RUN_VARIABLES.steps]: '7' });
    expect(booted.composed).toHaveLength(1);
    const deps = booted.composed[0] as AgentRunDeps;
    expect(deps.limits).toMatchObject({ steps: 7, reads: 40 });
    expect(deps.waitExpiryMs).toBe(5000);
    expect(deps.auditWriteTimeoutMs).toBe(4321);
    expect(deps.ownerId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await deps.runEvents('x')).toEqual({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 });
    expect(deps.removalHook).toBeUndefined();
    const durable = deps.durable();
    expect(durable).toBeDefined();
    await durable?.record({ actorId: 'u', actorRole: 'investigator', action: 'agent.run.started', result: 'success', traceId: 'run-probe' });
    expect(booted.audits.map((event) => event.traceId)).toContain('run-probe');
    await appOf(booted).close();
  });

  it('ends the runs it owns first on shutdown, then closes the run store and reader, then the gate and the audit store', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource });
    const runtime = booted.extension.agentRuntime();
    if (runtime === undefined) throw new Error('no agent');
    const ended = runtime.runs.start({
      request: { principalId: 'p1', principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: async () => undefined }, investigation: { id: UNKNOWN_INVESTIGATION, sourceId: 'demo' }, policyVersion: () => 'none', mappingVersion: () => 'm', investigationReadable: async () => undefined, sourceReadable: async () => true, gateFor: () => ({}) } as never,
      investigationId: UNKNOWN_INVESTIGATION,
      descriptor: { version: 'probe.1', steps: [{ key: 'wait', producesLeads: false }] },
      plan: (run) => new Promise((resolve) => run.signal.addEventListener('abort', () => resolve('finished'))),
    });
    const started = await ended;
    if (!started.ok) throw new Error(`the run did not start: ${started.code}`);
    await appOf(booted).close();
    expect(booted.order).toEqual(['closing-event', 'agent-run-store', 'agent-audit-reader', 'gate', 'audit-store']);
    const row = await booted.memoryRuns.get(started.runId);
    expect([row?.state, row?.cause]).toEqual(['failed', 'restart']);
  });
});

describe('with the agent off, or a provider, the load decision and the provider features are today\'s', () => {
  const enablements: AiEnablement[] = [];
  for (const providerConfigured of [false, true]) for (const ask of [false, true]) for (const summary of [false, true]) for (const assistant of [false, true]) enablements.push({ providerConfigured, ask, summary, assistant });

  it('answers what the provider features\' rule answers for every input when the agent is not wanted, and true when it is', () => {
    for (const enablement of enablements) {
      for (const oldSwitchOn of [false, true]) {
        const today = oldSwitchOn || (enablement.providerConfigured && (enablement.ask || enablement.summary || enablement.assistant));
        expect(extensionWanted(enablement, oldSwitchOn)).toBe(today);
        expect(extensionWanted(enablement, oldSwitchOn, false)).toBe(today);
        expect(providerFeaturesWanted(enablement, oldSwitchOn)).toBe(today);
        expect(extensionWanted(enablement, oldSwitchOn, true)).toBe(true);
      }
    }
  });

  it('loads nothing with the agent off and no provider, loads as today with a provider or the old switch and composes no agent', async () => {
    const none = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off' });
    expect(none.contexts).toEqual([]);
    expect((await appOf(none).inject({ url: RUN_STATUS_URL })).statusCode).toBe(404);
    // no extension is loaded: the status route says why the agent is not there
    expect((await statusOf(none)).agent).toEqual({ available: false, reason: 'switched off' });
    await appOf(none).close();
    for (const env of [{ ...PROVIDER, ...ASSISTANT_ONLY, NEBURYX_CONFIG: withSource }, { ...OLD_SWITCH_ASK, NEBURYX_SUMMARY_ENABLED: 'off' }]) {
      const booted = await boot({ ...env, [AGENT_ENABLED_VARIABLE]: 'off' });
      expect(booted.errors.join('')).toBe('');
      expect(booted.contexts).toHaveLength(1);
      expect(booted.contexts[0]?.agent).toBeUndefined();
      expect(booted.extension.agentState()).toEqual({ status: 'off' });
      expect(booted.opened.filter((name) => name.startsWith('agent'))).toEqual([]);
      expect(agentMounts(booted)).toBe(0);
      // the extension is loaded for the provider features and says itself that the agent is switched off
      expect((await statusOf(booted)).agent).toEqual({ available: false, reason: 'switched off' });
      await appOf(booted).close();
    }
  });

  it('keeps the provider features\' routes, guards and status as with the agent off wherever today\'s rule loads the extension, and adds the agent once', async () => {
    const matrix: Record<string, string>[] = [
      { ...OLD_SWITCH_ASK, NEBURYX_SUMMARY_ENABLED: 'off' },
      { ...PROVIDER, ...ASSISTANT_ONLY, NEBURYX_CONFIG: withSource },
    ];
    for (const env of matrix) {
      const off = await boot({ ...env, [AGENT_ENABLED_VARIABLE]: 'off' });
      const on = await boot(env);
      expect(on.errors.join('')).toBe('');
      expect(on.contexts[0]?.features).toEqual(off.contexts[0]?.features);
      expect(on.contexts[0]?.agent).toEqual({ wanted: true, explicit: false, only: false });
      expect(providerRoutes(on)).toEqual(providerRoutes(off));
      expect(await answerOf(on, '/v1/assistant/turns')).toEqual(await answerOf(off, '/v1/assistant/turns'));
      const { agent, ...rest } = await statusOf(on);
      const { agent: offAgent, ...offRest } = await statusOf(off);
      expect(rest).toEqual(offRest);
      expect([agent, offAgent]).toEqual([{ available: true }, { available: false, reason: 'switched off' }]);
      expect(agentMounts(on)).toBe(1);
      await appOf(on).close();
      await appOf(off).close();
    }
  });

  it('stops the old switch without a provider exactly as today, with the agent on or off', async () => {
    const env = { ...NO_PROVIDER, NEBURYX_CONFIG: oldSwitch, NEBURYX_PROFILE: 'enterprise' };
    const off = await boot({ ...env, [AGENT_ENABLED_VARIABLE]: 'off' });
    const on = await boot(env);
    expect(off.result).toEqual({ exitCode: 1 });
    expect(on.result).toEqual({ exitCode: 1 });
    expect(on.errors).toEqual(off.errors);
  });

  it('loads for the agent alone with a provider and all three features off: their routes are not mounted, as when nothing was loaded', async () => {
    const off = await boot({ ...PROVIDER, ...ALL_OFF, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off' });
    const on = await boot({ ...PROVIDER, ...ALL_OFF, NEBURYX_CONFIG: withSource });
    expect(off.contexts).toEqual([]);
    expect(on.contexts[0]).toMatchObject({ features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: false, only: true } });
    expect(providerRoutes(on)).toEqual(providerRoutes(off));
    expect(await answerOf(on, '/v1/assistant/turns')).toEqual(await answerOf(off, '/v1/assistant/turns'));
    const { agent, ...rest } = await statusOf(on);
    const { agent: offAgent, ...offRest } = await statusOf(off);
    expect(rest).toEqual(offRest);
    expect([agent, offAgent]).toEqual([{ available: true }, { available: false, reason: 'switched off' }]);
    await appOf(on).close();
    await appOf(off).close();
  });
});

describe('the agent\'s code and its documentation', () => {
  it('imports no provider or model module by name', () => {
    const directory = fileURLToPath(new URL('../../../../ee/ask/src/agent/', import.meta.url));
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.ts'))) {
      const text = readFileSync(join(directory, file), 'utf8');
      expect(text).not.toMatch(/from '@neburyx\/ee-ai-runtime'/);
      expect(text).not.toMatch(/from '@neburyx-kit\/llm-/);
    }
  });

  it('says in the guide that the agent runs alone with no provider key, where it is available, and that its switch is checked with or without a provider', () => {
    const guide = readFileSync(fileURLToPath(new URL('../../../../docs/ai-preview.md', import.meta.url)), 'utf8');
    expect(guide).toContain('With no provider key, Ask, the summary and the assistant are off and the agent runs alone');
    expect(guide).toContain('The agent is available only in a build that includes it and where it can be configured');
    expect(guide).toContain('Unlike the three settings above, `NEBURYX_AGENT_ENABLED` is checked with or without a provider key');
    expect(guide).not.toMatch(/EP-\d+/);
  });
});

describe('the agent\'s availability, its reason and its plan (failure cases first)', () => {
  const START_URL = `/v1/agent/investigations/${UNKNOWN_INVESTIGATION}/runs`;
  const startAnswer = async (booted: Booted) => (await appOf(booted).inject({ method: 'POST', url: START_URL, headers: { 'content-type': 'application/json', 'idempotency-key': 'availability-00000001' }, payload: { sourceId: 'demo', selection: ['x'] } })).statusCode;

  it('answers every way the agent is unavailable with its one reason, no configuration value, and no agent path: a start and the plan are 404 and nothing starts', async () => {
    const cases: { env: Record<string, string>; build?: 'without-extension'; reason: string }[] = [
      { env: { ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off' }, reason: 'switched off' },
      { env: { ...PROVIDER, ...ASSISTANT_ONLY, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off' }, reason: 'switched off' },
      { env: { ...NO_PROVIDER, NEBURYX_CONFIG: withSource }, build: 'without-extension', reason: 'not in this build' },
      { env: { ...NO_PROVIDER, NEBURYX_CONFIG: noSource }, reason: 'not configured' },
    ];
    for (const { env, build, reason } of cases) {
      const booted = await boot(env, build === undefined ? {} : { build });
      const answer = await appOf(booted).inject({ url: '/v1/ai/status' });
      expect(aiStatusResponseSchema.parse(answer.json()).agent).toEqual({ available: false, reason });
      expect(answer.body).not.toMatch(new RegExp(`${folder}|not-a-real-key|with-source|no-source`));
      expect(await startAnswer(booted)).toBe(404);
      expect((await appOf(booted).inject({ url: '/v1/agent/plan' })).statusCode).toBe(404);
      expect(booted.memoryRuns.rows.size).toBe(0);
      await appOf(booted).close();
    }
  });

  it('refuses a query parameter on the plan', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource });
    expect(await answerOf(booted, '/v1/agent/plan?x=1', 'GET')).toEqual([400, 'INVALID_REQUEST', undefined]);
    await appOf(booted).close();
  });

  it('answers the plan before any start: its version, its steps in order with exactly one producing the leads, and the run limits from the settings, with no reference or value', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [RUN_VARIABLES.reads]: '30', [RUN_VARIABLES.steps]: '12' });
    const answer = await appOf(booted).inject({ url: '/v1/agent/plan' });
    expect(answer.statusCode).toBe(200);
    const plan = agentPlanResponseSchema.parse(answer.json());
    const state = booted.extension.agentState();
    if (state.status !== 'configured') throw new Error('the agent is not configured');
    expect(plan.version).toBe(state.configuration.descriptor.version);
    expect(plan.steps).toEqual(state.configuration.descriptor.steps.map((step) => ({ key: step.key, producesLeads: step.producesLeads })));
    expect(plan.steps.filter((step) => step.producesLeads).map((step) => step.key)).toEqual(['rank-and-group']);
    expect(plan.limits).toEqual({ reads: 30, timeMs: 60_000, steps: 12, rows: 2_000, references: 2_000 });
    expect(answer.body).not.toMatch(/demo|stableId|sourceId/);
    expect(booted.memoryRuns.rows.size).toBe(0);
    await appOf(booted).close();
  });

  it('documents the switch, the heavy share, the run settings, the reasons and the plan, in neutral words, in the guide and in .env.example', () => {
    const guide = readFileSync(fileURLToPath(new URL('../../../../docs/ai-preview.md', import.meta.url)), 'utf8');
    const example = readFileSync(fileURLToPath(new URL('../../../../.env.example', import.meta.url)), 'utf8');
    for (const reason of ['switched off', 'not in this build', 'not configured']) expect(guide).toContain(`\`${reason}\``);
    expect(guide).toContain('`GET /v1/agent/plan`');
    expect(guide).toContain('`NEBURYX_AGENT_HEAVY_STEP_PERCENT` is a whole number from 1 to 100 (default 25)');
    expect(guide).toMatch(/\| `NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS` [^|]*\| 600000 \| 1800000 \|/);
    expect(example).toContain('# NEBURYX_AGENT_ENABLED=');
    expect(example).toContain('a whole number from 1 to 100 (default 25)');
    expect(example).toContain('# NEBURYX_AGENT_HEAVY_STEP_PERCENT=25');
    expect(example).toContain('NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS (600000 ms, from 1000 to 1800000)');
    for (const text of [guide, example]) expect(text).not.toMatch(/EP-\d+|reconciliation|\bstory\b/);
  });
});
