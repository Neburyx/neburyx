import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseArgs } from './args.js';
import { catalogueFor } from './catalogue.js';
import { ENTERPRISE_CHECK_IDS, enterpriseCatalogue, LIVE_TESTS } from './enterprise.js';
import { EXIT_FAILED, EXIT_PASSED, runRelease } from './run.js';
import { execResult, fakeExec } from './testing.js';
import type { Check, CheckContext, ExecRequest, ExecResult } from './types.js';

const VERSION = '2026.11.0';
const ENV = { NBX_EE_URI: 'bolt://secret-host.example:7687', NBX_EE_USER: 'secret-login', NBX_EE_PASSWORD: 'secret-password', NBX_EE_ALLOW_LIVE: 'yes', NBX_EE_ALLOW_WRITES: 'yes' };
const SECRETS = [ENV.NBX_EE_URI, ENV.NBX_EE_USER, ENV.NBX_EE_PASSWORD];
const server = { version: VERSION, edition: 'enterprise' };
const types = ['hub', 'leaf', 'small'].map((entityType) => ({ entityType, result: 'cheap', basis: 'degree-operator' }));
const privileges = { server, readingLogin: { readOnlyCheck: 'privileges-inspected', loginCanWrite: false }, writingLogin: { readOnlyCheck: 'privileges-inspected', loginCanWrite: true } };
const degrees = { server, foundOn: `Neo4j ${VERSION}`, adminTypes: types, readingTypes: types };

const fileOf = (request: ExecRequest): string => request.args.find((arg) => arg.endsWith('.live.test.ts')) ?? '';
const requiredTitles = (file: string): readonly string[] => LIVE_TESTS.find((test) => test.file === file)?.tests ?? [];
/** The report of the runner for one test file: its required tests by their own titles, then as many more as the statuses name. */
function reportOf(file: string, statuses: readonly string[] | undefined, titles: readonly string[] = requiredTitles(file)): string {
  const results = (statuses ?? titles.map(() => 'passed')).map((status, at) => ({ title: titles[at] ?? `t${at}`, fullName: titles[at] ?? `t${at}`, status }));
  return JSON.stringify({ testResults: [{ name: `/repo/services/api/${file}`, assertionResults: results }] });
}

interface Behaviour {
  readonly statuses?: readonly string[];
  /** The titles the report names instead of the required ones. */
  readonly titles?: readonly string[];
  readonly writesNoReport?: boolean;
  /** What the test writes as its result; `undefined` writes nothing. */
  readonly found?: (file: string) => string | undefined;
  readonly exitCode?: number;
  readonly output?: string;
  /** How the program that reads the version answers. */
  readonly version?: Partial<ExecResult>;
}

const isVersionRead = (request: ExecRequest): boolean => request.command === 'node';

const writesTheExpected: NonNullable<Behaviour['found']> = (file) => JSON.stringify(file.includes('privileges') ? privileges : degrees);

/** Answers the builds, and for a live test writes its vitest report and, as the test does, its result. */
function suite(behaviour: Behaviour = {}) {
  return fakeExec((request): ExecResult => {
    if (isVersionRead(request)) return execResult({ output: `${VERSION}\n`, ...behaviour.version });
    const report = request.args.find((arg) => arg.startsWith('--outputFile.json='));
    if (report === undefined) return execResult();
    if (behaviour.writesNoReport !== true) writeFileSync(report.slice('--outputFile.json='.length), reportOf(fileOf(request), behaviour.statuses, behaviour.titles));
    const found = (behaviour.found ?? writesTheExpected)(fileOf(request));
    const resultFile = request.env?.['NBX_EE_LIVE_RECORD'];
    if (found !== undefined && resultFile !== undefined) writeFileSync(resultFile, found);
    return execResult({ exitCode: behaviour.exitCode ?? 0, output: behaviour.output ?? '' });
  });
}

function context(exec: CheckContext['exec'], env: Readonly<Record<string, string | undefined>> = ENV): CheckContext {
  return { exec, signal: new AbortController().signal, repoRoot: '/repo', commit: 'abcdef0', monotonicNowMs: () => 0, workDir: mkdtempSync(join(tmpdir(), 'enterprise-')), env };
}

async function outcomes(checks: readonly Check[], ctx: CheckContext) {
  const results = [];
  for (const check of checks) results.push(await check.run(ctx));
  return results;
}

const liveRequests = (requests: readonly ExecRequest[]) => requests.filter((request) => fileOf(request) !== '');
const testsAndBuilds = (requests: readonly ExecRequest[]) => requests.filter((request) => !isVersionRead(request));

