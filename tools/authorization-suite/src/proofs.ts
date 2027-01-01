import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciRunsOf, runsFile, vitestArguments } from './ci-runs.ts';
import { ROUTE_LIST_TEST } from './paths.ts';
import { readConsoleChecks, readRegister } from './register.ts';
import { CASES, casesListed, casesRun, reportedIn, unlike, unproved, type Reported } from './reported.ts';

// Runs every test the register names as proved, and the test behind the list of routes, each file with the config its CI job runs it with.

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const { invocations, configOf } = await ciRunsOf(repository);
const groups = new Map<string, { directory: string; config: string; environment: Readonly<Record<string, string>>; files: string[] }>();
const unrun: string[] = [];
const proved = [...readRegister().proved, ...readConsoleChecks()];
const files = [...new Set([...proved.map((row) => row.file), ROUTE_LIST_TEST])];
for (const file of files) {
  const found = invocations.find((each) => runsFile(each, file, configOf));
  if (found === undefined) {
    unrun.push(file);
    continue;
  }
  const { directory, config, environment } = found;
  const key = JSON.stringify([directory, config, environment]);
  const group = groups.get(key) ?? { directory, config, environment, files: [] };
  group.files.push(file.slice(directory.length + 1));
  groups.set(key, group);
}

let failed = unrun.length > 0;
const ran: Reported[] = [];
for (const file of unrun) process.stderr.write(`no CI job runs ${file}, so it is not run here\n`);
for (const { directory, config, environment, files: here } of groups.values()) {
  process.stdout.write(`\n${directory}: ${here.length} files, ${config}\n`);
  const cwd = join(repository, directory);
  const folder = mkdtempSync(join(tmpdir(), 'nbx-proofs-'));
  try {
    const report = join(folder, 'report.json');
    const args = [...vitestArguments(repository, directory, config, here), '--reporter=default', '--reporter=json', `--outputFile=${report}`];
    const { status } = spawnSync(join(cwd, 'node_modules/.bin/vitest'), args, { cwd, env: { ...process.env, ...environment }, stdio: 'inherit' });
    failed ||= status !== 0;
    if (existsSync(report)) ran.push(...reportedIn(report, repository));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
// the exit of a run says nothing of a named test that was skipped, renamed or left out beside others that passed
const missing = unproved(files, proved, ran);
const names = casesRun(proved, ran);
const write = process.argv.includes('--write');
if (!write) missing.push(...unlike(casesListed(), names));
for (const each of missing) process.stderr.write(`${each}\n`);
process.exitCode = failed || missing.length > 0 ? 1 : 0;
if (write && process.exitCode === 0) writeFileSync(CASES, `${JSON.stringify(names, null, 2)}\n`);
