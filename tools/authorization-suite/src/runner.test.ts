import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CONFIG, jobsOf, runMutants, select, shardOf } from './runner.ts';
import { createFixture, grantMutant, guardCase, idleMutant, TEST_FILE } from './testing/fixture.ts';
import type { Fixture } from './testing/fixture.ts';
import type { Case, Mutant } from './types.ts';

let fixture: Fixture;
beforeAll(() => {
  fixture = createFixture();
});
afterAll(() => fixture.remove());

const guard = (replace: string, more: Partial<Mutant> = {}, cases: readonly Case[] = [guardCase]): Mutant => ({
  id: 'changed',
  edits: [{ file: 'services/api/src/guard.ts', find: 'if (!mayRead(grant)) return 404;', replace }],
  cases,
  ...more,
});

const outcomeOf = async (mutant: Mutant, timeoutMs?: number) => {
  const [outcome] = await runMutants([mutant], { repository: fixture.repository, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  return { status: outcome?.status, notes: outcome?.notes.join('\n') };
};

/** A check replaced by a worker that writes down its process and never ends. */
// renamed into place, so that whoever sees the marker reads the whole process id
const loopAfterMarking = (marker: string) =>
  `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(`${marker}.writing`)}, String(process.pid)); fs.renameSync(${JSON.stringify(`${marker}.writing`)}, ${JSON.stringify(marker)}); for (;;) {}`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits until the worker that wrote the marker is no process any more. */
async function gone(marker: string): Promise<void> {
  const pid = Number(readFileSync(marker, 'utf8'));
  expect(pid).toBeGreaterThan(1);
  expect(pid).not.toBe(process.pid);
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000 });
}

