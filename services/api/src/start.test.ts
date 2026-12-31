import type { AuditEvent, AuditSinkContext, PolicyProvider } from '@neburyx/contracts';
import { createPolicyExtension, createRolePolicy } from '@neburyx/ee-policy';
import { createIdentityExtension } from './testing/identity-build.js';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { authBlockOf, SSO_PROVIDER, SSO_SECRET_ENV } from './testing/sign-in-mapping.js';
import { composeProfileExtensions } from './profile/compose.js';
import { defaultCatalog } from './gate/default-catalog.js';
import { seamsOf } from './app.js';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import pino from 'pino';
import { stringify } from 'yaml';
import { z } from 'zod';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AppStore } from './app-store.js';
import type { ExecuteCall, ExecuteOutcome } from './gate/executor.js';
import { assembleGate } from './gate/assemble.js';
import { DEFAULT_BUDGETS } from './gate/budgets.js';
import { communityPolicy, communitySeams } from './seams/community-seams.js';
import { createNeo4jExecutor } from './sources/executor.js';
import { TOTP_ENVIRONMENT, USER_BASED } from './testing/totp-key.js';
import { fakeDrivers } from './testing/fake-source-driver.js';
import { mappingOf, sourceWith } from './testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor } from './testing/gate.js';
import { baseSource, fileOf } from './testing/mapping.js';
import { loadMappingFile } from './mapping/load.js';
import { effectiveRulesOf } from './mapping/type-rules.js';
import { IdentityStartError } from './identity/errors.js';
import { EXPAND_NEIGHBORS_ID } from './gate/templates/expand-neighbors.js';
import { withOnlineIndexes } from './testing/search-fixtures.js';
import { entityRows, plainNode } from './testing/entity-fixtures.js';
import { fittingSchemaAnswer, SERVER_ROW, serverExecutor } from './testing/source-tester.js';
import { testSourceGate } from './testing/source-gate.js';
import { SourceGateError } from './gate/allowlist.js';
import type { CursorCodec } from './gate/cursor/codec.js';
import { createSourceGate, type SourceGate, type SourceGateOptions } from './gate/source-gate.js';
import { READINESS_LIMIT_MS } from './health/readiness.js';
import { SHUTDOWN_TIMES } from './serve.js';
import { createSourceTester } from './source-test/tester.js';
import { createSigner, deriveSigningKey } from './ask/signing-key.js';
import { configureBudgets, describeStartFailure, start, type StartIo } from './start.js';
import type { Task } from './jobs/tasks.js';
import { registeredRoutesOf } from './app.js';
import { routesWithoutPermission } from './permissions.js';
import { clearRegisteredExtension, EXTENSION_CONFIGURE_FAILED_MESSAGE, EXTENSION_LOAD_FAILED_MESSAGE, EXTENSION_LOGGER_FAILED_MESSAGE, NO_EXTENSION_MESSAGE, type ExtensionLoader } from './profile/extension.js';
import type { AskFolder, AskIntent, ExtensionRoute, ProfileExtension } from '@neburyx/contracts';
import { createHash } from 'node:crypto';
import { LOCAL_IDENTITY, memoryAppStore, memoryStoreWith } from './testing/app-store.js';
import { makeWebRoot } from './testing/web-root.js';
import { makeExportDirectory } from './testing/export-directory.js';
import { createEnterpriseExtension, createMemorySummaryRunStore } from '@neburyx/ee-ask';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';
import { createMemoryAuditStore } from './testing/memory-audit-store.js';

const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
const emptyRoot = mkdtempSync(join(tmpdir(), 'empty-root-'));
const directoryIndexRoot = mkdtempSync(join(tmpdir(), 'directory-index-'));
mkdirSync(join(directoryIndexRoot, 'index.html'));
const unreadableIndexRoot = mkdtempSync(join(tmpdir(), 'unreadable-index-'));
writeFileSync(join(unreadableIndexRoot, 'index.html'), '<title>x</title>');
chmodSync(join(unreadableIndexRoot, 'index.html'), 0o000);
afterAll(() => {
  removeAskFolders();
  chmodSync(join(unreadableIndexRoot, 'index.html'), 0o600);
  for (const folder of [webRoot, emptyRoot, directoryIndexRoot, unreadableIndexRoot]) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const DATABASE_ENV = { DATABASE_URL: 'postgres://app_user@db.example.test:5432/neburyx' };

const logLineSchema = z.object({ event: z.string().optional(), msg: z.string() });

function io(overrides: Partial<StartIo> = {}): { readonly io: StartIo; readonly errors: string[] } {
  const errors: string[] = [];
  return {
    errors,
    io: {
      stderr: { write: (text) => errors.push(text) },
      logger: pino({ level: 'silent' }),
      defaultWebRoot: webRoot, defaultExportDirectory: exportDirectory,
      openStore: memoryAppStore,
      openAuditStore: () => createMemoryAuditStore(),
      tasks: [],
      ...overrides,
    },
  };
}

/** A stand-in resolver that reads the person the same way at every look the start requires of one. */
const everyLook = <T>(read: () => Promise<T>) => ({ resolve: read, current: read, again: read });

describe('the maintenance tasks at start', () => {
  const runnerSeen = () => {
    const seen: { tasks: readonly { name: string; schedule?: string }[] }[] = [];
    const startJobRunner: NonNullable<StartIo['startJobRunner']> = (_url, tasks) => {
      seen.push({ tasks: tasks.map((task) => ({ name: task.name, ...(task.schedule === undefined ? {} : { schedule: task.schedule }) })) });
      return Promise.resolve(undefined);
    };
    return { seen, startJobRunner };
  };

  it('hands the runner the two purges, the removal of purged files, the export expiry, the audit partitions and the removal of kept chats with their schedules when no task list is injected', async () => {
    const { seen, startJobRunner } = runnerSeen();
    const run = io({ startJobRunner, portOverride: 0 });
    delete (run.io as { tasks?: unknown }).tasks;
    const result = await start(DATABASE_ENV, run.io);
    // a refusal to start is told on stderr alone, so it is compared first: a failure then says why
    expect(run.errors).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(seen).toEqual([{ tasks: [{ name: 'purge-deleted-investigations', schedule: '17 3 * * *' }, { name: 'remove-purged-files', schedule: '*/10 * * * *' }, { name: 'purge-deleted-patterns', schedule: '29 3 * * *' }, { name: 'expire-exports', schedule: '41 3 * * *' }, { name: 'audit-partitions', schedule: '23 2 * * *' }, { name: 'purge-pattern-history', schedule: '53 3 * * *' }, { name: 'remove-kept-assistant-chats', schedule: '53 3 * * *' }] }]);
    if ('app' in result) await result.app.close();
  });

  it('hands the removal of kept chats the rule the deployment pins', async () => {
    let tasks: readonly Task[] = [];
    const removeKeptChats = vi.fn(() => Promise.resolve(0));
    const run = io({
      portOverride: 0,
      openStore: () => ({ ...memoryAppStore(), removeKeptChats }),
      startJobRunner: (_url, handed) => ((tasks = handed), Promise.resolve(undefined)),
    });
    delete (run.io as { tasks?: unknown }).tasks;
    const result = await start({ ...DATABASE_ENV, NEBURYX_ASSISTANT_THREAD_RETENTION: 'keep' }, run.io);
    expect(run.errors).toEqual([]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
    try {
      await tasks.find(({ name }) => name === 'remove-kept-assistant-chats')?.run(undefined);
    } finally {
      clock.mockRestore();
    }
    expect(removeKeptChats).toHaveBeenCalledWith(expect.objectContaining({ pinned: 'keep' }));
    if ('app' in result) await result.app.close();
  });

  it('stops the audit queues without waiting for a removal of old run records under way, and ends once it has', async () => {
    let release: () => void = () => undefined;
    let record: () => Promise<void> = () => Promise.resolve();
    const lines: string[] = [];
    const loader: ExtensionLoader = {
      load: async () => ({ name: 'none', routeGroups: [] }),
      loadRunRecordRemoval: async () => (context) => {
        record = () => context.queued.record({ actorId: 'system', actorRole: 'system', action: 'agent.run.removal-failed', result: 'failed', traceId: 'run-expiry', detail: { run: { phase: 'removal-failed' } } });
        return { close: () => new Promise<void>((resolve) => (release = resolve)) };
      },
    };
    const run = io({ extensionLoader: loader, portOverride: 0, logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(line) }) });
    const result = await start(DATABASE_ENV, run.io);
    if (!('app' in result)) throw new Error('the start was refused');
    let ended = false;
    const closing = result.app.close().then(() => (ended = true));
    // a stopped queue drops what it is given, so a dropped event says the queues were stopped with the removal still open
    await vi.waitFor(async () => {
      await record();
      expect(lines.some((line) => line.includes('audit.event_dropped'))).toBe(true);
    });
    expect(ended).toBe(false);
    release();
    await closing;
  });

  it('adds the tasks of the loaded extension after the shipped tasks, handing them the privileged audit writer', async () => {
    const { seen, startJobRunner } = runnerSeen();
    const handed: unknown[] = [];
    const extension: ProfileExtension = { name: 'tasks', routeGroups: [], maintenanceTasks: (context) => (handed.push(Object.keys(context).sort()), [{ name: 'purge-expired-evidence-packs', schedule: '53 3 * * *', run: () => Promise.resolve() }]) };
    const run = io({ startJobRunner, portOverride: 0, extensionLoader: { load: async () => extension } });
    delete (run.io as { tasks?: unknown }).tasks;
    const result = await start({ ...DATABASE_ENV, NEBURYX_EVIDENCE_STORE_DIR: '/var/packs' }, run.io);
    // a refusal to start is told on stderr alone, so it is compared first: a failure then says why
    expect(run.errors).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(seen[0]?.tasks.map((task) => task.name)).toEqual(['purge-deleted-investigations', 'remove-purged-files', 'purge-deleted-patterns', 'expire-exports', 'audit-partitions', 'purge-pattern-history', 'remove-kept-assistant-chats', 'purge-expired-evidence-packs']);
    expect(seen[0]?.tasks.at(-1)?.schedule).toBe('53 3 * * *');
    expect(handed).toEqual([['audit', 'auditRetention', 'logger']]);
    if ('app' in result) await result.app.close();
  });

  it('refuses to start, naming the task, when an extension task has the name of a shipped one', async () => {
    const extension: ProfileExtension = { name: 'tasks', routeGroups: [], maintenanceTasks: () => [{ name: 'expire-exports', schedule: '1 1 * * *', run: () => Promise.resolve() }] };
    const run = io({ extensionLoader: { load: async () => extension } });
    delete (run.io as { tasks?: unknown }).tasks;
    const result = await start({ ...DATABASE_ENV, NEBURYX_EVIDENCE_STORE_DIR: '/var/packs' }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('invalid configuration: task expire-exports registered twice\n');
  });

  it('refuses to start when two extensions of one composition offer a task of the same name', async () => {
    const task = { name: 'purge-expired-evidence-packs', schedule: '53 3 * * *', run: () => Promise.resolve() };
    const members: ProfileExtension[] = [{ name: 'one', routeGroups: [], maintenanceTasks: () => [task] }, { name: 'two', routeGroups: [], maintenanceTasks: () => [task] }];
    const run = io({ extensionLoader: { load: async () => composeProfileExtensions(members) } });
    delete (run.io as { tasks?: unknown }).tasks;
    const result = await start({ ...DATABASE_ENV, NEBURYX_EVIDENCE_STORE_DIR: '/var/packs' }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('invalid configuration: task purge-expired-evidence-packs registered twice\n');
  });

  it('hands the runner an injected list as it is with an extension loaded too', async () => {
    const { seen, startJobRunner } = runnerSeen();
    const extension: ProfileExtension = { name: 'tasks', routeGroups: [], maintenanceTasks: () => [{ name: 'from-extension', schedule: '1 1 * * *', run: () => Promise.resolve() }] };
    const run = io({ startJobRunner, extensionLoader: { load: async () => extension }, tasks: [{ name: 'mine', run: () => Promise.resolve() }] });
    const result = await start({ ...DATABASE_ENV, NEBURYX_EVIDENCE_STORE_DIR: '/var/packs' }, run.io);
    expect(seen).toEqual([{ tasks: [{ name: 'mine' }] }]);
    if ('app' in result) await result.app.close();
  });

  it('hands the runner an injected list as it is, and builds no shipped task', async () => {
    const { seen, startJobRunner } = runnerSeen();
    const run = io({ startJobRunner, tasks: [{ name: 'mine', run: () => Promise.resolve() }] });
    const result = await start(DATABASE_ENV, run.io);
    expect(seen).toEqual([{ tasks: [{ name: 'mine' }] }]);
    if ('app' in result) await result.app.close();
  });
});

describe('a mode in a build that has no sign-in code', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sign-in-mode-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it.each(['sso', 'user_based'])('stops the start for %s before a store is opened, so no mode is written', async (mode) => {
    const file = join(folder, `${mode}.yaml`);
    writeFileSync(file, stringify({ auth: authBlockOf(mode), sources: [] }));
    const openStore = vi.fn(memoryAppStore);
    const run = io({ portOverride: 0, openStore });
    const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: file }, run.io);
    expect(result).toEqual({ exitCode: 1 });
    expect(run.errors.join('')).toBe('invalid configuration: auth.mode is set but this build has no sign-in code\n');
    expect(openStore).not.toHaveBeenCalled();
  });
});

