import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { effectiveRulesOf, type EffectiveRules } from '../mapping/type-rules.js';
import { parseMapping } from '../mapping/load.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { baseSource, type Json } from '../testing/mapping.js';
import { runTypeRulesCommand, type TypeRulesIo } from './command.js';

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
  it.each([[['record']], [['extra']], [['--help']]])('answers %j with the usage, opening nothing', async (args) => {
    const result = await run(environment(fileText(RULE)), {}, args);
    expect(result).toMatchObject({ code: 2, out: '', err: 'usage: neburyx type-rules\n', opened: 0 });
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

  it('says of a file that cannot be read that it cannot', async () => {
    const result = await run({ DATABASE_URL, NEBURYX_CONFIG: join(folder, 'absent.yaml') });
    expect(result).toMatchObject({ code: 1, out: '', opened: 0 });
    expect(result.err).toContain('cannot be read');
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
    expect(result.out).toContain('the file is not what is recorded\n');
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
    expect(result.out).toContain('the file is not what is recorded\n');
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
