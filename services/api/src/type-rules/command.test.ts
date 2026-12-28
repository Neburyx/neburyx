import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditDetailSchema, isAuditDetailOf, type AuditEvent, type AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { RecordOutcomeUnknownError, recordTypeRules } from '../db/type-rules-repository.js';
import { effectiveRulesOf, type EffectiveRules } from '../mapping/type-rules.js';
import { MAX_MAPPING_BYTES, parseMapping } from '../mapping/load.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { largestTypeRules } from '../testing/largest-type-rules.js';
import { baseSource, type Json } from '../testing/mapping.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { runMigrateCommand } from '../migrate/command.js';
import { runTestSourceCommand } from '../source-test/command.js';
import { runTypeRulesCommand, type TypeRulesIo } from './command.js';
import { ensureAuditPartitionWithin } from '../db/audit-partitions-repository.js';

const folder = mkdtempSync(join(tmpdir(), 'type-rules-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const DATABASE_URL = 'postgres://app_user:MARKER_DB_PASSWORD@db.example.test:5432/neburyx';
const URI = 'neo4j+s://MARKER_HOST.example.test:7687';
const AUTH = { kind: 'basic', username_env: 'MARKER_USER_VAR', password_env: 'MARKER_PASS_VAR' };
const LEAKS = ['MARKER', 'db.example.test', '127.0.0.1', 'app_user', 'neo4j+s', 'postgres:'];
const RULE = { viewer: { entities: ['member'], relationships: ['OWNS'] }, investigator: { relationships: ['KNOWS'] } };

const fileText = (rule: unknown, overrides: Json = {}, auth: Json = { auth: { mode: 'user_based' } }): string =>
  stringify({ ...auth, sources: [hiddenSource({ uri: URI, auth: AUTH, ...(rule === undefined ? {} : { hidden_types: rule }), ...overrides }), baseSource({ id: 'plain', uri: URI, auth: AUTH })] }, { aliasDuplicateObjects: false, blockQuote: false });

let counter = 0;
function environment(text: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  counter += 1;
  const file = join(folder, `neburyx-${counter}.yaml`);
  writeFileSync(file, text);
  return { DATABASE_URL, NEBURYX_CONFIG: file, ...extra };
}

const recordedOf = (rule: unknown, overrides: Json = {}): EffectiveRules => effectiveRulesOf(parseMapping(fileText(rule, overrides), 'neburyx.yaml'));

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly opened: number;
  readonly closed: number;
}

/** `recorded` is what the database holds, or what its read fails with; `real` opens the database the command ships with. */
async function run(env: Record<string, string | undefined>, recorded: EffectiveRules | { readonly failure: Error } | 'real' = {}, args: readonly string[] = []): Promise<Run> {
  let out = '';
  let err = '';
  let opened = 0;
  let closed = 0;
  const openDatabase: TypeRulesIo['openDatabase'] =
    recorded === 'real'
      ? undefined
      : () => {
          opened += 1;
          return {
            recordedRules: () => (recorded['failure'] instanceof Error ? Promise.reject(recorded['failure']) : Promise.resolve(recorded as EffectiveRules)),
            close: () => {
              closed += 1;
              return Promise.resolve();
            },
          };
        };
  const code = await runTypeRulesCommand(args, env, { stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) }, ...(openDatabase === undefined ? {} : { openDatabase }) });
  return { code, out, err, opened, closed };
}

const noLeak = (result: Run) => {
  for (const marker of LEAKS) expect(result.out + result.err).not.toContain(marker);
};

const sectionOf = (out: string, source: string): string => new RegExp(`^source ${source}\\n((?:  .*\\n)*)`, 'm').exec(out)?.[1] ?? '';

describe('wrong usage and settings', () => {
  it.each([[['extra']], [['--help']], [['record', 'extra']], [['record', '--force']], [['--record']], [['Record']]])('answers %j with the usage, opening nothing', async (args) => {
    const result = await run(environment(fileText(RULE)), {}, args);
    expect(result).toMatchObject({ code: 2, out: '', err: 'usage: neburyx type-rules [record]\n', opened: 0 });
  });

  it.each(['DATABASE_URL', 'NEBURYX_CONFIG'])('fails without %s, naming it', async (name) => {
    const result = await run(environment(fileText(RULE), { [name]: undefined }));
    expect(result).toMatchObject({ code: 1, out: '', opened: 0 });
    expect(result.err).toContain(name);
    noLeak(result);
  });
});

