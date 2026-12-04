import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The files that run the library's conformance cases on the product's text-model adapters, each in the package that owns it. */
export const PRODUCT_PORT_FILES = [
  { packageDir: 'ee/ai-runtime', file: 'src/text-model.conformance.test.ts' },
  { packageDir: 'ee/ai-runtime', file: 'src/local-text-model.conformance.test.ts' },
  { packageDir: 'ee/ask', file: 'src/model-ports.conformance.test.ts' },
];

/** Runs one file with the reporter that lists each test, and returns the exit status and what the reporter wrote. */
function executeVitest(cwd, file) {
  const folder = mkdtempSync(join(tmpdir(), 'product-ports-'));
  const outputFile = join(folder, 'report.json');
  try {
    const run = spawnSync('pnpm', ['exec', 'vitest', 'run', file, '--reporter=json', `--outputFile=${outputFile}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] });
    return { status: run.status, report: existsSync(outputFile) ? readFileSync(outputFile, 'utf8') : '', stderr: run.stderr ?? '' };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The tests of the file by status, from the JSON report; a report that is not readable counts none. */
function testsOf(report, file) {
  try {
    const entry = JSON.parse(report).testResults.find((result) => result.name.endsWith(`/${file}`));
    const statuses = entry === undefined ? [] : entry.assertionResults.map((test) => test.status);
    return { passed: statuses.filter((status) => status === 'passed').length, other: statuses.filter((status) => status !== 'passed').length };
  } catch {
    return { passed: 0, other: 0 };
  }
}

/** The problems of running the given files: a missing file, a nonzero exit, a file with no passed test. */
export function runProductPorts({ root, files = PRODUCT_PORT_FILES, execute = executeVitest }) {
  const problems = [];
  for (const { packageDir, file } of files) {
    const cwd = resolve(root, packageDir);
    if (!existsSync(join(cwd, file))) {
      problems.push(`${packageDir}/${file}: the file is missing`);
      continue;
    }
    const run = execute(cwd, file);
    if (run.status !== 0) problems.push(`${packageDir}/${file}: the run exited with ${String(run.status)}`);
    else {
      const tests = testsOf(run.report, file);
      if (tests.passed === 0) problems.push(`${packageDir}/${file}: no test of the file passed`);
      else if (tests.other > 0) problems.push(`${packageDir}/${file}: ${tests.other} tests of the file were skipped, todo or not passed`);
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
  const problems = runProductPorts({ root });
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  if (problems.length === 0) process.stdout.write(`product port files: ${PRODUCT_PORT_FILES.length} files, each with passed tests\n`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
