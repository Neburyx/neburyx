import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { checkDevServer, ENV_NAMES, ENV_PASSWORD, ENV_URI, ENV_USER, type DevSettings } from '@neburyx/test-neo4j';
import { z } from 'zod';
import { diskSuiteFiles } from './ask-safety.js';
import { longEnough } from './redact.js';
import { runPackage, type SuiteFiles, type SuiteRun } from './suite-run.js';
import type { Check, CheckContext, CheckOutcome, ExecRequest } from './types.js';

/** What the live tests need before they write to the server; the check does not set them, so that writing stays the operator's choice. */
const OPT_INS = ['NBX_EE_ALLOW_LIVE', 'NBX_EE_ALLOW_WRITES'] as const;
const RELEASE_2026 = /^2026\.\d+\.\d+$/;
const PREFLIGHT_TIMEOUT_MS = 30_000;
/** Only what the two test files import, not the builds of the suites of other gates. */
const BUILDS: readonly ExecRequest[] = [{ command: 'pnpm', args: ['--filter', '@neburyx/api^...', 'build'] }];

const server = z.strictObject({ version: z.string().regex(RELEASE_2026), edition: z.literal('enterprise') });
const verdictOf = <T extends boolean>(canWrite: T) => z.strictObject({ readOnlyCheck: z.literal('privileges-inspected'), loginCanWrite: z.literal(canWrite) });
const privilegesFound = z.strictObject({ server, readingLogin: verdictOf(false), writingLogin: verdictOf(true) });
/** The types the degree test declares, each found once: a report that left one out has not checked it. */
const ENTITY_TYPES = ['hub', 'leaf', 'small'] as const;
const degreeTypes = z
  .array(z.strictObject({ entityType: z.enum(ENTITY_TYPES), result: z.literal('cheap'), basis: z.literal('degree-operator') }))
  .length(ENTITY_TYPES.length)
  .refine((types) => new Set(types.map((type) => type.entityType)).size === ENTITY_TYPES.length);
const degreeFound = z
  .strictObject({ server, foundOn: z.string(), adminTypes: degreeTypes, readingTypes: degreeTypes })
  .refine((found) => found.foundOn === `Neo4j ${found.server.version}`);

export type ReadVersion = (settings: DevSettings) => Promise<string>;

interface LiveTest {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  /** The titles that must be among the passed tests of the file, word for word. */
  readonly tests: readonly string[];
  readonly found: z.ZodType<{ readonly server: z.infer<typeof server> }>;
}

export const LIVE_TESTS: readonly LiveTest[] = [
  {
    id: 'enterprise-privileges',
    name: 'Read-only verdicts on an Enterprise 2026 server',
    file: 'src/source-test/privileges.live.test.ts',
    tests: [
      'lists the privileges of the login in a read transaction on the source database, and the report says they were inspected',
      'is that a login that can only read cannot write, and one that can write can',
    ],
    found: privilegesFound,
  },
  {
    id: 'enterprise-degree-probe',
    name: 'Degree probe and source check on an Enterprise 2026 server',
    file: 'src/source-test/degree-probe.live.test.ts',
    tests: ['is cheap for the admin login with the same db hits on a small and a very high-degree node, and cheap for a login that can only read on the latter, and the source check reports it with the server version'],
    found: degreeFound,
  },
];

function refusedSettings(env: CheckContext['env']): string | undefined {
  const unset = [...ENV_NAMES.filter((name) => (env[name] ?? '') === ''), ...OPT_INS.filter((name) => env[name] !== 'yes').map((name) => `${name}=yes`)];
  if (unset.length > 0) return `not set: ${unset.join(', ')}`;
  // the record masks the login and the password, which it cannot do for a value of one or two characters
  const short = [ENV_USER, ENV_PASSWORD].filter((name) => longEnough([env[name] ?? '']).length === 0);
  return short.length > 0 ? `too short to keep out of the record: ${short.join(', ')}` : undefined;
}

/** Ends with the answer of the work, with the interrupt of the run or with the time limit, whichever comes first. */
function within<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const end = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', interrupt);
    };
    const stop = (reason: string): void => {
      end();
      reject(new Error(reason));
    };
    const interrupt = (): void => stop('interrupted');
    const timer = setTimeout(() => stop(`no answer within ${timeoutMs} ms`), timeoutMs);
    signal.addEventListener('abort', interrupt, { once: true });
    void work.then(
      (value) => {
        end();
        resolve(value);
      },
      (error: unknown) => {
        end();
        reject(error instanceof Error ? error : new Error('unknown error'));
      },
    );
    if (signal.aborted) interrupt();
  });
}