describe('a mode in a build with sign-in code', () => {
  // the loopback address the file names: a request under another name may not sign in or act for a person
  const HERE = { host: 'localhost:8080' };
  const folder = mkdtempSync(join(tmpdir(), 'sign-in-start-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const fileWith = (mode: string | undefined): string => {
    const file = join(folder, `${mode ?? 'none'}.yaml`);
    writeFileSync(file, stringify({ ...(mode === undefined ? {} : { auth: mode === 'user_based' ? USER_BASED : authBlockOf(mode), server: { public_url: 'http://localhost:8080' } }), sources: [] }));
    return file;
  };

  function run(mode: string | undefined, loadIdentity: (() => Promise<ProfileExtension>) | undefined, env: Readonly<Record<string, string>> = {}) {
    const lines: string[] = [];
    const steps: string[] = [];
    let loads = 0;
    const loader: ExtensionLoader = { load: async () => ((loads += 1), { name: 'fake', routeGroups: [] }), ...(loadIdentity === undefined ? {} : { loadIdentity: () => (steps.push('loaded'), loadIdentity()) }) };
    const openStore = vi.fn((...args: Parameters<typeof memoryAppStore>) => (steps.push('store'), memoryAppStore(...args)));
    const started = io({ portOverride: 0, extensionLoader: loader, openStore, logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(line) }) });
    return { ...started, lines, steps, openStore, loads: () => loads, env: { ...DATABASE_ENV, NEBURYX_CONFIG: fileWith(mode), ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV, ...env } };
  }

  // no database is behind these starts, so the check of what one holds is left out, and no source has saved limits
  const identityWith = (more: Partial<ProfileExtension>): (() => Promise<ProfileExtension>) => async () => {
    const real = createIdentityExtension();
    return {
      ...real,
      openStores: (context) => {
        const stores = real.openStores?.(context);
        return { close: async () => stores?.close() };
      },
      sourceLimits: () => ({ current: async () => new Map(), versions: async () => [], save: async () => ({ outcome: 'stale' as const }) }),
      ...more,
    };
  };
  // for the cases whose `configure` is faked, so the real check has no settings to work from
  const allowsAll = { allows: () => true, allowsNavigation: () => true, accepted: async () => {}, sessionProof: () => undefined, preSession: () => ({ cookie: undefined, proof: '' }) };
  const secret = (): Promise<never> => Promise.reject(Object.assign(new Error('synthetic-secret-message'), { code: 'synthetic-secret-code', name: 'synthetic-secret-name' }));

  it.each([
    ['a loader of AI and evidence only', undefined, 'invalid configuration: auth.mode is set but this build has no sign-in code\n'],
    ['a failed load', secret, 'the sign-in code could not be loaded\n'],
    ['a failed configuration', identityWith({ configure: secret }), 'the sign-in code could not be configured\n'],
    ['sign-in code that brings an ordinary route', identityWith({ routeGroups: [{ routes: [] }] }), 'the sign-in code could not be loaded\n'],
    ['no resolver', identityWith({ principalResolver: () => undefined }), 'the sign-in code gave no way to know the person of a request\n'],
    ['a resolver that cannot read the person of a request again', identityWith({ principalResolver: () => ({ resolve: () => Promise.resolve(undefined), current: () => Promise.resolve(undefined) }) }), 'the sign-in code gave no way to read a person again\n'],
    ['a resolver that cannot read a person for work that outlives its request', identityWith({ principalResolver: () => ({ resolve: () => Promise.resolve(undefined), again: () => Promise.resolve(undefined) }) }), 'the sign-in code gave no way to read a person again\n'],
    ['no request check', identityWith({ requestGuard: () => undefined }), 'the sign-in code gave no way to check a request\n'],
    ['no policy', identityWith({ policyProvider: () => undefined }), 'the sign-in code gave no policy to decide what a person may do\n'],
    ['problems of its settings', identityWith({ configure: async () => ({ ok: false, problems: ['SOME_SETTING is missing'] }) }), 'invalid configuration: SOME_SETTING is missing\n'],
  ])('stops the start with %s, writing nothing and listening nowhere', async (_name, loadIdentity, message) => {
    const started = run('sso', loadIdentity);
    expect(await start(started.env, started.io)).toEqual({ exitCode: 1 });
    expect(started.errors.join('')).toBe(message);
    expect(started.openStore).not.toHaveBeenCalled();
    expect(started.lines.join('')).not.toContain('synthetic');
  });

  /** A store whose record is what the file hides, as a start of a file with rules needs. */
  const recordedAs = (file: string) => () => memoryStoreWith({ recordedRules: effectiveRulesOf(loadMappingFile(file)) });

  it('stops the start for a rule the loaded policy cannot enforce, writing nothing and listening nowhere', async () => {
    const file = join(folder, 'ruled.yaml');
    writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [baseSource({ hidden_types: { viewer: { entities: ['node_a'] } } })] }, { aliasDuplicateObjects: false }));
    const attempt = async (policy: PolicyProvider) => {
      const started = run('user_based', identityWith({ configure: async () => ({ ok: true }), principalResolver: () => ({ resolve: () => Promise.reject(new Error('no request is made')), current: () => Promise.resolve(undefined), again: () => Promise.resolve(undefined) }), requestGuard: () => allowsAll, policyProvider: () => policy }), { DEMO_USER: 'u', DEMO_PASSWORD: 'p' });
      const result = await start({ ...started.env, NEBURYX_CONFIG: file }, started.io);
      if ('app' in result) await result.app.close();
      return { ...started, result };
    };
    const refused = await attempt(createRolePolicy());
    expect(refused.result).toEqual({ exitCode: 1 });
    expect(refused.errors.join('')).toBe('invalid configuration: the loaded policy cannot enforce hidden_types\n');
    expect(refused.openStore).not.toHaveBeenCalled();
    // a policy that says it enforces rules is let on, so the refusal is for what the policy cannot do
    // no database is behind this start, so it goes no further than opening the store
    const able = await attempt({ ...createRolePolicy(), enforcesTypeRules: true });
    expect(able.errors.join('')).not.toContain('hidden_types');
    expect(able.openStore).toHaveBeenCalled();
  });

  const HIDES_B = { entities: ['node_b'] };
  const template = (entityType: string, via: string) => ({ label: 'Records beside a node b', parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType, stableId: '$id' }, attributeType: entityType, via } });
  const sentTo = (from: string, instead: string): string => `source "demo": ${from} names what is hidden from a role (investigator: "node_b", "NodeB"), so ${instead}; take the name out`;
  const CLASSIFICATION = sentTo('classification.md', 'it is not sent for a person of that role: the model is given the list of the questions they may ask in its place');
  const INTENTS = sentTo('a name or label of a template intent in intents.json', 'the question is not offered to a person of that role');

  it.each([
    ['warns of the classification text alone, for no viewer, where the intent that names the type is offered to nobody it is hidden from', { investigator: HIDES_B, viewer: HIDES_B }, template('node_b', 'LINKS'), [CLASSIFICATION]],
    ['warns of an intent that is offered to a role the type is hidden from', { investigator: HIDES_B }, template('node_a', 'KNOWS'), [CLASSIFICATION, INTENTS]],
    ['gives no warning when the type is hidden from viewers alone, who have no AI feature', { viewer: HIDES_B }, template('node_a', 'KNOWS'), []],
    ['gives no warning when the file hides nothing', undefined, template('node_a', 'KNOWS'), []],
  ])('%s, and starts', async (_what, rule, intent, warned) => {
    const file = join(folder, 'named.yaml');
    const relationships = [{ type: 'LINKS', from: 'node_a', to: 'node_b' }, { type: 'KNOWS', from: 'node_a', to: 'node_a' }];
    writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [baseSource({ relationships, ...(rule === undefined ? {} : { hidden_types: rule }) })] }, { aliasDuplicateObjects: false }));
    const askFolder = makeAskFolder(['demo'], { listed: intent });
    writeFileSync(join(askFolder, 'demo', 'classification.md'), 'Quokka ledgers concern a node b and nothing else.');
    const principals = everyLook(() => Promise.reject(new Error('no request is made')));
    const identity = identityWith({ configure: async () => ({ ok: true }), principalResolver: () => principals, requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }), policyProvider: createPolicyExtension().policyProvider });
    const started = run('user_based', identity, { DEMO_USER: 'u', DEMO_PASSWORD: 'p', NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: askFolder, NEBURYX_AGENT_ENABLED: 'off' });
    const loader: ExtensionLoader = { load: async () => createEnterpriseExtension({ runStore: () => ({ record: async () => undefined, close: async () => undefined }), summaryRunStore: () => createMemorySummaryRunStore() }), loadIdentity: identity };
    const result = await start({ ...started.env, NEBURYX_CONFIG: file }, { ...started.io, openStore: recordedAs(file), extensionLoader: loader, tasks: [] });
    expect(started.errors.join('')).toBe('');
    expect(result.exitCode).toBe(0);
    if ('app' in result) await result.app.close();
    const lines = started.lines.filter((line) => line.includes('ai.hidden_name_left_out'));
    expect(lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual(warned);
    for (const text of [askFolder, 'Quokka', 'Records beside']) expect(lines.join('')).not.toContain(text);
  });

  it.each([['a sign-in mode', 'sso'], ['no sign-in mode', undefined]])('stops the start for a retention that is too short, with %s, naming the setting and not its value', async (_name, mode) => {
    const started = run(mode, identityWith({}), { NEBURYX_AUDIT_RETENTION_DAYS: '89' });
    expect(await start(started.env, started.io)).toEqual({ exitCode: 1 });
    expect(started.errors.join('')).toBe('invalid configuration: NEBURYX_AUDIT_RETENTION_DAYS\n');
    expect(started.openStore).not.toHaveBeenCalled();
  });

  it.each(['9999-01-01', 'yesterday'])('stops the start for the signing date %s, naming the setting, before a store is opened', async (value) => {
    const started = run('user_based', async () => createIdentityExtension(), { NEBURYX_AUDIT_SIGNED_FROM: value });
    expect(await start(started.env, started.io)).toEqual({ exitCode: 1 });
    expect(started.errors.join('')).toBe('invalid configuration: NEBURYX_AUDIT_SIGNED_FROM: must be a date as YYYY-MM-DD, in UTC, that is not after today\n');
    expect(started.openStore).not.toHaveBeenCalled();
  });

  it('does not take the policy from the AI and evidence code when the sign-in code gives none', async () => {
    const started = run('user_based', identityWith({ policyProvider: () => undefined }));
    const loader: ExtensionLoader = { load: async () => ({ name: 'ai', routeGroups: [], policyProvider: () => ({ authorizeSource: () => Promise.resolve({ allowed: true }) }) }), loadIdentity: identityWith({ policyProvider: () => undefined }) };
    expect(await start(started.env, { ...started.io, extensionLoader: loader })).toEqual({ exitCode: 1 });
    expect(started.errors.join('')).toBe('the sign-in code gave no policy to decide what a person may do\n');
  });

  it('keeps the Community policy with no mode, and asks no extension for a policy', async () => {
    const asked = vi.fn();
    const started = run(undefined, undefined);
    const loader: ExtensionLoader = { load: async () => ({ name: 'ai', routeGroups: [], policyProvider: () => (asked(), undefined) }) };
    const seen: unknown[] = [];
    const openSourceGate = (options: SourceGateOptions): SourceGate => {
      seen.push(options.seams.policy);
      return { ...testSourceGate(mappingOf(sourceWith('alpha'))), close: () => Promise.resolve() };
    };
    const result = await start(started.env, { ...started.io, extensionLoader: loader, openSourceGate });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    expect(seen).toEqual([communityPolicy]);
    expect(asked).not.toHaveBeenCalled();
    await result.app.close();
  });

  it('gives the gate the policy of the sign-in code, taken once', async () => {
    const policy = { authorizeSource: () => Promise.resolve({ allowed: true as const }) };
    let takes = 0;
    const seen: unknown[] = [];
    const started = run('user_based', identityWith({ policyProvider: () => (takes += 1, policy) }));
    const openSourceGate = (options: SourceGateOptions): SourceGate => {
      seen.push(options.seams.policy);
      return { ...testSourceGate(mappingOf(sourceWith('alpha'))), close: () => Promise.resolve() };
    };
    const result = await start(started.env, { ...started.io, openSourceGate });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    expect([seen, takes]).toEqual([[policy], 1]);
    await result.app.close();
  });

  it('hides from a signed-in person what the file hides from their role on a source, and from no one else', async () => {
    const file = join(folder, 'hides.yaml');
    // LINKS joins two pairs, so that a rule naming it is seen to take both
    const relationships = [{ type: 'LINKS', from: 'node_a', to: 'node_b' }, { type: 'LINKS', from: 'node_b', to: 'node_b' }, { type: 'KNOWS', from: 'node_a', to: 'node_a' }];
    const ruled = baseSource({ relationships, hidden_types: { viewer: { entities: ['node_b'] }, investigator: { relationships: ['LINKS'] } } });
    writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [ruled, baseSource({ id: 'open', relationships })] }, { aliasDuplicateObjects: false }));
    let role: 'viewer' | 'investigator' | 'administrator' = 'viewer';
    const principals = everyLook(() => Promise.resolve({ id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }, { sourceId: 'open', viewSensitive: false }] }));
    const started = run('user_based', identityWith({ configure: async () => ({ ok: true }), principalResolver: () => principals, requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }), policyProvider: createPolicyExtension().policyProvider }), { DEMO_USER: 'u', DEMO_PASSWORD: 'p' });
    const [source] = loadMappingFile(file).sources;
    if (source === undefined) throw new Error('the file has a source');
    const executor = new TestExecutor(withOnlineIndexes(source, () => Promise.resolve(entityRows(plainNode(['NodeA'], { id: 'x' })))));
    const openSourceGate = ({ env: _env, ...given }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...given, executor }), close: () => Promise.resolve() });
    const result = await start({ ...started.env, NEBURYX_CONFIG: file }, { ...started.io, openStore: recordedAs(file), openSourceGate, tasks: [], startupProblem: () => undefined, pingIntervalMs: 3_600_000 });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const profileOf = async (source: string) => (await result.app.inject({ url: `/v1/sources/${source}/profile`, headers: HERE })).json();
    const typesOf = async (source: string) => (await profileOf(source)).entityTypes.map((entity: { type: string }) => entity.type);
    const linksOf = async (source: string) => (await profileOf(source)).relationshipTypes.map((row: { type: string }) => row.type);
    const readOf = async (entityType: string) => {
      executor.calls.length = 0;
      const response = await result.app.inject({ method: 'POST', url: '/v1/graph/expand', headers: HERE, payload: { sourceId: 'demo', ref: { entityType, stableId: 'x' }, neighborTypes: ['node_a'], limit: 2 } });
      return { response, statements: executor.calls.length };
    };

    expect([await typesOf('demo'), await typesOf('open')]).toEqual([['node_a'], ['node_a', 'node_b']]);
    // a read that stays among the types the person may see goes through the gate, which is narrowed as the application is
    const kept = await readOf('node_a');
    expect([kept.response.statusCode, kept.statements > 0], kept.response.body).toEqual([200, true]);
    const sent = executor.calls.find((call) => call.templateId === EXPAND_NEIGHBORS_ID);
    expect(JSON.stringify([sent?.cypher, sent?.parameters])).toContain('NodeB');
    // answered exactly as a type no mapping declares, with no statement sent
    const [refused, unknown] = [await readOf('node_b'), await readOf('node_z')];
    const answerOf = ({ response, statements }: Awaited<ReturnType<typeof readOf>>) => [response.statusCode, { ...response.json().error, traceId: undefined }, statements];
    expect(answerOf(refused)).toEqual(answerOf(unknown));
    expect([refused.response.statusCode >= 400, refused.statements]).toEqual([true, 0]);

    // the next request is decided by the role the person now has: a hidden relationship type leaves the entity types
    role = 'investigator';
    expect([await typesOf('demo'), await linksOf('demo'), await linksOf('open')]).toEqual([['node_a', 'node_b'], ['KNOWS'], ['LINKS', 'LINKS', 'KNOWS']]);
    expect((await readOf('node_a')).response.statusCode).toBe(200);
    role = 'administrator';
    expect([await typesOf('demo'), await linksOf('demo')]).toEqual([['node_a', 'node_b'], ['LINKS', 'LINKS', 'KNOWS']]);
    await readOf('node_a');
    expect(JSON.stringify(executor.calls.filter((call) => call.templateId === EXPAND_NEIGHBORS_ID).map((call) => [call.cypher, call.parameters]))).not.toContain('NodeB');
    expect((await readOf('node_b')).statements).toBeGreaterThan(0);
    await result.app.close();
  });

  it.each([
    ['refuses the source once other rules are recorded', 'user_based', [200, 503], true],
    ['never asks the record, where no one signs in', undefined, [200, 200], false],
  ])('while it runs, %s', async (_what, mode, answers, asks) => {
    const file = join(folder, `running-${mode ?? 'none'}.yaml`);
    const source = baseSource(mode === undefined ? {} : { hidden_types: { viewer: { entities: ['node_b'] } } });
    writeFileSync(file, stringify({ ...(mode === undefined ? {} : { auth: USER_BASED, server: { public_url: 'http://localhost:8080' } }), sources: [source] }, { aliasDuplicateObjects: false }));
    const principals = everyLook(() => Promise.resolve({ id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }));
    const identity = mode === undefined ? undefined : identityWith({ configure: async () => ({ ok: true }), principalResolver: () => principals, requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }), policyProvider: createPolicyExtension().policyProvider });
    const started = run(mode, identity, { DEMO_USER: 'u', DEMO_PASSWORD: 'p' });
    let recorded = effectiveRulesOf(loadMappingFile(file));
    const recordOfSources = vi.fn(() => Promise.resolve({ rules: recorded, unreadable: new Set<string>() }));
    const openStore = () => ({ ...memoryAppStore(), recordedTypeRules: () => Promise.resolve(recorded), recordOfSources });
    const openSourceGate = ({ env: _env, ...given }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...given, executor: new TestExecutor() }), close: () => Promise.resolve() });
    const result = await start({ ...started.env, NEBURYX_CONFIG: file }, { ...started.io, openStore, openSourceGate, tasks: [], startupProblem: () => undefined, pingIntervalMs: 3_600_000 });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const profile = async () => (await result.app.inject({ url: '/v1/sources/demo/profile', headers: HERE })).statusCode;
    const atStart = recordOfSources.mock.calls.length;

    const first = await profile();
    recorded = { demo: { viewer: { entities: ['node_a'], labels: ['NodeA'], relationships: [] } } };
    expect([first, await profile()]).toEqual(answers);
    expect(recordOfSources.mock.calls.length > atStart).toBe(asks);
    await result.app.close();
  });

  /** A started application over a file with a rule, pinging every few milliseconds, with the record and the answers of the source in the test's hands. */
  async function pinging(name: string, answer: (call: ExecuteCall) => ExecuteOutcome) {
    const file = join(folder, `${name}.yaml`);
    writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [baseSource({ hidden_types: { viewer: { entities: ['node_b'] } } })] }, { aliasDuplicateObjects: false }));
    const identity = identityWith({ configure: async () => ({ ok: true }), principalResolver: () => everyLook(() => Promise.reject(new Error('no request is made'))), requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }), policyProvider: createPolicyExtension().policyProvider });
    const started = run('user_based', identity, { DEMO_USER: 'u', DEMO_PASSWORD: 'p' });
    const record = { rules: effectiveRulesOf(loadMappingFile(file)) };
    const store = memoryAppStore();
    const applyPingState = vi.spyOn(store, 'applyPingState');
    const openStore = () => ({ ...store, recordedTypeRules: () => Promise.resolve(record.rules), recordOfSources: () => Promise.resolve({ rules: record.rules, unreadable: new Set<string>() }) });
    const executor = new TestExecutor((call) => Promise.resolve(answer(call)));
    const openSourceGate = ({ env: _env, ...given }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...given, executor }), close: () => Promise.resolve() });
    const result = await start({ ...started.env, NEBURYX_CONFIG: file }, { ...started.io, openStore, openSourceGate, tasks: [], startupProblem: () => undefined, pingIntervalMs: 10 });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const differ = (): void => void (record.rules = { demo: { viewer: { entities: ['node_a'], labels: ['NodeA'], relationships: [] } } });
    const said = () => started.lines.filter((line) => logLineSchema.parse(JSON.parse(line)).event === 'source.type_rules_differ');
    const severalTicks = () => new Promise((resolve) => setTimeout(resolve, 60));
    return { result, executor, applyPingState, checks: store.checks, differ, said, severalTicks };
  }

  it('while it runs, pings no source whose recorded rules are other ones, writes nothing of it and says so once', async () => {
    const { result, executor, applyPingState, differ, said, severalTicks } = await pinging('running-ping', () => ({ status: 'rows', rows: [] }));
    await vi.waitFor(() => expect(applyPingState).toHaveBeenCalled());

    differ();
    await vi.waitFor(() => expect(said()).toHaveLength(1));
    const after = { reads: executor.calls.length, writes: applyPingState.mock.calls.length };
    await severalTicks();

    expect({ reads: executor.calls.length, writes: applyPingState.mock.calls.length }).toEqual(after);
    expect(said()).toHaveLength(1);
    await result.app.close();
  });

  it('while it runs, makes no first check of a source whose rules were recorded anew as the ping reached it', async () => {
    let up = false;
    let reached = (): void => undefined;
    const app = await pinging('running-contact', (call) => {
      if (!up) return { status: 'unavailable', reason: 'unreachable' };
      if (call.templateId === 'connectivity') reached();
      return { status: 'rows', rows: [SERVER_ROW] };
    });
    reached = app.differ;
    const before = app.executor.calls.length;
    up = true;
    await vi.waitFor(() => expect(app.said()).toHaveLength(1));
    await app.severalTicks();

    expect(app.executor.calls.slice(before).map((call) => call.templateId)).toEqual(['connectivity']);
    await app.result.app.close();
  });

  it('while it runs, stores nothing of a first check during which other rules were recorded for the source', async () => {
    let up = false;
    let reads = 0;
    let reached = (): void => undefined;
    const app = await pinging('running-check', () => {
      if (!up) return { status: 'unavailable', reason: 'unreachable' };
      // the ping's own read comes first, and the second is the first check's
      if ((reads += 1) === 2) reached();
      return { status: 'rows', rows: [SERVER_ROW] };
    });
    reached = app.differ;
    await app.severalTicks();
    // the start stores its own check of the source while it is down
    const before = app.checks.length;
    up = true;
    await vi.waitFor(() => expect(app.said()).toHaveLength(1));
    await app.severalTicks();

    expect(reads).toBeGreaterThanOrEqual(2);
    expect(app.checks).toHaveLength(before);
    await app.result.app.close();
  });

  describe('type rules compared with the recorded ones', () => {
    const differs = (source: string): string =>
      `the type rules of source ${source} differ from the recorded ones: run neburyx type-rules to compare, then neburyx type-rules record and start every process with this file, or start with the file that is recorded\n`;
    const NO_MODE = 'this file has no auth.mode, and rules need a sign-in mode\n';
    const BEFORE_MIGRATE = 'the mapping file has type rules and the database schema is behind this version: run neburyx migrate first\n';
    const HIDES_B = { viewer: { entities: ['node_b'] } };
    const RENAMED = [{ type: 'node_a', label: 'NodeA', stable_id: 'id' }, { type: 'node_b', label: 'NodeRenamed', stable_id: 'key' }];
    let files = 0;
    const written = (sources: readonly unknown[], signIn = true): string => {
      files += 1;
      const file = join(folder, `compared-${files}.yaml`);
      writeFileSync(file, stringify({ ...(signIn ? { auth: USER_BASED, server: { public_url: 'http://localhost:8080' } } : {}), sources }, { aliasDuplicateObjects: false }));
      return file;
    };
    const ruled = (rule: unknown, more: Record<string, unknown> = {}) => baseSource({ ...(rule === undefined ? {} : { hidden_types: rule }), ...more });
    const rulesIn = (...sources: readonly unknown[]) => effectiveRulesOf(loadMappingFile(written(sources)));

    async function attempt(file: string, recordedTypeRules: AppStore['recordedTypeRules']) {
      const store = memoryAppStore();
      const initialize = vi.fn(store.initialize);
      const syncSources = vi.fn(store.syncSources);
      const openSourceGate = vi.fn((_options: SourceGateOptions): SourceGate => ({ ...testSourceGate(loadMappingFile(file)), close: () => Promise.resolve() }));
      const startJobRunner = vi.fn(() => Promise.resolve(undefined));
      const identity = identityWith({ configure: async () => ({ ok: true }), principalResolver: () => everyLook(() => Promise.reject(new Error('no request is made'))), requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }), policyProvider: createPolicyExtension().policyProvider });
      const started = run('user_based', identity, { DEMO_USER: 'u', DEMO_PASSWORD: 'p' });
      const openStore = () => ({ ...store, initialize, syncSources, recordedTypeRules });
      const result = await start({ ...started.env, NEBURYX_CONFIG: file }, { ...started.io, openStore, openSourceGate, startJobRunner, tasks: [{ name: 'mine', run: () => Promise.resolve() }], startupProblem: () => undefined, pingIntervalMs: 3_600_000 });
      if ('app' in result) await result.app.close();
      return { result, printed: started.errors.join(''), reached: [initialize, syncSources, openSourceGate, startJobRunner].map((step) => step.mock.calls.length) };
    }

    it.each([
      ['a rule was added', () => ({}), () => written([ruled(HIDES_B)])],
      ['a rule names another type', () => rulesIn(ruled({ viewer: { entities: ['node_a'] } })), () => written([ruled(HIDES_B)])],
      ['a rule was removed', () => rulesIn(ruled(HIDES_B)), () => written([ruled(undefined)])],
      ['the file is an older one that hides from fewer roles', () => rulesIn(ruled({ ...HIDES_B, investigator: { entities: ['node_b'] } })), () => written([ruled(HIDES_B)])],
      ['only the label of a hidden type changed', () => rulesIn(ruled(HIDES_B)), () => written([ruled(HIDES_B, { entities: RENAMED })])],
    ])('refuses the start where %s, before anything is written, read from a source or run', async (_what, recorded, file) => {
      const rules = recorded();
      const { result, printed, reached } = await attempt(file(), () => Promise.resolve(rules));
      expect(result).toEqual({ exitCode: 1 });
      expect(printed).toBe(differs('demo'));
      expect(reached).toEqual([0, 0, 0, 0]);
    });

    it('says of a file without auth.mode that it has none, where its sources have recorded rules', async () => {
      const recorded = rulesIn(ruled(HIDES_B), ruled(HIDES_B, { id: 'second' }));
      const { result, printed, reached } = await attempt(written([ruled(undefined), ruled(undefined, { id: 'second' })], false), () => Promise.resolve(recorded));
      expect(result).toEqual({ exitCode: 1 });
      expect(printed).toBe(differs('demo') + differs('second') + NO_MODE);
      expect(reached).toEqual([0, 0, 0, 0]);
    });

    it('refuses a file with a rule where the database has no table of the record, saying to migrate first', async () => {
      const { result, printed, reached } = await attempt(written([ruled(HIDES_B)]), () => Promise.resolve(undefined));
      expect(result).toEqual({ exitCode: 1 });
      expect(printed).toBe(BEFORE_MIGRATE);
      expect(reached).toEqual([0, 0, 0, 0]);
    });

    it('names each source of the file that differs, and no other', async () => {
      const recorded = rulesIn(ruled(HIDES_B), ruled(HIDES_B, { id: 'second' }), ruled(HIDES_B, { id: 'third' }), ruled(HIDES_B, { id: 'gone' }));
      const file = written([ruled(undefined), ruled(HIDES_B, { id: 'second' }), ruled(undefined, { id: 'third' })]);
      const { result, printed } = await attempt(file, () => Promise.resolve(recorded));
      expect(result).toEqual({ exitCode: 1 });
      expect(printed).toBe(differs('demo') + differs('third'));
    });

    it.each([
      ['the database could not be reached', new IdentityStartError('unreachable')],
      ['the database schema is behind this version; run neburyx migrate', Object.assign(new Error('relation synthetic-secret does not exist'), { code: '42P01' })],
      ['start-up failed (42501)', Object.assign(new Error('permission denied for synthetic-secret'), { code: '42501' })],
      ['start-up failed (Error, unknown)', new Error('a row holds synthetic-secret')],
    ].flatMap(([message, failure]) => [['a rule', HIDES_B, message, failure] as const, ['no rule', undefined, message, failure] as const]))('refuses a file with %s (%o) where the record cannot be read, saying "%s" as for any database failure', async (_what, rule, message, failure) => {
      const { result, printed, reached } = await attempt(written([ruled(rule)]), () => Promise.reject(failure));
      expect(result).toEqual({ exitCode: 1 });
      expect(printed).toBe(`${message}\n`);
      expect(reached).toEqual([0, 0, 0, 0]);
    });

    it.each([
      ['there is no record and no rule', () => ({}), () => written([ruled(undefined)])],
      ['the database has no table of the record and the file no rule', () => undefined, () => written([ruled(undefined)])],
      ['the rules of the file are the recorded ones', () => rulesIn(ruled(HIDES_B)), () => written([ruled(HIDES_B)])],
      ['a source with a recorded rule is no longer in the file', () => rulesIn(ruled(HIDES_B, { id: 'gone' })), () => written([ruled(undefined)])],
    ])('starts where %s', async (_what, recorded, file) => {
      const rules = recorded();
      const { result, printed, reached } = await attempt(file(), () => Promise.resolve(rules));
      expect([result.exitCode, printed]).toEqual([0, '']);
      expect(reached).toEqual([1, 1, 1, 1]);
    });
  });

  it('takes the resolver once, after configuration and before the store is opened, and gives exactly that one to the application', async () => {
    const cookies: (string | undefined)[] = [];
    const one = { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role: null };
    const given = { resolve: async ({ cookie }: { readonly cookie: string | undefined }) => (cookies.push(cookie), one), current: async () => undefined, again: async () => one };
    let takes = 0;
    const started = run('user_based', identityWith({ configure: async () => (started.steps.push('configured'), { ok: true }), requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }), principalResolver: () => (started.steps.push('taken'), (takes += 1), takes === 1 ? given : undefined) }));
    const result = await start(started.env, started.io);
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    expect(started.steps).toEqual(['loaded', 'configured', 'taken', 'store']);
    const answer = await result.app.inject({ url: '/v1/me', headers: { ...HERE, cookie: 'who=a' } });
    expect(answer.json()).toMatchObject({ principal: { displayName: 'Person One', role: null }, sources: [] });
    expect([cookies, takes]).toEqual([['who=a'], 1]);
    await result.app.close();
  });

  it('says of an exposed port what the mode in force leaves open', async () => {
    const file = join(folder, 'exposed.yaml');
    writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: 'https://neburyx.example.test' }, sources: [] }));
    const started = run('user_based', identityWith({}), { NEBURYX_CONFIG: file, NEBURYX_HOST: '0.0.0.0' });
    const result = await start(started.env, { ...started.io, fileExists: () => false });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const warned = started.lines.map((line) => logLineSchema.parse(JSON.parse(line))).filter((line) => line.event === 'server.exposed');
    expect(warned.map((line) => line.msg)).toEqual([expect.stringContaining('a password included, crosses the network unencrypted')]);
    await result.app.close();
  });

  it('writes each warning of the sign-in code to the log, and starts', async () => {
    const started = run('sso', identityWith({ configure: async () => ({ ok: true, warnings: [{ event: 'identity.synthetic_warning', message: 'a synthetic warning' }] }), requestGuard: () => allowsAll, openStores: () => ({ close: async () => {} }) }));
    const result = await start(started.env, started.io);
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    expect(started.lines.join('')).toContain('identity.synthetic_warning');
    await result.app.close();
  });

  it.each([['unset', undefined], ['empty', '']])('stops the start in sso with the secret %s, writing nothing and listening nowhere', async (_what, secretValue) => {
    const started = run('sso', async () => createIdentityExtension());
    expect(await start({ ...started.env, OIDC_CLIENT_SECRET: secretValue }, started.io)).toEqual({ exitCode: 1 });
    expect(started.errors.join('')).toBe('invalid configuration: auth.sso.client_secret_env names an environment variable that is unset or empty\n');
    expect(started.openStore).not.toHaveBeenCalled();
  });

  it('stops the start for a provider address that is refused, before a store is opened, and does not repeat it', async () => {
    const started = run('sso', async () => createIdentityExtension());
    writeFileSync(started.env.NEBURYX_CONFIG, stringify({ auth: { mode: 'sso', sso: { ...SSO_PROVIDER, issuer: 'http://marker.example.test' } }, sources: [] }));
    expect(await start(started.env, started.io)).toEqual({ exitCode: 1 });
    expect(started.errors.join('')).toContain('auth.sso.issuer');
    expect(started.errors.join('')).not.toContain('marker.example.test');
    expect(started.openStore).not.toHaveBeenCalled();
  });

  it('hands the job runner the sealing of the audit trail with its schedule, queue, key and one attempt when a sign-in mode is set', async () => {
    const seen: Array<readonly Task[]> = [];
    const startJobRunner: NonNullable<StartIo['startJobRunner']> = (_url, tasks) => {
      seen.push([...tasks]);
      return Promise.resolve(undefined);
    };
    const started = run('sso', identityWith({}), { OIDC_CLIENT_SECRET: 'synthetic-marker-secret' });
    delete (started.io as { tasks?: unknown }).tasks;
    const result = await start(started.env, { ...started.io, startJobRunner });
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const sealing = seen[0]?.filter((task) => task.name === 'audit-seals');
    expect(sealing).toHaveLength(1);
    expect(sealing?.[0]).toMatchObject({ schedule: '* * * * *', runAtStart: true, queue: 'audit-seals', jobKey: 'audit-seals', maxAttempts: 1 });
    await result.app.close();
  });

  it('starts in sso with a provider that is not there, and says the secret nowhere', async () => {
    const started = run('sso', identityWith({}), { OIDC_CLIENT_SECRET: 'synthetic-marker-secret' });
    const result = await start(started.env, started.io);
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const answer = await result.app.inject({ url: '/v1/auth/sign-in' });
    expect([answer.body, started.errors.join(''), started.lines.join('')].join('')).not.toContain('synthetic-marker-secret');
    await result.app.close();
  });

  it.each(['sso', 'user_based'])('starts in %s with no provider key, no evidence setting and the agent off, refuses every person, and turns on no AI or evidence route', async (mode) => {
    const started = run(mode, identityWith({}), { NEBURYX_AGENT_ENABLED: 'off' });
    const result = await start(started.env, started.io);
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    expect(started.loads()).toBe(0);
    for (const url of ['/v1/me', '/v1/ai/status', '/v1/evidence-packs/status']) expect((await result.app.inject({ url, headers: HERE })).statusCode, url).toBe(401);
    // the core's own refusal of the assistant stays, behind the person check
    expect((await result.app.inject({ method: 'POST', url: '/v1/assistant/turns', payload: {}, headers: HERE })).statusCode).toBe(401);
    for (const url of ['/', '/healthz']) expect((await result.app.inject({ url, headers: HERE })).statusCode, url).toBe(200);
    expect((await result.app.inject({ url: '/readyz', headers: HERE })).statusCode).not.toBe(401);
    expect((await result.app.inject({ url: '/v1/auth/sign-in', headers: HERE })).json()).toEqual({ identityMode: mode, organization: null, syntheticData: false });
    await result.app.close();
  });

  it('keeps the core answer of the assistant for a person, as with no extension', async () => {
    const signedIn = async () => ({ id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role: 'investigator' as const, grants: [], grantsVersion: 0 });
    const person = { resolve: signedIn, current: signedIn, again: signedIn };
    const started = run('sso', identityWith({ principalResolver: () => person }), { NEBURYX_AGENT_ENABLED: 'off' });
    const result = await start(started.env, started.io);
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    const refused = await result.app.inject({ method: 'POST', url: '/v1/assistant/turns', payload: {}, headers: HERE });
    expect([refused.statusCode, refused.json().error.details?.reason]).toEqual([403, 'ai-off']);
    await result.app.close();
  });

  it('loads no sign-in code with no mode, with the older AI switch on, and the person is the local one', async () => {
    const started = run(undefined, secret, { NEBURYX_PROFILE: 'enterprise', NEBURYX_AGENT_ENABLED: 'off' });
    writeFileSync(started.env.NEBURYX_CONFIG, stringify({ sources: [], ai: { preview: true } }));
    const result = await start(started.env, started.io);
    if (result.exitCode !== 0) throw new Error(started.errors.join(''));
    expect([started.loads(), started.steps]).toEqual([1, ['store']]);
    expect((await result.app.inject({ url: '/v1/me' })).json()).toMatchObject({ principal: await memoryAppStore().localPrincipal(), identityMode: 'none', edition: 'enterprise' });
    await result.app.close();
  });
});

