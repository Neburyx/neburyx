import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciRunsOf, runsFile, vitestArguments } from './ci-runs.ts';
import { ROUTE_LIST_TEST } from './paths.ts';
import { readRegister } from './register.ts';

// Runs every test the register names as proved, and the test behind the list of routes, each file with the config its CI job runs it with.

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const { invocations, configOf } = await ciRunsOf(repository);
const groups = new Map<string, { directory: string; config: string; environment: Readonly<Record<string, string>>; files: string[] }>();
const unrun: string[] = [];
for (const file of new Set([...readRegister().proved.map((row) => row.file), ROUTE_LIST_TEST])) {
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
for (const file of unrun) process.stderr.write(`no CI job runs ${file}, so it is not run here\n`);
for (const { directory, config, environment, files } of groups.values()) {
  process.stdout.write(`\n${directory}: ${files.length} files, ${config}\n`);
  const cwd = join(repository, directory);
  const ran = spawnSync(join(cwd, 'node_modules/.bin/vitest'), vitestArguments(repository, directory, config, files), { cwd, env: { ...process.env, ...environment }, stdio: 'inherit' });
  failed ||= ran.status !== 0;
}
process.exitCode = failed ? 1 : 0;
