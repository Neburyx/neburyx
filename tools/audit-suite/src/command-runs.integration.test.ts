import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deleteInvestigationResponseSchema, exportSchema, investigationResponseSchema, savedPatternSchema } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createEvidenceExtension, createLocalEvidencePackStore } from '@neburyx/ee-evidence';
import { createSamplePack, testPublicKeyPem } from '@neburyx/ee-evidence/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { COMMAND_RULES } from '../../../services/api/src/audit/route-rules.js';
import { runInitCommand } from '../../../services/api/src/init/command.js';
import { assembleGate } from '../../../services/api/src/gate/assemble.js';
import type { Task } from '../../../services/api/src/jobs/tasks.js';
import { composeProfileExtensions } from '../../../services/api/src/profile/compose.js';
import type { ExtensionLoader } from '../../../services/api/src/profile/extension.js';
import { runSourceRebindCommand } from '../../../services/api/src/source-rebind/command.js';
import { runTypeRulesCommand } from '../../../services/api/src/type-rules/command.js';
import { createNeo4jExecutor } from '../../../services/api/src/sources/executor.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { rows, runInProcess, testPool } from '../../../services/api/src/testing/database.js';
import { fakeDrivers } from '../../../services/api/src/testing/fake-source-driver.js';
import { ruledFileOf } from '../../../services/api/src/testing/file-rules.js';
import type { Installation, Sent, Session } from '../../../services/api/src/testing/installation.js';
import { baseSource, fileOf } from '../../../services/api/src/testing/mapping.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../../../services/api/src/testing/postgres.js';
import { PASSWORD } from '../../../services/api/src/testing/sign-in-rig.js';
import { startApi, stopApi } from '../../../services/api/src/testing/start-api.js';
import { runsProblems, type RunExpectation } from './command-runs.js';
import { expectNothingMarked } from './marked-events.js';
import { MARKED_CONNECTION, SOURCE_LOGIN, SOURCE_PASSWORD, useMarkedInstallations } from './marked-installations.js';
import { JOBS } from './privileged.js';
import { drained, durable, privileged, settled } from './route-calls.js';
import type { Expected } from './route-events.js';
import { serverAnswers, sourceTestCommand, type StableIds } from './source-server.js';
import { ANCHOR, openInvestigation } from './work.js';

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const MIGRATIONS = fileURLToPath(new URL('../../../services/api/migrations', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'audit-command-runs-'));
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
const PACK_RETENTION_DAYS = 30;
const EMPTY_PAST_MONTH = '2025-01-01';
const CAL = marked('cal.example');
const DEE = marked('dee.example');
const GLASS = marked('glass.example');

