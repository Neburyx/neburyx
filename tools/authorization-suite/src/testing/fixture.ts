import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Case, Mutant } from '../types.ts';

const MODULES = fileURLToPath(new URL('../../node_modules', import.meta.url));

export const TEST_FILE = 'services/api/src/guard.test.ts';

// A package loaded as built output, a module with a check, a module the tests load that holds none, and the tests. The `dist` of the package is never written: only its source answers.
const FILES: Readonly<Record<string, string>> = {
  'ee/rule/package.json': JSON.stringify({ name: '@fixture/rule', type: 'module', exports: { '.': { default: './dist/index.js' } } }),
  'ee/rule/src/index.ts': "export const mayRead = (grant: string | undefined): boolean => grant !== undefined;\n",
  'services/api/package.json': JSON.stringify({ name: '@fixture/api', type: 'module' }),
  'services/api/src/guard.ts': [
    "import { mayRead } from '@fixture/rule';",
    'export function answer(grant: string | undefined): number {',
    '  if (!mayRead(grant)) return 404;',
    '  return 200;',
    '}',
    "export function role(name: string): boolean {",
    "  return name !== 'viewer';",
    '}',
    '',
  ].join('\n'),
  'services/api/src/other.ts': "export const label = 'other';\nexport const unused = label;\n",
  'services/api/src/unloaded.ts': "export const never = 'loaded';\n",
  'services/api/src/aside.ts': "import { beforeEach } from 'vitest';\nexport const setAside = (name: string): void => { beforeEach((context) => { if (context.task.name === name) context.skip(); }); };\n",
  [TEST_FILE]: [
    "import { afterAll, afterEach, describe, expect, it } from 'vitest';",
    "import { setAside } from './aside.js';",
    "import { answer, role } from './guard.js';",
    "import { label } from './other.js';",
    "describe('a person with no grant', () => {",
    "  it('is answered as not there', () => {",
    '    expect(answer(undefined), label).toBe(404);',
    '  });',
    '});',
    "describe('a golden answer', () => {",
    "  it('is what the file holds', async () => {",
    "    await expect(String(answer('held'))).toMatchFileSnapshot('golden/answer.txt');",
    '  });',
    '});',
    "describe('a nested answer', () => {",
    "  it('is a refusal', () => {",
    "    const code = answer(undefined) === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR';",
    "    expect({ status: 'refused', body: { error: { code } } }).toEqual({ status: 'refused', body: { error: { code: 'NOT_FOUND' } } });",
    '  });',
    '});',
    "describe('two askings', () => {",
    "  it('are both refused', () => {",
    "    expect(answer(undefined), 'the first asking').toBe(404);",
    "    expect(answer(undefined), 'the second asking').toBe(404);",
    '  });',
    '});',
    "describe('a refusal that is torn down', () => {",
    "  afterEach(() => { if (answer(undefined) !== 404) throw new Error('the teardown failed'); });",
    "  it('is answered as not there', () => { expect(answer(undefined), 'torn down').toBe(404); });",
    '});',
    "describe('a refusal whose suite is torn down', () => {",
    "  afterAll(() => { if (answer(undefined) !== 404) throw new Error('the suite teardown failed'); });",
    "  it('is answered as not there', () => { expect(answer(undefined), 'suite torn down').toBe(404); });",
    '});',
    "describe('a refusal that leaves work behind', () => {",
    "  it('is answered as not there', async () => {",
    "    if (answer(undefined) !== 404) void Promise.reject(new Error('left behind'));",
    '    await new Promise((done) => setTimeout(done, 20));',
    "    expect(answer(undefined), 'work behind').toBe(404);",
    '  });',
    '});',
    "describe('a sweep of routes', () => {",
    "  it('lets nothing through', () => {",
    "    const said = answer(undefined) === 404 ? [] : [`[GET /thing answered ${answer(undefined)}]`];",
    "    expect(said, said.join(' ')).toEqual([]);",
    '  });',
    '});',
    "describe('two answers', () => {",
    "  it('are both refusals', () => {",
    '    expect([answer(undefined), answer(undefined)]).toEqual([404, 404]);',
    '  });',
    '});',
    "describe('a viewer', () => {",
    "  setAside('is set aside as it runs');",
    "  it('is answered as not there', () => {",
    "    expect(role('viewer'), 'the role').toBe(false);",
    '  });',
    "  it.skip('is skipped by the file', () => {});",
    "  it('is set aside as it runs', () => {});",
    '});',
    '',
  ].join('\n'),
};

export const guardCase: Case = {
  path: 'search',
  file: TEST_FILE,
  suite: 'a person with no grant',
  title: 'is answered as not there',
  failure: 'other: expected 200 to be 404',
};

export const grantMutant: Mutant = {
  id: 'grant-is-not-asked',
  edits: [{ file: 'services/api/src/guard.ts', find: 'if (!mayRead(grant)) return 404;', replace: '' }],
  cases: [guardCase],
};

/** Changes a module the cases load and no check: every case must still pass under it. */
export const idleMutant: Mutant = {
  id: 'changes-no-check',
  edits: [{ file: 'services/api/src/other.ts', find: 'export const unused = label;', replace: "export const unused = 'idle';" }],
  cases: [guardCase],
};

export interface Fixture {
  readonly repository: string;
  /** Every source file of the fixture with a hash of what it holds. */
  readonly hashes: () => Readonly<Record<string, string>>;
  readonly write: (file: string, text: string) => string;
  readonly remove: () => void;
}

export function createFixture(): Fixture {
  const repository = realpathSync(mkdtempSync(join(tmpdir(), 'nbx-runner-test-')));
  const write = (file: string, text: string) => {
    mkdirSync(join(repository, file, '..'), { recursive: true });
    writeFileSync(join(repository, file), text);
    return join(repository, file);
  };
  for (const [file, text] of Object.entries(FILES)) write(file, text);
  write('services/api/src/golden/answer.txt', '200');
  symlinkSync(MODULES, join(repository, 'services/api/node_modules'), 'dir');
  const hashes = () =>
    Object.fromEntries(
      ['ee/rule', 'services/api/src'].flatMap((folder) =>
        readdirSync(join(repository, folder), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const path = join(entry.parentPath, entry.name);
            return [path.slice(repository.length + 1), createHash('sha256').update(readFileSync(path)).digest('hex')] as const;
          }),
      ),
    );
  return { repository, hashes, write, remove: () => rmSync(repository, { recursive: true, force: true }) };
}