describe('a file the load refuses', () => {
  it('prints the fault with its key, source and line, and opens no database', async () => {
    const result = await run(environment(fileText({ viewer: { entities: ['unknown_type'] } })));
    expect(result).toMatchObject({ code: 1, out: '', opened: 0 });
    expect(result.err).toMatch(/sources\[0\]\.hidden_types\.viewer\.entities\[0\] \(source demo\) \(line \d+, column \d+\): names a type this source's mapping does not declare/);
    noLeak(result);
  });

  it('says of a rule with no auth.mode that it needs a sign-in mode', async () => {
    const result = await run(environment(fileText(RULE, {}, {})));
    expect(result).toMatchObject({ code: 1, out: '', opened: 0 });
    expect(result.err).toContain('needs a sign-in mode: set auth.mode, or remove the rule');
  });

  it.each(
    [
      ['a type the source does not declare', fileText({ viewer: { entities: ['unknown_type'] } })],
      ['a rule and no auth.mode', fileText(RULE, {}, {})],
    ].flatMap(([what, text]) => [[what, 'compares', [], text] as const, [what, 'records', ['record'], text] as const]),
  )('prints of %s, where it %s, word for word what test-source and migrate print of the same file', async (_what, _does, args, text) => {
    const env = { ...environment(text as string), DATABASE_MIGRATION_URL: DATABASE_URL, DATABASE_APP_ROLE: 'app' };
    const said = async (command: (stderr: { write(chunk: string): void }) => Promise<number>) => {
      let err = '';
      const code = await command({ write: (chunk) => void (err += chunk) });
      return { code, err };
    };
    const stdout = { write: () => true };
    const here = await said((stderr) => runTypeRulesCommand(args, env, { stdout, stderr }));
    expect(here).toMatchObject({ code: 1 });
    expect(here.err).toContain('sources[0].hidden_types');
    expect(await said((stderr) => runTestSourceCommand(['--name', 'demo'], env, { stdout, stderr }))).toEqual(here);
    expect(await said((stderr) => runMigrateCommand(env, { stdout, stderr, directory: folder }))).toEqual(here);
  });

  it('says of a file that cannot be read that it cannot', async () => {
    const result = await run({ DATABASE_URL, NEBURYX_CONFIG: join(folder, 'absent.yaml') });
    expect(result).toMatchObject({ code: 1, out: '', opened: 0 });
    expect(result.err).toContain('cannot be read');
  });
});

describe('the recorded rules it compares with', () => {
  it('are asked for the sources of the file only, whatever else the table holds', async () => {
    const asked: unknown[] = [];
    const code = await runTypeRulesCommand([], environment(fileText(RULE)), {
      stdout: { write: () => true },
      stderr: { write: () => true },
      openDatabase: () => ({ recordedRules: (sourceIds) => (asked.push(sourceIds), Promise.resolve({})), close: () => Promise.resolve() }),
    });
    expect([code, asked]).toEqual([0, [['demo', 'plain']]]);
  });
});

describe('a file with no rule and no auth.mode', () => {
  it('says that nothing is hidden and that rules need a sign-in mode', async () => {
    const result = await run(environment(fileText(undefined, {}, {})));
    expect(result).toMatchObject({ code: 0, err: '', closed: 1 });
    expect(result.out).toContain('no auth.mode is set, so nothing is hidden: rules need a sign-in mode\n');
    expect(sectionOf(result.out, 'demo')).toBe('  administrator (as recorded): nothing hidden\n  investigator (as recorded): nothing hidden\n  viewer (as recorded): nothing hidden\n');
    expect(result.out).toContain('the file is what is recorded\n');
  });

  it('still says that a recorded rule is not in the file', async () => {
    const result = await run(environment(fileText(undefined, {}, {})), recordedOf(RULE));
    expect(result.code).toBe(0);
    expect(result.out).toContain('viewer (not as recorded): nothing hidden\n');
    expect(result.out).toContain('the file is not what is recorded: record it with neburyx type-rules record, then restart every process with this file\n');
  });
});

describe('a database it cannot compare with', () => {
  const printedWithoutStatus = (result: Run) => {
    expect(result.code).toBe(1);
    expect(sectionOf(result.out, 'demo')).toContain('  viewer:\n    entity types: member, person (shared label)\n');
    expect(result.out).not.toContain('recorded');
    noLeak(result);
  };

  it('prints what the file hides and says the database could not be reached, with no address or login', async () => {
    const env = environment(fileText(RULE), { DATABASE_URL: 'postgres://app_user:MARKER_DB_PASSWORD@127.0.0.1:1/neburyx' });
    const result = await run(env, 'real');
    expect(result.err).toBe('cannot compare with the recorded rules: the database could not be reached\n');
    printedWithoutStatus(result);
  });

  it.each([
    ['a database that is not migrated', Object.assign(new Error('MARKER relation does not exist'), { code: '42P01' }), 'the database schema is behind this version; run neburyx migrate'],
    ['any other failure of the read', new Error('MARKER at db.example.test'), 'the recorded rules could not be read'],
  ])('says so of %s, and closes the database', async (_name, failure, sentence) => {
    const result = await run(environment(fileText(RULE)), { failure });
    expect(result.err).toBe(`cannot compare with the recorded rules: ${sentence}\n`);
    expect(result.closed).toBe(1);
    printedWithoutStatus(result);
  });
});

describe('the comparison', () => {
  it('prints for each source and role what is hidden, marking a type hidden through a shared label, and that it is what is recorded', async () => {
    const result = await run(environment(fileText(RULE)), recordedOf(RULE));
    expect(result).toMatchObject({ code: 0, err: '', opened: 1, closed: 1 });
    expect(result.out).toBe(
      [
        'source demo',
        '  administrator (as recorded): nothing hidden',
        '  investigator (as recorded):',
        '    entity types: none',
        '    labels: none',
        '    relationship types: KNOWS',
        '  viewer (as recorded):',
        '    entity types: member, person (shared label)',
        '    labels: Person',
        '    relationship types: OWNS',
        'source plain',
        '  administrator (as recorded): nothing hidden',
        '  investigator (as recorded): nothing hidden',
        '  viewer (as recorded): nothing hidden',
        'the file is what is recorded',
        '',
      ].join('\n'),
    );
    noLeak(result);
  });

  it.each([
    ['there is no record', RULE, {}, ['investigator', 'viewer']],
    ['a role has another rule', RULE, recordedOf({ ...RULE, viewer: { entities: ['item'] } }), ['viewer']],
    ['the record has a rule the file lacks', undefined, recordedOf({ administrator: { entities: ['vault'] } }), ['administrator']],
    [
      'only a label differs',
      RULE,
      recordedOf(RULE, { entities: [{ type: 'person', label: 'Human', stable_id: 'id', search: ['id'] }, { type: 'member', label: 'Human', stable_id: 'memberId' }, { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] }, { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] }] }),
      ['viewer'],
    ],
  ])('says which roles are not as recorded when %s', async (_name, rule, recorded, differing) => {
    const result = await run(environment(fileText(rule)), recorded);
    expect(result.code).toBe(0);
    const differ = [...sectionOf(result.out, 'demo').matchAll(/^ {2}(\w+) \(not as recorded\)/gm)].map((match) => match[1]);
    expect(differ).toEqual(differing);
    expect(sectionOf(result.out, 'plain')).not.toContain('not as recorded');
    expect(result.out).toContain('the file is not what is recorded: record it with neburyx type-rules record, then restart every process with this file\n');
  });

  it('leaves the record of a source the file does not name out of the comparison', async () => {
    const result = await run(environment(fileText(RULE)), { ...recordedOf(RULE), gone: { viewer: { entities: ['x'], labels: ['X'], relationships: [] } } });
    expect(result.out).not.toContain('gone');
    expect(result.out).toContain('the file is what is recorded\n');
  });

  it('contacts no source', async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected a port');
    const uri = `neo4j://127.0.0.1:${address.port}`;
    const result = await run(environment(fileText(RULE, { uri }), { MARKER_USER_VAR: 'u', MARKER_PASS_VAR: 'p' }));
    await new Promise((resolve) => server.close(resolve));
    expect(result.code).toBe(0);
    expect(connections).toBe(0);
  });
});

