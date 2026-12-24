import { readFileSync } from 'node:fs';
import { registerProblems, tableRows, unquoted, type Entries, type Surroundings } from '@neburyx/test-register';

export const SUITE_COMMAND = 'pnpm test:audit';
export const CI_COMMAND = 'pnpm test:audit:postgres';
/** The Postgres tests of the trail, which the command and the `audit` job of CI run; a test of the register holds these to the scripts. */
export const RUN_BY_THE_COMMAND: readonly RegExp[] = [
  /^services\/api\/src\/(audit\/.+|migrate\/audit-[^/]+|patterns\/pattern-events[^/]*|profile\/ee-audit[^/]*)\.integration\.test\.ts$/,
  /^tools\/audit-suite\/src\/.+\.integration\.test\.ts$/,
];

export function parseRegister(text: string): Entries {
  return {
    proved: tableRows(text, 'Proved', 3).map(([name = '', file = '', title = '']) => ({ name, file: unquoted(file), title })),
    oncePerEpic: [],
    pending: tableRows(text, 'Pending', 2).map(([name = '', missing = '']) => ({ name, missing })),
  };
}

/** A group that can be left out, or a mark that leaves the other tests of the file out: the line of a named test does not show either. */
const MAY_NOT_RUN = /^\s*(describe\.(skip|skipIf|runIf|todo)\b|(describe|it|test)\.only\b)/m;

export function problems(register: Entries, surroundings: Surroundings): string[] {
  const hidden = register.proved.filter(({ file }) => MAY_NOT_RUN.test(surroundings.read(file) ?? '')).map(({ name, file }) => `"${name}" names a file where a test may not run: ${file}`);
  return [...registerProblems(register, surroundings, { ciCommand: CI_COMMAND, runs: RUN_BY_THE_COMMAND }), ...hidden];
}

export function readRegister(): Entries {
  return parseRegister(readFileSync(new URL('../README.md', import.meta.url), 'utf8'));
}