/** For the installation that runs the removal of evidence packs, which the shared installation has no period for. */
let postgres: TestPostgres;
const closers: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});
afterAll(async () => {
  try {
    await postgres.stop();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A database a run writes its trail to, and how to wait for the events still queued for it. */
interface Trail {
  readonly database: TestDatabase;
  readonly settle?: () => Promise<unknown>;
}

interface World extends Trail {
  readonly act: () => Promise<unknown>;
}

interface CommandRun extends RunExpectation {
  readonly what: string;
  readonly arrange: () => Promise<World>;
}

interface JobWorld extends Trail {
  readonly task: () => Promise<unknown>;
  readonly arrange: () => Promise<unknown>;
  /** How much waits for the job now. */
  readonly due: () => Promise<number>;
}

interface JobRun extends RunExpectation {
  readonly start: () => Promise<JobWorld>;
}

const count = async (database: TestDatabase, query: string): Promise<number> => Number((await rows(database.ownerUrl, query))[0]?.['n']);

async function storedEvents(database: TestDatabase): Promise<readonly Record<string, unknown>[]> {
  const [table] = await rows(database.ownerUrl, `SELECT to_regclass('public.audit_events')::text AS name`);
  return typeof table?.['name'] === 'string' ? rows(database.ownerUrl, 'SELECT id, action, result FROM audit_events') : [];
}

const rowsOf = (events: readonly Expected[]): readonly string[] => events.map((event) => `${event.action} ${event.result}`).sort();

/** The rows the action adds to the trail, each as often as it is added. Nothing marked is in the trail or in the log sink before it or after it. */
async function addedBy({ database, settle }: Trail, action: () => Promise<unknown>): Promise<readonly string[]> {
  await settle?.();
  // what was made for the run is searched too: a job may remove it
  await expectNothingMarked(database);
  const before = new Set((await storedEvents(database)).map((row) => row['id']));
  await action();
  await settle?.();
  await expectNothingMarked(database);
  return (await storedEvents(database))
    .filter((row) => !before.has(row['id']))
    .map((row) => `${String(row['action'])} ${String(row['result'])}`)
    .sort();
}

type InstallOptions = NonNullable<Parameters<typeof install>[1]>;

async function installed(options: InstallOptions = {}, mode: Parameters<typeof install>[0] = 'user_based') {
  let tasks: readonly Task[] = [];
  const app = await install(mode, { ...options, registered: (registered) => (tasks = registered) });
  const task = (name: string) => {
    const found = tasks.find((candidate) => candidate.name === name);
    if (found === undefined) throw new Error(`the job ${name} is not registered`);
    return () => found.run(undefined);
  };
  return { app, task, database: app.database, settle: () => settled(app) };
}

async function ok(app: Installation, session: Session, request: Sent) {
  const answer = await app.call(session, request);
  expect(answer.statusCode, answer.body).toBeLessThan(300);
  return answer;
}

async function exits(command: Promise<{ readonly code: number | undefined; readonly stderr: string }>, code = 0): Promise<void> {
  const ran = await command;
  expect(ran.code, ran.stderr).toBe(code);
}

async function exportOf(app: Installation): Promise<string> {
  const session = await app.signIn(app.people.first);
  const id = await openInvestigation({ app, session });
  const made = await ok(app, session, { method: 'POST', url: `/v1/investigations/${id}/exports`, payload: { kind: 'view', format: 'json', entities: [ANCHOR] }, headers: { 'idempotency-key': randomUUID() } });
  return exportSchema.parse(made.json()).id;
}

async function deletedInvestigation(app: Installation): Promise<void> {
  const session = await app.signIn(app.people.first);
  const id = await openInvestigation({ app, session });
  const { version } = investigationResponseSchema.parse((await ok(app, session, { method: 'GET', url: `/v1/investigations/${id}` })).json()).investigation;
  deleteInvestigationResponseSchema.parse((await ok(app, session, { method: 'DELETE', url: `/v1/investigations/${id}`, headers: { 'if-match': `"${version}"` } })).json());
  await rows(app.database.ownerUrl, `UPDATE investigations SET deleted_at = now() - interval '40 days', purge_after = now() - interval '1 day' WHERE id = $1`, [id]);
}

/** A chat held for an investigation that is closed, while the rule is to clear them. */
async function keptChat(app: Installation): Promise<void> {
  const session = await app.signIn(app.people.first);
  const id = await openInvestigation({ app, session });
  await rows(app.database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = $1`, [id]);
  await rows(app.database.ownerUrl, 'INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, now(), now())', [randomUUID(), id, session.userId]);
  await rows(app.database.ownerUrl, 'INSERT INTO assistant_kept_investigations (investigation_id) VALUES ($1)', [id]);
}

async function deletedPattern(app: Installation): Promise<void> {
  const session = await app.signIn(app.people.first);
  const made = savedPatternSchema.parse((await ok(app, session, { method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: marked('a pattern'), definition: DEFINITION } })).json());
  await ok(app, session, { method: 'DELETE', url: `/v1/patterns/${made.id}`, headers: { 'if-match': `"${made.version}"` } });
  await rows(app.database.ownerUrl, `UPDATE saved_patterns SET deleted_at = now() - interval '40 days', purge_after = now() - interval '1 day' WHERE id = $1`, [made.id]);
}

/** An event old enough for its window to have ended, which the sealer then has to seal. */
async function oldEvent(database: TestDatabase): Promise<void> {
  await rows(database.ownerUrl, `SELECT public.audit_partition_ensure(date_trunc('month', (now() - interval '1 hour') AT TIME ZONE 'UTC')::date)`);
  await rows(
    database.ownerUrl,
    `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), now() - interval '1 hour', gen_random_uuid(), 'investigator', 'graph.expand', 'success', 'synthetic')`,
  );
}

/** An application of its own with a period for evidence packs, its jobs captured and not scheduled. */
async function retaining() {
  const database = await postgres.newDatabase();
  const directory = mkdtempSync(join(folder, 'packs-'));
  const keyFile = `${directory}.pem`;
  writeFileSync(keyFile, randomKey(), { mode: 0o600 });
  const config = `${directory}.yaml`;
  writeFileSync(config, stringify({ sources: [], retention: { evidence_packs_days: PACK_RETENTION_DAYS } }));
  const extensionLoader: ExtensionLoader = { load: () => Promise.resolve(composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()])) };
  const settings = { NEBURYX_CONFIG: config, NEBURYX_AGENT_ENABLED: 'off', NEBURYX_AUDIT_SINKS: 'postgres,stdout', NEBURYX_EVIDENCE_SIGNING_KEY_FILE: keyFile, NEBURYX_EVIDENCE_STORE_DIR: directory };
  const migrate = () => exits(runInProcess({ ...settings, DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }, MIGRATIONS, { extensionLoader }));
  let waiting = (): Promise<unknown> => Promise.resolve();
  const start = async () => {
    let tasks: readonly Task[] = [];
    const { result, stderr } = await startApi({ ...settings, DATABASE_URL: database.appUrl }, undefined, { extensionLoader, startJobRunner: (_url, registered) => ((tasks = registered), Promise.resolve(undefined)) });
    expect(result.exitCode, stderr).toBe(0);
    closers.push(() => stopApi(result));
    if (result.exitCode === 0) waiting = () => drained(() => result.app.inject({ method: 'GET', url: '/readyz' }));
    return tasks;
  };
  // nothing to wait for until the application runs, and nothing it queued may be counted late after that
  return { database, directory, migrate, start, settle: () => waiting() };
}

const randomKey = (): string => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

async function storedPack(database: TestDatabase, directory: string): Promise<void> {
  const sample = await createSamplePack();
  const pool = testPool(database.appUrl);
  try {
    const createdAtUtc = new Date(Date.now() - 10 * PACK_RETENTION_DAYS * 86_400_000).toISOString();
    await createLocalEvidencePackStore({ directory, db: pool }).append(
      { packId: 'pack-old', investigationId: 'inv-1', sourceId: 'demo', createdBy: 'person-1', createdAtUtc, sha256: sample.sha256, sourceIdentityHash: 'c'.repeat(64), policyVersion: '1' },
      [sample.bytes],
    );
  } finally {
    await pool.end();
  }
}

/** A job of the shared installation: what gives it something to do, and the count of what waits for it. */
const jobOf = (name: string, events: readonly Expected[], arrange: (app: Installation, task: (job: string) => () => Promise<unknown>) => Promise<unknown>, due: (app: Installation) => Promise<number>): JobRun => ({
  events,
  start: async () => {
    const { app, task, database, settle } = await installed();
    return { database, settle, task: task(name), arrange: () => arrange(app, task), due: () => due(app) };
  },
});

const PAST_MONTHS = `SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'public.audit_events'::regclass AND inhrelid = to_regclass('public.audit_events_y2025m01')`;
const UNSEALED = `SELECT count(*)::int AS n FROM audit_events e WHERE e.at < now() - interval '10 minutes' AND NOT EXISTS (SELECT 1 FROM audit_seals s WHERE e.at >= s.window_start AND e.at < s.window_end)`;

const JOB_RUNS: Readonly<Record<string, JobRun>> = {
  'purge-deleted-investigations': jobOf(
    'purge-deleted-investigations',
    [privileged('investigation.purge')],
    deletedInvestigation,
    (app) => count(app.database, 'SELECT count(*)::int AS n FROM investigations WHERE purge_after <= now()'),
  ),
  'remove-purged-files': jobOf(
    'remove-purged-files',
    [],
    async (app) => {
      const id = await exportOf(app);
      await rows(app.database.ownerUrl, 'INSERT INTO file_cleanup (storage_key) VALUES ($1)', [id]);
    },
    async (app) => (app.files()[0]?.length ?? 0) + (await count(app.database, 'SELECT count(*)::int AS n FROM file_cleanup')),
  ),
  'purge-deleted-patterns': jobOf(
    'purge-deleted-patterns',
    [privileged('pattern.purge')],
    deletedPattern,
    (app) => count(app.database, 'SELECT count(*)::int AS n FROM saved_patterns WHERE purge_after <= now()'),
  ),
  'expire-exports': jobOf(
    'expire-exports',
    [],
    async (app) => {
      const id = await exportOf(app);
      await rows(app.database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '1 day' WHERE id = $1`, [id]);
    },
    (app) => count(app.database, `SELECT count(*)::int AS n FROM exports WHERE status = 'ready' AND expires_at <= now()`),
  ),
  'audit-partitions': jobOf(
    'audit-partitions',
    [],
    async (app) => {
      const [newest] = await rows(app.database.ownerUrl, `SELECT inhrelid::regclass::text AS name FROM pg_inherits WHERE inhparent = 'public.audit_events'::regclass ORDER BY 1 DESC LIMIT 1`);
      await rows(app.database.ownerUrl, `DROP TABLE ${String(newest?.['name'])}`);
    },
    // the current month and the two after it
    async (app) => 3 - (await count(app.database, `SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'public.audit_events'::regclass`)),
  ),
  'purge-pattern-history': jobOf(
    'purge-pattern-history',
    [privileged('audit.pattern_events.purge')],
    async (app) => {
      const { userId } = await app.signIn(app.people.first);
      await rows(app.database.appUrl, `INSERT INTO pattern_events (id, source_id, pattern_id, actor_id, action, pattern_version, created_at) VALUES ($1, 'demo', $2, $3, 'saved', 1, now() - interval '4000 days')`, [randomUUID(), randomUUID(), userId]);
    },
    (app) => count(app.database, `SELECT count(*)::int AS n FROM pattern_events WHERE created_at < now() - interval '3000 days'`),
  ),
  'audit-seals': jobOf('audit-seals', [], (app) => oldEvent(app.database), (app) => count(app.database, UNSEALED)),
  'audit-retention': jobOf(
    'audit-retention',
    [privileged('audit.partition.drop')],
    // a month with no event lies wholly before the first seal, so it needs a seal after it to be removed
    async (app, task) => {
      await rows(app.database.ownerUrl, 'SELECT public.audit_partition_ensure($1::date)', [EMPTY_PAST_MONTH]);
      await oldEvent(app.database);
      await task('audit-seals')();
    },
    (app) => count(app.database, PAST_MONTHS),
  ),
  'delete-dead-sessions': jobOf(
    'delete-dead-sessions',
    [],
    async (app) => {
      const { userId } = await app.signIn(app.people.first);
      await rows(app.database.ownerUrl, 'UPDATE sessions SET revoked_at = now() WHERE user_id = $1', [userId]);
    },
    (app) => count(app.database, 'SELECT count(*)::int AS n FROM sessions WHERE revoked_at IS NOT NULL'),
  ),
  'remove-kept-assistant-chats': {
    events: [privileged('assistant.thread.removed')],
    start: async () => {
      const { app, task, database, settle } = await installed();
      const run = task('remove-kept-assistant-chats');
      return {
        database,
        settle,
        // the job waits an hour after a start before it removes anything
        task: async () => {
          const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
          try {
            await run();
          } finally {
            clock.mockRestore();
          }
        },
        arrange: () => keptChat(app),
        due: () => count(database, 'SELECT count(*)::int AS n FROM assistant_threads'),
      };
    },
  },
  'purge-expired-evidence-packs': {
    events: [privileged('evidence.pack.purge')],
    start: async () => {
      const { database, directory, migrate, start, settle } = await retaining();
      await migrate();
      const task = (await start()).find((candidate) => candidate.name === 'purge-expired-evidence-packs');
      if (task === undefined) throw new Error('the removal of evidence packs is not registered');
      return {
        database,
        settle,
        task: () => task.run(undefined),
        arrange: () => storedPack(database, directory),
        due: () => count(database, `SELECT count(*)::int AS n FROM evidence_packs WHERE created_at < now() - interval '${PACK_RETENTION_DAYS} days'`),
      };
    },
  },
};

