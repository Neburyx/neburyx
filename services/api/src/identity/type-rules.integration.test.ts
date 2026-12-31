import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditDetailSchema, isAuditDetailOf } from '@neburyx/contracts';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuditStore } from '../audit/store-sink.js';
import type { SourceGate, SourceGateOptions } from '../gate/source-gate.js';
import { loadMappingFile, MAX_MAPPING_BYTES, parseMapping } from '../mapping/load.js';
import { effectiveRulesOf } from '../mapping/type-rules.js';
import { migratePlain } from '../testing/audit-fixtures.js';
import { removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { largestTypeRules } from '../testing/largest-type-rules.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { testSourceGate } from '../testing/source-gate.js';
import { serverExecutor } from '../testing/source-tester.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';
import { runTypeRulesCommand, type TypeRulesIo } from '../type-rules/command.js';

const ACTION = 'source.type_rules.record';
const APPEND = 'public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb)';
const RULE = { viewer: { entities: ['member'], relationships: ['OWNS'] } };
const OTHER = { viewer: { entities: ['item'] } };
const SECOND = { viewer: { entities: ['vault'] } };
const RECORDED = 'recorded: restart every process with this file\n';
const UNCHANGED = 'nothing changes: the file is what is recorded\n';
const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const START_ENV = { ...TOTP_ENVIRONMENT, DEMO_USER: 'synthetic-user', DEMO_PASSWORD: 'synthetic-password' };

let postgres: TestPostgres;
const folder = mkdtempSync(join(tmpdir(), 'type-rules-record-'));

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  rmSync(folder, { recursive: true, force: true });
});

/** A file with the source `demo` under `rule`, and with the source `second` under `second` where one is given. */
const fileText = (rule: unknown, second?: unknown): string =>
  stringify(
    { auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [hiddenSource(rule === undefined ? {} : { hidden_types: rule }), ...(second === undefined ? [] : [hiddenSource({ id: 'second', hidden_types: second })])] },
    { aliasDuplicateObjects: false, blockQuote: false },
  );

let files = 0;
function written(text: string): string {
  files += 1;
  const file = join(folder, `neburyx-${files}.yaml`);
  writeFileSync(file, text);
  return file;
}

async function record(database: TestDatabase, text: string, io: Partial<TypeRulesIo> = {}): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  const file = written(text);
  let out = '';
  let err = '';
  const code = await runTypeRulesCommand(['record'], { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file }, { stdout: { write: (chunk) => (out += chunk) }, stderr: { write: (chunk) => (err += chunk) }, ...io });
  return { code, out, err };
}

const stored = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT source_id, rules, xmin::text AS written_by FROM recorded_type_rules ORDER BY source_id');
const events = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT source_id, action, result, actor_role, detail, xmin::text AS written_by FROM audit_events WHERE action = $1 ORDER BY at, source_id', [ACTION]);
const rulesOf = (text: string) => effectiveRulesOf(parseMapping(text, 'neburyx.yaml'));
const recordedRows = async (database: TestDatabase) => Object.fromEntries((await stored(database)).map((row) => [String(row['source_id']), row['rules']]));

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await migratePlain(database)).code).toBe(0);
  return database;
}

const none = { entities: [], relationships: [] };

