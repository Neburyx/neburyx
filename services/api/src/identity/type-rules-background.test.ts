import { rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPolicyExtension } from '@neburyx/ee-policy';
import pino from 'pino';
import { stringify } from 'yaml';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppStore } from '../app-store.js';
import { assembleGate } from '../gate/assemble.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { SourceGate, SourceGateOptions } from '../gate/source-gate.js';
import { loadMappingFile } from '../mapping/load.js';
import { effectiveRulesOf, type EffectiveRules } from '../mapping/type-rules.js';
import { start, type StartIo } from '../start.js';
import { memoryStoreWith, type MemoryAppStore } from '../testing/app-store.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { TestExecutor } from '../testing/gate.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { baseSource } from '../testing/mapping.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { fittingSchemaAnswer, SERVER_ROW } from '../testing/source-tester.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
const folder = mkdtempSync(join(tmpdir(), 'type-rules-background-'));
afterAll(() => {
  for (const made of [webRoot, exportDirectory, folder]) rmSync(made, { recursive: true, force: true });
});

const HIDES_B = { viewer: { entities: ['node_b'] } };
const file = join(folder, 'neburyx.yaml');
writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [baseSource({ hidden_types: HIDES_B }), baseSource({ id: 'second', hidden_types: HIDES_B })] }, { aliasDuplicateObjects: false }));
const OTHER: EffectiveRules[string] = { viewer: { entities: ['node_a'], labels: ['NodeA'], relationships: [] } };
const DIFFERS = 'the type rules of source demo differ from the recorded ones: run neburyx type-rules to compare, then neburyx type-rules record and start every process with this file, or start with the file that is recorded\n';
const UNREACHABLE: ExecuteOutcome = { status: 'unavailable', reason: 'unreachable' };
const logLine = z.object({ event: z.string().optional(), sourceId: z.string().optional(), msg: z.string() });

const answering = (call: ExecuteCall): ExecuteOutcome => {
  if (call.templateId === 'capabilities') return { status: 'rows', rows: [SERVER_ROW] };
  return call.templateId === 'connectivity' ? { status: 'rows', rows: [] } : fittingSchemaAnswer(call);
};

interface Given {
  readonly answer?: (call: ExecuteCall) => ExecuteOutcome | Promise<ExecuteOutcome>;
  /** The store as the process under test is given it, over the one the test reads. */
  readonly over?: (store: MemoryAppStore) => Partial<AppStore>;
  readonly startupProblem?: () => undefined;
  readonly pingIntervalMs?: number;
}

/** A start over two sources with a rule each, whose record the test changes for the first as the process goes. */
function process(given: (differ: () => void) => Given = () => ({})) {
  const record = { rules: effectiveRulesOf(loadMappingFile(file)) };
  const differ = (): void => void (record.rules = { ...record.rules, demo: OTHER });
  const { answer = answering, over, startupProblem = () => undefined, pingIntervalMs = 3_600_000 } = given(differ);
  const store = memoryStoreWith({
    get recordedRules() {
      return record.rules;
    },
  });
  const executor = new TestExecutor((call) => Promise.resolve(answer(call)));
  const errors: string[] = [];
  const lines: string[] = [];
  const identity = {
    ...createIdentityExtension(),
    configure: async () => ({ ok: true as const }),
    principalResolver: () => {
      const none = () => Promise.reject(new Error('no request is made'));
      return { resolve: none, again: none, current: none };
    },
    requestGuard: () => ({ allows: () => true, allowsNavigation: () => true, accepted: async () => {}, sessionProof: () => undefined, preSession: () => ({ cookie: undefined, proof: '' }) }),
    openStores: () => ({ close: async () => {} }),
    policyProvider: createPolicyExtension().policyProvider,
  };
  const io: StartIo = {
    stderr: { write: (text) => errors.push(text) },
    logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(line) }),
    defaultWebRoot: webRoot,
    defaultExportDirectory: exportDirectory,
    portOverride: 0,
    pingIntervalMs,
    startupProblem,
    tasks: [],
    extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => identity },
    openStore: () => ({ ...store, ...over?.(store) }),
    openAuditStore: () => createMemoryAuditStore(),
    openSourceGate: ({ env: _env, ...options }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...options, executor }), close: () => Promise.resolve() }),
  };
  const started = () => start({ DATABASE_URL: 'postgres://app_user@db.example.test:5432/neburyx', NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT, DEMO_USER: 'u', DEMO_PASSWORD: 'p' }, io);
  const logged = () => lines.map((line) => logLine.parse(JSON.parse(line)));
  const events = (event: string, sourceId = 'demo') => logged().filter((line) => line.event === event && line.sourceId === sourceId);
  return {
    store,
    executor,
    differ,
    errors,
    events,
    listened: () => logged().some((line) => line.msg.startsWith('Server listening')),
    templates: (sourceId: string, from = 0) => executor.calls.slice(from).filter((call) => call.sourceId === sourceId).map((call) => call.templateId),
    checksOf: (sourceId: string) => store.checks.filter((check) => check.report.sourceId === sourceId),
    rowOf: async (sourceId: string) => (await store.listSources()).find((row) => row.id === sourceId),
    async running() {
      const result = await started();
      if (result.exitCode !== 0) throw new Error(errors.join(''));
      return result.app;
    },
    started,
  };
}