describe('the budgets an extension is configured with', () => {
  it('are the maximum hops, path results and page of each source of the mapping, by its id', () => {
    const mapping = mappingOf(sourceWith('alpha'), sourceWith('beta', { budgets: { max_hops: 2, path_results_cap: 10, max_page: 20 } }));
    expect(configureBudgets(mapping.sources)).toEqual({ alpha: { maxHops: 4, pathResultsCap: 25, maxPage: 50 }, beta: { maxHops: 2, pathResultsCap: 10, maxPage: 20 } });
  });
});

describe('the preview switch at start', () => {
  const folder = mkdtempSync(join(tmpdir(), 'preview-switch-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  function mappingFile(name: string, ai: unknown): string {
    const file = join(folder, `${name}.yaml`);
    writeFileSync(file, stringify({ sources: [], ...(ai === undefined ? {} : { ai }) }));
    return file;
  }

  async function started(profile: string | undefined, ai: unknown, name: string) {
    const run = io({ portOverride: 0 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: mappingFile(name, ai), ...(profile === undefined ? {} : { NEBURYX_PROFILE: profile }) }, run.io);
    return { run, result };
  }

  it('starts as before with no profile and no ai section', async () => {
    const { run, result } = await started(undefined, undefined, 'none');
    expect(result.exitCode).toBe(0);
    expect(run.errors).toEqual([]);
    if (result.exitCode === 0) await result.app.close();
  });

  it('refuses the enterprise profile without ai.preview, naming both and listening on nothing', async () => {
    const { run, result } = await started('enterprise', undefined, 'profile-only');
    expect(result).toEqual({ exitCode: 1 });
    expect(run.errors.join('')).toBe('invalid configuration: NEBURYX_PROFILE=enterprise is set but ai.preview: true is not set in the mapping file; set both or neither\n');
  });

  it('refuses ai.preview without the enterprise profile, naming both and listening on nothing', async () => {
    const { run, result } = await started(undefined, { preview: true }, 'preview-only');
    expect(result).toEqual({ exitCode: 1 });
    expect(run.errors.join('')).toBe('invalid configuration: ai.preview: true is set in the mapping file but NEBURYX_PROFILE=enterprise is not set; set both or neither\n');
  });

  it('refuses an unknown profile value naming the key and not the value', async () => {
    const { run, result } = await started('preview', undefined, 'bad-profile');
    expect(result).toEqual({ exitCode: 1 });
    expect(run.errors.join('')).toBe('invalid configuration: NEBURYX_PROFILE\n');
  });

  it('refuses an ai section with a key it does not have through the mapping diagnostics', async () => {
    const { run, result } = await started(undefined, { properties: ['x'] }, 'bad-ai');
    expect(result).toEqual({ exitCode: 1 });
    expect(run.errors.join('')).toContain('ai');
  });
});

describe('the enterprise extension at start', () => {
  const folder = mkdtempSync(join(tmpdir(), 'extension-start-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const previewFile = join(folder, 'preview.yaml');
  writeFileSync(previewFile, stringify({ sources: [], ai: { preview: true } }));
  const offFile = join(folder, 'off.yaml');
  writeFileSync(offFile, stringify({ sources: [] }));

  const statusSchema = z.strictObject({ ok: z.literal(true) });
  const route = (overrides: Partial<ExtensionRoute> = {}): ExtensionRoute => ({
    method: 'GET',
    url: '/v1/fake/status',
    permission: 'principal',
    responseSchema: statusSchema,
    handler: async () => ({ ok: true }),
    ...overrides,
  });
  const extensionWith = (...routes: ExtensionRoute[]): ProfileExtension => ({ name: 'fake', routeGroups: [{ routes }] });
  const ON = { ...DATABASE_ENV, NEBURYX_CONFIG: previewFile, NEBURYX_PROFILE: 'enterprise' };
  const OFF = { ...DATABASE_ENV, NEBURYX_CONFIG: offFile };

  function run(extension: () => Promise<ProfileExtension>) {
    const lines: string[] = [];
    const calls = { loads: 0 };
    const loader: ExtensionLoader = { load: () => (calls.loads++, extension()) };
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    return { ...io({ portOverride: 0, logger, extensionLoader: loader }), lines, calls };
  }

  it('hands the gate the Ask folder of the extension, read at each run, so a file query reaches the executor with the folder text; an extension with no folder gives none', async () => {
    const text = 'MATCH (p:Person {id: $id}) RETURN p';
    const intent: AskIntent = { name: 'who', parameters: ['id'], kind: 'query', query: { text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') } };
    const folder: AskFolder = { sourceIds: ['alpha'], source: () => undefined, intent: (sourceId, name) => (sourceId === 'alpha' && name === 'who' ? intent : undefined) };
    for (const withFolder of [true, false]) {
      const opened: SourceGateOptions[] = [];
      const extension: ProfileExtension = { ...extensionWith(route()), ...(withFolder ? { askFolder: () => folder } : {}) };
      const rig = run(() => Promise.resolve(extension));
      const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [] }));
      const openSourceGate = (options: SourceGateOptions): SourceGate => {
        opened.push(options);
        const parts = assembleGate({ mapping: mappingOf(sourceWith('alpha')), seams: communitySeams(), executor, logger: { warn: () => undefined }, ...(options.fileQueries === undefined ? {} : { fileQueries: options.fileQueries }) });
        return { ...parts, close: () => Promise.resolve() };
      };
      const result = await start(ON, { ...rig.io, openSourceGate });
      expect(result.exitCode).toBe(0);
      if (result.exitCode !== 0) return;
      const [gateOptions] = opened;
      expect(gateOptions?.fileQueries === undefined).toBe(!withFolder);
      const parts = openSourceGate(gateOptions ?? ({} as SourceGateOptions));
      const outcome = await parts.gate.fileQuery({ traceId: 'tr-start', principal: LOCAL_PRINCIPAL, sourceId: 'alpha', intent: 'who', values: { id: 'x' } }).then(() => 'ran', (error: { details?: { reason?: string } }) => error.details?.reason);
      if (withFolder) {
        expect(outcome).toBe('ran');
        expect(executor.calls.at(-1)?.cypher).toBe(text);
      } else {
        expect(outcome).toBe('file-query-intent');
      }
      await result.app.close();
    }
  });

  it('hands the extension a signature made with the key derived from the cursor key that signs cursors', async () => {
    const material = Buffer.alloc(32, 7);
    let seen: Parameters<ExtensionRoute['handler']>[0] | undefined;
    const rig = run(async () => extensionWith(route({ handler: async (request) => ((seen = request), { ok: true }) })));
    const result = await start({ ...ON, NEBURYX_CURSOR_KEY: material.toString('base64') }, rig.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    await result.app.inject({ url: '/v1/fake/status' });
    expect(seen?.signText?.('a text')).toBe(createSigner(deriveSigningKey(material))('a text'));
    await result.app.close();
  });

  it('never calls the loader and mounts nothing when the switch is off', async () => {
    const rig = run(async () => extensionWith(route()));
    const result = await start({ ...OFF, NEBURYX_AGENT_ENABLED: 'off' }, rig.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    expect(rig.calls.loads).toBe(0);
    expect((await result.app.inject({ url: '/v1/fake/status' })).statusCode).toBe(404);
    expect(registeredRoutesOf(result.app).some((entry) => entry.url.startsWith('/v1/fake'))).toBe(false);
    expect(rig.lines.some((line) => line.includes('profile.extension_loaded'))).toBe(false);
    expect((await result.app.inject({ url: '/v1/me' })).json()).toMatchObject({ edition: 'community' });
    await result.app.close();
  });

  it('loads the extension and serves its route with the declared permission when the switch is on', async () => {
    const rig = run(async () => extensionWith(route()));
    const result = await start(ON, rig.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    expect(rig.calls.loads).toBe(1);
    const answer = await result.app.inject({ url: '/v1/fake/status' });
    expect([answer.statusCode, answer.json()]).toEqual([200, { ok: true }]);
    expect(registeredRoutesOf(result.app).find((entry) => entry.url === '/v1/fake/status')).toMatchObject({ method: 'GET', permission: 'principal' });
    expect(routesWithoutPermission(registeredRoutesOf(result.app))).toEqual([]);
    expect(rig.lines.filter((line) => line.includes('profile.extension_loaded'))).toHaveLength(1);
    expect((await result.app.inject({ url: '/v1/me' })).json()).toMatchObject({ edition: 'enterprise' });
    await result.app.close();
  });

  it('exits 1 when the switch is on and the build has no enterprise code, listening on nothing', async () => {
    clearRegisteredExtension();
    const rig = io({ portOverride: 0 });
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    expect(rig.errors.join('')).toBe(`${NO_EXTENSION_MESSAGE}\n`);
  });

  it('exits 1 without the cause of a loader that fails, listening on nothing', async () => {
    const rig = run(async () => {
      throw new Error('cannot find /secret/place/extension.js');
    });
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    expect(rig.errors.join('')).toBe(`${EXTENSION_LOAD_FAILED_MESSAGE}\n`);
  });

  it.each([['a missing permission', undefined], ['an unknown permission', 'admin'], ['the public permission', 'public']])('exits 1 naming the route that has %s', async (_name, permission) => {
    const rig = run(async () => extensionWith(route({ permission: permission as never })));
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    expect(rig.errors.join('')).toBe('the enterprise route GET /v1/fake/status does not declare the principal permission\n');
  });

  it('exits 1 naming a route with a method other than GET or POST', async () => {
    const rig = run(async () => extensionWith(route({ method: 'DELETE' as never })));
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    expect(rig.errors.join('')).toBe('the enterprise route DELETE /v1/fake/status has a method other than GET or POST\n');
  });

  it.each([
    ['a POST route without a request schema', route({ method: 'POST' }), 'the enterprise route POST /v1/fake/status has no request schema\n'],
    ['a GET route with a request schema', route({ requestSchema: statusSchema }), 'the enterprise route GET /v1/fake/status has a request schema but is not a POST\n'],
  ])('exits 1 naming %s', async (_name, declared, message) => {
    const rig = run(async () => extensionWith(declared));
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    expect(rig.errors.join('')).toBe(message);
  });

  it.each(['/', '/healthz', '/readyz', '/v1', '/fake/status'])('exits 1 naming a route at %s, which is outside /v1/', async (url) => {
    const rig = run(async () => extensionWith(route({ url })));
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    expect(rig.errors.join('')).toBe(`the enterprise route GET ${url} is outside /v1/\n`);
  });

  it('logs the code of a loader failure and nothing else of it', async () => {
    const rig = run(async () => {
      throw Object.assign(new Error('cannot find /secret/place/extension.js'), { code: 'ERR_MODULE_NOT_FOUND' });
    });
    expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
    const failed = rig.lines.filter((line) => line.includes('profile.extension_load_failed'));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('ERR_MODULE_NOT_FOUND');
    expect(rig.lines.join('')).not.toContain('/secret/place');
  });

  it('answers INTERNAL_ERROR, and logs no body, when a reply does not match its schema', async () => {
    const rig = run(async () => extensionWith(route({ handler: async () => ({ ok: false, secret: 'SENTINEL-VALUE' }) })));
    const result = await start(ON, rig.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    const answer = await result.app.inject({ url: '/v1/fake/status' });
    expect(answer.statusCode).toBe(500);
    expect(answer.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(answer.body).not.toContain('SENTINEL-VALUE');
    expect(rig.lines.join('')).not.toContain('SENTINEL-VALUE');
    await result.app.close();
  });

  describe('handing the logger to the extension', () => {
    it('hands the API logger over before configure is called, so a line it writes has the API log shape', async () => {
      const order: string[] = [];
      const rig = run(async () => ({
        ...extensionWith(route()),
        attachLogger: (logger) => {
          order.push('attachLogger');
          logger.warn({ event: 'ai.provider_failure', code: 'rejected' }, 'a model call failed');
        },
        configure: async () => (order.push('configure'), { ok: true as const }),
      }));
      const result = await start(ON, rig.io);
      expect(result.exitCode).toBe(0);
      if (result.exitCode !== 0) return;
      expect(order).toEqual(['attachLogger', 'configure']);
      const line = JSON.parse(rig.lines.find((entry) => entry.includes('ai.provider_failure')) ?? '{}') as Record<string, unknown>;
      expect(line).toMatchObject({ level: 40, event: 'ai.provider_failure', code: 'rejected', msg: 'a model call failed' });
      expect(typeof line.time).toBe('number');
      await result.app.close();
    });

    it('loads and serves an extension that has no logger hook exactly as before', async () => {
      const rig = run(async () => extensionWith(route()));
      const result = await start(ON, rig.io);
      expect(result.exitCode).toBe(0);
      if (result.exitCode !== 0) return;
      expect((await result.app.inject({ url: '/v1/fake/status' })).statusCode).toBe(200);
      await result.app.close();
    });

    it('exits 1, logging only the code of the failure, when the logger hook throws', async () => {
      const rig = run(async () => ({
        ...extensionWith(route()),
        attachLogger: () => {
          throw Object.assign(new Error('cannot use /secret/place'), { code: 'ERR_HOOK' });
        },
      }));
      expect(await start(ON, rig.io)).toEqual({ exitCode: 1 });
      expect(rig.errors.join('')).toBe(`${EXTENSION_LOGGER_FAILED_MESSAGE}\n`);
      const failed = rig.lines.filter((line) => line.includes('profile.extension_logger_failed'));
      expect(failed).toHaveLength(1);
      expect(failed[0]).toContain('ERR_HOOK');
      expect(rig.lines.join('')).not.toContain('/secret/place');
    });
  });

  describe('configuring the extension', () => {
    const aiFile = join(folder, 'ai.yaml');
    const AI = { preview: true };
    writeFileSync(aiFile, stringify({ sources: [], ai: AI }));
    const CONFIGURED = { ...DATABASE_ENV, NEBURYX_CONFIG: aiFile, NEBURYX_PROFILE: 'enterprise' };

    function configuring(configure: NonNullable<ProfileExtension['configure']>) {
      const events: string[] = [];
      const calls: { settings: unknown; env: unknown; context: unknown }[] = [];
      const extension: ProfileExtension = { ...extensionWith(route()), configure: async (settings, env, context) => (events.push('configure'), calls.push({ settings, env, context }), configure(settings, env, context)) };
      const lines: string[] = [];
      const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
      const base = io({ portOverride: 0, logger, extensionLoader: { load: async () => extension } });
      const opened: StartIo['openStore'] = () => (events.push('open-store'), memoryAppStore());
      return { ...base, io: { ...base.io, openStore: opened }, events, calls, lines };
    }

    it('calls configure once, with the settings, the environment and the source ids, before the store is opened', async () => {
      const rig = configuring(async () => ({ ok: true }));
      const result = await start({ ...CONFIGURED, NEBURYX_AGENT_ENABLED: 'off' }, rig.io);
      expect(result.exitCode).toBe(0);
      expect(rig.events).toEqual(['configure', 'open-store']);
      expect(rig.calls).toEqual([{ settings: AI, env: { ...CONFIGURED, NEBURYX_AGENT_ENABLED: 'off' }, context: { sourceIds: [], budgets: {}, typeDescriptions: {}, features: { ask: true, summary: true, assistant: false } } }]);
      if (result.exitCode === 0) await result.app.close();
    });

    it('hands the extension the evidence pack period when it is set, and nothing about retention when it is not', async () => {
      const withPeriod = join(folder, 'retention-set.yaml');
      writeFileSync(withPeriod, stringify({ sources: [], ai: AI, retention: { evidence_packs_days: 90, exports_days: 3 } }));
      const set = configuring(async () => ({ ok: true }));
      const first = await start({ ...CONFIGURED, NEBURYX_CONFIG: withPeriod, NEBURYX_AGENT_ENABLED: 'off' }, set.io);
      expect(first.exitCode).toBe(0);
      expect(set.calls.map((call) => (call.context as { retention?: unknown }).retention)).toEqual([{ evidencePacksDays: 90 }]);
      if (first.exitCode === 0) await first.app.close();
      const unset = configuring(async () => ({ ok: true }));
      const second = await start({ ...CONFIGURED, NEBURYX_AGENT_ENABLED: 'off' }, unset.io);
      expect(second.exitCode).toBe(0);
      expect(unset.calls.map((call) => Object.keys(call.context as object))).toEqual([expect.not.arrayContaining(['retention'])]);
      if (second.exitCode === 0) await second.app.close();
    });

    it.each([['zero', 0], ['one past the cap', 36501], ['a word', 'ninety']])('refuses to start naming the key and not the value when evidence_packs_days is %s, before the extension is configured', async (name, value) => {
      const bad = join(folder, `retention-bad-${name.replaceAll(' ', '-')}.yaml`);
      writeFileSync(bad, stringify({ sources: [], ai: AI, retention: { evidence_packs_days: value } }));
      const rig = configuring(async () => ({ ok: true }));
      const result = await start({ ...CONFIGURED, NEBURYX_CONFIG: bad, NEBURYX_AGENT_ENABLED: 'off' }, rig.io);
      expect(result.exitCode).not.toBe(0);
      expect(rig.events).toEqual([]);
      expect(rig.errors.join('')).toContain('retention.evidence_packs_days');
      expect(rig.errors.join('').replace(bad, '')).not.toContain(String(value));
    });

    it('logs each warning of a successful configure at warn level with its event name, and goes on', async () => {
      const rig = configuring(async () => ({ ok: true, warnings: [{ event: 'ai.example_warning', message: 'a warning of the configure step' }] }));
      const result = await start(CONFIGURED, rig.io);
      expect(result.exitCode).toBe(0);
      const warned = rig.lines.filter((line) => line.includes('ai.example_warning'));
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('"level":40');
      expect(warned[0]).toContain('a warning of the configure step');
      if (result.exitCode === 0) await result.app.close();
    });

    it('logs nothing of the kind when there are no warnings', async () => {
      const rig = configuring(async () => ({ ok: true }));
      const result = await start(CONFIGURED, rig.io);
      expect(rig.lines.filter((line) => line.includes('ai.example_warning'))).toEqual([]);
      if (result.exitCode === 0) await result.app.close();
    });

    it('writes every problem on a line of its own and exits 1 without opening the store', async () => {
      const rig = configuring(async () => ({ ok: false, problems: ['NEBURYX_ASK_MAPPING_FOLDER is required when the AI preview is on', 'NEBURYX_ASK_API_KEY or NEBURYX_ASK_API_KEY_FILE is required when the AI preview is on'] }));
      expect(await start(CONFIGURED, rig.io)).toEqual({ exitCode: 1 });
      expect(rig.errors.join('')).toBe('invalid configuration: NEBURYX_ASK_MAPPING_FOLDER is required when the AI preview is on\ninvalid configuration: NEBURYX_ASK_API_KEY or NEBURYX_ASK_API_KEY_FILE is required when the AI preview is on\n');
      expect(rig.events).toEqual(['configure']);
    });

    it('exits 1 with a fixed message, naming no error, path or file content, when configure throws', async () => {
      const rig = configuring(async () => {
        throw Object.assign(new Error('EACCES: /secret/place/prompt.txt SENTINEL-CONTENT'), { code: 'EACCES' });
      });
      expect(await start(CONFIGURED, rig.io)).toEqual({ exitCode: 1 });
      expect(rig.errors.join('')).toBe(`${EXTENSION_CONFIGURE_FAILED_MESSAGE}\n`);
      expect(rig.events).toEqual(['configure']);
      const failed = rig.lines.filter((line) => line.includes('profile.extension_configure_failed'));
      expect(failed).toHaveLength(1);
      expect(failed[0]).toContain('EACCES');
      expect(rig.lines.join('')).not.toContain('SENTINEL-CONTENT');
    });

    it('exits 1 naming the share setting and never its value when a provider is configured and the value is bad', async () => {
      const rig = configuring(async () => ({ ok: true }));
      expect(await start({ ...CONFIGURED, NEBURYX_AI_MAX_SLOT_SHARE: 'SENTINEL-SHARE' }, rig.io)).toEqual({ exitCode: 1 });
      expect(rig.errors.join('')).toBe('invalid configuration: NEBURYX_AI_MAX_SLOT_SHARE must be a number above 0 and up to 1\n');
      expect(rig.events).toEqual(['configure']);
    });

    it('starts with a good share setting when a provider is configured', async () => {
      const rig = configuring(async () => ({ ok: true }));
      const result = await start({ ...CONFIGURED, NEBURYX_AI_MAX_SLOT_SHARE: '0.25' }, rig.io);
      expect(result.exitCode).toBe(0);
      if (result.exitCode === 0) await result.app.close();
    });

    it('ignores a bad share setting when the switch is off and no provider is configured', async () => {
      const off = join(folder, 'off-bad-share.yaml');
      writeFileSync(off, stringify({ sources: [], ai: { preview: false } }));
      const rig = configuring(async () => ({ ok: true }));
      const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: off, NEBURYX_AI_MAX_SLOT_SHARE: 'SENTINEL-SHARE', NEBURYX_AGENT_ENABLED: 'off' }, rig.io);
      expect(result.exitCode).toBe(0);
      expect(rig.errors.join('')).toBe('');
      if (result.exitCode === 0) await result.app.close();
    });

    it('never loads the extension or calls configure when the switch is off and no provider key is given, whatever other Ask variables the environment has', async () => {
      const offWithFolder = join(folder, 'off-with-folder.yaml');
      writeFileSync(offWithFolder, stringify({ sources: [], ai: { preview: false } }));
      const rig = configuring(async () => ({ ok: true }));
      const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: offWithFolder, NEBURYX_ASK_MAPPING_FOLDER: '/tmp/ask-folder-not-read', NEBURYX_ASK_ENABLED: 'SENTINEL', NEBURYX_AGENT_ENABLED: 'off' }, rig.io);
      expect(result.exitCode).toBe(0);
      expect(rig.events).toEqual(['open-store']);
      if (result.exitCode === 0) await result.app.close();
    });

    describe('where a provider is configured', () => {
      const KEY_ONLY = { ...DATABASE_ENV, NEBURYX_ASK_API_KEY: 'not-a-real-key' };

      function withCalls(extra: Partial<ProfileExtension> = {}) {
        const calls: string[] = [];
        const configured: { features?: { ask: boolean; summary: boolean; assistant: boolean } }[] = [];
        const mounted = { sink: { record: async () => undefined }, close: async () => undefined };
        const extension: ProfileExtension = {
          ...extensionWith(route()),
          configure: async (_settings, _env, context) => (calls.push('configure'), configured.push({ ...(context.features === undefined ? {} : { features: context.features }) }), { ok: true }),
          openStores: () => (calls.push('sink'), mounted),
          ...extra,
        };
        const base = io({ portOverride: 0, extensionLoader: { load: async () => (calls.push('load'), extension) } });
        const seams: SourceGateOptions['seams'][] = [];
        const openSourceGate = (options: SourceGateOptions): SourceGate => {
          seams.push(options.seams);
          return createSourceGate(options);
        };
        return { io: { ...base.io, openSourceGate }, calls, configured, seams, mounted, errors: base.errors };
      }

      it('loads, configures and mounts the extension with a key alone, with both features on, and reports the Community edition', async () => {
        const rig = withCalls();
        const result = await start(KEY_ONLY, rig.io);
        expect(result.exitCode).toBe(0);
        expect(rig.calls).toEqual(['load', 'configure', 'sink']);
        expect(rig.configured).toEqual([{ features: { ask: true, summary: true, assistant: true } }]);
        expect(rig.seams[0]?.audit).not.toBe(rig.mounted.sink);
        if (result.exitCode === 0) {
          const me = await result.app.inject({ method: 'GET', url: '/v1/me' });
          expect(me.json().edition).toBe('community');
          await result.app.close();
        }
      });

      it('answers the question and the summary routes of the real extension, refusing neither as a preview that is off', async () => {
        const extension = createEnterpriseExtension({ runStore: () => ({ record: async () => undefined, close: async () => undefined }), summaryRunStore: () => createMemorySummaryRunStore() });
        const base = io({ portOverride: 0, extensionLoader: { load: async () => extension } });
        const config = join(folder, 'one-source.yaml');
        writeFileSync(config, fileOf(baseSource({ id: 'alpha' })));
        const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: config, NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['alpha']) }, base.io);
        expect(base.errors.join('')).toBe('');
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        const post = (url: string, payload: unknown) => result.app.inject({ method: 'POST', url, payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });
        const ask = await post('/v1/ask', { sourceId: 'nowhere', question: 'anything' });
        expect([ask.statusCode, ask.json().error.code]).toEqual([404, 'NOT_FOUND']);
        const summary = await post('/v1/summary', {});
        expect(summary.statusCode).toBe(400);
        expect(JSON.stringify([ask.json(), summary.json()])).not.toContain('ai-off');
        await result.app.close();
      });

      describe('the analysis settings of the real extension', () => {
        const ASSISTANT_ONLY = { ...KEY_ONLY, NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off' };
        const startReal = async (env: Record<string, string>) => {
          const extension = createEnterpriseExtension({ runStore: () => ({ record: async () => undefined, close: async () => undefined }), summaryRunStore: () => createMemorySummaryRunStore() });
          const base = io({ portOverride: 0, extensionLoader: { load: async () => extension } });
          const result = await start(env, base.io);
          if (result.exitCode === 0) await result.app.close();
          return { exitCode: result.exitCode, errors: base.errors.join('') };
        };

        it.each([
          ['a limit above its ceiling', 'NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS', '987654321'],
          ['a worker count that is not a whole number', 'NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS', '2.75'],
        ])('stops start-up with the Assistant on and %s, naming the setting and never the value', async (_case, variable, value) => {
          const refused = await startReal({ ...ASSISTANT_ONLY, [variable]: value });
          expect(refused.exitCode).not.toBe(0);
          expect(refused.errors).toContain(variable);
          expect(refused.errors).not.toContain(value);
        });

        it('starts with the Assistant on and the analysis settings in range, and does not read them with the Assistant and the agent off', async () => {
          expect(await startReal({ ...ASSISTANT_ONLY, NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS: '50', NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS: '2' })).toEqual({ exitCode: 0, errors: '' });
          const out = { ...KEY_ONLY, NEBURYX_ASK_ENABLED: 'off', NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS: '987654321', NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS: '2.75' };
          expect(await startReal({ ...out, NEBURYX_AGENT_ENABLED: 'off' })).toEqual({ exitCode: 0, errors: '' });
          // the agent, on unless switched off, runs the same analysis and reads them by the same rule: start-up stops naming each setting and no value
          const refused = await startReal(out);
          expect(refused.exitCode).not.toBe(0);
          expect(refused.errors).toContain('NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS');
          expect(refused.errors).toContain('NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS');
          expect(refused.errors).not.toContain('987654321');
          expect(refused.errors).not.toContain('2.75');
        });
      });

      it('tells the extension the assistant is off when no provider is configured, so its settings are not read, with the old switch on', async () => {
        const rig = withCalls();
        const result = await start({ ...CONFIGURED, NEBURYX_ASSISTANT_MAX_CALLS: 'SENTINEL-CALLS' }, rig.io);
        expect(result.exitCode).toBe(0);
        expect(rig.configured).toEqual([{ features: { ask: true, summary: true, assistant: false } }]);
        if (result.exitCode === 0) await result.app.close();
      });

      it('writes the events of the extension\'s own routes to the built-in audit store with a key alone, and the read audit of the gate is that store, never the queue', async () => {
        const store = createMemoryAuditStore();
        const mounted = { sink: { record: async () => undefined }, close: async () => undefined };
        const probe: ExtensionRoute = { method: 'GET', url: '/v1/probe-audit', permission: 'principal', responseSchema: z.unknown(), handler: async (request) => (await request.audit.record({ actorId: request.principalId, actorRole: request.principalRole, action: 'probe.event', result: 'success', traceId: request.traceId }), 'ok') };
        const rig = withCalls({ ...extensionWith(probe), openStores: () => mounted });
        const result = await start(KEY_ONLY, { ...rig.io, openAuditStore: () => store });
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        expect((await result.app.inject({ url: '/v1/probe-audit' })).statusCode).toBe(200);
        await vi.waitFor(() => expect(store.events.map((event) => event.action)).toEqual(['probe.event']));
        expect(rig.seams[0]?.audit).not.toBe(store.sink);
        await result.app.close();
      });

      it('queues the events of the extension\'s own routes: the route is answered before a held store is released, and refuses a bad audit setting at start-up', async () => {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const store = createMemoryAuditStore();
        const slowSink = { record: async (event: AuditEvent) => (await held, store.sink.record(event)) };
        const slow = { ...store, sink: slowSink, ordinary: slowSink };
        const probe: ExtensionRoute = { method: 'GET', url: '/v1/probe-audit', permission: 'principal', responseSchema: z.unknown(), handler: async (request) => (await request.audit.record({ actorId: request.principalId, actorRole: request.principalRole, action: 'probe.event', result: 'success', traceId: request.traceId }), 'ok') };
        const rig = withCalls({ ...extensionWith(probe) });
        const result = await start(KEY_ONLY, { ...rig.io, openAuditStore: () => slow });
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        expect((await result.app.inject({ url: '/v1/probe-audit' })).statusCode).toBe(200);
        expect(store.events).toEqual([]);
        release();
        await vi.waitFor(() => expect(store.events.map((event) => event.action)).toEqual(['probe.event']));
        await result.app.close();
        const refused = withCalls();
        const refusal = await start({ ...KEY_ONLY, NEBURYX_AUDIT_QUEUE_SIZE: '0' }, refused.io);
        expect(refusal.exitCode).not.toBe(0);
        expect(refused.errors.join('\n')).toContain('NEBURYX_AUDIT_QUEUE_SIZE');
      });

      it('hands the extension the queued audit sink and a queue for its run records, which writes a record after the caller has gone on and counts it in /readyz', async () => {
        let queue: { enqueue(job: { ids: Record<string, string>; write(): Promise<void> }): void } | undefined;
        let handed: unknown;
        const mounted = { sink: { record: async () => undefined }, close: async () => undefined };
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const written: string[] = [];
        const rig = withCalls({
          openStores: () => mounted,
          attachAudit: (sink) => {
            handed = sink;
          },
          attachRecordQueue: (attached) => {
            queue = attached;
          },
        });
        const result = await start(KEY_ONLY, rig.io);
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        expect(handed).toBeDefined();
        queue?.enqueue({ ids: { runId: 'r-1' }, write: async () => (await held, void written.push('r-1')) });
        expect(written).toEqual([]);
        expect((await result.app.inject({ url: '/readyz' })).json().audit).toMatchObject({ queued: 1 });
        release();
        await vi.waitFor(() => expect(written).toEqual(['r-1']));
        await vi.waitFor(async () => expect((await result.app.inject({ url: '/readyz' })).json().audit).toMatchObject({ written: 1, queued: 0 }));
        await result.app.close();
      });

      it('hands the extension the durable audit writer: a record resolves only once the store has the row, and rejects when the store refuses it, and the queued sink is another object', async () => {
        let durable: { record(event: AuditEvent): Promise<void> } | undefined;
        let queued: unknown;
        const store = createMemoryAuditStore();
        const rig = withCalls({ attachAudit: (sink) => void (queued = sink), attachDurableAudit: (writer) => void (durable = writer) });
        const result = await start(KEY_ONLY, { ...rig.io, openAuditStore: () => store });
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        expect(durable).toBeDefined();
        expect(durable).not.toBe(queued);
        const event: AuditEvent = { actorId: 'u', actorRole: 'investigator', action: 'ext.read', result: 'success', traceId: 't-1' };
        await durable?.record(event);
        expect(store.events.map((stored) => stored.action)).toEqual(['ext.read']);
        store.failWrites = true;
        await expect(durable?.record({ ...event, traceId: 't-2' })).rejects.toThrow();
        expect(store.events).toHaveLength(1);
        await result.app.close();
      });

      it('counts the writes of the durable writer in the audit figures of /readyz, and keeps /readyz ready while the writer refuses every write', async () => {
        const store = createMemoryAuditStore();
        const rig = withCalls();
        const result = await start(KEY_ONLY, { ...rig.io, openAuditStore: () => store });
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        const before = (await result.app.inject({ url: '/readyz' })).json().audit;
        await store.sink.record({ actorId: 'u', actorRole: 'investigator', action: 'entity.load', result: 'success', traceId: 't-1' });
        store.failWrites = true;
        await store.sink.record({ actorId: 'u', actorRole: 'investigator', action: 'entity.load', result: 'success', traceId: 't-2' }).catch(() => undefined);
        const response = await result.app.inject({ url: '/readyz' });
        expect(response.statusCode).toBe(200);
        expect(response.json().status).toBe('ready');
        expect(response.json().audit).toMatchObject({ written: before.written + 1, failed: before.failed + 1 });
        await result.app.close();
      });

      it('gives the audit store a hook that logs each refused write once as audit.write_refused, with the ids and code it is handed and nothing else', async () => {
        let context: AuditSinkContext | undefined;
        const lines: string[] = [];
        const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
        const rig = withCalls();
        const result = await start(KEY_ONLY, { ...rig.io, logger, openAuditStore: (given) => ((context = given), createMemoryAuditStore()) });
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        context?.onWriteRefused?.({ action: 'entity.load', result: 'success', traceId: 't-9', actorId: 'u', code: 'AUDIT_WRITE_FAILED' });
        const refused = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line['event'] === 'audit.write_refused');
        expect(refused).toHaveLength(1);
        expect(refused[0]).toMatchObject({ level: 40, action: 'entity.load', result: 'success', traceId: 't-9', actorId: 'u', code: 'AUDIT_WRITE_FAILED' });
        await result.app.close();
      });

      it('keeps the stored run records off stdout when stdout is a sink: they go to their own store through their own queue, and neither their text nor their failure text reaches stdout or a log line', async () => {
        const written: string[] = [];
        const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((text: string, done?: (error?: Error | null) => void) => (written.push(String(text)), done?.(null), true)) as never);
        try {
          let queue: { enqueue(job: { ids: Record<string, string>; write(): Promise<void> }): void } | undefined;
          const mounted = { sink: { record: async () => undefined }, close: async () => undefined };
          const rig = withCalls({ openStores: () => mounted, attachRecordQueue: (attached) => void (queue = attached) });
          const result = await start({ ...KEY_ONLY, NEBURYX_AUDIT_SINKS: 'postgres,stdout', NEBURYX_AUDIT_RETRY_LIMIT: '0' }, rig.io);
          expect(result.exitCode).toBe(0);
          if (result.exitCode !== 0) return;
          queue?.enqueue({ ids: { runId: 'r-1' }, write: async () => Promise.reject(new Error('CANARY-RUN-TEXT')) });
          await vi.waitFor(async () => expect((await result.app.inject({ url: '/readyz' })).json().audit).toMatchObject({ failed: 1 }));
          expect(written.join('')).not.toContain('CANARY-RUN-TEXT');
          expect(rig.errors.join('')).not.toContain('CANARY-RUN-TEXT');
          await result.app.close();
        } finally {
          spy.mockRestore();
        }
      });

      it('gives the store of the audit events and run records the write limit of the queue as its own statement and query time limit, and the pattern history the same', async () => {
        const seen: { statementTimeoutMs: number; queryTimeoutMs: number }[] = [];
        const mounted = { sink: { record: async () => undefined }, close: async () => undefined };
        const rig = withCalls({
          openStores: (context) => (seen.push({ statementTimeoutMs: context.statementTimeoutMs, queryTimeoutMs: context.queryTimeoutMs }), mounted),
        });
        const result = await start({ ...KEY_ONLY, NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '250' }, rig.io);
        expect(result.exitCode).toBe(0);
        expect(seen).toEqual([{ statementTimeoutMs: 250, queryTimeoutMs: 250 }]);
        if (result.exitCode === 0) await result.app.close();
      });

      it('counts a key file as a provider', async () => {
        const rig = withCalls();
        const result = await start({ ...DATABASE_ENV, NEBURYX_ASK_API_KEY_FILE: '/run/not-read' }, rig.io);
        expect(result.exitCode).toBe(0);
        expect(rig.calls).toContain('load');
        if (result.exitCode === 0) await result.app.close();
      });

      it('loads the extension for the assistant alone, with no Enterprise profile and no preview switch', async () => {
        const rig = withCalls();
        const result = await start({ ...KEY_ONLY, NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off' }, rig.io);
        expect(result.exitCode).toBe(0);
        expect(rig.calls).toEqual(['load', 'configure', 'sink']);
        expect(rig.configured).toEqual([{ features: { ask: false, summary: false, assistant: true } }]);
        if (result.exitCode === 0) await result.app.close();
      });

      it('hands the extension the features that are off, and loads nothing with all three off', async () => {
        const askOff = withCalls();
        const first = await start({ ...KEY_ONLY, NEBURYX_ASK_ENABLED: 'off' }, askOff.io);
        expect(first.exitCode).toBe(0);
        expect(askOff.configured).toEqual([{ features: { ask: false, summary: true, assistant: true } }]);
        if (first.exitCode === 0) await first.app.close();
        const bothOff = withCalls();
        const second = await start({ ...KEY_ONLY, NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off', NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_AGENT_ENABLED: 'off' }, bothOff.io);
        expect(second.exitCode).toBe(0);
        expect(bothOff.calls).toEqual([]);
        if (second.exitCode === 0) {
          const answer = await second.app.inject({ method: 'POST', url: '/v1/assistant/turns', payload: {} });
          expect([answer.statusCode, answer.json().error.code, answer.json().error.details]).toEqual([403, 'ACCESS_DENIED', { reason: 'ai-off' }]);
          await second.app.close();
        }
      });

      it('stops at a bad flag value naming the setting and never the value, and ignores it with no provider', async () => {
        const rig = withCalls();
        expect(await start({ ...KEY_ONLY, NEBURYX_SUMMARY_ENABLED: 'SENTINEL-FLAG' }, rig.io)).toEqual({ exitCode: 1 });
        expect(rig.errors.join('')).toBe('invalid configuration: NEBURYX_SUMMARY_ENABLED must be on or off\n');
        expect(rig.calls).toEqual([]);
        const none = withCalls();
        const result = await start({ ...DATABASE_ENV, NEBURYX_SUMMARY_ENABLED: 'SENTINEL-FLAG', NEBURYX_AGENT_ENABLED: 'off' }, none.io);
        expect(result.exitCode).toBe(0);
        expect(none.calls).toEqual([]);
        if (result.exitCode === 0) await result.app.close();
      });

      it('stops when a key is set and the build carries no AI code', async () => {
        const base = io({ portOverride: 0, extensionLoader: undefined });
        expect(await start(KEY_ONLY, base.io)).toEqual({ exitCode: 1 });
        expect(base.errors.join('')).toBe('invalid configuration: an AI provider key is set but this build has no AI code\n');
      });

      it('leaves the old switch as it was beside a key: the Enterprise edition and the enterprise audit, and a feature still turns off', async () => {
        const rig = withCalls();
        const result = await start({ ...CONFIGURED, ...KEY_ONLY, NEBURYX_SUMMARY_ENABLED: 'off' }, rig.io);
        expect(result.exitCode).toBe(0);
        expect(rig.configured).toEqual([{ features: { ask: true, summary: false, assistant: true } }]);
        expect(rig.seams[0]?.audit).not.toBe(rig.mounted.sink);
        if (result.exitCode === 0) {
          expect((await result.app.inject({ method: 'GET', url: '/v1/me' })).json().edition).toBe('enterprise');
          await result.app.close();
        }
      });
    });

    it('loads no extension and creates no AI resource in the Community profile, with or without an ai section', async () => {
      const withoutAi = join(folder, 'community-no-ai.yaml');
      writeFileSync(withoutAi, stringify({ sources: [] }));
      const previewOff = join(folder, 'community-preview-off.yaml');
      writeFileSync(previewOff, stringify({ sources: [], ai: { preview: false } }));
      for (const config of [withoutAi, previewOff]) {
        const calls: string[] = [];
        const extension: ProfileExtension = { ...extensionWith(route()), configure: async () => (calls.push('configure'), { ok: true }), openStores: () => (calls.push('sink'), { close: async () => undefined }) };
        const base = io({ portOverride: 0, extensionLoader: { load: async () => (calls.push('load'), extension) } });
        const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: config, NEBURYX_AGENT_ENABLED: 'off' }, base.io);
        expect(result.exitCode).toBe(0);
        expect(calls).toEqual([]);
        if (result.exitCode === 0) await result.app.close();
      }
    });

    it('refuses the Enterprise profile with the AI preview off before loading the extension', async () => {
      const previewOff = join(folder, 'enterprise-preview-off.yaml');
      writeFileSync(previewOff, stringify({ sources: [], ai: { preview: false } }));
      const calls: string[] = [];
      const base = io({ portOverride: 0, extensionLoader: { load: async () => (calls.push('load'), extensionWith(route())) } });
      const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: previewOff, NEBURYX_PROFILE: 'enterprise' }, base.io);
      expect(result).toEqual({ exitCode: 1 });
      expect(calls).toEqual([]);
    });
  });
});