describe('type-rules record on a migrated database that no API has started on', () => {
  it('records a first install, each event in the transaction of its row, and touches nothing of the sources', async () => {
    const database = await migrated();

    expect(await record(database, fileText(RULE, SECOND))).toMatchObject({ code: 0, err: '' });

    expect(await recordedRows(database)).toEqual(rulesOf(fileText(RULE, SECOND)));
    const written = await events(database);
    expect(written.map((event) => [event['source_id'], event['action'], event['result'], event['actor_role'], event['detail']])).toEqual([
      ['demo', ACTION, 'success', 'system', { typeRules: { viewer: { hidden: { entities: ['member', 'person'], relationships: ['OWNS'] }, shown: none } } }],
      ['second', ACTION, 'success', 'system', { typeRules: { viewer: { hidden: { entities: ['vault'], relationships: [] }, shown: none } } }],
    ]);
    const transactions = new Set([...written, ...(await stored(database))].map((row) => row['written_by']));
    expect(transactions.size).toBe(1);
    expect(await rows(database.ownerUrl, 'SELECT * FROM deployment')).toEqual([]);
    expect(await rows(database.ownerUrl, 'SELECT * FROM sources')).toEqual([]);
  });

  it('makes the audit partition of the month where it is missing, and records', async () => {
    const database = await migrated();
    const month = new Date().toISOString().slice(0, 7).split('-');
    await rows(database.ownerUrl, `DROP TABLE public.audit_events_y${month[0]}m${month[1]}`);

    expect(await record(database, fileText(RULE))).toMatchObject({ code: 0, err: '' });

    expect(await events(database)).toHaveLength(1);
    expect(await recordedRows(database)).toEqual(rulesOf(fileText(RULE)));
  });

  it('records a source new in the file, and leaves the record of a source the file does not name', async () => {
    const database = await migrated();
    await record(database, fileText(RULE));

    await record(database, fileText(RULE, SECOND));
    expect((await events(database)).map((event) => event['source_id'])).toEqual(['demo', 'second']);
    const both = await stored(database);

    expect(await record(database, fileText(OTHER))).toMatchObject({ code: 0, err: '' });
    expect((await stored(database)).filter((row) => row['source_id'] === 'second')).toEqual(both.filter((row) => row['source_id'] === 'second'));
    expect((await events(database)).map((event) => event['source_id'])).toEqual(['demo', 'second', 'demo']);
  });

  it('takes the row of a source whose rules were all removed, and audits it', async () => {
    const database = await migrated();
    await record(database, fileText(RULE));

    expect(await record(database, fileText(undefined))).toMatchObject({ code: 0, err: '' });

    expect(await stored(database)).toEqual([]);
    expect((await events(database)).at(-1)?.['detail']).toEqual({ typeRules: { viewer: { hidden: none, shown: { entities: ['member', 'person'], relationships: ['OWNS'] } } } });
  });

  it('writes nothing on a second run of the same file', async () => {
    const database = await migrated();
    await record(database, fileText(RULE));
    const before = { rows: await stored(database), events: await events(database) };

    expect(await record(database, fileText(RULE))).toEqual({ code: 0, out: UNCHANGED, err: '' });

    expect({ rows: await stored(database), events: await events(database) }).toEqual(before);
  });

  it('says that nothing was recorded on a database that was not migrated', async () => {
    const result = await record(await postgres.newDatabase(), fileText(RULE));
    expect(result).toEqual({ code: 1, out: '', err: 'nothing was recorded: the database schema is behind this version; run neburyx migrate\n' });
  });
});

const partitionOfThisMonth = async (database: TestDatabase) => {
  const [year, month] = new Date().toISOString().slice(0, 7).split('-');
  const name = `audit_events_y${year}m${month}`;
  return { name, missing: async () => (await rows(database.ownerUrl, 'SELECT to_regclass($1) IS NULL AS missing', [`public.${name}`]))[0]?.['missing'] };
};

