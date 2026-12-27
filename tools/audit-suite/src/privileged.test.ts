import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { MAY_NOT_RUN } from '@neburyx/test-register';
import { declaresNamed, HELD, jobProblems, markedProblems, markedRows, namedTests, type Held, MODEL_CALL_READS } from './privileged.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (file: string) => (existsSync(resolve(root, file)) ? readFileSync(resolve(root, file), 'utf8') : undefined);
const workflow = parse(readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, { steps: { run?: string }[] }> };
const ciRuns: readonly string[] = Object.values(workflow.jobs).flatMap((job) => job.steps.flatMap((step) => step.run ?? []));

/** The CI command that runs the tests of each place a named test may be. */
const RUN_BY: readonly (readonly [RegExp, string])[] = [
  [/^services\/api\/src\/identity\/[^/]+\.integration\.test\.ts$/u, 'pnpm test:identity'],
  [/^services\/api\/src\/(audit\/[^/]+|patterns\/pattern-events[^/]*)\.integration\.test\.ts$/u, 'pnpm test:audit:postgres'],
  [/^services\/api\/src\/(migrate\/(?!audit-)|source-rebind\/)[^/]+\.integration\.test\.ts$/u, 'pnpm test:integration'],
  // the two unit tests of the exception stated in privileged.ts, which one of the unit jobs of CI runs; no other unit test proves a row
  [/^services\/api\/src\/investigations\/(hidden-types-reopen|restricted-save)\.test\.ts$/u, 'pnpm test:unit:${{ matrix.group }}'],
];

describe('the reads that call the model service', () => {
  it('are listed as reads', () => {
    expect(HELD.reads).toEqual(expect.arrayContaining([...MODEL_CALL_READS]));
  });
});

describe('what a refused event must leave unchanged', () => {
  it('has a case or a named test for every marked row and job, and every other row with an event of its own is classed', () => {
    expect(markedProblems(HELD)).toEqual([]);
    expect(markedRows(HELD.rows, HELD.changes).length).toBeGreaterThan(15);
  });

  it('keeps the exception for reads of hidden types only while the application as it starts hides none', () => {
    expect(read('services/api/src/start.ts'), 'a type can be hidden now: give the rename and the draft save their cases here, and the events of HIDDEN_ONLY their calls').not.toContain('declaredTypesOf');
  });

  it('names only tests that are declared, always run and run by CI', () => {
    const named = namedTests(HELD);
    expect(named.length).toBeGreaterThan(8);
    expect(named.filter((test) => !declaresNamed(test, read)).map((test) => `${test.name}: ${test.file}: ${test.title}`)).toEqual([]);
    expect(named.filter((test) => MAY_NOT_RUN.test(read(test.file) ?? '')).map((test) => test.file)).toEqual([]);
    expect(named.filter((test) => !RUN_BY.some(([files, command]) => files.test(test.file) && ciRuns.includes(command))).map((test) => test.file)).toEqual([]);
  });
});

describe('the check of those lists', () => {
  const sound: Held = {
    rows: {
      'DELETE /v1/things/:id': { releases: 'application', events: [{ name: 'thing.delete', path: 'privileged' }, { name: 'thing.unlink', path: 'privileged' }] },
      'POST /v1/things': { releases: 'application', events: [{ name: 'thing.make', path: 'durable' }] },
      'POST /v1/things/find': { releases: 'source', events: [{ name: 'thing.find', path: 'durable' }] },
      api: { releases: 'nothing', events: [{ name: 'thing.purge', path: 'privileged' }] },
    },
    changes: { 'POST /v1/things': ['thing.make'] },
    reads: ['POST /v1/things/find'],
    cases: { 'POST /v1/things': ['thing.make'] },
    named: { 'DELETE /v1/things/:id': { 'thing.delete': [{ file: 'a.test.ts', title: 'changes nothing' }], 'thing.unlink': [{ file: 'a.test.ts', title: 'keeps the link' }] } },
    jobs: { 'purge-things': { events: ['thing.purge'] } },
  };

  it('accepts sound lists', () => {
    expect(markedProblems(sound)).toEqual([]);
  });

  it.each<[string, Partial<Held>, string]>([
    ['a marked row with neither a case nor a named test', { named: {} }, 'DELETE /v1/things/:id writes thing.delete with no case and no named test'],
    ['one event of a row that has lost its proof', { named: { 'DELETE /v1/things/:id': { 'thing.delete': [{ file: 'a.test.ts', title: 'changes nothing' }] } } }, 'DELETE /v1/things/:id writes thing.unlink with no case'],
    ['an event of a row whose list of tests is empty', { named: { 'DELETE /v1/things/:id': { 'thing.delete': [{ file: 'a.test.ts', title: 'changes nothing' }], 'thing.unlink': [] } } }, 'writes thing.unlink with no case'],
    ['a listed change with neither', { cases: {} }, 'POST /v1/things writes thing.make with no case'],
    ['a proof of an event the row does not have', { cases: { 'POST /v1/things': ['thing.make', 'thing.other'] } }, 'POST /v1/things has a case or a named test for thing.other'],
    ['a row that is classed nowhere', { reads: [] }, 'POST /v1/things/find is listed neither as a change nor as a read'],
    ['a row that is classed twice', { reads: ['POST /v1/things/find', 'POST /v1/things'] }, 'POST /v1/things is listed as a change and as a read'],
    ['a listed row that is gone', { reads: ['POST /v1/things/find', 'POST /v1/gone'] }, 'POST /v1/gone is listed and is not a row'],
    ['an event the row does not have', { changes: { 'POST /v1/things': ['thing.other'] } }, 'thing.other'],
    ['a case for a row that is not marked', { cases: { 'POST /v1/things': ['thing.make'], 'POST /v1/things/find': ['thing.find'] } }, 'POST /v1/things/find has a case or a named test and is not marked'],
    ['a scheduled removal that no listed job writes', { jobs: {} }, 'no listed job writes thing.purge'],
  ])('reports %s', (_case, changed, words) => {
    expect(markedProblems({ ...sound, ...changed })).toEqual(expect.arrayContaining([expect.stringContaining(words)]));
  });

  it('names a job that is not listed, and a listed one that is no longer registered', () => {
    expect(jobProblems(['purge-things'], sound.jobs)).toEqual([]);
    expect(jobProblems(['purge-things', 'new-job'], sound.jobs)).toEqual(['the job new-job is registered and not listed']);
    expect(jobProblems([], sound.jobs)).toEqual(['the job purge-things is listed and no longer registered']);
  });

  it('does not take a skipped or renamed test as named', () => {
    const named = { name: 'x', file: 'a.test.ts', title: 'changes nothing' };
    expect(declaresNamed(named, () => "  it('changes nothing', () => {});\n")).toBe(true);
    expect(declaresNamed(named, () => "  it.skip('changes nothing', () => {});\n")).toBe(false);
    expect(declaresNamed(named, () => "  it('changes something', () => {});\n")).toBe(false);
    expect(declaresNamed(named, () => undefined)).toBe(false);
    const row = { ...named, holds: "'thing.delete'" };
    expect(declaresNamed(row, () => "  it('changes nothing', () => refuse('thing.delete'));\n")).toBe(true);
    expect(declaresNamed(row, () => "  it('changes nothing', () => refuse('thing.make'));\n")).toBe(false);
  });
});