describe('start-up failures from the task list', () => {
  const noop = (): Promise<void> => Promise.resolve();

  it('exits 1 naming a task that is registered twice, before touching the database', async () => {
    const run = io({ tasks: [{ name: 'purge', run: noop }, { name: 'purge', run: noop }] });
    const result = await start({ ...DATABASE_ENV }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('invalid configuration: task purge registered twice\n');
  });

  it('exits 1 naming a task whose schedule is not a cron expression', async () => {
    const run = io({ tasks: [{ name: 'expire', run: noop, schedule: 'sometimes' }] });
    const result = await start({ ...DATABASE_ENV }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('invalid configuration: task expire has a schedule that is not a valid cron expression\n');
  });
});

describe('start-up failures', () => {
  it('exits 1 naming DATABASE_URL when it is not set', async () => {
    const run = io();
    const result = await start({}, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('invalid configuration: DATABASE_URL\n');
  });

  it.each([
    ['a folder that does not exist', join(tmpdir(), 'no-such-folder-for-web-root')],
    ['a folder without index.html', emptyRoot],
    ['a folder whose index.html is a directory', directoryIndexRoot],
    ['a folder whose index.html cannot be read', unreadableIndexRoot],
  ])('exits 1 for %s, naming the key and not the value', async (_name, folder) => {
    const run = io();
    const result = await start({ ...DATABASE_ENV, NEBURYX_WEB_ROOT: folder }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toContain('NEBURYX_WEB_ROOT');
    expect(run.errors.join('')).not.toContain(folder);
  });

  it.each([
    ['NEBURYX_PORT', '0'],
    ['NEBURYX_PORT', '65536'],
    ['NEBURYX_PORT', 'abc'],
    ['NEBURYX_PORT', '8080x'],
    ['NEBURYX_HOST', ''],
    ['NEBURYX_HOST', 'bad host'],
    ['NEBURYX_HOST', '999.1.1.1'],
    ['DATABASE_URL', ''],
    ['DATABASE_URL', 'mysql://app:secret-word@db.example.test/neburyx'],
    ['DATABASE_URL', 'postgres://app:%FF@db.example.test/neburyx'],
    ['DATABASE_URL', 'postgres://%FF/neburyx'],
  ])('exits 1 for %s=%j, naming the key and not the value', async (key, value) => {
    const run = io();
    const result = await start({ ...DATABASE_ENV, [key]: value }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toContain(key);
    if (value.length > 0) expect(run.errors.join('')).not.toContain(value);
  });
});

describe('start-up that cannot listen', () => {
  it('exits 1 naming NEBURYX_PORT when the port is in use, without the number', async () => {
    const taken = createServer();
    await new Promise<void>((done) => taken.listen(0, '127.0.0.1', done));
    const address = taken.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const run = io();
    const result = await start({ ...DATABASE_ENV, NEBURYX_PORT: String(port) }, run.io);
    taken.close();
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toContain('NEBURYX_PORT');
    expect(run.errors.join('')).not.toContain(String(port));
  });

  it('never throws for a scoped IPv6 host and never prints its value', async () => {
    const run = io({ portOverride: 0 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_HOST: 'fe80::1%lo0' }, run.io);
    if (result.exitCode === 0) await result.app.close();
    expect(run.errors.join('')).not.toContain('fe80');
  });

  it('exits 1 naming NEBURYX_HOST when the address is not this machine’s, without the value', async () => {
    const run = io({ portOverride: 0 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_HOST: '192.0.2.1' }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toContain('NEBURYX_HOST');
    expect(run.errors.join('')).not.toContain('192.0.2.1');
  });
});

describe('start-up', () => {
  it('listens on the loopback address by default', async () => {
    const run = io({ portOverride: 0 });
    const result = await start({ ...DATABASE_ENV }, run.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    const address = result.app.server.address();
    expect(address).toMatchObject({ address: '127.0.0.1' });
    await result.app.close();
  });

  it('serves a web folder given as a relative path', async () => {
    const run = io({ defaultWebRoot: emptyRoot, portOverride: 0 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_WEB_ROOT: relative(process.cwd(), webRoot) }, run.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    const response = await result.app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    await result.app.close();
  });

  it('serves the configured web folder', async () => {
    const run = io({ defaultWebRoot: emptyRoot, portOverride: 0 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_WEB_ROOT: webRoot }, run.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    const response = await result.app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    await result.app.close();
  });
});

describe('exposure warning at start-up', () => {
  function captured(): { readonly lines: string[]; readonly run: StartIo } {
    const lines: string[] = [];
    const { io: run } = io({
      logger: pino({ level: 'info' }, { write: (chunk: string) => lines.push(chunk) }),
      portOverride: 0,
      fileExists: () => false,
    });
    return { lines, run };
  }

  it('writes the warning once, before the server starts listening', async () => {
    const { lines, run } = captured();
    const result = await start({ ...DATABASE_ENV, NEBURYX_HOST: '0.0.0.0' }, run);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    await result.app.inject({ method: 'GET', url: '/' });
    await result.app.inject({ method: 'GET', url: '/' });
    const events = lines.map((line) => logLineSchema.parse(JSON.parse(line)));
    const warned = events.findIndex((line) => line.event === 'server.exposed');
    const listening = events.findIndex((line) => line.msg.startsWith('Server listening'));
    expect(events.filter((line) => line.event === 'server.exposed')).toHaveLength(1);
    expect(warned).toBeGreaterThanOrEqual(0);
    expect(warned).toBeLessThan(listening);
    await result.app.close();
  });

  it('writes no warning on the default loopback host', async () => {
    const { lines, run } = captured();
    const result = await start({ ...DATABASE_ENV }, run);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    expect(lines.join('')).not.toContain('server.exposed');
    await result.app.close();
  });

  it('writes no warning inside a container', async () => {
    const { lines, run } = captured();
    const result = await start({ ...DATABASE_ENV, NEBURYX_HOST: '0.0.0.0', NEBURYX_CONTAINER: 'true' }, run);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    expect(lines.join('')).not.toContain('server.exposed');
    await result.app.close();
  });
});

describe('the source gate at start-up', () => {
  const unusedRunner = { run: () => Promise.reject(new Error('not used')) };

  function tracked(order: string[]) {
    const opened: SourceGateOptions[] = [];
    const openSourceGate = (options: SourceGateOptions): SourceGate => {
      opened.push(options);
      return { gate: { run: unusedRunner.run, runMany: () => Promise.reject(new Error('not used')), fileQuery: () => Promise.reject(new Error('not used')) }, system: unusedRunner, indexes: { read: () => Promise.reject(new Error('not used')) }, catalog: defaultCatalog(), close: () => (order.push('gate closed'), Promise.resolve()) };
    };
    const openStore = (): AppStore => {
      const store = memoryAppStore();
      return { ...store, close: () => (order.push('store closed'), store.close()) };
    };
    return { opened, openSourceGate, openStore, openAuditStore: () => createMemoryAuditStore() };
  }

  it('builds the gate once from the mapping, the environment and the Community seams, and closes it before the store when the app closes', async () => {
    const order: string[] = [];
    const parts = tracked(order);
    const run = io({ portOverride: 0, openSourceGate: parts.openSourceGate, openStore: parts.openStore });
    const result = await start({ ...DATABASE_ENV }, run.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    expect(parts.opened).toHaveLength(1);
    expect(parts.opened[0]).toMatchObject({ mapping: { sources: [] }, env: DATABASE_ENV });
    await result.app.close();
    expect(order).toEqual(['gate closed', 'store closed']);
  });

  it('builds the gate with the read slots as its coordinator, the same the app holds, so every read of the running server waits for a slot', async () => {
    const parts = tracked([]);
    const run = io({ portOverride: 0, openSourceGate: parts.openSourceGate, openStore: parts.openStore });
    const result = await start({ ...DATABASE_ENV }, run.io);
    if (result.exitCode !== 0) throw new Error('the server did not start');
    const coordinator = parts.opened[0]?.seams.coordinator;
    expect(seamsOf(result.app).coordinator).toBe(coordinator);
    const request = { principal: LOCAL_IDENTITY.principal, sourceId: 'demo', limits: { userConcurrency: 1, sourceConcurrency: 1, queueWaitMs: 20 }, role: 'data' as const, leaseTtlMs: 60_000 };
    const first = await coordinator?.acquireRead(request);
    await expect(coordinator?.acquireRead(request)).resolves.toEqual({ status: 'busy' });
    if (first?.status === 'granted') await first.lease.release();
    await result.app.close();
  });

  it('closes the gate when the start fails after it was built', async () => {
    const order: string[] = [];
    const parts = tracked(order);
    const run = io({ portOverride: 0, openSourceGate: parts.openSourceGate, openStore: parts.openStore });
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const result = await start({ ...DATABASE_ENV }, { ...run.io, portOverride: port });
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    expect(result.exitCode).toBe(1);
    expect(parts.opened).toHaveLength(1);
    expect(order.filter((entry) => entry === 'gate closed')).toEqual(['gate closed']);
    expect(order.indexOf('gate closed')).toBeLessThan(order.indexOf('store closed'));
  });

  it('stops the start with the message of a label the gate cannot quote', async () => {
    const run = io({
      openSourceGate: () => {
        throw new SourceGateError('alpha', 'label of entity type person', 'x', 'holds a backtick, a backslash or a control character');
      },
    });
    const result = await start({ ...DATABASE_ENV }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toContain('source alpha: the label of entity type person');
  });
});

describe('the startup check in start', () => {
  const folder = mkdtempSync(join(tmpdir(), 'startup-check-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha'), sourceWith('beta')));
  const mapping = mappingOf(sourceWith('alpha'), sourceWith('beta'));
  const ENV = { ...DATABASE_ENV, NEBURYX_CONFIG: file };

  function wired(executor: TestExecutor) {
    const store = memoryAppStore();
    const closed: string[] = [];
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const parts = testSourceGate(mapping, { executor });
    return {
      store,
      closed,
      lines,
      executor,
      io: {
        logger,
        openStore: () => ({ ...store, close: () => (closed.push('store'), store.close()) }),
        openSourceGate: (): SourceGate => ({ gate: parts.gate, system: parts.system, indexes: parts.indexes, catalog: parts.catalog, close: () => (closed.push('gate'), Promise.resolve()) }),
        portOverride: 0,
      } satisfies Partial<StartIo>,
    };
  }

  const LONG_INTERVAL_MS = 60 * 60 * 1000;
  const PERSON: ExecuteOutcome = { status: 'rows', rows: [{ n: { $type: 'node', elementId: '4:fixture:1', labels: ['Person'], properties: { id: 'P-1' } } }] };
  const readPerson = (app: { inject: (request: { method: 'GET'; url: string }) => Promise<{ statusCode: number }> }) => app.inject({ method: 'GET', url: '/v1/entities/alpha/person/P-1' });
  const alphaReads = (executor: TestExecutor): string[] => executor.calls.filter((call) => call.sourceId === 'alpha' && (call.templateId === 'schema-indexes' || call.templateId === 'entity-load')).map((call) => call.templateId);

  /** A source that is down at the start, and answers once `up.on` is set; its entity read finds one person. */
  function lateSource(schema: (call: ExecuteCall) => ExecuteOutcome = fittingSchemaAnswer, hold?: Promise<void>, pingIntervalMs = 20) {
    const up = { on: false };
    const executor = serverExecutor(
      async (call) => {
        if (call.sourceId === 'alpha' && !up.on) return { status: 'unavailable', reason: 'unreachable' } as const;
        if (hold !== undefined && up.on && call.templateId === 'capabilities') await hold;
        return call.templateId === 'entity-load' ? PERSON : ({ status: 'rows', rows: [SERVER_ROW] } as const);
      },
      undefined,
      schema,
    );
    const parts = wired(executor);
    const run = io({ ...parts.io, pingIntervalMs });
    return { up, parts, run };
  }

  const down = (call: ExecuteCall) => Promise.resolve(call.sourceId === 'alpha' ? ({ status: 'unavailable', reason: 'unreachable' } as const) : ({ status: 'rows', rows: [SERVER_ROW] } as const));

  it('checks every source before the server listens, and starts although one is down', async () => {
    const parts = wired(serverExecutor(down));
    const run = io(parts.io);
    const result = await start(ENV, run.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    const events = parts.lines.map((line) => logLineSchema.parse(JSON.parse(line)));
    const checks = events.filter((line) => line.event === 'source.startup_check');
    const listening = events.findIndex((line) => line.msg.startsWith('Server listening'));
    expect(checks).toHaveLength(2);
    expect(events.findLastIndex((line) => line.event === 'source.startup_check')).toBeLessThan(listening);
    expect(parts.store.checks.map((check) => [check.report.sourceId, check.report.state, check.triggeredBy])).toEqual([['alpha', 'unavailable', null], ['beta', 'connected', null]]);
    expect((await parts.store.listSources()).map((row) => row.state)).toEqual(['unavailable', 'connected']);
    const ready = await result.app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().sources).toEqual({ reachable: 1, unreachable: 1, unknown: 0 });
    await result.app.close();
  });

  describe('with a mapping that does not fit a source', () => {
    const noTokens = (call: ExecuteCall): ExecuteOutcome => (call.sourceId === 'alpha' && call.templateId === 'schema-tokens' ? { status: 'rows', rows: [{ labels: [], types: [] }] } : fittingSchemaAnswer(call));

    it('stops before the server listens with exit 1, one line for each failing finding that names the source, and the reports already stored', async () => {
      const parts = wired(serverExecutor(undefined, undefined, noTokens));
      const run = io(parts.io);
      const result = await start(ENV, run.io);
      expect(result.exitCode).toBe(1);
      const lines = run.errors.join('').split('\n');
      expect(lines.slice(0, 3)).toEqual([
        'source alpha: Entity type "person" (label "Person"): no node carries the label',
        'source alpha: Entity type "order_line" (label "Order Line"): no node carries the label',
        'source alpha: Relationship type "KNOWS" from "person" to "person": no relationship of the type exists',
      ]);
      expect(lines.at(-2)).toBe('Fix the source, then run test-source or test it from the Sources page.');
      expect(run.errors.join('')).not.toContain('beta');
      expect(parts.store.checks.map((check) => [check.report.sourceId, check.report.outcome, check.report.state])).toEqual([['alpha', 'fail', 'unavailable'], ['beta', 'pass', 'connected']]);
      expect(parts.lines.map((line) => logLineSchema.parse(JSON.parse(line))).some((line) => line.msg.startsWith('Server listening'))).toBe(false);
      expect(parts.closed).toEqual(['gate', 'store']);
    });

    it('goes on for a warning, for checks that could not be verified, and for a source that is down', async () => {
      for (const answer of [
        (call: ExecuteCall): ExecuteOutcome => (call.templateId === 'schema-indexes' ? { status: 'unavailable', reason: 'refused' } : fittingSchemaAnswer(call)),
        (call: ExecuteCall): ExecuteOutcome => (call.templateId === 'schema-indexes' ? { status: 'rows', rows: [{ indexes: [], truncated: true }] } : fittingSchemaAnswer(call)),
      ]) {
        const parts = wired(serverExecutor(undefined, undefined, answer));
        const result = await start(ENV, io(parts.io).io);
        expect(result.exitCode).toBe(0);
        expect(parts.store.checks.map((check) => check.report.mappingChecks.status)).toEqual(['not-verified', 'not-verified']);
        if (result.exitCode === 0) await result.app.close();
      }
      const parts = wired(serverExecutor(down));
      const result = await start(ENV, io(parts.io).io);
      expect(result.exitCode).toBe(0);
      if (result.exitCode === 0) await result.app.close();
    });

    it('reads a source that was down at the start once it answers, before any check has reached it: unchecked is usable, and the read is guarded by its indexes', async () => {
      const { up, parts, run } = lateSource(fittingSchemaAnswer, undefined, LONG_INTERVAL_MS);
      const result = await start(ENV, run.io);
      if (result.exitCode !== 0) throw new Error('the API did not start');
      up.on = true;
      const response = await readPerson(result.app);
      expect(response.statusCode).toBe(200);
      expect(alphaReads(parts.executor)).toEqual(['schema-indexes', 'entity-load']);
      expect(parts.store.checks.filter((check) => check.report.sourceId === 'alpha' && check.report.server !== null)).toEqual([]);
      await result.app.close();
    });

    describe('first contact', () => {

      it('checks a source that was down at the start when it first answers, and stores the state of the report', async () => {
        const { up, parts, run } = lateSource();
        const result = await start(ENV, run.io);
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        up.on = true;
        await vi.waitFor(async () => expect((await parts.store.listSources())[0]).toMatchObject({ id: 'alpha', state: 'connected' }), { timeout: 5000, interval: 20 });
        expect(parts.store.checks.filter((check) => check.report.sourceId === 'alpha' && check.report.server !== null)).toHaveLength(1);
        await result.app.close();
      });

      it('leaves a source with a wrong mapping unavailable with the reason, does not check it again, and still reads it: a finding refuses no read by itself', async () => {
        const wrong = (call: ExecuteCall): ExecuteOutcome => (call.sourceId === 'alpha' && call.templateId === 'schema-tokens' ? { status: 'rows', rows: [{ labels: [], types: [] }] } : fittingSchemaAnswer(call));
        const { up, parts, run } = lateSource(wrong);
        const result = await start(ENV, run.io);
        if (result.exitCode !== 0) throw new Error('the API did not start');
        up.on = true;
        await vi.waitFor(async () => expect((await parts.store.listSources())[0]).toMatchObject({ id: 'alpha', state: 'unavailable', stateReason: expect.stringMatching(/^The mapping does not fit the source: /) }), { timeout: 5000, interval: 20 });
        const checks = parts.store.checks.length;
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(parts.store.checks).toHaveLength(checks);
        expect((await readPerson(result.app)).statusCode).toBe(200);
        expect(alphaReads(parts.executor).slice(-2)).toEqual(['schema-indexes', 'entity-load']);
        // the ping that follows keeps the state of that check: it reached the source and matches the source's connection and mapping
        expect((await parts.store.listSources())[0]).toMatchObject({ state: 'unavailable' });
        await result.app.close();
      });

      it('follows a passing check that another process stored, within one ping interval', async () => {
        const wrong = (call: ExecuteCall): ExecuteOutcome => (call.sourceId === 'alpha' && call.templateId === 'schema-tokens' ? { status: 'rows', rows: [{ labels: [], types: [] }] } : fittingSchemaAnswer(call));
        const { up, parts, run } = lateSource(wrong);
        const result = await start(ENV, run.io);
        if (result.exitCode !== 0) throw new Error('the API did not start');
        up.on = true;
        await vi.waitFor(async () => expect((await parts.store.listSources())[0]?.stateReason).toMatch(/^The mapping does not fit the source: /), { timeout: 5000, interval: 20 });
        // the command, in its own process, finds the mapping fixed and stores its report in the same database
        const { gate } = testSourceGate(mapping, { executor: serverExecutor() });
        const tester = createSourceTester({ gate, mapping, store: parts.store });
        await tester.run({ traceId: 'tr-command', principal: (await parts.store.localPrincipal()), sourceId: 'alpha' });
        await vi.waitFor(async () => expect((await parts.store.listSources())[0]).toMatchObject({ id: 'alpha', state: 'connected' }), { timeout: 5000, interval: 20 });
        await result.app.close();
      });

      it('waits for a check that is running when the API is closed, and starts no other', async () => {
        let release: (() => void) | undefined;
        const hold = new Promise<void>((resolve) => (release = resolve));
        const { up, parts, run } = lateSource(fittingSchemaAnswer, hold);
        const result = await start(ENV, run.io);
        if (result.exitCode !== 0) throw new Error('the API did not start');
        up.on = true;
        await vi.waitFor(() => expect(parts.executor.calls.filter((call) => call.sourceId === 'alpha' && call.templateId === 'capabilities').length).toBeGreaterThan(1), { timeout: 5000, interval: 20 });
        let closed = false;
        const closing = result.app.close().then(() => (closed = true));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(closed).toBe(false);
        expect(parts.closed).toEqual([]);
        release?.();
        await closing;
        expect(parts.closed).toEqual(['gate', 'store']);
        const calls = parts.executor.calls.length;
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(parts.executor.calls).toHaveLength(calls);
      });
    });

    it('holds no address, credential or query text in the message, and shows a reachable source with a wrong mapping as reachable', async () => {
      const parts = wired(serverExecutor(undefined, undefined, noTokens));
      const run = io(parts.io);
      await start(ENV, run.io);
      expect(run.errors.join('')).not.toMatch(/graph\.example\.test|DEMO_|MATCH|CALL |password/i);
    });
  });

  it('runs no check for a mapping with no source', async () => {
    const parts = wired(serverExecutor(down));
    const result = await start(DATABASE_ENV, io(parts.io).io);
    expect(result.exitCode).toBe(0);
    expect(parts.executor.calls).toEqual([]);
    if (result.exitCode === 0) await result.app.close();
  });

  it('stops with the message of a rule that names a problem, closing the gate and the store', async () => {
    const parts = wired(serverExecutor(down));
    const run = io({ ...parts.io, startupProblem: (results) => (results.some((result) => result.outcome === 'fail') ? 'source alpha failed its check' : undefined) });
    const result = await start(ENV, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('source alpha failed its check\n');
    expect(parts.closed).toEqual(['gate', 'store']);
  });

  it('stops when the check cannot be stored, closing the gate and the store', async () => {
    const parts = wired(serverExecutor(down));
    const failing = memoryStoreWith({ failRecording: true });
    const run = io({ ...parts.io, openStore: () => ({ ...failing, close: () => (parts.closed.push('store'), failing.close()) }) });
    const result = await start(ENV, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toMatch(/^start-up failed \([A-Za-z]+, (database-connection|timeout|unknown)\)\n$/);
    expect(parts.closed).toEqual(['gate', 'store']);
  });
});

describe('the startup check against sources that never answer', () => {
  const folder = mkdtempSync(join(tmpdir(), 'startup-hang-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha'), sourceWith('beta')));

  it('starts within one gate deadline, with exit 0, and stores both sources as not answering in time', async () => {
    const store = memoryAppStore();
    const fake = fakeDrivers({ beginHang: true });
    const run = io({
      portOverride: 0,
      openStore: () => store,
      openSourceGate: (options: SourceGateOptions): SourceGate => {
        const executor = createNeo4jExecutor({ sources: options.mapping.sources, env: { DEMO_USER: 'u', DEMO_PASSWORD: 'p' }, logger: options.logger, createDriver: fake.factory });
        const defaults = communitySeams();
        const parts = assembleGate({ mapping: options.mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, executor, logger: options.logger });
        return { ...parts, close: () => executor.close() };
      },
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const started = start({ ...DATABASE_ENV, NEBURYX_CONFIG: file }, run.io);
      await vi.advanceTimersByTimeAsync(DEFAULT_BUDGETS.requestTimeoutMs);
      vi.useRealTimers();
      const result = await started;
      expect(result.exitCode).toBe(0);
      expect(store.checks.map((check) => [check.report.sourceId, check.report.state, check.report.stateReason])).toEqual([
        ['alpha', 'unavailable', 'The source did not answer in time.'],
        ['beta', 'unavailable', 'The source did not answer in time.'],
      ]);
      if (result.exitCode === 0) await result.app.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the startup check against sources whose privileges read never answers', () => {
  const folder = mkdtempSync(join(tmpdir(), 'startup-privileges-hang-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha'), sourceWith('beta')));

  it('starts within two gate deadlines, with exit 0, and stores both sources as connected with read-only not verified', async () => {
    const store = memoryAppStore();
    const fake = fakeDrivers({ rows: [SERVER_ROW], privilegesHang: true });
    const run = io({
      portOverride: 0,
      openStore: () => store,
      openSourceGate: (options: SourceGateOptions): SourceGate => {
        const executor = createNeo4jExecutor({ sources: options.mapping.sources, env: { DEMO_USER: 'u', DEMO_PASSWORD: 'p' }, logger: options.logger, createDriver: fake.factory });
        const defaults = communitySeams();
        const parts = assembleGate({ mapping: options.mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, executor, logger: options.logger });
        return { ...parts, close: () => executor.close() };
      },
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const started = start({ ...DATABASE_ENV, NEBURYX_CONFIG: file }, run.io);
      // the capabilities reads answer at once; the privileges reads run to the deadline of their own request
      await vi.advanceTimersByTimeAsync(DEFAULT_BUDGETS.requestTimeoutMs * 2);
      vi.useRealTimers();
      const result = await started;
      expect(result.exitCode).toBe(0);
      expect(store.checks.map((check) => [check.report.sourceId, check.report.state, check.report.readOnlyCheck, check.report.loginCanWrite])).toEqual([
        ['alpha', 'connected', 'not-verified', null],
        ['beta', 'connected', 'not-verified', null],
      ]);
      if (result.exitCode === 0) await result.app.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the ping timer in start', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ping-timer-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha'), sourceWith('beta')));
  const ENV = { ...DATABASE_ENV, NEBURYX_CONFIG: file };
  const mapping = mappingOf(sourceWith('alpha'), sourceWith('beta'));
  const pings = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'connectivity');

  function wired(executor: TestExecutor) {
    const parts = testSourceGate(mapping, { executor });
    return { openSourceGate: (): SourceGate => ({ gate: parts.gate, system: parts.system, indexes: parts.indexes, catalog: parts.catalog, close: () => Promise.resolve() }) };
  }

  it('pings every source on each tick after the server listens, and /readyz follows the answers', async () => {
    let answers = true;
    const executor = serverExecutor((call) => (call.templateId === 'connectivity' && !answers ? { status: 'unavailable', reason: 'unreachable' } : { status: 'rows', rows: [SERVER_ROW] }));
    const run = io({ ...wired(executor), portOverride: 0, pingIntervalMs: 20 });
    const result = await start(ENV, run.io);
    expect(result.exitCode).toBe(0);
    if (result.exitCode !== 0) return;
    const ready = async () => (await result.app.inject({ method: 'GET', url: '/readyz' })).json().sources;
    expect(await ready()).toEqual({ reachable: 2, unreachable: 0, unknown: 0 });
    await vi.waitFor(() => expect(pings(executor).length).toBeGreaterThanOrEqual(4));
    answers = false;
    await vi.waitFor(async () => expect(await ready()).toEqual({ reachable: 0, unreachable: 2, unknown: 0 }));
    answers = true;
    await vi.waitFor(async () => expect(await ready()).toEqual({ reachable: 2, unreachable: 0, unknown: 0 }));
    await result.app.close();
  });

  it('writes the ping outcome line of each source once, also when the state write fails', async () => {
    const executor = serverExecutor((call) => (call.templateId === 'connectivity' ? { status: 'unavailable', reason: 'authentication' } : { status: 'rows', rows: [SERVER_ROW] }));
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const store = memoryAppStore();
    const run = io({ ...wired(executor), logger, openStore: () => ({ ...store, applyPingState: () => Promise.reject(new Error('the state could not be written')) }), portOverride: 0, pingIntervalMs: 20 });
    const result = await start(ENV, run.io);
    if (result.exitCode !== 0) throw new Error('the API did not start');
    await vi.waitFor(() => expect(pings(executor).length).toBeGreaterThanOrEqual(6));
    await result.app.close();
    const events = lines.map((line) => logLineSchema.parse(JSON.parse(line))).filter((line) => line.event === 'source.ping_outcome' || line.event === 'source.ping_state_failed');
    const outcomes = lines.map((line) => JSON.parse(line)).filter((line) => line.event === 'source.ping_outcome');
    expect(outcomes.map((line) => [line.sourceId, line.outcome, line.failure]).sort()).toEqual([['alpha', 'unreachable', 'authentication'], ['beta', 'unreachable', 'authentication']]);
    expect(events.some((line) => line.event === 'source.ping_state_failed')).toBe(true);
  });

  it('starts no ping and no timer when the start fails, and none after the app closed', async () => {
    const executor = serverExecutor();
    const spy = vi.spyOn(globalThis, 'setInterval');
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const failed = await start(ENV, { ...io({ ...wired(executor), pingIntervalMs: 20 }).io, portOverride: port });
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    expect(failed.exitCode).toBe(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    const started = await start(ENV, { ...io({ ...wired(executor), pingIntervalMs: 20 }).io, portOverride: 0 });
    if (started.exitCode !== 0) throw new Error('the API did not start');
    await vi.waitFor(() => expect(pings(executor).length).toBeGreaterThanOrEqual(2));
    await started.app.close();
    const after = pings(executor).length;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(pings(executor).length).toBe(after);
  });
});

describe('closing while a ping is stuck', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ping-stuck-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha')));

  it('returns within the shutdown grace of the process, with no new run and the timer cleared', async () => {
    const fake = fakeDrivers({ rows: [SERVER_ROW] });
    const run = io({
      portOverride: 0,
      pingIntervalMs: 20,
      openSourceGate: (options: SourceGateOptions): SourceGate => {
        const executor = createNeo4jExecutor({ sources: options.mapping.sources, env: { DEMO_USER: 'u', DEMO_PASSWORD: 'p' }, logger: options.logger, createDriver: fake.factory });
        const defaults = communitySeams();
        const parts = assembleGate({ mapping: options.mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, executor, logger: options.logger });
        return { ...parts, close: () => executor.close() };
      },
    });
    const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: file }, run.io);
    if (result.exitCode !== 0) throw new Error('the API did not start');
    const before = fake.drivers[0]?.sessions.length ?? 0;
    fake.behaviour = { beginHang: true };
    await vi.waitFor(() => expect(fake.drivers[0]?.sessions.length ?? 0).toBeGreaterThan(before));
    const began = Date.now();
    await result.app.close();
    expect(Date.now() - began).toBeLessThan(SHUTDOWN_TIMES.graceMs);
    const sessions = fake.drivers[0]?.sessions.length ?? 0;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fake.drivers[0]?.sessions.length).toBe(sessions);
  });
});

describe('the startup check when the schema is behind', () => {
  const folder = mkdtempSync(join(tmpdir(), 'startup-behind-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha')));
  const mapping = mappingOf(sourceWith('alpha'));

  it.each(['42P01', '42703'])('exits 1 with the migrate message when storing the check fails with %s', async (code) => {
    const parts = testSourceGate(mapping, { executor: serverExecutor() });
    const failing = { ...memoryAppStore(), recordSourceCheck: () => Promise.reject(Object.assign(new Error('relation or column is missing'), { code })) };
    const run = io({ openStore: () => failing, openSourceGate: (): SourceGate => ({ gate: parts.gate, system: parts.system, indexes: parts.indexes, catalog: parts.catalog, close: () => Promise.resolve() }), portOverride: 0 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: file }, run.io);
    expect(result.exitCode).toBe(1);
    expect(run.errors.join('')).toBe('the database schema is behind this version; run neburyx migrate\n');
  });
});

describe('the ping timer while the gate cannot grant a read', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ping-held-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('alpha'), sourceWith('beta')));
  const mapping = mappingOf(sourceWith('alpha'), sourceWith('beta'));

  it('answers /readyz from the cache with the counts of the start while pings are held, and keeps them when the pings end busy', async () => {
    let mode: 'grant' | 'hang' | 'busy' = 'grant';
    const coordinator = {
      acquireRead: () => (mode === 'hang' ? new Promise<never>(() => undefined) : Promise.resolve(mode === 'busy' ? ({ status: 'busy' } as const) : ({ status: 'granted', lease: { release: () => Promise.resolve() } } as const))),
    };
    const executor = serverExecutor();
    const parts = testSourceGate(mapping, { executor, seams: { ...communitySeams(), coordinator } });
    const run = io({ openSourceGate: (): SourceGate => ({ gate: parts.gate, system: parts.system, indexes: parts.indexes, catalog: parts.catalog, close: () => Promise.resolve() }), portOverride: 0, pingIntervalMs: 20 });
    const result = await start({ ...DATABASE_ENV, NEBURYX_CONFIG: file }, run.io);
    if (result.exitCode !== 0) throw new Error('the API did not start');
    const ready = async () => {
      const began = Date.now();
      const response = await result.app.inject({ method: 'GET', url: '/readyz' });
      expect(Date.now() - began).toBeLessThan(READINESS_LIMIT_MS);
      return response.json().sources;
    };
    expect(await ready()).toEqual({ reachable: 2, unreachable: 0, unknown: 0 });
    const pinged = () => executor.calls.filter((call) => call.templateId === 'connectivity').length;
    await vi.waitFor(() => expect(pinged()).toBeGreaterThanOrEqual(2));
    mode = 'busy';
    await new Promise((resolve) => setTimeout(resolve, 60));
    const whileBusy = pinged();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await ready()).toEqual({ reachable: 2, unreachable: 0, unknown: 0 });
    expect(pinged()).toBe(whileBusy);
    mode = 'hang';
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await ready()).toEqual({ reachable: 2, unreachable: 0, unknown: 0 });
    expect(pinged()).toBe(whileBusy);
    await result.app.close();
  });
});

describe('the cursor key at start', () => {
  const MARKER = 'MARKER-KEY-0123456789-ABCDEFGHIJ';
  const KEY = Buffer.from(MARKER, 'utf8').toString('base64');
  const binding = { source: null, principal: 'p', policyVersion: 'none', filterHash: 'f', sort: '', target: 'route', targetVersion: '1' };

  function recorded() {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const cursors: (CursorCodec | undefined)[] = [];
    const run = io({ logger, openSourceGate: (options) => (cursors.push(options.cursors), createSourceGate(options)) });
    return { ...run, lines, cursors };
  }

  it('warns once, naming the variable and holding no key, when it is not set, and the API still starts', async () => {
    const { io: run, lines, cursors } = recorded();
    const result = await start({ ...DATABASE_ENV }, { ...run, portOverride: 0 });
    expect(result.exitCode).toBe(0);
    const warnings = lines.filter((line) => line.includes('cursor.key_not_set'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('NEBURYX_CURSOR_KEY');
    expect(warnings[0]).toContain('Ask Continue tokens');
    expect(cursors[0]).toBeDefined();
    if (result.exitCode === 0) await result.app.close();
  });

  it('does not warn when the key is set, and holds the key in no log line, no error and no readiness or health answer', async () => {
    const { io: run, lines, errors } = recorded();
    const result = await start({ ...DATABASE_ENV, NEBURYX_CURSOR_KEY: KEY }, { ...run, portOverride: 0 });
    expect(result.exitCode).toBe(0);
    expect(lines.some((line) => line.includes('cursor.key_not_set'))).toBe(false);
    if (result.exitCode === 0) {
      const answers = await Promise.all(['/healthz', '/readyz'].map((url) => result.app.inject({ method: 'GET', url })));
      for (const text of [...lines, ...errors, ...answers.map((answer) => answer.body)]) for (const secret of [MARKER, KEY, KEY.replace(/=+$/, '')]) expect(text).not.toContain(secret);
      await result.app.close();
    }
  });

  it('gives two API copies that share the key cursors that each can read, and a restart without a key cursors the earlier process cannot', async () => {
    const shared = recorded();
    const first = await start({ ...DATABASE_ENV, NEBURYX_CURSOR_KEY: KEY }, { ...shared.io, portOverride: 0 });
    const second = await start({ ...DATABASE_ENV, NEBURYX_CURSOR_KEY: KEY }, { ...shared.io, portOverride: 0 });
    const [one, two] = shared.cursors;
    expect(two?.verify(one?.mint(binding, { n: 1 }) ?? '', binding)).toEqual({ n: 1 });
    for (const result of [first, second]) if (result.exitCode === 0) await result.app.close();

    const loose = recorded();
    const before = await start({ ...DATABASE_ENV }, { ...loose.io, portOverride: 0 });
    const after = await start({ ...DATABASE_ENV }, { ...loose.io, portOverride: 0 });
    const [earlier, later] = loose.cursors;
    expect(() => later?.verify(earlier?.mint(binding, { n: 1 }) ?? '', binding)).toThrowError(expect.objectContaining({ code: 'CURSOR_INVALIDATED' }));
    for (const result of [before, after]) if (result.exitCode === 0) await result.app.close();
  });

  it.each([[''], ['too short'], [Buffer.alloc(31, 1).toString('base64')]])('stops the start, naming only the variable, for the key %j', async (value) => {
    const { io: run, errors, lines } = recorded();
    const result = await start({ ...DATABASE_ENV, NEBURYX_CURSOR_KEY: value }, run);
    expect(result.exitCode).toBe(1);
    expect(errors.join('')).toBe('invalid configuration: NEBURYX_CURSOR_KEY\n');
    if (value.length > 0) expect([...errors, ...lines].join('')).not.toContain(value);
  });
});


describe('the words for a start-up failure without a code', () => {
  class PoolError extends Error {}
  class TimeoutError extends Error {}
  class AbortError extends Error {}

  it('names the nearest known class and a database connection failure, never the message', () => {
    for (const message of ['Connection terminated unexpectedly', 'timeout exceeded when trying to connect', 'the database system is starting up']) {
      const words = describeStartFailure(new PoolError(`${message} postgres://app:SECRET@db/x`));
      expect(words).toBe('start-up failed (Error, database-connection)');
      expect(words).not.toContain('SECRET');
    }
  });

  it('names a timeout from the class of the error, whatever its message, and from the message', () => {
    expect(describeStartFailure(new TimeoutError('neutral'))).toBe('start-up failed (TimeoutError, timeout)');
    expect(describeStartFailure(new AbortError('neutral'))).toBe('start-up failed (AbortError, timeout)');
    expect(describeStartFailure(new PoolError('the operation timed out SECRET'))).toBe('start-up failed (Error, timeout)');
  });

  it('names an unknown error for anything else, with a class that is not a known one called other, and no value as such', () => {
    const words = describeStartFailure(new PoolError('something SECRET broke'));
    expect(words).toBe('start-up failed (Error, unknown)');
    expect(words).not.toContain('SECRET');
    expect(describeStartFailure(new (class {})())).toBe('start-up failed (other, unknown)');
    expect(describeStartFailure('SECRET text')).toBe('start-up failed (unknown)');
    expect(describeStartFailure(undefined)).toBe('start-up failed (unknown)');
  });

  it('never prints the name a class gives itself, nor a code that is not a state or a system error number', () => {
    const named = Object.create({ constructor: { name: 'SYNTHETIC_SECRET' } });
    expect(describeStartFailure(named)).toBe('start-up failed (other, unknown)');
    class SYNTHETIC_SECRET extends Error {}
    expect(describeStartFailure(new SYNTHETIC_SECRET('x'))).toBe('start-up failed (Error, unknown)');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'postgres://app:SECRET@db/x' }))).toBe('start-up failed (unrecognized code)');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'SYNTHETIC_SECRET' }))).toBe('start-up failed (unrecognized code)');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'TOKEN' }))).toBe('start-up failed (unrecognized code)');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'ESECRET' }))).toBe('start-up failed (unrecognized code)');
  });

  it('keeps the words that name a code', () => {
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'EADDRINUSE' }))).toBe('NEBURYX_PORT is already in use');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: '57P03' }))).toBe('start-up failed (57P03)');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'XX000' }))).toBe('start-up failed (unrecognized code)');
    expect(describeStartFailure(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe('start-up failed (ECONNREFUSED)');
  });

  it('does not throw, and prints nothing of the error, when looking at it throws', () => {
    const getters = { get code(): string { throw new Error('SECRET code'); }, get message(): string { throw new Error('SECRET message'); }, get constructor(): never { throw new Error('SECRET constructor'); } };
    expect(describeStartFailure(getters)).toBe('start-up failed (other, unknown)');
    const trapped = new Proxy({}, { getPrototypeOf: () => { throw new Error('SECRET prototype'); }, getOwnPropertyDescriptor: () => { throw new Error('SECRET descriptor'); } });
    expect(describeStartFailure(trapped)).toBe('start-up failed');
  });
});