/** The command `api` runs the application: its row lists what the scheduled removals write. */
const removal = (name: string): CommandRun => ({
  what: `the scheduled removal ${name}`,
  events: JOB_RUNS[name]?.events ?? [],
  arrange: async () => {
    const run = JOB_RUNS[name];
    if (run === undefined) throw new Error(`the job ${name} has no run`);
    const job = await run.start();
    await job.arrange();
    return { database: job.database, ...(job.settle === undefined ? {} : { settle: job.settle }), act: job.task };
  },
});

/** A command of the installation: `arrange` makes what it needs and gives the command itself. */
const onInstallation = (what: string, events: readonly Expected[], arrange: (app: Installation, task: (job: string) => () => Promise<unknown>) => Promise<() => Promise<unknown>>, options: InstallOptions = {}, mode: Parameters<typeof install>[0] = 'user_based'): CommandRun => ({
  what,
  events,
  arrange: async () => {
    const { app, task, database, settle } = await installed(options, mode);
    const act = await arrange(app, task);
    return { database, settle, act };
  },
});

/** The reads of a test of a source with two entity types and three ends of relationships; the privileges read is refused, as Community refuses it. */
const sourceReads = (ids: StableIds): readonly Expected[] => [
  durable('source.capabilities'),
  durable('source.privileges', 'failed'),
  durable('source.schema_tokens'),
  durable('source.schema_indexes'),
  ...(ids === 'unconstrained' ? [durable('source.stable_id_duplicates'), durable('source.stable_id_duplicates')] : []),
  durable('source.degree_probe'),
  durable('source.degree_probe'),
  durable('source.degree_probe'),
];