const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a start during which other rules are recorded for a source', () => {
  it('sends no further statement of the source, stores and counts nothing for it, and does not listen', async () => {
    const marked = vi.fn();
    const at = process((differ) => ({
      answer: (call) => {
        if (call.sourceId === 'demo' && call.templateId === 'capabilities') differ();
        return answering(call);
      },
      over: (store) => ({ markSourceUnchecked: (...given) => (marked(given[0]), store.markSourceUnchecked(...given)) }),
    }));

    expect(await at.started()).toEqual({ exitCode: 1 });

    expect(at.errors.join('')).toBe(DIFFERS);
    expect(at.templates('demo')).toEqual(['capabilities']);
    expect(at.checksOf('demo')).toEqual([]);
    expect(marked).not.toHaveBeenCalled();
    expect(at.events('source.startup_check')).toEqual([]);
    expect(at.listened()).toBe(false);
  });

  it.each([
    ['the first rows are written', 'initialize'],
    ['the sources are written', 'syncSources'],
  ] as const)('writes no source where they are recorded after the comparison, as %s', async (_when, write) => {
    const at = process((differ) => ({
      over: (store) =>
        write === 'initialize'
          ? { initialize: (...given) => (differ(), store.initialize(...given)) }
          : { syncSources: (...given) => (differ(), store.syncSources(...given)) },
    }));

    expect(await at.started()).toEqual({ exitCode: 1 });

    expect(at.errors.join('')).toBe(DIFFERS);
    expect(await at.store.listSources()).toEqual([]);
    expect(at.executor.calls).toEqual([]);
  });

  it('does not listen where they are recorded once the checks are over', async () => {
    const at = process((differ) => ({ startupProblem: () => (differ(), undefined) }));

    expect(await at.started()).toEqual({ exitCode: 1 });

    expect(at.errors.join('')).toBe(DIFFERS);
    expect(at.listened()).toBe(false);
  });

  it('stores no check of the source where they are recorded as it is written', async () => {
    const at = process((differ) => ({
      over: (store) => ({
        recordSourceCheck: (...given) => {
          if (given[0].report.sourceId === 'demo') differ();
          return store.recordSourceCheck(...given);
        },
      }),
    }));

    expect(await at.started()).toEqual({ exitCode: 1 });

    expect(at.errors.join('')).toBe(DIFFERS);
    expect(at.checksOf('demo')).toEqual([]);
    expect(at.checksOf('second')).toHaveLength(1);
  });

  it('does not mark the source as unchecked where they are recorded as the mark is written', async () => {
    const at = process((differ) => ({
      answer: (call) => (call.sourceId === 'demo' && call.templateId === 'capabilities' ? { status: 'unavailable', reason: 'pool-full' } : answering(call)),
      over: (store) => ({ markSourceUnchecked: (...given) => (differ(), store.markSourceUnchecked(...given)) }),
    }));

    expect(await at.started()).toEqual({ exitCode: 1 });

    expect(at.errors.join('')).toBe(DIFFERS);
    expect(await at.rowOf('demo')).toMatchObject({ state: 'unknown', stateReason: null });
  });
});

describe('a running process whose source gets other recorded rules', () => {
  it('writes no state for it from a ping that ended while another source still held the batch', async () => {
    let held = false;
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => (release = resolve));
    const reached: string[] = [];
    const at = process(() => ({
      pingIntervalMs: 10,
      answer: async (call) => {
        if (!held || call.templateId !== 'connectivity') return answering(call);
        reached.push(call.sourceId);
        if (call.sourceId === 'second') await holding;
        return UNREACHABLE;
      },
    }));
    const app = await at.running();
    const before = await at.rowOf('demo');

    held = true;
    await vi.waitFor(() => expect(reached).toEqual(expect.arrayContaining(['demo', 'second'])));
    await pause();
    at.differ();
    release();
    await vi.waitFor(async () => expect(await at.rowOf('second')).toMatchObject({ state: 'unavailable' }));
    await pause();

    expect(await at.rowOf('demo')).toEqual(before);
    expect(at.events('source.ping_state_failed')).toEqual([]);
    await app.close();
  });

  /** Both sources are down as the process starts, so their first check is the one made on first contact. */
  async function firstContact(on: (differ: () => void) => Given) {
    let up = false;
    const at = process((differ) => {
      const given = on(differ);
      return {
        ...given,
        pingIntervalMs: 10,
        answer: (call) => (up ? (given.answer ?? answering)(call) : UNREACHABLE),
        over: (store) => given.over?.(store) ?? {},
      };
    });
    const app = await at.running();
    await pause();
    const stored = { demo: at.checksOf('demo').length, second: at.checksOf('second').length };
    const from = at.executor.calls.length;
    up = true;
    await vi.waitFor(() => expect(at.checksOf('second').length).toBeGreaterThan(stored.second));
    await pause();
    return { at, app, stored, from };
  }

  it('sends no further statement of its first check, stores nothing and counts no failure', async () => {
    const { at, app, stored, from } = await firstContact((differ) => ({
      answer: (call) => {
        if (call.sourceId === 'demo' && call.templateId === 'capabilities') differ();
        return answering(call);
      },
    }));

    expect(at.templates('demo', from)).toEqual(['connectivity', 'capabilities']);
    expect(at.checksOf('demo')).toHaveLength(stored.demo);
    expect(at.events('source.first_contact_failed')).toEqual([]);
    expect(at.events('source.first_contact_check')).toEqual([]);
    await app.close();
  });

  it('stores no first check where the rules are recorded as it is written', async () => {
    let writes = 0;
    const { at, app, stored } = await firstContact((differ) => ({
      over: (store) => ({
        recordSourceCheck: (...given) => {
          // the start stores one check of each source first
          if (given[0].report.sourceId === 'demo' && ++writes > 1) differ();
          return store.recordSourceCheck(...given);
        },
      }),
    }));

    expect(writes).toBeGreaterThan(1);
    expect(at.checksOf('demo')).toHaveLength(stored.demo);
    expect(at.events('source.first_contact_failed')).toEqual([]);
    await app.close();
  });
});
