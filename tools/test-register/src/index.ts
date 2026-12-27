export interface Named {
  readonly name: string;
  readonly file: string;
  readonly title: string;
}
export interface OncePerEpic extends Named {
  readonly run: string;
}
export interface Pending {
  readonly name: string;
  readonly missing: string;
}
export interface Entries {
  readonly proved: readonly Named[];
  readonly oncePerEpic: readonly OncePerEpic[];
  readonly pending: readonly Pending[];
}

/** The cells of the rows of the table under a heading, without its two header lines. */
export function tableRows(text: string, heading: string, width: number): string[][] {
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

export const unquoted = (cell: string): string => cell.replace(/^`|`$/g, '');

export const DECLARES_A_TEST = /^\s*(for \(.*\) )?(it|test)(\.fails|\.each\(.*\))?\(/;
/** A table of cases written over several lines: the line that closes it holds the title, an earlier one says what it opens. */
const CLOSES_A_TABLE = /^\s*\].*\)\(\s*['"`]/;
const OPENS_A_TABLE = /^\s*(it|test|describe)(\.\w+)*\.each\(/;
const OPENS_TESTS = /^\s*(it|test)(\.fails)?\.each\(/;

/** Whether a line that opens a test which runs holds the title, whole and in quotes; a comment, a group name or a skipped test does not count. */
export function declares(source: string, title: string): boolean {
  const lines = source.split('\n');
  return lines.some((line, at) => {
    if (!["'", '"', '`'].some((quote) => line.includes(`${quote}${title}${quote}`))) return false;
    if (DECLARES_A_TEST.test(line)) return true;
    return CLOSES_A_TABLE.test(line) && OPENS_TESTS.test(lines.slice(0, at).findLast((earlier) => OPENS_A_TABLE.test(earlier)) ?? '');
  });
}

/** A date, a commit and the tag of each image that was run. */
const RECORDED_RUN = /^\d{4}-\d{2}-\d{2}, commit [0-9a-f]{7,40}, images? \S+:[^\s,]+(, \S+:[^\s,]+)*$/;
/** A group that can be left out, or a mark that leaves the other tests of the file out: the line of a named test does not show either. */
export const MAY_NOT_RUN = /^\s*(describe\.(skip|skipIf|runIf|todo)\b|(describe|it|test)\.only\b)/m;

export const PLANNING_ID = /\b(EP|F|B|OD|Q)-(\d+|[a-z])\b/;

export interface Surroundings {
  /** What the register has to have a row for. */
  readonly cases: readonly string[];
  /** Every command a CI job runs. */
  readonly ciRuns: readonly string[];
  readonly read: (file: string) => string | undefined;
}

export interface Rules {
  /** The command CI has to run for a proved row to count; none where the named tests run in the jobs they belong to. */
  readonly ciCommand?: string;
  /** The files the suite's command runs. */
  readonly runs: readonly RegExp[];
}

/** Everything wrong with the rows of a register, one sentence each, naming the entry. */
export function registerProblems({ proved, oncePerEpic, pending }: Entries, { cases, ciRuns, read }: Surroundings, { ciCommand, runs }: Rules): string[] {
  const found: string[] = [];
  const all = [...proved, ...oncePerEpic, ...pending];
  for (const name of cases) if (!all.some((entry) => entry.name === name)) found.push(`"${name}" has no row`);
  for (const { name } of all) if (!cases.includes(name)) found.push(`"${name}" is not a listed case`);
  if (ciCommand !== undefined && !ciRuns.includes(ciCommand) && proved.length > 0) found.push(`no CI job runs "${ciCommand}"`);
  for (const { name, file, title } of [...proved, ...oncePerEpic]) {
    const source = read(file);
    if (source === undefined) found.push(`"${name}" names a file that does not exist: ${file}`);
    else if (title === '' || !declares(source, title)) found.push(`"${name}" names a test that ${file} does not declare: ${title}`);
  }
  for (const { name, file } of proved) if (!runs.some((pattern) => pattern.test(file))) found.push(`"${name}" names a file the command does not run: ${file}`);
  for (const { name, run } of oncePerEpic) if (!RECORDED_RUN.test(run)) found.push(`"${name}" has no recorded run with a date, a commit and an image tag`);
  for (const { name, missing } of pending) {
    if (missing === '') found.push(`"${name}" is pending with nothing named as missing`);
    if (PLANNING_ID.test(missing)) found.push(`"${name}" names a planning identifier`);
  }
  return found;
}