describe('the Enterprise checks before any test runs', () => {
  it.each([
    ['no URI', { ...ENV, NBX_EE_URI: undefined }, 'NBX_EE_URI'],
    ['an empty login', { ...ENV, NBX_EE_USER: '' }, 'NBX_EE_USER'],
    ['an empty password', { ...ENV, NBX_EE_PASSWORD: '' }, 'NBX_EE_PASSWORD'],
    ['no opt-in to reach a server', { ...ENV, NBX_EE_ALLOW_LIVE: undefined }, 'NBX_EE_ALLOW_LIVE=yes'],
    ['an opt-in to write that is not exactly yes', { ...ENV, NBX_EE_ALLOW_WRITES: 'true' }, 'NBX_EE_ALLOW_WRITES=yes'],
  ])('fail for %s, naming it and no value, and start nothing and reach no server', async (_name, env, named) => {
    const fake = suite();
    const results = await outcomes(enterpriseCatalogue(), context(fake.exec, env));
    expect(results.map((result) => [result.status, result.detail])).toEqual(ENTERPRISE_CHECK_IDS.map(() => ['failed', `not set: ${named}`]));
    expect(fake.requests).toEqual([]);
    expect(JSON.stringify(results)).not.toContain('secret-');
  });

  it.each(['NBX_EE_USER', 'NBX_EE_PASSWORD'])('fail for a %s of two characters, which the record could not mask', async (name) => {
    const fake = suite();
    const results = await outcomes(enterpriseCatalogue(), context(fake.exec, { ...ENV, [name]: 'ab' }));
    expect(results.map((result) => result.detail)).toEqual(ENTERPRISE_CHECK_IDS.map(() => `too short to keep out of the record: ${name}`));
    expect(fake.requests).toEqual([]);
  });

  const notRead = 'the server version could not be read: ';
  const program = '(node packages/test-neo4j/dist/check.js): ';

  it.each([
    ['a 5.26 server', { output: '5.26.32\n' }, 'the server is Neo4j 5.26.32; this check is for the 2026 series'],
    ['a version that only starts like one of the series', { output: '2026.11.0 and more\n' }, 'the server is Neo4j 2026.11.0 and more; this check is for the 2026 series'],
    ['two answers that disagree', { output: '5.26.32\n2026.11.0\n' }, 'the version read is not one answer: 5.26.32 / 2026.11.0'],
    ['the same answer with something said besides', { output: '2026.11.0\nwarning: something else\n' }, 'the version read is not one answer: 2026.11.0 / warning: something else'],
    ['a server that is not Enterprise', { exitCode: 1, output: 'the server is not an Enterprise edition\n' }, `${notRead}exited with code 1 ${program}the server is not an Enterprise edition`],
    ['a server that never answers', { exitCode: null, timedOut: true, output: '' }, `${notRead}timed out after 30000 ms`],
    ['an interrupt while it is read', { exitCode: null, interrupted: true, output: '' }, `${notRead}interrupted`],
  ])('fail for %s and run no test', async (_name, version, detail) => {
    const fake = suite({ version });
    const results = await outcomes(enterpriseCatalogue(), context(fake.exec));
    expect(results.map((result) => [result.status, result.detail])).toEqual(ENTERPRISE_CHECK_IDS.map(() => ['failed', detail]));
    expect(testsAndBuilds(fake.requests)).toEqual([]);
  });

  it('read the version in a program that a deadline and an interrupt end, with the connection and nothing else', async () => {
    const fake = suite();
    await outcomes(enterpriseCatalogue(), context(fake.exec));
    expect(fake.requests.find(isVersionRead)).toEqual({ command: 'node', args: ['packages/test-neo4j/dist/check.js'], cwd: '/repo', timeoutMs: 30_000, env: { NBX_EE_URI: ENV.NBX_EE_URI, NBX_EE_USER: ENV.NBX_EE_USER, NBX_EE_PASSWORD: ENV.NBX_EE_PASSWORD } });
  });

  it('keep every address out of what a driver says when it cannot connect', async () => {
    const said = 'could not connect to secret-host.example:7687: connect ECONNREFUSED 10.20.30.40:7687';
    for (const behaviour of [{ version: { exitCode: 1, output: said } }, { statuses: ['failed'], exitCode: 1, output: said }]) {
      const results = await outcomes(enterpriseCatalogue(), context(suite(behaviour).exec));
      expect(results.map((result) => result.status)).toEqual(['failed', 'failed']);
      expect(JSON.stringify(results)).toContain('could not connect to ***: connect ECONNREFUSED ***');
      for (const address of ['secret-host.example', '10.20.30.40']) expect(JSON.stringify(results)).not.toContain(address);
    }
  });

  const detailsFor = async (env: Readonly<Record<string, string>>, said: string) => {
    const results = await outcomes(enterpriseCatalogue(), context(suite({ version: { exitCode: 1, output: said } }).exec, { ...ENV, ...env }));
    return results[0]?.detail.split('dist/check.js): ')[1];
  };

  it.each([
    ['a host of two letters, as a whole word only', { NBX_EE_URI: 'bolt://db:7687' }, 'getaddrinfo ENOTFOUND db, at db:7687, after 4 dbhits', 'getaddrinfo ENOTFOUND ***, at ***, after 4 dbhits'],
    ['a host written with capitals', { NBX_EE_URI: 'bolt://Graph.Example:7687' }, 'no route to graph.example:7687', 'no route to ***'],
    ['IPv6 addresses, with and without a port', { NBX_EE_URI: 'bolt://[fd00::1]:7687' }, 'ECONNREFUSED fd00::1:7687, ::1 and 2001:db8:0:0:0:0:2:1.', 'ECONNREFUSED ***, *** and ***.'],
    ['neither a time of day nor a double colon in a name', {}, 'at 12:57:11 in std::vector', 'at 12:57:11 in std::vector'],
    ['a password that holds the host, whole', { NBX_EE_URI: 'bolt://graphhost:7687', NBX_EE_PASSWORD: 'pw graphhost 10.0.0.1 end' }, 'refused pw graphhost 10.0.0.1 end', 'refused ***'],
  ])('mask %s', async (_name, env, said, kept) => {
    expect(await detailsFor(env, said)).toBe(kept);
  });
});

