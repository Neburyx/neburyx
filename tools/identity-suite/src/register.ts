import { readFileSync } from 'node:fs';
import { DECLARES_A_TEST, PLANNING_ID, registerProblems, tableRows, unquoted, type Named, type OncePerEpic as RunOnce, type Pending as Missing, type Surroundings as RegisterSurroundings } from '@neburyx/test-register';

const MODES = ['user-based', 'SSO', 'both', 'no mode'] as const;

interface Proved extends Named {
  readonly mode: string;
}
interface OncePerEpic extends RunOnce {
  readonly mode: string;
}
interface Pending extends Missing {
  readonly mode: string;
}
export interface Register {
  readonly proved: readonly Proved[];
  readonly oncePerEpic: readonly OncePerEpic[];
  readonly pending: readonly Pending[];
  /** The screens and states a browser test completes with the keyboard at both laptop widths. */
  readonly screens?: readonly Proved[];
  readonly pendingScreens?: readonly Pending[];
}

export function parseRegister(text: string): Register {
  return {
    proved: tableRows(text, 'Proved', 4).map(([name = '', mode = '', file = '', title = '']) => ({ name, mode, file: unquoted(file), title })),
    oncePerEpic: tableRows(text, 'Run once per epic', 5).map(([name = '', mode = '', file = '', title = '', run = '']) => ({ name, mode, file: unquoted(file), title, run })),
    pending: tableRows(text, 'Pending', 3).map(([name = '', mode = '', missing = '']) => ({ name, mode, missing })),
    screens: tableRows(text, 'Screens', 4).map(([name = '', mode = '', file = '', title = '']) => ({ name, mode, file: unquoted(file), title })),
    pendingScreens: tableRows(text, 'Pending screens', 3).map(([name = '', mode = '', missing = '']) => ({ name, mode, missing })),
  };
}

/** The files `pnpm test:identity` runs. A test of the register holds these to the command and to the configs it uses. */
export const RUN_BY_THE_COMMAND: readonly RegExp[] = [
  /^ee\/auth\/src\/.+\.test\.ts$/,
  /^services\/api\/src\/identity\/.+(?<!\.keycloak)(?<!\.paths)\.test\.ts$/,
  /^tools\/ux\/tests\/identity-[^/]+\.spec\.ts$/,
];
export const CI_COMMAND = 'pnpm test:identity';

export interface Surroundings extends RegisterSurroundings {
  readonly screens?: readonly string[];
}

const SPEC_OF_SCREENS = /^tools\/ux\/tests\/(identity-[^/]+\.spec\.ts)$/;
const WIDTHS_FILE = 'tools/ux/src/widths.ts';
/** The calls a test of a screen has to make: nothing cut off, and the focus drawn. */
const SCREEN_CHECKS: readonly string[] = ['expectInsideViewport', 'expectFocusVisible'];

/** The code of a test with its strings and comments taken out: a call named in either does not count. */
const withoutTextOf = (code: string): string =>
  code
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, "''")
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
const callsAsStatement = (code: string, name: string): boolean => new RegExp(`^\\s*await ${name}\\(`, 'm').test(code);

/** The text of the test a title names, up to the next test or table of tests that starts at the same indent or less. */
function bodyOf(lines: readonly string[], title: string): string | undefined {
  const at = lines.findIndex((line) => line.includes(title) && DECLARES_A_TEST.test(line));
  if (at < 0) return undefined;
  const indent = (lines[at] ?? '').length - (lines[at] ?? '').trimStart().length;
  const end = lines.findIndex((line, index) => index > at && line.trim() !== '' && line.length - line.trimStart().length <= indent && /^\s*(it|test|for|describe)\b/.test(line));
  return lines.slice(at, end < 0 ? undefined : end).join('\n');
}

/** Everything wrong with a register, one sentence each, naming the entry. */
export function problems(register: Register, { cases, screens = [], ciRuns, read }: Surroundings): string[] {
  const found = registerProblems(register, { cases, ciRuns, read }, { ciCommand: CI_COMMAND, runs: RUN_BY_THE_COMMAND });
  for (const entry of [...register.proved, ...register.oncePerEpic, ...register.pending]) if (!MODES.some((mode) => mode === entry.mode)) found.push(`"${entry.name}" has no mode`);
  const widths = read(WIDTHS_FILE);
  const rowsOfScreens = [...(register.screens ?? []), ...(register.pendingScreens ?? [])];
  for (const name of screens) if (!rowsOfScreens.some((entry) => entry.name === name)) found.push(`the screen "${name}" has no row`);
  for (const entry of rowsOfScreens) {
    if (!screens.includes(entry.name)) found.push(`"${entry.name}" is not a listed screen`);
    if (!MODES.some((mode) => mode === entry.mode)) found.push(`the screen "${entry.name}" has no mode`);
  }
  for (const { name, missing } of register.pendingScreens ?? []) {
    if (missing === '') found.push(`the screen "${name}" is pending with nothing named as missing`);
    if (PLANNING_ID.test(missing)) found.push(`the screen "${name}" names a planning identifier`);
  }
  for (const { name, file, title } of register.screens ?? []) {
    const spec = SPEC_OF_SCREENS.exec(file)?.[1];
    if (spec === undefined) {
      found.push(`the screen "${name}" names a file the command does not run at both widths: ${file}`);
      continue;
    }
    if (widths === undefined || !widths.includes(`'${spec}'`)) found.push(`the screen "${name}" names a spec that does not run at both widths: ${spec}`);
    const source = read(file);
    if (source === undefined) {
      found.push(`the screen "${name}" names a file that does not exist: ${file}`);
      continue;
    }
    const body = title === '' ? undefined : bodyOf(source.split('\n'), title);
    if (body === undefined) found.push(`the screen "${name}" names a test that ${file} does not declare: ${title}`);
    else for (const call of SCREEN_CHECKS) if (!callsAsStatement(withoutTextOf(body), call)) found.push(`the test of the screen "${name}" does not call ${call}`);
  }
  return found;
}

export function readRegister(): Register {
  return parseRegister(readFileSync(new URL('../README.md', import.meta.url), 'utf8'));
}