describe('a run that records nothing where the month has no audit partition', () => {
  it('makes none when the file is what is recorded', async () => {
    const database = await migrated();
    await record(database, fileText(RULE));
    const partition = await partitionOfThisMonth(database);
    await rows(database.ownerUrl, `DROP TABLE public.${partition.name}`);

    expect(await record(database, fileText(RULE))).toEqual({ code: 0, out: UNCHANGED, err: '' });
    expect(await partition.missing()).toBe(true);
  });

  it('leaves none when the event of the change is refused', async () => {
    const database = await migrated();
    const partition = await partitionOfThisMonth(database);
    await rows(database.ownerUrl, `DROP TABLE public.${partition.name}`);
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION ${APPEND} FROM ${database.appRole}`);

    expect(await record(database, fileText(RULE))).toMatchObject({ code: 1, out: '' });
    expect(await partition.missing()).toBe(true);
    expect(await recordedRows(database)).toEqual({});
  });
});

describe('a record whose event the database refuses', () => {
  const REFUSED = { code: 1, out: '', err: 'nothing was recorded: the event of the change could not be stored\n' };

  it('records nothing and exits 1 while the database refuses the event, and records once it takes it', async () => {
    const database = await migrated();
    await record(database, fileText(RULE));
    const before = { rows: await stored(database), events: await events(database) };
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION ${APPEND} FROM ${database.appRole}`);

    expect(await record(database, fileText(OTHER))).toEqual(REFUSED);
    expect(await record(database, fileText(undefined))).toEqual(REFUSED);
    expect({ rows: await stored(database), events: await events(database) }).toEqual(before);

    await rows(database.ownerUrl, `GRANT EXECUTE ON FUNCTION ${APPEND} TO ${database.appRole}`);
    expect(await record(database, fileText(OTHER))).toMatchObject({ code: 0, err: '' });
    expect(await events(database)).toHaveLength(2);
  });

  it('records no source and keeps no event when the event of a later source is refused', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `CREATE FUNCTION refuse_second() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.source_id = 'second' THEN RAISE EXCEPTION 'refused for this test'; END IF; RETURN NEW; END $$`);
    await rows(database.ownerUrl, 'CREATE TRIGGER refuse_second BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_second()');

    expect(await record(database, fileText(RULE, SECOND))).toEqual(REFUSED);

    expect(await stored(database)).toEqual([]);
    expect(await events(database)).toEqual([]);
  });
});

/** An audit writer that holds the first event back until it is let go, so that a run stays inside its transaction. */
function heldWriter(): { readonly openAuditStore: NonNullable<TypeRulesIo['openAuditStore']>; readonly reached: Promise<void>; readonly letGo: () => void } {
  let arrive: () => void = () => undefined;
  let letGo: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const held = new Promise<void>((resolve) => (letGo = resolve));
  return {
    reached,
    letGo: () => letGo(),
    openAuditStore: (context) => {
      const store = createAuditStore(context);
      return {
        ...store,
        sink: {
          async record(event, options) {
            arrive();
            await held;
            await store.sink.record(event, options);
          },
        },
      };
    },
  };
}

/** How many sessions wait for a lock on the table of the record. */
async function waiting(database: TestDatabase): Promise<number> {
  const client = new pg.Client({ connectionString: database.ownerUrl });
  await client.connect();
  try {
    const found = await client.query(`SELECT 1 FROM pg_locks WHERE relation = 'recorded_type_rules'::regclass AND NOT granted`);
    return found.rowCount ?? 0;
  } finally {
    await client.end();
  }
}

describe('two records at once where the month has no audit partition', () => {
  it('both finish, though both find it missing', async () => {
    const database = await migrated();
    const month = new Date().toISOString().slice(0, 7).split('-');
    await rows(database.ownerUrl, `DROP TABLE public.audit_events_y${month[0]}m${month[1]}`);

    const runs = await Promise.all([record(database, fileText(RULE)), record(database, fileText(RULE))]);

    expect(runs.map((run) => [run.code, run.err])).toEqual([[0, ''], [0, '']]);
    expect(await events(database)).toHaveLength(1);
  });
});