describe('a run of the mutants', () => {
  it('counts a mutant as caught when each case fails as recorded, and leaves every file as it was', async () => {
    const before = fixture.hashes();
    expect(await outcomeOf(grantMutant)).toEqual({ status: 'caught', notes: '' });
    expect(fixture.hashes()).toEqual(before);
  });

  it('judges mutants run side by side each by its own change, and answers them in the order asked for', async () => {
    const mutants = [guard('return 409;', { id: 'another-answer' }), grantMutant, guard('', { id: 'guard-gone' })];
    const outcomes = await runMutants(mutants, { repository: fixture.repository, jobs: 3 });
    expect(outcomes.map((outcome) => outcome.id)).toEqual(['another-answer', grantMutant.id, 'guard-gone']);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['error', 'caught', 'caught']);
  });

  it('answers a run that cannot be started as the error of its mutant, and runs the others', async () => {
    const tooLong = guard(`if (!mayRead(grant)) return 404; /* ${'x'.repeat(2_000_000)} */`, { id: 'too-long' });
    const outcomes = await runMutants([tooLong, grantMutant], { repository: fixture.repository });
    expect(outcomes.map((outcome) => [outcome.id, outcome.status])).toEqual([['too-long', 'error'], [grantMutant.id, 'caught']]);
  });

  it('runs a few at once where the machine has the cores for it, and one where it has not', () => {
    expect([4, 8, 18, 64].map((cores) => jobsOf(undefined, cores))).toEqual([1, 2, 4, 4]);
    expect(jobsOf('7', 4)).toBe(7);
    for (const asked of ['0', '100', 'two', '']) expect(() => jobsOf(asked, 4)).toThrow('jobs are asked for as a number');
  });

  it('takes a mutant of a package that is loaded as built output from its source', async () => {
    const mutant: Mutant = { id: 'every-grant-will-do', edits: [{ file: 'ee/rule/src/index.ts', find: 'grant !== undefined', replace: 'true' }], cases: [guardCase] };
    expect((await outcomeOf(mutant)).status).toBe('caught');
  });

  it('counts a mutant as survived when a case still passes', async () => {
    const outcome = await outcomeOf(idleMutant);
    expect(outcome.status).toBe('survived');
    expect(outcome.notes).toContain('still passes');
  });

  it('is not caught by another case of the same title that fails', async () => {
    const mutant: Mutant = { id: 'viewer-may', edits: [{ file: 'services/api/src/guard.ts', find: "return name !== 'viewer';", replace: 'return true;' }], cases: [guardCase] };
    expect((await outcomeOf(mutant)).status).toBe('survived');
  });

  it.each([
    ['is not in the file', 'if (!mayRead(someone)) return 404;', /0 times, not once/],
    ['is there twice', 'return', /times, not once/],
  ])('is an error, never caught, when the text it looks for %s', async (_name, find, said) => {
    const outcome = await outcomeOf({ id: 'moved', edits: [{ file: 'services/api/src/guard.ts', find, replace: 'x' }], cases: [guardCase] });
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toMatch(said);
  });

  it('is an error when no case loads the file it changes, though the cases fail for another mutant of the same run', async () => {
    const mutant: Mutant = { id: 'unloaded', edits: [{ file: 'services/api/src/unloaded.ts', find: "'loaded'", replace: "'changed'" }], cases: [guardCase] };
    const outcomes = await runMutants([grantMutant, mutant], { repository: fixture.repository });
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['caught', 'error']);
    expect(outcomes[1]?.notes.join('\n')).toContain('was not applied');
  });

  it('is an error when the changed file does not load', async () => {
    const outcome = await outcomeOf(guard("await import('./nowhere.js'); }\nimport './nowhere.js';\nfunction rest() {"));
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain('did not load');
  });

  it.each([
    ['throws instead of asserting', 'throw new TypeError("broken");', 'failed another way'],
    ['fails on another assertion', 'return 403;', 'failed another way'],
  ])('is an error when a case %s', async (_name, replace, said) => {
    const outcome = await outcomeOf(guard(replace));
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain(said);
  });

  it('is not caught by the same assertion failing at an earlier point, once the point is named', async () => {
    const at = (point: string): Case => ({ ...guardCase, suite: 'two askings', title: 'are both refused', failure: `${point}: expected 200 to be 404` });
    expect((await outcomeOf(guard('', {}, [at('the second asking')]))).notes).toContain('failed another way: AssertionError: the first asking');
    expect((await outcomeOf(guard('', {}, [at('the first asking')]))).status).toBe('caught');
    const other = await outcomeOf(guard('return 409;', {}, [at('the first asking')]));
    expect(other.notes).toContain('failed another way: AssertionError: the first asking: expected 409 to be 404');
  });

  it.each([
    ['a teardown of the case fails too', 'a refusal that is torn down', 'torn down', 'the teardown failed'],
    ['a teardown of its suite fails too', 'a refusal whose suite is torn down', 'suite torn down', 'the suite teardown failed'],
    ['it leaves a rejection behind', 'a refusal that leaves work behind', 'work behind', 'left behind'],
  ])('is an error, never caught, when a case fails as recorded and %s', async (_name, suite, label, also) => {
    const outcome = await outcomeOf(guard('', {}, [{ ...guardCase, suite, failure: `${label}: expected 200 to be 404` }]));
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain(also);
  });

  it('is an error when what failed outside a test is said before far more output than is kept', async () => {
    fixture.write('noisy.setup.ts', "export default () => () => { process.stdout.write(`${'x'.repeat(1_000)}\\n`.repeat(400)); };\n");
    const config = fixture.write(
      'noisy.config.ts',
      [`import config from ${JSON.stringify(CONFIG)};`, `export default { ...config, test: { ...config.test, globalSetup: [${JSON.stringify(join(fixture.repository, 'noisy.setup.ts'))}] } };`].join('\n'),
    );
    const torn: Case = { ...guardCase, suite: 'a refusal whose suite is torn down', failure: 'suite torn down: expected 200 to be 404' };
    const [outcome] = await runMutants([guard('', {}, [torn])], { repository: fixture.repository, config });
    expect(outcome?.status).toBe('error');
    expect(outcome?.notes.join('\n')).toContain('the suite teardown failed');
  });

  it('is an error when a case is answered by an internal error, unless the mutant names the backstop', async () => {
    const cases: readonly Case[] = [{ ...guardCase, failure: 'expected 500 to be 404' }];
    const crashed = await outcomeOf(guard('return 500;', {}, cases));
    expect(crashed.status).toBe('error');
    expect(crashed.notes).toContain('internal error');
    expect((await outcomeOf(guard('return 500;', { backstop: true }, cases))).status).toBe('caught');
  });

  it('is an error when the route a sweep names answers with an internal error instead', async () => {
    const swept: Case = { ...guardCase, suite: 'a sweep of routes', title: 'lets nothing through', failure: '[GET /thing answered 200]' };
    expect((await outcomeOf(guard('', {}, [swept]))).status).toBe('caught');
    const crashed = await outcomeOf(guard('return 500;', {}, [swept]));
    expect(crashed.status).toBe('error');
    expect(crashed.notes).toContain('failed another way');
    expect((await outcomeOf(guard('return 500;', {}, [{ ...swept, failure: '[GET /thing answered' }]))).notes).toContain('internal error');
  });

  it('is not caught by a nested internal error that a shortened message would hide', async () => {
    const nested: Case = { ...guardCase, suite: 'a nested answer', title: 'is a refusal', failure: 'to deeply equal' };
    const outcome = await outcomeOf(guard('', {}, [nested]));
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain('internal error');
  });

  it('is not caught when a list of statuses holds an internal error', async () => {
    const listed: Case = { ...guardCase, suite: 'two answers', title: 'are both refusals', failure: 'to deeply equal' };
    const outcome = await outcomeOf(guard('return 500;', {}, [listed]));
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain('internal error');
  });

  it.each([
    ['a snapshot that does not match', undefined],
    ['a snapshot that does not match, in a shell that asks for snapshots to be written again', 'all'],
  ])('writes nothing into the repository for %s', async (_name, asked) => {
    if (asked !== undefined) vi.stubEnv('UPDATE_SNAPSHOT', asked);
    const golden: Case = { ...guardCase, suite: 'a golden answer', title: 'is what the file holds', failure: 'toMatchFileSnapshot' };
    const before = fixture.hashes();
    const [outcome] = await runMutants([{ id: 'another-answer', edits: [{ file: 'services/api/src/guard.ts', find: 'return 200;', replace: 'return 201;' }], cases: [golden] }], { repository: fixture.repository });
    vi.unstubAllEnvs();
    expect(fixture.hashes()).toEqual(before);
    expect(outcome?.status).not.toBe('survived');
  });

  it('writes no snapshot that is missing', async () => {
    const golden: Case = { ...guardCase, suite: 'a golden answer', title: 'is what the file holds', failure: 'toMatchFileSnapshot' };
    const other = createFixture();
    rmSync(join(other.repository, 'services/api/src/golden/answer.txt'));
    const before = other.hashes();
    await runMutants([{ ...grantMutant, cases: [golden] }], { repository: other.repository });
    expect(other.hashes()).toEqual(before);
    other.remove();
  });

  it.each([
    ['is skipped by the file', 'has no case'],
    ['skips itself as it runs', 'does not pass unchanged'],
  ])('is an error when a named case does not run, as one that %s', async (title, said) => {
    const outcome = await outcomeOf(guard('', {}, [{ ...guardCase, suite: 'a viewer', title }]));
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain(said);
  });

  it.each([
    ['renamed', "it('may only look', () => {});"],
    ['skipped', "it.skip('may look', () => {});"],
    ['left out by another that runs alone', "it('may look', () => {});\n  it('debug', { only: true }, () => {});"],
    ['not there', ''],
  ])('is an error, and no test is run, when the named case is %s', async (_how, body) => {
    const other = createFixture();
    other.write('services/api/src/viewer.test.ts', `import { describe, it } from 'vitest';\ndescribe('a viewer', () => {\n  it('stays', () => {});\n  ${body}\n});\n`);
    const named: Case = { ...guardCase, file: 'services/api/src/viewer.test.ts', suite: 'a viewer', title: 'may look' };
    const said: string[] = [];
    const [outcome] = await runMutants([{ ...grantMutant, cases: [named] }], { repository: other.repository, log: (line) => said.push(line) });
    expect(outcome).toMatchObject({ status: 'error', notes: ['grant-is-not-asked: services/api/src/viewer.test.ts has no case "a viewer > may look"'] });
    expect(said).toEqual(['listing the tests of the named files']);
    other.remove();
  });

  it('is an error, and no test is run, when a test file of a named case does not load', async () => {
    const other = createFixture();
    other.write('services/api/src/viewer.test.ts', "import './not-there.js';\n");
    const named: Case = { ...guardCase, file: 'services/api/src/viewer.test.ts', suite: 'a viewer', title: 'may look' };
    const [outcome] = await runMutants([{ ...grantMutant, cases: [named] }], { repository: other.repository });
    expect(outcome?.status).toBe('error');
    expect(outcome?.notes.join('\n')).toContain('could not be listed');
    other.remove();
  });

  it('is an error when the unchanged run fails though every case in it passes', async () => {
    const other = createFixture();
    other.write('services/api/src/leftover.test.ts', "import { describe, it } from 'vitest';\ndescribe('a case beside an error', () => {\n  it('passes', () => { setTimeout(() => { throw new Error('left over'); }, 0); return new Promise((resolve) => setTimeout(resolve, 50)); });\n});\n");
    const leftover: Case = { ...guardCase, file: 'services/api/src/leftover.test.ts', suite: 'a case beside an error', title: 'passes' };
    const [outcome] = await runMutants([{ ...grantMutant, cases: [leftover] }], { repository: other.repository });
    expect(outcome?.status).toBe('error');
    expect(outcome?.notes.join('\n')).toContain('the unchanged run failed');
    other.remove();
  });

  it('is an error when the unchanged run fails after its cases have passed', async () => {
    const other = createFixture();
    other.write('services/api/src/teardown.test.ts', "import { afterAll, describe, it } from 'vitest';\ndescribe('a case before a teardown', () => {\n  afterAll(() => { throw new Error('not torn down'); });\n  it('passes', () => {});\n});\n");
    const before: Case = { ...guardCase, file: 'services/api/src/teardown.test.ts', suite: 'a case before a teardown', title: 'passes' };
    const [outcome] = await runMutants([{ ...grantMutant, cases: [before] }], { repository: other.repository });
    expect(outcome?.status).toBe('error');
    expect(outcome?.notes.join('\n')).toContain('the unchanged run failed');
    other.remove();
  });

  it('is an error when the run takes too long, and no worker of it is left', async () => {
    const marker = join(fixture.repository, 'looping');
    const outcome = await outcomeOf(guard(loopAfterMarking(marker)), 8_000);
    expect(outcome.status).toBe('error');
    expect(outcome.notes).toContain('timed out');
    await gone(marker);
  });
});