/** Stands in for the application database under the repository itself: what a transaction writes is kept only by its COMMIT. */
function fakeDatabase(initial: EffectiveRules, commit: () => { readonly command: string } = () => ({ command: 'COMMIT' })) {
  let kept: Record<string, unknown> = structuredClone(initial);
  let staged: Record<string, unknown> = {};
  const statements: string[] = [];
  const client = {
    query(text: string, values: readonly string[] = []) {
      statements.push(text.split(' ').slice(0, 2).join(' '));
      if (text === 'BEGIN') staged = structuredClone(kept);
      else if (text.startsWith('SELECT source_id')) return Promise.resolve({ rows: Object.entries(staged).map(([source_id, rules]) => ({ source_id, rules })) });
      else if (text.startsWith('DELETE')) delete staged[values[0] ?? ''];
      else if (text.startsWith('INSERT INTO public.recorded_type_rules')) staged[values[0] ?? ''] = JSON.parse(values[1] ?? '');
      else if (text === 'COMMIT') {
        const answer = commit();
        if (answer.command === 'COMMIT') kept = staged;
        return Promise.resolve(answer);
      }
      return Promise.resolve({ rows: [] });
    },
    release: () => undefined,
  };
  return { pool: { connect: () => Promise.resolve(client) } as unknown as pg.Pool, client, statements, rows: () => kept };
}