describe('two records at once, on a first run with no row to lock', () => {
  async function together(database: TestDatabase, first: string, second: string) {
    const writer = heldWriter();
    const earlier = record(database, first, { openAuditStore: writer.openAuditStore });
    await writer.reached;
    const later = record(database, second);
    await vi.waitFor(async () => expect(await waiting(database)).toBe(1), { timeout: 5_000, interval: 50 });
    writer.letGo();
    return Promise.all([earlier, later]);
  }

  it('compares the later run with what the earlier one recorded', async () => {
    const database = await migrated();

    const [earlier, later] = await together(database, fileText(RULE), fileText(OTHER));

    expect(earlier.out).toContain(RECORDED);
    expect(later).toMatchObject({ code: 0, err: '' });
    expect(later.out).toContain('newly shown: entity types member, person; labels Person; relationship types OWNS');
    expect(await recordedRows(database)).toEqual(rulesOf(fileText(OTHER)));
    expect((await events(database)).map((event) => event['detail'])).toEqual([
      { typeRules: { viewer: { hidden: { entities: ['member', 'person'], relationships: ['OWNS'] }, shown: none } } },
      { typeRules: { viewer: { hidden: { entities: ['item'], relationships: [] }, shown: { entities: ['member', 'person'], relationships: ['OWNS'] } } } },
    ]);
  });

  it('writes one event for the same file run twice', async () => {
    const database = await migrated();

    const [earlier, later] = await together(database, fileText(RULE), fileText(RULE));

    expect(earlier.out).toContain(RECORDED);
    expect(later).toEqual({ code: 0, out: UNCHANGED, err: '' });
    expect(await events(database)).toHaveLength(1);
  });
});

describe('the largest rule a file may hold', () => {
  it('is recorded, and its stored event is of the audit schema, with every name newly hidden and every name of the file before newly shown', async () => {
    const database = await migrated();
    const before = largestTypeRules('b');
    const after = largestTypeRules('a');
    expect(Buffer.byteLength(after.text)).toBeGreaterThan(MAX_MAPPING_BYTES * 0.75);
    expect(await record(database, before.text)).toMatchObject({ code: 0, err: '' });

    expect(await record(database, after.text)).toMatchObject({ code: 0, err: '' });

    const detail = auditDetailSchema.parse((await events(database)).at(-1)?.['detail']);
    if (!('typeRules' in detail)) throw new Error('the detail is not of a change of rules');
    expect(isAuditDetailOf(ACTION, detail)).toBe(true);
    for (const role of ['administrator', 'investigator', 'viewer'] as const) {
      expect(detail.typeRules[role]?.hidden.entities).toHaveLength(after.entities.length);
      expect(detail.typeRules[role]?.shown.entities).toHaveLength(before.entities.length);
      expect(detail.typeRules[role]?.hidden.relationships).toEqual([...after.relationships].sort());
    }
  });
});

/** The migrate command as an operator runs it, with the migrations of `directory`. */
async function migrate(database: TestDatabase, directory = SHIPPED): Promise<void> {
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: written(fileText(undefined)) }, directory, BUILD);
  expect([result.code, result.stderr]).toEqual([0, '']);
}

/** One start of the application over the file, closed at once, with what it opened towards a source and whether it started the jobs. */
async function startOn(database: TestDatabase, text: string): Promise<{ readonly code: number; readonly stderr: string; readonly sourcesOpened: number; readonly jobsStarted: number }> {
  const file = written(text);
  const openSourceGate = vi.fn((_options: SourceGateOptions): SourceGate => ({ ...testSourceGate(loadMappingFile(file), { executor: serverExecutor() }), close: () => Promise.resolve() }));
  const startJobRunner = vi.fn(() => Promise.resolve(undefined));
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...START_ENV }, undefined, { ...BUILD, openSourceGate, startJobRunner, startupProblem: () => undefined });
  await stopApi(result);
  return { code: result.exitCode, stderr, sourcesOpened: openSourceGate.mock.calls.length, jobsStarted: startJobRunner.mock.calls.length };
}

const STARTED = { code: 0, stderr: '', sourcesOpened: 1, jobsStarted: 1 };
const refusedFor = (source: string) => ({
  code: 1,
  stderr: `the type rules of source ${source} differ from the recorded ones: run neburyx type-rules to compare, then neburyx type-rules record and start every process with this file, or start with the file that is recorded\n`,
  sourcesOpened: 0,
  jobsStarted: 0,
});

