import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs } from './args.js';
import { catalogueFor } from './catalogue.js';
import { ENTERPRISE_CHECK_IDS, enterpriseCatalogue, type ReadVersion } from './enterprise.js';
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
const passedReport = (statuses: readonly string[]) => JSON.stringify({ testResults: [{ name: 'live', assertionResults: statuses.map((status, at) => ({ title: `t${at}`, fullName: `t${at}`, status })) }] });

interface Behaviour {
  readonly statuses?: readonly string[];
  /** What the test writes as its result; `undefined` writes nothing. */
  readonly found?: (file: string) => string | undefined;
  readonly exitCode?: number;
  readonly output?: string;
}

const writesTheExpected: NonNullable<Behaviour['found']> = (file) => JSON.stringify(file.includes('privileges') ? privileges : degrees);

/** Answers the builds, and for a live test writes its vitest report and, as the test does, its result. */
function suite(behaviour: Behaviour = {}) {
  return fakeExec((request): ExecResult => {
    const report = request.args.find((arg) => arg.startsWith('--outputFile.json='));
    if (report === undefined) return execResult();
    writeFileSync(report.slice('--outputFile.json='.length), passedReport(behaviour.statuses ?? ['passed']));
    const found = (behaviour.found ?? writesTheExpected)(fileOf(request));
    const resultFile = request.env?.['NBX_EE_LIVE_RECORD'];
    if (found !== undefined && resultFile !== undefined) writeFileSync(resultFile, found);
    return execResult({ exitCode: behaviour.exitCode ?? 0, output: behaviour.output ?? '' });
  });
}

const readsVersion = (version: string = VERSION): ReadVersion => () => Promise.resolve(version);

function context(exec: CheckContext['exec'], env: Readonly<Record<string, string | undefined>> = ENV): CheckContext {
  return { exec, signal: new AbortController().signal, repoRoot: '/repo', commit: 'abcdef0', monotonicNowMs: () => 0, workDir: mkdtempSync(join(tmpdir(), 'enterprise-')), env };
}

async function outcomes(checks: readonly Check[], ctx: CheckContext) {
  const results = [];
  for (const check of checks) results.push(await check.run(ctx));
  return results;
}

const liveRequests = (requests: readonly ExecRequest[]) => requests.filter((request) => fileOf(request) !== '');

describe('the Enterprise checks before any test runs', () => {
  it.each([
    ['no URI', { ...ENV, NBX_EE_URI: undefined }, 'NBX_EE_URI'],
    ['an empty login', { ...ENV, NBX_EE_USER: '' }, 'NBX_EE_USER'],
    ['an empty password', { ...ENV, NBX_EE_PASSWORD: '' }, 'NBX_EE_PASSWORD'],
    ['no opt-in to reach a server', { ...ENV, NBX_EE_ALLOW_LIVE: undefined }, 'NBX_EE_ALLOW_LIVE=yes'],
    ['an opt-in to write that is not exactly yes', { ...ENV, NBX_EE_ALLOW_WRITES: 'true' }, 'NBX_EE_ALLOW_WRITES=yes'],
  ])('fail for %s, naming it and no value, and start nothing and reach no server', async (_name, env, named) => {
    let asked = 0;
    const fake = suite();
    const results = await outcomes(enterpriseCatalogue(() => (asked++, Promise.resolve(VERSION))), context(fake.exec, env));
    expect(results.map((result) => [result.status, result.detail])).toEqual(ENTERPRISE_CHECK_IDS.map(() => ['failed', `not set: ${named}`]));
    expect(fake.requests).toEqual([]);
    expect(asked).toBe(0);
    expect(JSON.stringify(results)).not.toContain('secret-');
  });

  it.each([
    ['a 5.26 server', readsVersion('5.26.32'), 'the server is Neo4j 5.26.32; this check is for the 2026 series'],
    ['a version that cannot be read', () => Promise.reject(new Error('could not connect')), 'the server version could not be read: could not connect'],
  ])('fail for %s and run no test', async (_name, readVersion, detail) => {
    const fake = suite();
    const results = await outcomes(enterpriseCatalogue(readVersion), context(fake.exec));
    expect(results.map((result) => [result.status, result.detail])).toEqual(ENTERPRISE_CHECK_IDS.map(() => ['failed', detail]));
    expect(fake.requests).toEqual([]);
  });
});