describe('the module cache of the test runner', () => {
  const pair = [grantMutant, idleMutant];

  it('is off, so one mutant’s code does not reach the next run', async () => {
    const outcomes = await runMutants(pair, { repository: fixture.repository });
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['caught', 'survived']);
  });

  it('would hand the next mutant the first one’s code if it were on, so the case above can fail', async () => {
    const config = fixture.write(
      'cache-on.config.ts',
      [
        `import config from ${JSON.stringify(CONFIG)};`,
        `export default { ...config, test: { ...config.test, fsModuleCache: true, fsModuleCachePath: ${JSON.stringify(join(fixture.repository, 'cache'))} } };`,
      ].join('\n'),
    );
    const outcomes = await runMutants(pair, { repository: fixture.repository, config });
    expect(outcomes[0]?.status).toBe('caught');
    expect(outcomes[1]?.status).not.toBe('survived');
  });
});

describe('an interrupted run', () => {
  it('stops the test run under way and leaves every file as it was', async () => {
    const marker = join(fixture.repository, 'started');
    const harness = fixture.write(
      'harness.ts',
      [
        `import { runMutants } from ${JSON.stringify(fileURLToPath(new URL('./runner.ts', import.meta.url)))};`,
        'const interrupted = new AbortController();',
        "process.once('SIGINT', () => interrupted.abort());",
        `const mutant = ${JSON.stringify(guard(loopAfterMarking(marker)))};`,
        `await runMutants([mutant], { repository: ${JSON.stringify(fixture.repository)}, signal: interrupted.signal }).then(() => process.exit(0), () => process.exit(130));`,
      ].join('\n'),
    );
    const before = fixture.hashes();
    const child = spawn(process.execPath, [harness], { stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 30_000, interval: 100 });
    child.kill('SIGINT');
    expect(await exited).toBe(130);
    await gone(marker);
    expect(fixture.hashes()).toEqual(before);
  });
});

