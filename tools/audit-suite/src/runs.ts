import { matchesGlob } from 'node:path';

interface PackageScripts {
  readonly name: string;
  /** Where the package is, from the root of the repository. */
  readonly directory: string;
  readonly scripts: Readonly<Record<string, string>>;
}
export interface Scripts {
  readonly root: Readonly<Record<string, string>>;
  readonly packages: readonly PackageScripts[];
}
/** The commands each CI job runs, by job. */
export type Jobs = Readonly<Record<string, readonly string[]>>;

const POSTGRES_RUN = 'vitest run --config vitest.integration.config.ts';
const ROOT_SCRIPT = /^pnpm (?:run )?([\w:-]+)$/;
const PACKAGE_SCRIPT = /--filter "?(@neburyx\/[\w-]+)"? ([\w:-]+)/;

/** Whether a package script that runs Postgres tests runs the file, given as a path from the package. */
function scriptRuns(script: string, file: string): boolean {
  if (!script.startsWith(POSTGRES_RUN) || !file.endsWith('.integration.test.ts')) return false;
  const words = script
    .slice(POSTGRES_RUN.length)
    .split(' ')
    .filter((word) => word !== '')
    .map((word) => word.replace(/^'|'$/g, ''));
  const excluded = words.filter((_word, at) => words[at - 1] === '--exclude');
  const filters = words.filter((word, at) => !word.startsWith('-') && words[at - 1] !== '--exclude');
  return (filters.length === 0 || filters.some((filter) => file.includes(filter))) && !excluded.some((glob) => matchesGlob(file, glob));
}

/** Whether a command run at the root of the repository runs the Postgres tests of the file. */
export function commandRuns(command: string, file: string, scripts: Scripts): boolean {
  return command.split('&&').some((part) => {
    const step = part.trim();
    const rootScript = scripts.root[ROOT_SCRIPT.exec(step)?.[1] ?? ''];
    if (rootScript !== undefined) return commandRuns(rootScript, file, scripts);
    const [, packageName = '', scriptName = ''] = PACKAGE_SCRIPT.exec(step) ?? [];
    const found = scripts.packages.find((candidate) => candidate.name === packageName);
    if (found === undefined || !file.startsWith(`${found.directory}/`)) return false;
    return scriptRuns(found.scripts[scriptName] ?? '', file.slice(found.directory.length + 1));
  });
}

/** What is wrong with where the tests run, one sentence each, naming the file: each is run by the suite's command and by one CI job. */
export function runProblems(files: readonly string[], command: string, jobs: Jobs, scripts: Scripts): string[] {
  return files.flatMap((file) => {
    const running = Object.entries(jobs)
      .filter(([, commands]) => commands.some((run) => commandRuns(run, file, scripts)))
      .map(([job]) => job);
    const found = commandRuns(command, file, scripts) ? [] : [`${file} is not run by ${command}`];
    if (running.length === 0) found.push(`${file} is run by no CI job`);
    if (running.length > 1) found.push(`${file} is run by more than one CI job: ${running.join(', ')}`);
    return found;
  });
}
