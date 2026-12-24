import { readFileSync } from 'node:fs';
import { MAY_NOT_RUN, PLANNING_ID, registerProblems, tableRows, unquoted, type Entries, type Named } from '@neburyx/test-register';
import { CELLS, cellOf } from './paths.ts';

interface NotApplicable {
  readonly name: string;
  readonly why: string;
}
export interface Register extends Entries {
  readonly notApplicable: readonly NotApplicable[];
}

export function parseRegister(text: string): Register {
  return {
    proved: tableRows(text, 'Proved', 4).map(([path = '', concern = '', file = '', title = '']) => ({ name: cellOf(path, concern), file: unquoted(file), title })),
    oncePerEpic: tableRows(text, 'Run once per epic', 5).map(([path = '', concern = '', file = '', title = '', run = '']) => ({ name: cellOf(path, concern), file: unquoted(file), title, run })),
    pending: tableRows(text, 'Pending', 3).map(([path = '', concern = '', missing = '']) => ({ name: cellOf(path, concern), missing })),
    notApplicable: tableRows(text, 'Not applicable', 3).map(([path = '', concern = '', why = '']) => ({ name: cellOf(path, concern), why })),
  };
}

export function readRegister(): Register {
  return parseRegister(readFileSync(new URL('../README.md', import.meta.url), 'utf8'));
}

/** What the register names, to be run or not. */
const namedTests = (register: Register): readonly Named[] => [...register.proved, ...register.oncePerEpic];

export interface Surroundings {
  readonly read: (file: string) => string | undefined;
  /** The CI jobs that run a file. */
  readonly jobsOf: (file: string) => readonly string[];
}

/** Everything wrong with the register, one sentence each, naming the cell or the test. */
export function problems(register: Register, { read, jobsOf }: Surroundings): string[] {
  const excused = register.notApplicable.map((entry) => entry.name);
  // every file may be named: which job runs it is checked below, not by a list of files
  const found = registerProblems(register, { cases: CELLS.filter((cell) => !excused.includes(cell)), ciRuns: [], read }, { runs: [/./] }).filter((problem) => !excused.some((cell) => problem === `"${cell}" is not a listed case`));
  for (const { name, why } of register.notApplicable) {
    if (!CELLS.includes(name)) found.push(`"${name}" is not a listed case`);
    if (why === '') found.push(`"${name}" is not applicable with no reason`);
    if (PLANNING_ID.test(why)) found.push(`"${name}" names a planning identifier`);
    if ([...namedTests(register), ...register.pending].some((entry) => entry.name === name)) found.push(`"${name}" is not applicable and also has a row that says otherwise`);
  }
  for (const file of new Set(register.proved.map((row) => row.file))) {
    const jobs = jobsOf(file);
    if (jobs.length === 0) found.push(`${file} is run by no CI job`);
    if (jobs.length > 1) found.push(`${file} is run by more than one CI job: ${jobs.join(', ')}`);
  }
  for (const file of new Set(namedTests(register).map((row) => row.file))) if (MAY_NOT_RUN.test(read(file) ?? '')) found.push(`a test of ${file} may not run: it holds a group that can be left out, or a mark to run alone`);
  return found;
}
