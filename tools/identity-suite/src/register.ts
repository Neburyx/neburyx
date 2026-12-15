import { readFileSync } from 'node:fs';

const MODES = ['user-based', 'SSO', 'both', 'no mode'] as const;

interface Proved {
  readonly name: string;
  readonly mode: string;
  readonly file: string;
  readonly title: string;
}
interface OncePerEpic extends Proved {
  readonly run: string;
}
interface Pending {
  readonly name: string;
  readonly mode: string;
  readonly missing: string;
}
export interface Register {
  readonly proved: readonly Proved[];
  readonly oncePerEpic: readonly OncePerEpic[];
  readonly pending: readonly Pending[];
}

/** The cells of the rows of the table under a heading, without its two header lines. */
function rows(text: string, heading: string, width: number): string[][] {
  const start = text.indexOf(`## ${heading}\n`);
  if (start < 0) throw new Error(`no section "${heading}"`);
  const section = text.slice(start + heading.length + 4).split('\n## ')[0] ?? '';
  const lines = section.split('\n').filter((line) => line.startsWith('|'));
  return lines.slice(2).map((line) => {
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== width) throw new Error(`a row of "${heading}" does not have ${width} cells: ${line}`);
    return cells;
  });
}

const unquoted = (cell: string) => cell.replace(/^`|`$/g, '');

export function parseRegister(text: string): Register {
  return {
    proved: rows(text, 'Proved', 4).map(([name = '', mode = '', file = '', title = '']) => ({ name, mode, file: unquoted(file), title })),
    oncePerEpic: rows(text, 'Run once per epic', 5).map(([name = '', mode = '', file = '', title = '', run = '']) => ({ name, mode, file: unquoted(file), title, run })),
    pending: rows(text, 'Pending', 3).map(([name = '', mode = '', missing = '']) => ({ name, mode, missing })),
  };
}

/** The files `pnpm test:identity` runs. A test of the register holds these to the command and to the configs it uses. */
export const RUN_BY_THE_COMMAND: readonly RegExp[] = [
  /^ee\/auth\/src\/.+\.test\.ts$/,
  /^services\/api\/src\/identity\/.+(?<!\.keycloak)\.test\.ts$/,
  /^tools\/ux\/tests\/identity-[^/]+\.spec\.ts$/,
];
export const CI_COMMAND = 'pnpm test:identity';

const DECLARES_A_TEST = /^\s*(for \(.*\) )?(it|test)(\.fails|\.each\(.*\))?\(/;
/** A table of cases written over several lines: the line that closes it holds the title, an earlier one says what it opens. */
const CLOSES_A_TABLE = /^\s*\].*\)\(\s*['"`]/;
const OPENS_A_TABLE = /^\s*(it|test|describe)(\.\w+)*\.each\(/;
const OPENS_TESTS = /^\s*(it|test)(\.fails)?\.each\(/;

const declares = (lines: readonly string[], title: string) =>
  lines.some((line, at) => {
    if (!line.includes(title)) return false;
    if (DECLARES_A_TEST.test(line)) return true;
    return CLOSES_A_TABLE.test(line) && OPENS_TESTS.test(lines.slice(0, at).findLast((earlier) => OPENS_A_TABLE.test(earlier)) ?? '');
  });
/** A date, a commit and the tag of the image that was run. */
const RECORDED_RUN = /^\d{4}-\d{2}-\d{2}, commit [0-9a-f]{7,40}, image \S+:\S+$/;
const PLANNING_ID = /\b(EP|F|B|OD|Q)-(\d+|[a-z])\b/;

export interface Surroundings {
  readonly cases: readonly string[];
  readonly ciRuns: readonly string[];
  readonly read: (file: string) => string | undefined;
}

/** Everything wrong with a register, one sentence each, naming the entry. */
export function problems(register: Register, { cases, ciRuns, read }: Surroundings): string[] {
  const found: string[] = [];
  const all = [...register.proved, ...register.oncePerEpic, ...register.pending];
  for (const name of cases) if (!all.some((entry) => entry.name === name)) found.push(`"${name}" has no row`);
  for (const entry of all) {
    if (!cases.includes(entry.name)) found.push(`"${entry.name}" is not a listed case`);
    if (!MODES.some((mode) => mode === entry.mode)) found.push(`"${entry.name}" has no mode`);
  }
  if (!ciRuns.includes(CI_COMMAND) && register.proved.length > 0) found.push(`no CI job runs "${CI_COMMAND}"`);
  for (const { name, file, title } of [...register.proved, ...register.oncePerEpic]) {
    const source = read(file);
    if (source === undefined) found.push(`"${name}" names a file that does not exist: ${file}`);
    else if (title === '' || !declares(source.split('\n'), title)) found.push(`"${name}" names a test that ${file} does not declare: ${title}`);
  }
  for (const { name, file } of register.proved) if (!RUN_BY_THE_COMMAND.some((pattern) => pattern.test(file))) found.push(`"${name}" names a file the command does not run: ${file}`);
  for (const { name, run } of register.oncePerEpic) if (!RECORDED_RUN.test(run)) found.push(`"${name}" has no recorded run with a date, a commit and an image tag`);
  for (const { name, missing } of register.pending) {
    if (missing === '') found.push(`"${name}" is pending with nothing named as missing`);
    if (PLANNING_ID.test(missing)) found.push(`"${name}" names a planning identifier`);
  }
  return found;
}

export function readRegister(): Register {
  return parseRegister(readFileSync(new URL('../README.md', import.meta.url), 'utf8'));
}