async function installed(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  await migrate(database);
  return database;
}

/** What a start may write: the sign-in mode and the sources; and the record, which it never writes. */
const held = async (database: TestDatabase) => ({
  deployment: await rows(database.ownerUrl, 'SELECT identity_mode, xmin::text AS written_by FROM deployment'),
  sources: await rows(database.ownerUrl, 'SELECT *, xmin::text AS written_by FROM sources ORDER BY id'),
  record: await stored(database),
});

describe('a start compares the file with the record', () => {
  it('starts a file that hides nothing where nothing is recorded, and records nothing', async () => {
    const database = await installed();

    expect(await startOn(database, fileText(undefined))).toEqual(STARTED);

    expect(await stored(database)).toEqual([]);
  });

  /** The database as before the migration of the record, but for its history, so that only the missing table tells. */
  const withoutRecordTable = async (): Promise<TestDatabase> => {
    const database = await installed();
    await rows(database.ownerUrl, 'DROP TABLE recorded_type_rules');
    return database;
  };

  it('starts a file without a rule where the database has no table of the record', async () => {
    const database = await withoutRecordTable();

    expect(await startOn(database, fileText(undefined))).toEqual(STARTED);
  });

  it('refuses a file with a rule where the database has no table of the record, saying to migrate first, with nothing stored', async () => {
    const database = await withoutRecordTable();

    expect(await startOn(database, fileText(RULE))).toEqual({ code: 1, stderr: 'the mapping file has type rules and the database schema is behind this version: run neburyx migrate first\n', sourcesOpened: 0, jobsStarted: 0 });

    expect(await rows(database.ownerUrl, 'SELECT * FROM deployment')).toEqual([]);
    expect(await rows(database.ownerUrl, 'SELECT * FROM sources')).toEqual([]);
  });

  it.each([
    ['the login may not read it', (database: TestDatabase) => `REVOKE SELECT ON recorded_type_rules FROM ${database.appRole}`],
    ['a row of it is damaged', () => `INSERT INTO recorded_type_rules (source_id, rules) VALUES ('demo', '{"viewer": 1}')`],
    // the table is in its place, and the login cannot reach into the schema that holds it
    ['the login may not use its schema', (database: TestDatabase) => `REVOKE USAGE ON SCHEMA public FROM PUBLIC, ${database.appRole}`],
  ])('refuses a file with a rule and one without where the record is there and %s', async (_what, broken) => {
    const database = await installed();
    await rows(database.ownerUrl, broken(database));

    for (const rule of [RULE, undefined]) {
      const refused = await startOn(database, fileText(rule));
      expect([refused.code, refused.sourcesOpened, refused.jobsStarted], refused.stderr).toEqual([1, 0, 0]);
      expect(refused.stderr).not.toContain('differ');
    }
    expect(await rows(database.ownerUrl, 'SELECT * FROM sources')).toEqual([]);
  });

  it('refuses a first start of a file with a rule until the rule is recorded, with nothing stored', async () => {
    const database = await installed();

    expect(await startOn(database, fileText(RULE))).toEqual(refusedFor('demo'));
    expect(await held(database)).toEqual({ deployment: [], sources: [], record: [] });

    expect(await record(database, fileText(RULE))).toMatchObject({ code: 0 });
    const recorded = await stored(database);
    expect(await startOn(database, fileText(RULE))).toEqual(STARTED);
    expect(await stored(database)).toEqual(recorded);
  });

  it('refuses an older file that lacks a source and hides less, and leaves the stored sources and the record as they were', async () => {
    const database = await installed();
    await record(database, fileText(RULE, SECOND));
    expect(await startOn(database, fileText(RULE, SECOND))).toEqual(STARTED);
    const before = await held(database);
    expect(before.sources).toHaveLength(2);

    expect(await startOn(database, fileText(undefined))).toEqual(refusedFor('demo'));

    expect(await held(database)).toEqual(before);
  });

  it('starts without a source that has a recorded rule, and refuses it added back with other rules until they are recorded', async () => {
    const database = await installed();
    await record(database, fileText(RULE, SECOND));
    const recorded = await stored(database);

    expect(await startOn(database, fileText(RULE))).toEqual(STARTED);
    expect(await startOn(database, fileText(RULE, OTHER))).toEqual(refusedFor('second'));
    expect(await stored(database)).toEqual(recorded);

    await record(database, fileText(RULE, OTHER));
    expect(await startOn(database, fileText(RULE, OTHER))).toEqual(STARTED);
  });
});