const testSource = (ids: StableIds): CommandRun =>
  onInstallation(`a source whose IDs are ${ids}`, sourceReads(ids), async (app) => {
    const { run } = sourceTestCommand(app, folder, ids);
    return async () => expect(await run()).toBe(0);
  });

/** `source rebind` of the installation's source, over a mapping file that names the same connection. */
const rebind = (app: Installation) => async (code: number): Promise<void> => {
  const config = join(folder, 'rebind.yaml');
  writeFileSync(config, fileOf(baseSource({ id: 'demo', ...MARKED_CONNECTION })));
  let stderr = '';
  const ran = await runSourceRebindCommand(['rebind', 'demo', '--confirm', 'demo'], { DATABASE_URL: app.database.appUrl, NEBURYX_CONFIG: config }, { stdout: { write: () => true }, stderr: { write: (text) => (stderr += text) } });
  expect(ran, stderr).toBe(code);
};

async function investigationOnSource(app: Installation, tested: boolean): Promise<void> {
  const session = await app.signIn(app.people.first);
  if (tested) await ok(app, session, { method: 'POST', url: '/v1/sources/demo/test' });
  await openInvestigation({ app, session });
}

const repointed = (app: Installation) => rows(app.database.ownerUrl, `UPDATE investigations SET source_identity_hash = repeat('0', 64)`);