describe('the evidence settings at start', () => {
  const KEY = 'NEBURYX_EVIDENCE_SIGNING_KEY_FILE';
  const STORE = 'NEBURYX_EVIDENCE_STORE_DIR';
  const AGENT_OFF = { ...DATABASE_ENV, NEBURYX_AGENT_ENABLED: 'off' };

  function rig(extra: Partial<ProfileExtension> = {}) {
    const calls: string[] = [];
    const features: unknown[] = [];
    const only: unknown[] = [];
    const extension: ProfileExtension = {
      name: 'fake',
      routeGroups: [],
      configure: async (_settings, _env, context) => (calls.push('configure'), features.push(context.features), only.push(context.evidenceOnly), { ok: true }),
      ...extra,
    };
    const base = io({ portOverride: 0, extensionLoader: { load: async () => (calls.push('load'), extension) } });
    return { io: base.io, errors: base.errors, calls, features, only };
  }

  it('loads the extension for either setting alone, with every provider feature off and no agent, and asks it the status', async () => {
    for (const env of [{ ...AGENT_OFF, [KEY]: '/run/key.pem' }, { ...AGENT_OFF, [STORE]: '/var/packs' }]) {
      const held = rig({ evidencePacks: () => ({ availability: () => ({ available: false, reason: 'not-configured' }), append: () => Promise.reject(new Error('unused')), read: () => Promise.reject(new Error('unused')), readRecord: () => Promise.reject(new Error('unused')), list: () => Promise.reject(new Error('unused')), recordFinding: () => Promise.reject(new Error('unused')), findings: () => Promise.reject(new Error('unused')) }) });
      const result = await start(env, held.io);
      expect(result.exitCode).toBe(0);
      expect(held.calls).toEqual(['load', 'configure']);
      expect(held.features).toEqual([{ ask: false, summary: false, assistant: false }]);
      expect(held.only).toEqual([true]);
      if (result.exitCode === 0) {
        expect((await result.app.inject({ url: '/v1/evidence-packs/status' })).json()).toEqual({ available: false, reason: 'not-configured' });
        await result.app.close();
      }
    }
  });

  it('answers not-in-this-edition when the build has no extension code and not-configured when it has it but nothing asked for it', async () => {
    const without = await start({ ...AGENT_OFF }, io({ portOverride: 0, extensionLoader: undefined }).io);
    const withCode = await start({ ...AGENT_OFF }, rig().io);
    for (const [result, reason] of [[without, 'not-in-this-edition'], [withCode, 'not-configured']] as const) {
      expect(result.exitCode).toBe(0);
      if (result.exitCode === 0) {
        expect((await result.app.inject({ url: '/v1/evidence-packs/status' })).json()).toEqual({ available: false, reason });
        await result.app.close();
      }
    }
  });

  it('loads nothing when no evidence setting is given, an empty value counting as none', async () => {
    const held = rig();
    const result = await start({ ...AGENT_OFF, [KEY]: '', [STORE]: '' }, held.io);
    expect(result.exitCode).toBe(0);
    expect(held.calls).toEqual([]);
    if (result.exitCode === 0) await result.app.close();
  });

  it('stops before it listens, with one sentence a problem and none holding the setting\'s value, when the extension refuses the settings', async () => {
    const held = rig({ configure: async () => ({ ok: false, problems: ['NEBURYX_EVIDENCE_SIGNING_KEY_FILE: the path must be absolute', 'NEBURYX_EVIDENCE_STORE_DIR: the folder does not exist'] }) });
    expect(await start({ ...AGENT_OFF, [KEY]: 'SENTINEL-KEY-PATH', [STORE]: 'SENTINEL-DIR' }, held.io)).toEqual({ exitCode: 1 });
    expect(held.errors.join('')).toBe('invalid configuration: NEBURYX_EVIDENCE_SIGNING_KEY_FILE: the path must be absolute\ninvalid configuration: NEBURYX_EVIDENCE_STORE_DIR: the folder does not exist\n');
    expect(held.errors.join('')).not.toContain('SENTINEL');
  });

  it('stops when a setting is given and the build has no evidence code', async () => {
    const base = io({ portOverride: 0, extensionLoader: undefined });
    expect(await start({ ...AGENT_OFF, [STORE]: '/var/packs' }, base.io)).toEqual({ exitCode: 1 });
    expect(base.errors.join('')).toBe('invalid configuration: evidence packs are configured but this build has no evidence code\n');
  });

  describe('with the real composed extensions', () => {
    const composed = () => io({ portOverride: 0, extensionLoader: { load: async () => composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]) } });
    const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const workFolder = mkdtempSync(join(tmpdir(), 'start-evidence-'));
    const keyFile = join(workFolder, 'key.pem');
    writeFileSync(keyFile, pem, { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    const storeFolder = join(workFolder, 'store');
    mkdirSync(storeFolder);
    afterAll(() => rmSync(workFolder, { recursive: true, force: true }));
    const statusOf = async (env: Record<string, string>) => {
      const held = composed();
      const result = await start({ ...AGENT_OFF, ...env }, held.io);
      expect(result.exitCode).toBe(0);
      if (result.exitCode !== 0) return undefined;
      const body = (await result.app.inject({ url: '/v1/evidence-packs/status' })).json();
      const ai = (await result.app.inject({ url: '/v1/ai/status' })).json();
      await result.app.close();
      return { body, ai };
    };

    it('answers available with both settings ready, and with no AI route and no AI store', async () => {
      const answer = await statusOf({ [KEY]: keyFile, [STORE]: storeFolder });
      expect(answer?.body).toEqual({ available: true, keyId: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(answer?.ai).toMatchObject({ ask: { available: false }, summary: { available: false }, assistant: { available: false } });
    });

    it('starts and answers the reason when none or only one of the settings is given', async () => {
      expect((await statusOf({}))?.body).toEqual({ available: false, reason: 'not-configured' });
      expect((await statusOf({ [KEY]: keyFile }))?.body).toEqual({ available: false, reason: 'store-not-configured' });
      expect((await statusOf({ [STORE]: storeFolder }))?.body).toEqual({ available: false, reason: 'key-not-configured' });
    });

    it('mounts the two routes of a stored pack with Enterprise and AI off: the unconfigured extension answers its own reason, not the one of a build without evidence code, and an invalid id is refused first', async () => {
      for (const env of [{}, { [KEY]: keyFile, [STORE]: storeFolder }]) {
        const held = composed();
        const result = await start({ ...AGENT_OFF, ...env }, held.io);
        expect(result.exitCode).toBe(0);
        if (result.exitCode !== 0) return;
        for (const suffix of ['', '/download']) {
          expect((await result.app.inject({ url: `/v1/evidence-packs/-x${suffix}` })).statusCode).toBe(400);
          expect((await result.app.inject({ url: `/v1/evidence-packs/pack-1${suffix}?x=1` })).statusCode).toBe(400);
        }
        if (Object.keys(env).length === 0) {
          for (const suffix of ['', '/download']) {
            const answer = await result.app.inject({ url: `/v1/evidence-packs/pack-1${suffix}` });
            expect(answer.statusCode).toBe(503);
            expect(answer.json()).toMatchObject({ error: { code: 'EVIDENCE_UNAVAILABLE', details: { reason: 'not-configured' } } });
          }
        }
        await result.app.close();
      }
    });

    it('stops before it listens when the key is refused, with or without a store, or the folder is, holding no key text', async () => {
      const bad = join(workFolder, 'bad.pem');
      writeFileSync(bad, 'SENTINEL-KEY-TEXT', { mode: 0o600 });
      for (const env of [{ [KEY]: bad }, { [KEY]: bad, [STORE]: storeFolder }, { [KEY]: keyFile, [STORE]: join(workFolder, 'absent') }]) {
        const held = composed();
        expect(await start({ ...AGENT_OFF, ...env }, held.io)).toEqual({ exitCode: 1 });
        const text = held.errors.join('');
        expect(text.split('\n').filter((line) => line !== '').every((line) => line.startsWith('invalid configuration: NEBURYX_EVIDENCE_'))).toBe(true);
        expect(text).not.toContain('SENTINEL');
      }
    });
  });
});
