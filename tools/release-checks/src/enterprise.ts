import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { checkDevServer, ENV_NAMES, ENV_PASSWORD, ENV_URI, ENV_USER, type DevSettings } from '@neburyx/test-neo4j';
import { z } from 'zod';
import { diskSuiteFiles } from './ask-safety.js';
import { runPackage, type SuiteFiles } from './suite-run.js';
import type { Check, CheckContext, CheckOutcome } from './types.js';

/** What the live tests need before they write to the server; the check does not set them, so that writing stays the operator's choice. */
const OPT_INS = ['NBX_EE_ALLOW_LIVE', 'NBX_EE_ALLOW_WRITES'] as const;
const SERIES = '2026.';

const server = z.strictObject({ version: z.string(), edition: z.literal('enterprise') });
const verdictOf = <T extends boolean>(canWrite: T) => z.strictObject({ readOnlyCheck: z.literal('privileges-inspected'), loginCanWrite: z.literal(canWrite) });
const privilegesFound = z.strictObject({ server, readingLogin: verdictOf(false), writingLogin: verdictOf(true) });
const degreeTypes = z.array(z.strictObject({ entityType: z.string(), result: z.literal('cheap'), basis: z.literal('degree-operator') })).min(1);
const degreeFound = z
  .strictObject({ server, foundOn: z.string(), adminTypes: degreeTypes, readingTypes: degreeTypes })
  .refine((found) => found.foundOn === `Neo4j ${found.server.version}`);

export type ReadVersion = (settings: DevSettings) => Promise<string>;

interface LiveTest {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly found: z.ZodType<{ readonly server: z.infer<typeof server> }>;
}

const LIVE_TESTS: readonly LiveTest[] = [
  { id: 'enterprise-privileges', name: 'Read-only verdicts on an Enterprise 2026 server', file: 'src/source-test/privileges.live.test.ts', found: privilegesFound },
  { id: 'enterprise-degree-probe', name: 'Degree probe and source check on an Enterprise 2026 server', file: 'src/source-test/degree-probe.live.test.ts', found: degreeFound },
];

function missing(env: CheckContext['env']): readonly string[] {
  return [...ENV_NAMES.filter((name) => (env[name] ?? '') === ''), ...OPT_INS.filter((name) => env[name] !== 'yes').map((name) => `${name}=yes`)];
}

/** The version of the server, read before any test connects, so that nothing is written to a server of another series. */
async function versionOf(env: CheckContext['env'], readVersion: ReadVersion): Promise<{ readonly version: string } | { readonly refused: string }> {
  const unset = missing(env);
  if (unset.length > 0) return { refused: `not set: ${unset.join(', ')}` };
  let version: string;
  try {
    version = await readVersion({ uri: env[ENV_URI] ?? '', user: env[ENV_USER] ?? '', password: env[ENV_PASSWORD] ?? '' });
  } catch (error) {
    return { refused: `the server version could not be read: ${error instanceof Error ? error.message : 'unknown error'}` };
  }
  return version.startsWith(SERIES) ? { version } : { refused: `the server is Neo4j ${version}; this check is for the 2026 series` };
}

function liveCheck(test: LiveTest, readVersion: ReadVersion, files: SuiteFiles): Check {
  const command = `pnpm --filter @neburyx/api exec vitest run ${test.file}`;
  return {
    id: test.id,
    name: test.name,
    command,
    run: async (context): Promise<CheckOutcome> => {
      const fail = (detail: string, output = `${detail}\n`, exitCode: number | null = null): CheckOutcome => ({ status: 'failed', detail, command, exitCode, output });
      const server = await versionOf(context.env, readVersion);
      if ('refused' in server) return fail(server.refused);
      const foundFile = join(context.workDir, `${test.id}-found.json`);
      await rm(foundFile, { force: true });
      const run = await runPackage(context, files, { label: test.id, package: '@neburyx/api', args: [test.file], env: { NBX_EE_LIVE_RECORD: foundFile } });
      if (!run.ok) return fail(run.detail, run.output, run.exitCode);
      const notRun = run.tests.filter((entry) => entry.status !== 'passed').length;
      if (notRun > 0) return fail(`${notRun} tests were skipped`, run.output, run.exitCode);
      let text: string;
      try {
        text = await files.readText(foundFile);
      } catch {
        return fail('the test wrote no result', run.output, run.exitCode);
      }
      let found: z.infer<LiveTest['found']>;
      try {
        found = test.found.parse(JSON.parse(text));
      } catch {
        return fail('the result of the test is malformed or incomplete', run.output, run.exitCode);
      }
      if (found.server.version !== server.version) return fail('the result of the test names another server version', run.output, run.exitCode);
      return { status: 'passed', detail: `${run.tests.length} tests passed on Neo4j ${server.version}`, command: run.command, exitCode: run.exitCode, output: run.output, data: JSON.parse(text) };
    },
  };
}

export const ENTERPRISE_CHECK_IDS = LIVE_TESTS.map((test) => test.id);

export function enterpriseCatalogue(readVersion: ReadVersion = checkDevServer, files: SuiteFiles = diskSuiteFiles): readonly Check[] {
  return LIVE_TESTS.map((test) => liveCheck(test, readVersion, files));
}