describe('the Enterprise checks after a test ran', () => {
  const run = async (behaviour: Behaviour) => outcomes(enterpriseCatalogue(readsVersion()), context(suite(behaviour).exec));

  it.each([
    ['failed', { statuses: ['failed'], exitCode: 1 }, 'exited with code 1'],
    ['skipped every test', { statuses: ['skipped'] }, 'no tests ran in @neburyx/api'],
    ['skipped one test', { statuses: ['passed', 'skipped'] }, '1 tests were skipped'],
    ['wrote no result', { found: () => undefined }, 'the test wrote no result'],
    ['wrote a result that is not JSON', { found: () => '{' }, 'the result of the test is malformed or incomplete'],
    ['wrote an incomplete result', { found: () => JSON.stringify({ server }) }, 'the result of the test is malformed or incomplete'],
    [
      'found on another version than the one read',
      { found: (file: string) => writesTheExpected(file)?.replaceAll(VERSION, '2026.10.1') },
      'the result of the test names another server version',
    ],
  ])('fail when it %s', async (_name, behaviour, detail) => {
    const results = await run(behaviour);
    expect(results.map((result) => [result.status, result.detail])).toEqual(ENTERPRISE_CHECK_IDS.map(() => ['failed', detail]));
  });

  it('never read a result an earlier run left in the folder', async () => {
    const ctx = context(suite({ found: () => undefined }).exec);
    for (const id of ENTERPRISE_CHECK_IDS) writeFileSync(join(ctx.workDir, `${id}-found.json`), id.includes('privileges') ? JSON.stringify(privileges) : JSON.stringify(degrees));
    const results = await outcomes(enterpriseCatalogue(readsVersion()), ctx);
    expect(results.map((result) => result.detail)).toEqual(ENTERPRISE_CHECK_IDS.map(() => 'the test wrote no result'));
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
    const results = await outcomes(enterpriseCatalogue(readsVersion()), context(fake.exec));
    expect(results.map((result) => result.status)).toEqual(['passed', 'passed']);
    expect(results.map((result) => result.data)).toEqual([privileges, degrees]);
    expect(liveRequests(fake.requests).map(fileOf)).toEqual(['src/source-test/privileges.live.test.ts', 'src/source-test/degree-probe.live.test.ts']);
    expect(new Set(liveRequests(fake.requests).map((request) => request.env?.['NBX_EE_LIVE_RECORD'])).size).toBe(2);
  });

  async function record(behaviour: Behaviour, readVersion: ReadVersion) {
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
      catalogue: () => enterpriseCatalogue(readVersion),
    });
    const names = readdirSync(recordDir, { recursive: true, encoding: 'utf8' }).filter((name) => /\.(json|md|log)$/.test(name) && !name.includes('work'));
    return { code, text: names.map((name) => readFileSync(join(recordDir, name), 'utf8')).join('\n') };
  }

  it('writes a record with the server, the found-on text and the verdicts, and no address, password or login', async () => {
    const { code, text } = await record({ output: `connected to ${SECRETS.join(' ')}` }, readsVersion());
    expect(code).toBe(EXIT_PASSED);
    expect(text).toContain('Result: PASS');
    expect(text).toContain(`Neo4j ${VERSION}`);
    expect(text).toContain('"loginCanWrite": false');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it('masks them when a failure names them', async () => {
    const { code, text } = await record({}, () => Promise.reject(new Error(`no answer from ${SECRETS.join(' ')}`)));
    expect(code).toBe(EXIT_FAILED);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });
});
