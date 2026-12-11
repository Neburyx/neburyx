export interface Named {
  readonly file: string;
  readonly title: string;
}

export function namedTestsOf(text: string): Named[] {
  return text
    .split('\n')
    .map((line) => /^\| .* \| `([^`]+)` \| (.+) \|$/.exec(line))
    .flatMap((match) => (match === null || match[1] === undefined || match[2] === undefined ? [] : [{ file: match[1], title: match[2] }]));
}

const DECLARES_A_TEST = /^\s*(for \(.*\) )?(it|test)(\.fails|\.each\(.*\))?\(/;

/** The named tests whose words are not in a line that opens a test of their file; a comment, a group name or a skipped test does not count. */
export function missingTests(named: readonly Named[], read: (file: string) => string): Named[] {
  return named.filter(({ file, title }) => !read(file).split('\n').some((line) => DECLARES_A_TEST.test(line) && line.includes(title)));
}

const PLAN_ID = String.raw`\b(EP|F|B|OD|Q)-(\d+|[a-z])\b`;
const COVERAGE_TAG = String.raw`\b(S\d[a-z]?\d?|DW\d|R\d|X\d)\b`;
export const PRIVATE_REPOSITORY = ['neburyx', 'internal'].join('-');
const PRIVATE_IDENTIFIER = new RegExp([PLAN_ID, COVERAGE_TAG, PRIVATE_REPOSITORY].join('|'));

/** The first private identifier or coverage tag in a text, or undefined. */
export function privateIdentifierIn(text: string): string | undefined {
  return PRIVATE_IDENTIFIER.exec(text)?.[0];
}

export interface Row extends Named {
  readonly proves: string;
}

/** The rows of the table of named tests: what each proves, its file and its test. */
export function rowsOf(text: string): Row[] {
  return text
    .split('\n')
    .map((line) => /^\| (.*) \| `([^`]+)` \| (.+) \|$/.exec(line))
    .flatMap((match) => (match === null || match[1] === undefined || match[2] === undefined || match[3] === undefined ? [] : [{ proves: match[1], file: match[2], title: match[3] }]));
}
