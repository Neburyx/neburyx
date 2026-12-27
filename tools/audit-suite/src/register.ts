import { readFileSync } from 'node:fs';
import { MAY_NOT_RUN, registerProblems, tableRows, unquoted, type Entries, type Surroundings } from '@neburyx/test-register';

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

export function problems(register: Entries, surroundings: Surroundings): string[] {
  const hidden = register.proved.filter(({ file }) => MAY_NOT_RUN.test(surroundings.read(file) ?? '')).map(({ name, file }) => `"${name}" names a file where a test may not run: ${file}`);
  const open = register.pending.map(({ name }) => `"${name}" is pending: every claim has its proof`);
  return [...registerProblems(register, surroundings, { ciCommand: CI_COMMAND, runs: RUN_BY_THE_COMMAND }), ...open, ...hidden];
}

export function readRegister(): Entries {
  return parseRegister(readFileSync(new URL('../README.md', import.meta.url), 'utf8'));
}