const SCHEMA = {
  schemaTokens: [{ labels: ['Person', 'Place'], labelsCut: false, types: ['LINKS_TO'], typesCut: false, propertyKeys: ['ref'], propertyKeysCut: false }],
  schemaIndexes: [{ indexes: [{ name: 'person_ref', type: 'RANGE', entityType: 'NODE', labelsOrTypes: ['Person'], properties: ['ref'], state: 'ONLINE' }], truncated: false }],
  rows: [{ constraints: [{ name: 'person_ref_unique', type: 'UNIQUENESS', entityType: 'NODE', labelsOrTypes: ['Person'], properties: ['ref'] }], truncated: false }],
};

async function init(app: Installation): Promise<void> {
  const fake = fakeDrivers(SCHEMA);
  let stderr = '';
  const env = { DATABASE_URL: app.database.appUrl, NEO4J_USERNAME: SOURCE_LOGIN, NEO4J_PASSWORD: SOURCE_PASSWORD };
  const uri = `bolt://${marked('host')}.example.test:7687`;
  const code = await runInitCommand(['--source', 'drafted', '--uri', uri], env, {
    stdout: { write: () => true },
    stderr: { write: (text) => (stderr += text) },
    openSourceGate: (options) => {
      const executor = createNeo4jExecutor({ sources: options.mapping.sources, env: options.env, logger: options.logger, createDriver: fake.factory });
      const parts = assembleGate({ mapping: options.mapping, seams: options.seams, executor, logger: options.logger });
      return { gate: parts.gate, system: parts.system, indexes: parts.indexes, catalog: parts.catalog, close: () => executor.close() };
    },
  });
  expect(code, stderr).toBe(0);
  // the marked address and login are what the driver connects with
  expect(fake.drivers.map((driver) => [driver.settings.uri, driver.settings.username])).toContainEqual([uri, SOURCE_LOGIN]);
}

const withAccount = async (app: Installation, ...then: readonly (readonly string[])[]): Promise<void> => {
  await app.account(CAL);
  for (const words of then) await exits(app.hostCommand(...words));
};

const breakGlass = (what: string, events: readonly Expected[], arrange: (app: Installation) => Promise<() => Promise<unknown>>): CommandRun => onInstallation(what, events, arrange, { breakGlass: true }, 'sso');

const LINK_SECRET_ENV = 'NEBURYX_LINK_SECRET';