interface Preflight {
  readonly readVersion: ReadVersion;
  readonly timeoutMs: number;
}

/** The version of the server, read before any test connects, so that nothing is written to a server of another series. */
async function versionOf(context: CheckContext, preflight: Preflight): Promise<{ readonly version: string } | { readonly refused: string }> {
  const { env, signal } = context;
  const refused = refusedSettings(env);
  if (refused !== undefined) return { refused };
  let version: string;
  try {
    version = await within(preflight.readVersion({ uri: env[ENV_URI] ?? '', user: env[ENV_USER] ?? '', password: env[ENV_PASSWORD] ?? '' }), signal, preflight.timeoutMs);
  } catch (error) {
    return { refused: `the server version could not be read: ${error instanceof Error ? error.message : 'unknown error'}` };
  }
  return RELEASE_2026.test(version) ? { version } : { refused: `the server is Neo4j ${version}; this check is for the 2026 series` };
}

function notPassed(test: LiveTest, run: SuiteRun): readonly string[] {
  return test.tests.filter((title) => !run.tests.some((entry) => entry.status === 'passed' && entry.title === title && entry.file.endsWith(`/services/api/${test.file}`)));
}

/** Runs one test file in a folder of its own, so that no report or result of another run can be read as this one's. */
async function judge(test: LiveTest, context: CheckContext, files: SuiteFiles, version: string, command: string): Promise<CheckOutcome> {
  const fail = (detail: string, run: SuiteRun): CheckOutcome => ({ status: 'failed', detail, command, exitCode: run.exitCode, output: run.output });
  const foundFile = join(context.workDir, `${test.id}-found.json`);
  const run = await runPackage(context, files, { label: test.id, package: '@neburyx/api', args: [test.file], env: { NBX_EE_LIVE_RECORD: foundFile }, builds: BUILDS });
  if (!run.ok) return fail(run.detail, run);
  const skipped = run.tests.filter((entry) => entry.status !== 'passed').length;
  if (skipped > 0) return fail(`${skipped} tests were skipped`, run);
  if (notPassed(test, run).length > 0) return fail(`a required test did not run: ${notPassed(test, run).join('; ')}`, run);
  let text: string;
  try {
    text = await files.readText(foundFile);
  } catch {
    return fail('the test wrote no result', run);
  }
  let found: z.infer<LiveTest['found']>;
  try {
    found = test.found.parse(JSON.parse(text));
  } catch {
    return fail('the result of the test is malformed or incomplete', run);
  }
  if (found.server.version !== version) return fail('the result of the test names another server version', run);
  return { status: 'passed', detail: `${run.tests.length} tests passed on Neo4j ${version}`, command: run.command, exitCode: run.exitCode, output: run.output, data: found };
}

function liveCheck(test: LiveTest, preflight: Preflight, files: SuiteFiles): Check {
  const command = `pnpm --filter @neburyx/api exec vitest run ${test.file}`;
  return {
    id: test.id,
    name: test.name,
    command,
    run: async (context): Promise<CheckOutcome> => {
      const server = await versionOf(context, preflight);
      if ('refused' in server) return { status: 'failed', detail: server.refused, command, exitCode: null, output: `${server.refused}\n` };
      const workDir = await mkdtemp(join(context.workDir, `${test.id}-`));
      try {
        return await judge(test, { ...context, workDir }, files, server.version, command);
      } finally {
        // the raw report of the runner is not part of the record
        await rm(workDir, { recursive: true, force: true });
      }
    },
  };
}

export const ENTERPRISE_CHECK_IDS = LIVE_TESTS.map((test) => test.id);

export function enterpriseCatalogue(readVersion: ReadVersion = checkDevServer, files: SuiteFiles = diskSuiteFiles, preflightTimeoutMs: number = PREFLIGHT_TIMEOUT_MS): readonly Check[] {
  return LIVE_TESTS.map((test) => liveCheck(test, { readVersion, timeoutMs: preflightTimeoutMs }, files));
}
