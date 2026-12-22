import { mkdtemp, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { ENV_NAMES, ENV_PASSWORD, ENV_URI, ENV_USER } from '@neburyx/test-neo4j';
import { z } from 'zod';
import { diskSuiteFiles } from './ask-safety.js';
import { describeCommand, execFailure } from './command-check.js';
import { longEnough, redact, secretValues } from './redact.js';
import { runPackage, type SuiteFiles, type SuiteRun } from './suite-run.js';
import type { Check, CheckContext, CheckOutcome, ExecRequest } from './types.js';

/** What the live tests need before they write to the server; the check does not set them, so that writing stays the operator's choice. */
const OPT_INS = ['NBX_EE_ALLOW_LIVE', 'NBX_EE_ALLOW_WRITES'] as const;
const RELEASE_2026 = /^2026\.\d+\.\d+$/;
const PREFLIGHT_TIMEOUT_MS = 30_000;
/** Reads the version in a process of its own, which a deadline or an interrupt can end whatever its driver is doing; built with this package. */
const VERSION_PROGRAM = 'packages/test-neo4j/dist/check.js';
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

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function withoutIpv6(text: string): string {
  return text.replace(/(?<![\w:.])[0-9A-Fa-f:.]*:[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*(?:%[\w-]+)?(?![\w:])/g, (found) => {
    // a full stop that ends the sentence is matched with the address and is not part of it
    const stop = /\.*$/.exec(found)?.[0] ?? '';
    const address = found.slice(0, found.length - stop.length).replace(/%[\w-]+$/, '');
    return isIP(address) === 6 || isIP(address.replace(/:\d+$/, '')) === 6 ? `***${stop}` : found;
  });
}

/**
 * A driver names the host and port it could not reach, which masking the address as it was written would miss. The values as written are masked first:
 * masking a host inside a password would leave the rest of the password to be read.
 */
function withoutAddresses(text: string, env: CheckContext['env']): string {
  let host = '';
  try {
    host = new URL(env[ENV_URI] ?? '').hostname.replace(/^\[|\]$/g, '');
  } catch {
    // an address that does not parse is masked as it was written
  }
  // whole names only, however short: a host called db must go, and the db of another word can stay
  const names = [...new Set([host, host.toLowerCase()])].filter((name) => name !== '');
  const named = names.reduce((masked, name) => masked.replace(new RegExp(`(?<![A-Za-z0-9-])${literal(name)}(?![A-Za-z0-9-])`, 'g'), '***'), redact(text, secretValues(env)));
  return withoutIpv6(named.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '***')).replace(/\*\*\*:\d+/g, '***');
}

/** The version of the server, read before any test connects, so that nothing is written to a server of another series. */
async function versionOf(context: CheckContext): Promise<{ readonly version: string } | { readonly refused: string; readonly output: string; readonly exitCode: number | null }> {
  const { env } = context;
  const refused = refusedSettings(env);
  if (refused !== undefined) return { refused, output: '', exitCode: null };
  const request: ExecRequest = { command: 'node', args: [VERSION_PROGRAM], cwd: context.repoRoot, timeoutMs: PREFLIGHT_TIMEOUT_MS, env: Object.fromEntries(ENV_NAMES.map((name) => [name, env[name] ?? ''])) };
  const result = await context.exec(request);
  const output = result.output.trim();
  const failure = execFailure(result, PREFLIGHT_TIMEOUT_MS);
  if (failure !== undefined) {
    const reason = output === '' ? failure : `${failure} (${describeCommand(request)}): ${output}`;
    return { refused: `the server version could not be read: ${reason}`, output, exitCode: result.exitCode };
  }
  // the program prints the version and nothing else, so anything more leaves in doubt which server this is
  if (output.includes('\n')) return { refused: `the version read is not one answer: ${output.split('\n').join(' / ')}`, output, exitCode: result.exitCode };
  return RELEASE_2026.test(output) ? { version: output } : { refused: `the server is Neo4j ${output}; this check is for the 2026 series`, output, exitCode: result.exitCode };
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

function liveCheck(test: LiveTest, files: SuiteFiles): Check {
  const command = `pnpm --filter @neburyx/api exec vitest run ${test.file}`;
  const run = async (context: CheckContext): Promise<CheckOutcome> => {
    const server = await versionOf(context);
    if ('refused' in server) return { status: 'failed', detail: server.refused, command, exitCode: server.exitCode, output: `${server.refused}\n${server.output}` };
    const workDir = await mkdtemp(join(context.workDir, `${test.id}-`));
    try {
      return await judge(test, { ...context, workDir }, files, server.version, command);
    } finally {
      // the raw report of the runner is not part of the record
      await rm(workDir, { recursive: true, force: true });
    }
  };
  return {
    id: test.id,
    name: test.name,
    command,
    run: async (context) => {
      const outcome = await run(context);
      return { ...outcome, detail: withoutAddresses(outcome.detail, context.env), output: withoutAddresses(outcome.output, context.env) };
    },
  };
}

export const ENTERPRISE_CHECK_IDS = LIVE_TESTS.map((test) => test.id);

export function enterpriseCatalogue(files: SuiteFiles = diskSuiteFiles): readonly Check[] {
  return LIVE_TESTS.map((test) => liveCheck(test, files));
}