interface Recording {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly events: readonly AuditEvent[];
  readonly transactions: readonly (AuditTransaction | undefined)[];
  readonly closed: readonly string[];
}

/** `refuseFrom` is the number of the first event the writer refuses, counted from 1. */
async function record(env: Record<string, string | undefined>, database: ReturnType<typeof fakeDatabase> | { readonly failure: Error }, refuseFrom = Number.POSITIVE_INFINITY): Promise<Recording> {
  let out = '';
  let err = '';
  const audit = createMemoryAuditStore();
  const transactions: (AuditTransaction | undefined)[] = [];
  const closed: string[] = [];
  const code = await runTypeRulesCommand(['record'], env, {
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
    openRecorder: () => ({
      recordRules: (file, sourceIds, beforeCommit) => ('failure' in database ? Promise.reject(database.failure) : recordTypeRules(database.pool, file, sourceIds, beforeCommit)),
      close: () => Promise.resolve(void closed.push('database')),
    }),
    openAuditStore: () => ({
      ...audit,
      sink: {
        record(event, options) {
          transactions.push(options?.transaction);
          audit.failWrites = transactions.length >= refuseFrom;
          return audit.sink.record(event, options);
        },
      },
      close: () => Promise.resolve(void closed.push('audit')),
    }),
  });
  return { code, out, err, events: audit.events, transactions, closed };
}

const recordNoLeak = (result: Recording) => {
  for (const marker of LEAKS) expect(result.out + result.err + JSON.stringify(result.events)).not.toContain(marker);
};

/** A file whose second source hides a type too, so that a run has two sources to change. */
const twoRuledSources = (): string =>
  stringify({ auth: { mode: 'user_based' }, sources: [hiddenSource({ uri: URI, auth: AUTH, hidden_types: RULE }), hiddenSource({ id: 'second', uri: URI, auth: AUTH, hidden_types: { viewer: { entities: ['vault'] } } })] }, { aliasDuplicateObjects: false, blockQuote: false });

const GONE: EffectiveRules = { gone: { viewer: { entities: ['x'], labels: ['X'], relationships: [] } } };

