import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditDetailSchema, isAuditDetailOf } from '@neburyx/contracts';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuditStore } from '../audit/store-sink.js';
import { MAX_MAPPING_BYTES, parseMapping } from '../mapping/load.js';
import { effectiveRulesOf } from '../mapping/type-rules.js';
import { migratePlain } from '../testing/audit-fixtures.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { largestTypeRules } from '../testing/largest-type-rules.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { runTypeRulesCommand, type TypeRulesIo } from '../type-rules/command.js';

const ACTION = 'source.type_rules.record';
const APPEND = 'public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb)';
const RULE = { viewer: { entities: ['member'], relationships: ['OWNS'] } };
const OTHER = { viewer: { entities: ['item'] } };
const SECOND = { viewer: { entities: ['vault'] } };
const RECORDED = 'recorded: restart every process with this file\n';
const UNCHANGED = 'nothing changes: the file is what is recorded\n';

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
    { auth: { mode: 'user_based' }, sources: [hiddenSource(rule === undefined ? {} : { hidden_types: rule }), ...(second === undefined ? [] : [hiddenSource({ id: 'second', hidden_types: second })])] },
    { aliasDuplicateObjects: false, blockQuote: false },
  );

let files = 0;
async function record(database: TestDatabase, text: string, io: Partial<TypeRulesIo> = {}): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  files += 1;
  const file = join(folder, `neburyx-${files}.yaml`);
  writeFileSync(file, text);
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