describe('the Enterprise checks after a test ran', () => {
  const run = async (behaviour: Behaviour) => outcomes(enterpriseCatalogue(), context(suite(behaviour).exec));

  it.each([
    ['failed', { statuses: ['failed'], exitCode: 1 }, 'exited with code 1'],
    ['skipped every test', { statuses: ['skipped'] }, 'no tests ran in @neburyx/api'],
    ['skipped one test', { statuses: ['passed', 'passed', 'skipped'] }, '1 tests were skipped'],
    ['wrote no result', { found: () => undefined }, 'the test wrote no result'],
    ['wrote a result that is not JSON', { found: () => '{' }, 'the result of the test is malformed or incomplete'],
    ['wrote an incomplete result', { found: () => JSON.stringify({ server }) }, 'the result of the test is malformed or incomplete'],
    ['wrote no report', { writesNoReport: true }, 'no test report'],
    [
      'found on another version than the one read',
      { found: (file: string) => writesTheExpected(file)?.replaceAll(VERSION, '2026.10.1') },
      'the result of the test names another server version',
    ],
  ])('fail when it %s', async (_name, behaviour, detail) => {
    const results = await run(behaviour);
    expect(results.map((result) => [result.status, result.detail])).toEqual(ENTERPRISE_CHECK_IDS.map(() => ['failed', detail]));
  });

  it('fail when a required test is not among those that passed, however many others did', async () => {
    const results = await run({ titles: ['something else'], statuses: ['passed'] });
    expect(results.map((result) => result.status)).toEqual(['failed', 'failed']);
    for (const result of results) expect(result.detail).toContain('a required test did not run: ');
  });

  it.each([
    ['leaves a type out', types.slice(0, 2)],
    ['names one type twice in place of another', [types[0], types[1], types[1]]],
    ['names a type the test does not declare', [types[0], types[1], { ...types[2], entityType: 'other' }]],
  ])('fail a degree check whose report %s', async (_name, broken) => {
    for (const field of ['adminTypes', 'readingTypes']) {
      const results = await run({ found: (file) => JSON.stringify(file.includes('privileges') ? privileges : { ...degrees, [field]: broken }) });
      expect(results.map((result) => [result.status, result.detail])).toEqual([
        ['passed', expect.any(String)],
        ['failed', 'the result of the test is malformed or incomplete'],
      ]);
    }
  });

  it('never read a result or a report that an earlier run left in the folder', async () => {
    const ctx = context(suite({ found: () => undefined, writesNoReport: true }).exec);
    for (const test of LIVE_TESTS) {
      writeFileSync(join(ctx.workDir, `${test.id}-found.json`), test.id.includes('privileges') ? JSON.stringify(privileges) : JSON.stringify(degrees));
      writeFileSync(join(ctx.workDir, `${test.id}.json`), reportOf(test.file, undefined));
    }
    const results = await outcomes(enterpriseCatalogue(), ctx);
    expect(results.map((result) => result.detail)).toEqual(ENTERPRISE_CHECK_IDS.map(() => 'no test report'));
  });

  it('give each of two runs that share a folder its own files, and leave none behind after a pass or a failure', async () => {
    const fake = suite();
    const ctx = context(fake.exec);
    const [first, second] = await Promise.all([outcomes(enterpriseCatalogue(), ctx), outcomes(enterpriseCatalogue(), ctx)]);
    expect([...first, ...second].map((result) => result.status)).toEqual(['passed', 'passed', 'passed', 'passed']);
    const resultFiles = liveRequests(fake.requests).map((request) => request.env?.['NBX_EE_LIVE_RECORD'] ?? '');
    expect(new Set(resultFiles.map((file) => dirname(file))).size).toBe(4);
    for (const file of resultFiles) expect(existsSync(dirname(file))).toBe(false);
    await outcomes(enterpriseCatalogue(), { ...ctx, exec: suite({ statuses: ['failed'], exitCode: 1 }).exec });
    expect(readdirSync(ctx.workDir)).toEqual([]);
  });

  it('builds only what the API package imports, once for the run', async () => {
    const fake = suite();
    await outcomes(enterpriseCatalogue(), context(fake.exec));
    expect(testsAndBuilds(fake.requests).filter((request) => fileOf(request) === '').map((request) => request.args.join(' '))).toEqual(['--filter @neburyx/api^... build']);
  });

  it('requires titles that the test files really declare', () => {
    const api = fileURLToPath(new URL('../../../services/api/', import.meta.url));
    for (const test of LIVE_TESTS) {
      const source = readFileSync(join(api, test.file), 'utf8');
      for (const title of test.tests) expect(source).toContain(`it('${title}'`);
    }
  });

  it('fails a degree check whose found-on text does not name the version of its server', async () => {
    const results = await run({ found: (file) => JSON.stringify(file.includes('privileges') ? privileges : { ...degrees, foundOn: 'Neo4j 5.26.32' }) });
    expect(results.map((result) => result.status)).toEqual(['passed', 'failed']);
  });
});