describe('what a run is asked for', () => {
  const other: Mutant = { ...idleMutant, cases: [{ ...guardCase, path: 'expand' }, guardCase] };

  it('is every mutant, one by its id, or the cases of one path', () => {
    expect(select([grantMutant, other], [])).toEqual([grantMutant, other]);
    expect(select([grantMutant, other], ['changes-no-check'])).toEqual([other]);
    expect(select([grantMutant, other], ['expand'])).toEqual([{ ...other, cases: [{ ...guardCase, path: 'expand' }] }]);
  });

  it('refuses a name that is no mutant and no path, and two mutants of one id', () => {
    expect(() => select([grantMutant], ['serach'])).toThrow(/no mutant and no path is called serach/);
    expect(() => select([grantMutant, grantMutant], [])).toThrow(/same id/);
  });

  it.each([1, 2, 3, 5, 6])('gives every mutant to exactly one of %i shards, and shards of about one size', (of) => {
    const many = Array.from({ length: 11 }, (_, at) => ({ ...grantMutant, id: `mutant-${at}` }));
    const shards = Array.from({ length: of }, (_, at) => shardOf(many, `${at + 1}/${of}`));
    expect(shards.flat().map((mutant) => mutant.id).sort()).toEqual(many.map((mutant) => mutant.id).sort());
    const sizes = shards.map((shard) => shard.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });

  it.each(['0/3', '4/3', '1', '1/0', 'a/b', '1/3 '])('refuses the shard %j', (shard) => {
    expect(() => shardOf([grantMutant], shard)).toThrow(/a shard is asked for as 2\/3/);
  });

  it('knows its own test file', () => expect(guardCase.file).toBe(TEST_FILE));
});