describe('record refuses or fails, and records nothing', () => {
  it('prints the fault of a refused file and opens no database', async () => {
    const database = fakeDatabase({});
    const result = await record(environment(fileText({ viewer: { entities: ['unknown_type'] } })), database);
    expect(result).toMatchObject({ code: 1, out: '', events: [], closed: [] });
    expect(result.err).toContain("names a type this source's mapping does not declare");
    expect(database.statements).toEqual([]);
    recordNoLeak(result);
  });

  it.each(['DATABASE_URL', 'NEBURYX_CONFIG'])('fails without %s, naming it', async (name) => {
    const result = await record(environment(fileText(RULE), { [name]: undefined }), fakeDatabase({}));
    expect(result).toMatchObject({ code: 1, out: '', events: [], closed: [] });
    expect(result.err).toContain(name);
  });

  it('says that the database could not be reached, with no address or login', async () => {
    const env = environment(fileText(RULE), { DATABASE_URL: 'postgres://app_user:MARKER_DB_PASSWORD@127.0.0.1:1/neburyx' });
    let out = '';
    let err = '';
    const code = await runTypeRulesCommand(['record'], env, { stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) } });
    expect({ code, out, err }).toEqual({ code: 1, out: '', err: 'nothing was recorded: the database could not be reached\n' });
  });

  it.each([
    ['a database that is not migrated', Object.assign(new Error('MARKER relation does not exist'), { code: '42P01' }), 'nothing was recorded: the database schema is behind this version; run neburyx migrate\n'],
    ['a database whose schema is behind, met at the partition function', Object.assign(new Error('MARKER function does not exist'), { code: '42883' }), 'nothing was recorded: the database schema is behind this version; run neburyx migrate\n'],
    ['a statement the database cancelled', Object.assign(new Error('MARKER canceling statement'), { code: '57014' }), 'nothing was recorded: the database took too long to answer; another run may be recording\n'],
    ['a lock that was not given', Object.assign(new Error('MARKER lock not available'), { code: '55P03' }), 'nothing was recorded: the database took too long to answer; another run may be recording\n'],
    ['any other failure', new Error('MARKER at db.example.test'), 'nothing was recorded: the rules could not be recorded\n'],
    ['a commit that was never answered', new RecordOutcomeUnknownError(), 'whether the rules were recorded is not known: run neburyx type-rules to compare\n'],
  ])('says so of %s', async (_name, failure, sentence) => {
    const result = await record(environment(fileText(RULE)), { failure });
    expect(result).toMatchObject({ code: 1, out: '', events: [], err: sentence, closed: ['audit', 'database'] });
  });

  it.each([
    ['the first event', 1],
    ['the second event, after the first was written', 2],
  ])('rolls the whole record back when %s cannot be stored', async (_name, refuseFrom) => {
    const database = fakeDatabase(GONE);
    const result = await record(environment(twoRuledSources()), database, refuseFrom);
    expect(result).toMatchObject({ code: 1, out: '', err: 'nothing was recorded: the event of the change could not be stored\n' });
    expect(database.rows()).toEqual(GONE);
    expect(database.statements).toContain('ROLLBACK');
    expect(database.statements).not.toContain('COMMIT');
  });

  it('records nothing when the database answers the commit with a rollback', async () => {
    const database = fakeDatabase({}, () => ({ command: 'ROLLBACK' }));
    const result = await record(environment(fileText(RULE)), database);
    expect(result).toMatchObject({ code: 1, out: '', err: 'nothing was recorded: the rules could not be recorded\n' });
    expect(database.rows()).toEqual({});
  });

  it('does not claim that nothing was recorded when the commit gets no answer', async () => {
    const database = fakeDatabase({}, () => {
      throw new Error('Connection terminated unexpectedly');
    });
    const result = await record(environment(fileText(RULE)), database);
    expect(result).toMatchObject({ code: 1, out: '', err: 'whether the rules were recorded is not known: run neburyx type-rules to compare\n' });
  });
});

