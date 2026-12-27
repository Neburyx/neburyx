import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export interface Reported {
  readonly file: string;
  readonly tests: readonly { readonly ancestorTitles: readonly string[]; readonly title: string; readonly status: string }[];
}

const assertionSchema = z.object({ ancestorTitles: z.array(z.string()), title: z.string(), status: z.string(), failureMessages: z.array(z.string()).nullable().optional() });
const reportSchema = z.object({ testResults: z.array(z.object({ name: z.string(), status: z.string(), message: z.string().optional(), assertionResults: z.array(assertionSchema) })) });

export const resultsIn = (path: string) => reportSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).testResults;

export function reportedIn(path: string, repository: string): Reported[] {
  return resultsIn(path).map((file) => ({ file: relative(repository, file.name).split(sep).join('/'), tests: file.assertionResults }));
}

const PLACEHOLDER = /%[sdifjoc#$]|\$[A-Za-z_][\w.]*/;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const titled = (title: string) => new RegExp(`^${title.split(PLACEHOLDER).map(literal).join('.*?')}$`, 's');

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

/** By file and registered title, the full name of every test the title stands for, as often as it ran. */
export type CaseNames = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

/** The names a full run of the register gave, committed; `proofs --write` writes it again. */
export const CASES = fileURLToPath(new URL('../cases.json', import.meta.url));
export const casesListed = (): CaseNames => z.record(z.string(), z.record(z.string(), z.array(z.string()))).parse(JSON.parse(readFileSync(CASES, 'utf8')));

const byKey = <T>(entries: Iterable<readonly [string, T]>): Record<string, T> => Object.fromEntries([...entries].sort(([one], [other]) => (one < other ? -1 : 1)));

export function casesRun(rows: readonly { readonly file: string; readonly title: string }[], ran: readonly Reported[]): CaseNames {
  const namesOf = (file: string, title: string) => {
    const pattern = titled(title);
    return ran
      .filter((each) => each.file === file)
      .flatMap((each) => each.tests)
      .filter((test) => test.status === 'passed' && pattern.test(test.title))
      .map((test) => [...test.ancestorTitles, test.title].join(' > '))
      .sort();
  };
  const titlesOf = (file: string) => byKey(rows.filter((row) => row.file === file).map(({ title }) => [title, namesOf(file, title)] as const));
  return byKey([...new Set(rows.map((row) => row.file))].map((file) => [file, titlesOf(file)] as const));
}

/** Where a run and the list differ. A row of a table or a suite that is gone leaves its title with other tests that still pass, so only the names tell. */
export function unlike(listed: CaseNames, ran: CaseNames): string[] {
  const flat = (cases: CaseNames) => Object.entries(cases).flatMap(([file, titles]) => Object.entries(titles).flatMap(([title, names]) => names.map((name) => JSON.stringify([file, title, name]))));
  const beyond = (one: readonly string[], other: readonly string[], said: (file: string, title: string, name: string) => string) => {
    const left = [...other];
    return one.flatMap((each) => {
      const at = left.indexOf(each);
      if (at >= 0) {
        left.splice(at, 1);
        return [];
      }
      const [file = '', title = '', name = ''] = z.array(z.string()).parse(JSON.parse(each));
      return [said(file, title, name)];
    });
  };
  const [before, now] = [flat(listed), flat(ran)];
  return [
    ...beyond(before, now, (file, title, name) => `${file}: "${title}" no longer runs "${name}"`),
    ...beyond(now, before, (file, title, name) => `${file}: "${title}" runs "${name}", which the list of cases does not hold`),
  ];
}