/** `type-rules` over a mapping file that hides a type of the installation's source from a role, as the operator runs it on the host. */
const typeRules = (app: Installation) => {
  const config = join(folder, 'type-rules.yaml');
  writeFileSync(config, ruledFileOf(baseSource({ id: 'demo', ...MARKED_CONNECTION, hidden_types: { viewer: { entities: ['node_b'] } } })));
  return async (...words: readonly string[]): Promise<void> => {
    let stderr = '';
    const code = await runTypeRulesCommand(words, { DATABASE_URL: app.database.appUrl, NEBURYX_CONFIG: config }, { stdout: { write: () => true }, stderr: { write: (text) => (stderr += text) } });
    expect(code, stderr).toBe(0);
  };
};

const COMMAND_RUNS: Readonly<Record<string, readonly CommandRun[]>> = {
  api: [
    {
      what: 'the start, with no removal run',
      events: [],
      arrange: async () => {
        const { database, migrate, start, settle } = await retaining();
        await migrate();
        return { database, settle, act: start };
      },
    },
    removal('purge-deleted-investigations'),
    removal('purge-deleted-patterns'),
    removal('purge-expired-evidence-packs'),
    removal('purge-pattern-history'),
    removal('audit-retention'),
    removal('remove-kept-assistant-chats'),
  ],
  migrate: [
    {
      what: 'on an empty database',
      events: [],
      arrange: async () => {
        const { database, migrate } = await retaining();
        return { database, act: migrate };
      },
    },
  ],
  init: [onInstallation('the schema of a source', [], async (app) => () => init(app))],
  'type-rules': [
    onInstallation('a comparison with what is recorded', [], async (app) => {
      const run = typeRules(app);
      await run('record');
      return () => run();
    }),
  ],
  'type-rules record': [
    onInstallation('a rule not yet recorded', [privileged('source.type_rules.record')], async (app) => {
      const run = typeRules(app);
      return () => run('record');
    }),
    onInstallation('with nothing to change', [], async (app) => {
      const run = typeRules(app);
      await run('record');
      return () => run('record');
    }),
  ],
  'test-source': [testSource('constrained'), testSource('unconstrained')],
  'test-source --write-probe': [
    {
      ...onInstallation('a source with its write probe', [...sourceReads('unconstrained'), durable('source.write_probe')], async (app) => {
        const { run, probe } = sourceTestCommand(app, folder, 'unconstrained');
        return async () => {
          expect(await run('--write-probe')).toBe(0);
          expect(probe.sessions.length).toBeGreaterThan(0);
          expect(probe.settings.map((settings) => [settings.uri, settings.username])).toContainEqual([MARKED_CONNECTION.uri, SOURCE_LOGIN]);
        };
      }),
    },
  ],
  'source rebind': [
    onInstallation(
      'a re-pointed source',
      [privileged('source.rebind')],
      async (app) => {
        await investigationOnSource(app, true);
        await repointed(app);
        return () => rebind(app)(0);
      },
      { answers: serverAnswers('constrained') },
    ),
    onInstallation(
      'with nothing to rebind',
      [],
      async (app) => {
        await investigationOnSource(app, true);
        return () => rebind(app)(0);
      },
      { answers: serverAnswers('constrained') },
    ),
    onInstallation('refused before the connection is tested', [], async (app) => {
      await investigationOnSource(app, false);
      await repointed(app);
      return () => rebind(app)(1);
    }),
  ],
  'admin invite': [onInstallation('a new person', [privileged('user.invite')], async (app) => () => exits(app.command('invite', '--role', 'investigator', DEE)))],
  'admin recovery-link': (
    [
      ['password', 'user.password_reset'],
      ['authenticator', 'user.authenticator_reset'],
    ] as const
  ).map(([factor, action]) =>
    onInstallation(`for a ${factor}`, [privileged(action)], async (app) => {
      await withAccount(app);
      return () => exits(app.command('recovery-link', '--reset', factor, CAL));
    }),
  ),
  'admin disable': [
    onInstallation('an account', [privileged('user.disable')], async (app) => {
      await withAccount(app);
      return () => exits(app.command('disable', CAL));
    }),
    onInstallation('an open invite', [privileged('user.invite.revoke')], async (app) => {
      await exits(app.command('invite', '--role', 'investigator', DEE));
      return () => exits(app.command('disable', DEE));
    }),
    onInstallation('an account with an open recovery link they issued', [privileged('user.disable'), privileged('user.recovery_link.revoke')], async (app) => {
      await withAccount(app);
      await app.account(DEE);
      await app.sql("INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) SELECT gen_random_uuid(), 'password_reset', person.id, sha256(gen_random_uuid()::text::bytea), issuer.id, now(), now() + interval '1 hour' FROM users person, users issuer WHERE issuer.login_name = $1 AND person.login_name = $2", [CAL, DEE]);
      return () => exits(app.command('disable', CAL));
    }),
  ],
  'admin enable': [
    onInstallation('a disabled account', [privileged('user.enable')], async (app) => {
      await withAccount(app);
      await exits(app.command('disable', CAL));
      return () => exits(app.command('enable', CAL));
    }),
  ],
  'admin break-glass': [
    breakGlass('create', [privileged('user.break_glass.create')], async (app) => () => app.makeBreakGlass(GLASS)),
    breakGlass('replace', [privileged('user.break_glass.replace')], async (app) => {
      await app.makeBreakGlass(GLASS);
      return () => app.makeBreakGlass(GLASS, PASSWORD, ['create', '--replace']);
    }),
    breakGlass('unlock', [privileged('user.break_glass.unlock')], async (app) => {
      await app.makeBreakGlass(GLASS);
      return () => exits(app.command('break-glass', 'unlock'));
    }),
  ],
  grant: [
    onInstallation('a source to a person', [privileged('admin.grants.update')], async (app) => {
      await withAccount(app);
      return () => exits(app.hostCommand('grant', CAL, 'demo'));
    }),
  ],
  revoke: [
    onInstallation('a grant that is held', [privileged('admin.grants.update')], async (app) => {
      await withAccount(app, ['grant', CAL, 'demo']);
      return () => exits(app.hostCommand('revoke', CAL, 'demo'));
    }),
  ],
  grants: [
    onInstallation('the grants that are held', [], async (app) => {
      await withAccount(app, ['grant', CAL, 'demo']);
      return () => exits(app.hostCommand('grants'));
    }),
  ],
  link: [
    onInstallation('a signed link', [], async (app) => () => exits(app.hostCommand('link', 'demo', 'widget', 'W-1')), {
      links: { secret_env: LINK_SECRET_ENV },
      env: { [LINK_SECRET_ENV]: randomBytes(32).toString('base64') },
    }),
  ],
  'verify-audit': [
    onInstallation('a sealed trail', [], async (app, task) => {
      await oldEvent(app.database);
      await task('audit-seals')();
      return () => exits(app.hostCommand('verify-audit'));
    }),
  ],
  'verify-pack': [
    onInstallation('a pack and its key', [], async (app) => {
      const packFile = join(folder, 'pack.zip');
      const keyFile = join(folder, 'pack-key.pem');
      writeFileSync(packFile, (await createSamplePack()).bytes);
      writeFileSync(keyFile, testPublicKeyPem);
      return () => exits(app.hostCommand('verify-pack', packFile, '--public-key', keyFile));
    }),
  ],
};