describe('record', () => {
  it('records every source of the file on a first run, one event a source that hides something, in the transaction of the record, and keeps the record of a source the file does not name', async () => {
    const database = fakeDatabase(GONE);
    const result = await record(environment(fileText(RULE)), database);
    expect(result).toMatchObject({ code: 0, err: '', closed: ['audit', 'database'] });
    expect(database.rows()).toEqual({ ...GONE, ...recordedOf(RULE) });
    expect(database.statements.slice(0, 3)).toEqual(['BEGIN', 'LOCK TABLE', 'SELECT source_id,']);
    expect(database.statements.at(-1)).toBe('COMMIT');
    expect(result.transactions).toEqual([database.client]);
    expect(result.events).toEqual([
      {
        actorId: 'system',
        actorRole: 'system',
        action: 'source.type_rules.record',
        result: 'success',
        sourceId: 'demo',
        traceId: expect.stringMatching(/^tr-cli-\d+$/),
        detail: {
          typeRules: {
            investigator: { hidden: { entities: [], relationships: ['KNOWS'] }, shown: { entities: [], relationships: [] } },
            viewer: { hidden: { entities: ['member', 'person'], relationships: ['OWNS'] }, shown: { entities: [], relationships: [] } },
          },
        },
      },
    ]);
    expect(result.out).toBe(
      [
        'source demo',
        '  administrator: no change',
        '  investigator:',
        '    newly hidden: relationship types KNOWS',
        '    newly shown: nothing',
        '  viewer:',
        '    newly hidden: entity types member, person; labels Person; relationship types OWNS',
        '    newly shown: nothing',
        'source plain',
        '  administrator: no change',
        '  investigator: no change',
        '  viewer: no change',
        'recorded: restart every process with this file',
        '',
      ].join('\n'),
    );
    recordNoLeak(result);
  });

  it('records a rule that was changed, with what each role gains and loses', async () => {
    const database = fakeDatabase(recordedOf(RULE));
    const result = await record(environment(fileText({ viewer: { entities: ['item'], relationships: ['OWNS', 'OPENS'] } })), database);
    expect(result.code).toBe(0);
    expect(result.events.map((event) => event.detail)).toEqual([
      {
        typeRules: {
          investigator: { hidden: { entities: [], relationships: [] }, shown: { entities: [], relationships: ['KNOWS'] } },
          viewer: { hidden: { entities: ['item'], relationships: ['OPENS'] }, shown: { entities: ['member', 'person'], relationships: [] } },
        },
      },
    ]);
    expect(result.out).toContain('  viewer:\n    newly hidden: entity types item; labels Item; relationship types OPENS\n    newly shown: entity types member, person; labels Person\n');
  });

  it('takes the row of a source whose rules were all removed, and audits it', async () => {
    const database = fakeDatabase({ ...GONE, ...recordedOf(RULE) });
    const result = await record(environment(fileText(undefined, {}, {})), database);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(database.rows()).toEqual(GONE);
    expect(result.events.map((event) => [event.sourceId, event.detail])).toEqual([
      [
        'demo',
        {
          typeRules: {
            investigator: { hidden: { entities: [], relationships: [] }, shown: { entities: [], relationships: ['KNOWS'] } },
            viewer: { hidden: { entities: [], relationships: [] }, shown: { entities: ['member', 'person'], relationships: ['OWNS'] } },
          },
        },
      ],
    ]);
  });

  it('records and audits a change of labels alone, naming the role and no type', async () => {
    const renamed = { entities: [{ type: 'person', label: 'Human', stable_id: 'id', search: ['id'] }, { type: 'member', label: 'Human', stable_id: 'memberId' }, { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] }, { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] }] };
    const database = fakeDatabase(recordedOf(RULE));
    const result = await record(environment(fileText(RULE, renamed)), database);
    expect(result.code).toBe(0);
    expect(database.rows()).toEqual(recordedOf(RULE, renamed));
    const none = { entities: [], relationships: [] };
    expect(result.events.map((event) => event.detail)).toEqual([{ typeRules: { viewer: { hidden: none, shown: none } } }]);
    expect(result.out).toContain('newly hidden: labels Human\n    newly shown: labels Person\n');
  });

  it.each([
    ['the file is what is recorded', RULE, recordedOf(RULE)],
    ['there is no rule and no record', undefined, {}],
    ['only a source the file does not name has a record', undefined, GONE],
  ])('says that nothing changes and writes nothing when %s', async (_name, rule, recorded) => {
    const database = fakeDatabase(recorded);
    const result = await record(environment(fileText(rule)), database);
    expect(result).toMatchObject({ code: 0, err: '', out: 'nothing changes: the file is what is recorded\n', events: [] });
    expect(database.rows()).toEqual(recorded);
    expect(database.statements.filter((statement) => /^(INSERT|DELETE|UPDATE)/.test(statement))).toEqual([]);
  });

  it('writes one event for each source that changes, and none for one that does not', async () => {
    const both = await record(environment(twoRuledSources()), fakeDatabase({}));
    expect(both.events.map((event) => event.sourceId)).toEqual(['demo', 'second']);
    const one = await record(environment(twoRuledSources()), fakeDatabase(recordedOf(RULE)));
    expect(one.events.map((event) => event.sourceId)).toEqual(['second']);
  });
});