describe('the Enterprise gate', () => {
  it('is named by --gate enterprise and runs the two live test files, each writing its own result', async () => {
    expect(parseArgs(['--record-dir', '/x', '--gate', 'enterprise'])).toMatchObject({ kind: 'run', options: { gate: 'enterprise' } });
    expect(catalogueFor('enterprise', '/repo').map((check) => check.id)).toEqual(['enterprise-privileges', 'enterprise-degree-probe']);
    const fake = suite();
    const results = await outcomes(enterpriseCatalogue(), context(fake.exec));
    expect(results.map((result) => result.status)).toEqual(['passed', 'passed']);
    expect(results.map((result) => result.data)).toEqual([privileges, degrees]);
    expect(liveRequests(fake.requests).map(fileOf)).toEqual(['src/source-test/privileges.live.test.ts', 'src/source-test/degree-probe.live.test.ts']);
    expect(new Set(liveRequests(fake.requests).map((request) => request.env?.['NBX_EE_LIVE_RECORD'])).size).toBe(2);
  });

  async function record(behaviour: Behaviour) {
    const recordDir = mkdtempSync(join(tmpdir(), 'enterprise-record-'));
    const fake = suite(behaviour);
    const code = await runRelease(['--record-dir', recordDir, '--gate', 'enterprise'], {
      exec: (request) => (request.command === 'git' ? Promise.resolve(execResult({ output: request.args[0] === 'rev-parse' ? `${'a'.repeat(40)}\n` : '' })) : fake.exec(request)),
      signal: new AbortController().signal,
      repoRoot: '/some/checkout',
      env: ENV,
      clock: () => new Date(Date.UTC(2026, 11, 22)),
      monotonicNowMs: () => 0,
      out: () => undefined,
      err: () => undefined,
      catalogue: () => enterpriseCatalogue(),
    });
    const names = readdirSync(recordDir, { recursive: true, encoding: 'utf8' }).filter((name) => statSync(join(recordDir, name)).isFile());
    return { code, text: names.map((name) => readFileSync(join(recordDir, name), 'utf8')).join('\n') };
  }

  it('writes a record with the server, the found-on text and the verdicts, and no address, password or login', async () => {
    const { code, text } = await record({ output: `connected to ${SECRETS.join(' ')}` });
    expect(code).toBe(EXIT_PASSED);
    expect(text).toContain('Result: PASS');
    expect(text).toContain(`Neo4j ${VERSION}`);
    expect(text).toContain('"loginCanWrite": false');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it('masks them when a failure names them', async () => {
    const { code, text } = await record({ version: { exitCode: 1, output: `no answer from ${SECRETS.join(' ')}` } });
    expect(code).toBe(EXIT_FAILED);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });
});