describe('the runs of the host commands and the scheduled jobs', () => {
  it('cover every command row and every listed job, with the events each says', () => {
    expect(runsProblems({ rules: COMMAND_RULES, commands: COMMAND_RUNS, jobs: JOBS, jobRuns: JOB_RUNS })).toEqual([]);
  });
});

describe('a host command run against Postgres', () => {
  it.each(Object.entries(COMMAND_RUNS).flatMap(([row, runs]) => runs.map((run) => ({ row, what: run.what, run }))))('$row ($what) adds the rows expected and no other', async ({ run }) => {
    const world = await run.arrange();
    expect(await addedBy(world, world.act)).toEqual(rowsOf(run.events));
  });
});

describe('a scheduled job run against Postgres', () => {
  it.each(Object.entries(JOB_RUNS).map(([name, run]) => ({ name, run })))('$name adds its rows with something to do, and none with nothing to do', async ({ run }) => {
    const job = await run.start();
    expect(await job.due()).toBe(0);
    expect(await addedBy(job, job.task), 'before anything is due').toEqual([]);
    await job.arrange();
    expect(await job.due()).toBeGreaterThan(0);
    expect(await addedBy(job, job.task)).toEqual(rowsOf(run.events));
    expect(await job.due(), 'the job left work undone').toBe(0);
    expect(await addedBy(job, job.task), 'once the work is done').toEqual([]);
  });
});