describe('an upgrade of a database that migrate has not brought up to date', () => {
  const NEEDS_MIGRATE = 'the mapping file has type rules and the database schema is behind this version: run neburyx migrate first\n';
  const NO_AUDIT_STORE = 'the audit store cannot take a write (missing-function): the database must hold the audit_events table and the audit_append function (run neburyx migrate) and the application login must be allowed to run it\n';

  async function migratedBefore(first: string): Promise<TestDatabase> {
    const directory = mkdtempSync(join(folder, 'release-'));
    cpSync(SHIPPED, directory, { recursive: true, filter: (source) => !/^\d{4}-/u.test(basename(source)) || basename(source) < first });
    const database = await postgres.newDatabase();
    await migrate(database, directory);
    return database;
  }

  /** A database as release 0.2.2 left it: its migrations end before the audit trail that is written through a function. */
  const ofRelease022 = () => migratedBefore('0035');

  it('does not start on the database of release 0.2.2 without a rule, at the audit store, and starts once migrate has run', async () => {
    const database = await ofRelease022();

    expect(await startOn(database, fileText(undefined))).toEqual({ code: 1, stderr: NO_AUDIT_STORE, sourcesOpened: expect.any(Number), jobsStarted: 0 });

    await migrate(database);
    expect(await startOn(database, fileText(undefined))).toEqual(STARTED);
  });

  it('does not start on the database of release 0.2.2 with a rule, saying to migrate first, and starts once it has run and the rule is recorded', async () => {
    const database = await ofRelease022();

    expect(await startOn(database, fileText(RULE))).toEqual({ code: 1, stderr: NEEDS_MIGRATE, sourcesOpened: 0, jobsStarted: 0 });

    await migrate(database);
    expect((await record(database, fileText(RULE))).code).toBe(0);
    expect(await startOn(database, fileText(RULE))).toEqual(STARTED);
  });

  it('starts without a rule on a database from before the table of the record, is not ready, and is ready once migrate has run, without a restart', async () => {
    const database = await migratedBefore('0050');
    const file = written(fileText(undefined));
    const openSourceGate = (_options: SourceGateOptions): SourceGate => ({ ...testSourceGate(loadMappingFile(file), { executor: serverExecutor() }), close: () => Promise.resolve() });
    const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...START_ENV }, undefined, { ...BUILD, openSourceGate, startJobRunner: () => Promise.resolve(undefined), startupProblem: () => undefined });
    if (result.exitCode !== 0) throw new Error(stderr);
    const ready = async () => {
      const response = await result.app.inject({ method: 'GET', url: '/readyz' });
      return [response.statusCode, response.json<{ readonly checks: { readonly migrations: unknown } }>().checks.migrations];
    };

    expect(await ready()).toEqual([503, 'pending']);
    await migrate(database);
    expect(await ready()).toEqual([200, 'ok']);
    expect(await rows(database.ownerUrl, "SELECT to_regclass('recorded_type_rules') IS NOT NULL AS record, to_regclass('settings') IS NOT NULL AS settings")).toEqual([{ record: true, settings: true }]);
    await stopApi(result);
  });
});
