import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repoRoot } from './workspace.js';

/** The files the image build and its checks are made of: none may hold a library version or a vendored file name, so that re-vendoring needs no edit of them. */
export const IMAGE_WORK_FILES = [
  'deploy/docker/Dockerfile',
  'services/api/src/image/library-smoke.mjs',
  'services/api/src/image/build.ts',
  'services/api/src/image/kit-inventory.ts',
  'services/api/src/image/kit-inventory.test.ts',
  'services/api/src/image/scratch-build.image.test.ts',
  'services/api/src/image/image.image.test.ts',
];

const TARBALL = /neburyx-kit-[a-z0-9-]+-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tgz/u;
const PACKAGE_VERSION = /@neburyx-kit\/[a-z0-9-]+@\d/u;
const ARTIFACT_LIST = /vendor\/neburyx-kit\/[A-Za-z0-9._-]+\.tgz/u;

/** The files of `root` that hold a vendored tarball name, a kit package with a version, or a hand-kept list of vendored files, one sentence each. */
export function versionProblems(root: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8');
    if (TARBALL.test(text)) problems.push(`${file}: holds a vendored tarball file name`);
    if (PACKAGE_VERSION.test(text)) problems.push(`${file}: holds a kit package name with a version`);
    if (ARTIFACT_LIST.test(text)) problems.push(`${file}: holds a path of a vendored file`);
  }
  return problems;
}

const made: string[] = [];
afterAll(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'version-free-'));
  made.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

describe('the image work holds no library version', () => {
  it('finds none in the files of the real tree', () => {
    expect(versionProblems(repoRoot, IMAGE_WORK_FILES)).toEqual([]);
  });

  it.each([
    ['a tarball file name', 'const file = "neburyx-kit-evals-0.1.0.tgz";', 'holds a vendored tarball file name'],
    ['a package name with a version', 'pin("@neburyx-kit/contracts@0.1.0");', 'holds a kit package name with a version'],
    ['a path of a vendored file', 'copy("vendor/neburyx-kit/checksums.tgz");', 'holds a path of a vendored file'],
  ])('fails and names the file that holds %s', (_name, text, sentence) => {
    expect(versionProblems(tree({ 'a/one.ts': text, 'a/two.ts': 'export {};' }), ['a/one.ts', 'a/two.ts'])).toEqual([`a/one.ts: ${sentence}`]);
  });
});
