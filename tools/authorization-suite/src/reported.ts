import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { z } from 'zod';

/** What a run said of one test file. */
export interface Reported {
  readonly file: string;
  readonly tests: readonly { readonly title: string; readonly status: string }[];
}

const assertionSchema = z.object({ ancestorTitles: z.array(z.string()), title: z.string(), status: z.string(), failureMessages: z.array(z.string()).nullable().optional() });
const reportSchema = z.object({ testResults: z.array(z.object({ name: z.string(), status: z.string(), message: z.string().optional(), assertionResults: z.array(assertionSchema) })) });

/** The files of the report a run wrote with its `json` reporter. */
export const resultsIn = (path: string) => reportSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).testResults;

/** The report a run wrote with its `json` reporter, with each file named from the repository root. */
export function reportedIn(path: string, repository: string): Reported[] {
  return resultsIn(path).map((file) => ({ file: relative(repository, file.name).split(sep).join('/'), tests: file.assertionResults }));
}

/** Where the title of a table stands for a value of its row. */
const PLACEHOLDER = /%[sdifjoc#$]|\$[A-Za-z_][\w.]*/;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const titled = (title: string) => new RegExp(`^${title.split(PLACEHOLDER).map(literal).join('.*?')}$`, 's');

/** The named tests that a run does not show as passed, one sentence each: a file that ran nothing, a title no test has, a test that was skipped or failed. */
export function unproved(files: readonly string[], rows: readonly { readonly file: string; readonly title: string }[], ran: readonly Reported[]): string[] {
  const testsOf = (file: string) => ran.filter((each) => each.file === file).flatMap((each) => each.tests);
  const found = files.filter((file) => !testsOf(file).some((test) => test.status === 'passed')).map((file) => `${file} ran no test that passed`);
  for (const { file, title } of rows) {
    const pattern = titled(title);
    const matching = testsOf(file).filter((test) => pattern.test(test.title));
    if (matching.length === 0) found.push(`${file} ran no test called "${title}"`);
    for (const test of matching) if (test.status !== 'passed') found.push(`${file}: "${test.title}" did not pass, it is ${test.status}`);
  }
  return [...new Set(found)];
}