describe('a recorded row that cannot be read', () => {
  const unreadable = { demo: { viewer: { other: [] } } } as unknown as EffectiveRules;
  const nothing = { entities: [], relationships: [] };

  it('is replaced by the rules of the file, as a change that names every role, since what it held is unknown', async () => {
    const database = fakeDatabase({ ...GONE, ...unreadable });
    const result = await record(environment(fileText(RULE)), database);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(database.rows()).toEqual({ ...GONE, ...recordedOf(RULE) });
    expect(result.events.map((event) => [event.sourceId, event.detail])).toEqual([
      [
        'demo',
        {
          typeRules: {
            administrator: { hidden: nothing, shown: nothing },
            investigator: { hidden: { entities: [], relationships: ['KNOWS'] }, shown: nothing },
            viewer: { hidden: { entities: ['member', 'person'], relationships: ['OWNS'] }, shown: nothing },
          },
        },
      ],
    ]);
    expect(isAuditDetailOf(result.events[0]?.action ?? '', result.events[0]?.detail)).toBe(true);
    expect(result.out).toContain('source demo\n  the recorded rules could not be read and are replaced\n');
  });

  it('is removed, with the event of the change, where the file hides nothing on its source', async () => {
    const database = fakeDatabase(unreadable);
    const result = await record(environment(fileText(undefined)), database);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(database.rows()).toEqual({});
    expect(result.events.map((event) => event.sourceId)).toEqual(['demo']);
    expect(auditDetailSchema.parse(result.events[0]?.detail)).toEqual({ typeRules: { administrator: { hidden: nothing, shown: nothing }, investigator: { hidden: nothing, shown: nothing }, viewer: { hidden: nothing, shown: nothing } } });
  });

  it('stays as it is where the event of its replacement cannot be stored', async () => {
    const database = fakeDatabase(unreadable);
    const result = await record(environment(fileText(RULE)), database, 1);
    expect(result).toMatchObject({ code: 1, out: '', err: 'nothing was recorded: the event of the change could not be stored\n' });
    expect(database.rows()).toEqual(unreadable);
  });
});

describe('the event of the largest rule a file may hold', () => {
  const ROLES = ['administrator', 'investigator', 'viewer'] as const;

  it('fits the audit detail, with every name newly hidden and every name of the file before newly shown', async () => {
    const before = largestTypeRules('b', { uri: URI, auth: AUTH });
    const after = largestTypeRules('a', { uri: URI, auth: AUTH });
    expect(Buffer.byteLength(after.text)).toBeGreaterThan(MAX_MAPPING_BYTES * 0.75);
    const database = fakeDatabase(effectiveRulesOf(parseMapping(before.text, 'neburyx.yaml')));
    const result = await record(environment(after.text), database);
    expect(result).toMatchObject({ code: 0, err: '' });
    const [event] = result.events;
    const detail = auditDetailSchema.parse(event?.detail);
    if (!('typeRules' in detail)) throw new Error('the detail is not of a change of rules');
    expect(isAuditDetailOf(event?.action ?? '', detail)).toBe(true);
    for (const role of ROLES) {
      expect(detail.typeRules[role]?.hidden.entities).toHaveLength(after.entities.length);
      expect(detail.typeRules[role]?.shown.entities).toHaveLength(before.entities.length);
      expect(detail.typeRules[role]?.hidden.relationships).toEqual([...after.relationships].sort());
    }
  });
});

describe('making the partition of the month in the transaction of a record', () => {
  const MONTH = `${new Date().toISOString().slice(0, 7)}-01`;
  const transaction = (failures: number) => {
    const statements: string[] = [];
    let tries = 0;
    const query = (text: string) => {
      statements.push(text.split(' ')[0] ?? '');
      if (!text.startsWith('SELECT')) return Promise.resolve({ rows: [] });
      tries += 1;
      return tries <= failures ? Promise.reject(Object.assign(new Error('the table already exists'), { code: '42P07' })) : Promise.resolve({ rows: [] });
    };
    return { statements, db: { query } };
  };

  it('makes it between a savepoint and its release', async () => {
    const { db, statements } = transaction(0);
    await ensureAuditPartitionWithin(db, MONTH);
    expect(statements).toEqual(['SAVEPOINT', 'SELECT', 'RELEASE']);
  });

  it('goes back to the savepoint and tries once more, as when two runs collide', async () => {
    const { db, statements } = transaction(1);
    await ensureAuditPartitionWithin(db, MONTH);
    expect(statements).toEqual(['SAVEPOINT', 'SELECT', 'ROLLBACK', 'SELECT', 'RELEASE']);
  });

  it('tries once more and no further, and fails with what the second try met', async () => {
    const { db, statements } = transaction(2);
    await expect(ensureAuditPartitionWithin(db, MONTH)).rejects.toMatchObject({ code: '42P07' });
    expect(statements).toEqual(['SAVEPOINT', 'SELECT', 'ROLLBACK', 'SELECT']);
  });
});
