import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkCheckout, checkResolutions, kitClosure, parseLockfile } from '../resolutions.mjs';
import { verifyArtifacts } from '../verify.mjs';
import { copyRoot, removeCopies, repoRoot } from './support.js';

afterEach(removeCopies);

const FILE = 'neburyx-kit-evals-0.1.0.tgz';
const VENDORED = `file:vendor/neburyx-kit/${FILE}`;
const LISTED = [FILE, 'neburyx-kit-contracts-0.1.0.tgz'];

/** A small lockfile: the importer `app` links to `lib` and depends on `util`; `util` depends on a kit package; a kit package among the dev dependencies of `app` and one among those of `lib` must not be reached. */
const lock = (change: (text: string) => string = (text) => text): string =>
  change(`lockfileVersion: '9.0'

importers:

  app:
    dependencies:
      lib:
        specifier: workspace:*
        version: link:../lib
      util:
        specifier: 1.0.0
        version: 1.0.0
    devDependencies:
      '@neburyx-kit/contracts':
        specifier: file:../vendor/neburyx-kit/neburyx-kit-contracts-0.1.0.tgz
        version: file:vendor/neburyx-kit/neburyx-kit-contracts-0.1.0.tgz(peer@1.0.0)

  lib:
    dependencies:
      '@neburyx-kit/evals':
        specifier: file:../vendor/neburyx-kit/neburyx-kit-evals-0.1.0.tgz
        version: ${VENDORED}(peer@1.0.0)
    devDependencies:
      '@neburyx-kit/contracts':
        specifier: file:../vendor/neburyx-kit/neburyx-kit-contracts-0.1.0.tgz
        version: file:vendor/neburyx-kit/neburyx-kit-contracts-0.1.0.tgz(peer@1.0.0)

packages:

  '@neburyx-kit/evals@${VENDORED}':
    resolution: {integrity: sha512-AAAA, tarball: ${VENDORED}}

snapshots:

  '@neburyx-kit/evals@${VENDORED}(peer@1.0.0)':
    dependencies:
      deep: 1.0.0

  util@1.0.0:
    dependencies:
      '@neburyx-kit/evals': ${VENDORED}(peer@1.0.0)

  deep@1.0.0: {}
`);

describe('the resolutions of the kit packages in a lockfile', () => {
  it('pass when every importer and snapshot resolves each one to a listed vendored tarball', () => {
    expect(checkResolutions(lock(), LISTED)).toEqual([]);
  });

  it('fail on an importer that resolves one to a registry version, naming the importer and the package', () => {
    const changed = lock((text) => text.replace(`        version: ${VENDORED}(peer@1.0.0)\n    devDependencies`, '        version: 0.1.0\n    devDependencies'));
    expect(checkResolutions(changed, LISTED)).toEqual([`importer lib: @neburyx-kit/evals resolves to 0.1.0, expected a vendored file: tarball under vendor/neburyx-kit/`]);
  });

  it('fail on a snapshot that resolves one to a registry version, naming the snapshot and the package', () => {
    const changed = lock((text) => text.replace(`      '@neburyx-kit/evals': ${VENDORED}(peer@1.0.0)`, "      '@neburyx-kit/evals': 0.1.0"));
    expect(checkResolutions(changed, LISTED)).toEqual(['snapshot util@1.0.0: @neburyx-kit/evals resolves to 0.1.0, expected a vendored file: tarball under vendor/neburyx-kit/']);
  });

  it.each([
    ['a git address', 'git+https://example.invalid/kit.git#abc123'],
    ['a URL', 'https://example.invalid/neburyx-kit-evals-0.1.0.tgz'],
    ['a link', 'link:../../kit/packages/evals'],
    ['a tarball outside the vendored folder', 'file:other/neburyx-kit-evals-0.1.0.tgz'],
  ])('fail on %s and name the package', (_label, version) => {
    const changed = lock((text) => text.replace(`      '@neburyx-kit/evals': ${VENDORED}(peer@1.0.0)`, `      '@neburyx-kit/evals': ${version}`));
    expect(checkResolutions(changed, LISTED)).toEqual([`snapshot util@1.0.0: @neburyx-kit/evals resolves to ${version}, expected a vendored file: tarball under vendor/neburyx-kit/`]);
  });

  it('fail on a vendored tarball that has no line in the checksums, and on a specifier that names another file', () => {
    expect(checkResolutions(lock(), [])).toHaveLength(5);
    expect(checkResolutions(lock(), [])[0]).toContain('has no line in checksums.txt');
    const changed = lock((text) => text.replace('specifier: file:../vendor/neburyx-kit/neburyx-kit-evals-0.1.0.tgz', 'specifier: ^0.1.0'));
    expect(checkResolutions(changed, LISTED)).toEqual([`importer lib: @neburyx-kit/evals has the specifier ^0.1.0, expected one that names vendor/neburyx-kit/${FILE}`]);
  });

  it('fail on a snapshot key that resolves a kit package from a registry version', () => {
    const changed = lock((text) => text.replace(`  '@neburyx-kit/evals@${VENDORED}(peer@1.0.0)':`, "  '@neburyx-kit/evals@0.1.0(peer@1.0.0)':"));
    expect(checkResolutions(changed, LISTED).join('\n')).toContain('@neburyx-kit/evals resolves to 0.1.0(peer@1.0.0)');
  });

  it('fail on a lockfile with Windows line endings in the same way', () => {
    const changed = lock((text) => text.replace(`      '@neburyx-kit/evals': ${VENDORED}(peer@1.0.0)`, "      '@neburyx-kit/evals': 0.1.0")).replaceAll('\n', '\r\n');
    expect(checkResolutions(changed, LISTED)).toEqual(['snapshot util@1.0.0: @neburyx-kit/evals resolves to 0.1.0, expected a vendored file: tarball under vendor/neburyx-kit/']);
  });

  it('read nothing from a lockfile with no kit package', () => {
    expect(checkResolutions("lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      zod:\n        specifier: 1.0.0\n        version: 1.0.0\n", LISTED)).toEqual([]);
  });
});

describe('what a production install of one importer reaches', () => {
  it('follows links to other importers and the snapshots below them, and leaves development dependencies out', () => {
    expect([...kitClosure(lock(), 'app')]).toEqual([['@neburyx-kit/evals', FILE]]);
    expect([...kitClosure(lock(), 'lib')]).toEqual([['@neburyx-kit/evals', FILE]]);
  });

  it('follows an aliased package to the snapshot of the package it stands for', () => {
    const aliased = lock((text) =>
      text.replace('      util:\n        specifier: 1.0.0\n        version: 1.0.0', '      other:\n        specifier: npm:util@1.0.0\n        version: util@1.0.0').replace(`      '@neburyx-kit/evals':\n        specifier: file:../vendor/neburyx-kit/neburyx-kit-evals-0.1.0.tgz\n        version: ${VENDORED}(peer@1.0.0)\n    devDependencies`, '      deep:\n        specifier: 1.0.0\n        version: 1.0.0\n    devDependencies'),
    );
    expect([...kitClosure(aliased, 'app')]).toEqual([['@neburyx-kit/evals', FILE]]);
  });

  it('is empty for an importer that reaches none and for an importer the lockfile does not hold', () => {
    const none = lock((text) => text.replace(`      '@neburyx-kit/evals': ${VENDORED}(peer@1.0.0)`, '      deep: 1.0.0').replace(`      '@neburyx-kit/evals':\n        specifier: file:../vendor/neburyx-kit/neburyx-kit-evals-0.1.0.tgz\n        version: ${VENDORED}(peer@1.0.0)`, '      deep:\n        specifier: 1.0.0\n        version: 1.0.0'));
    expect(kitClosure(none, 'app')).toEqual(new Map());
    expect(kitClosure(lock(), 'missing')).toEqual(new Map());
  });

  it('parses an importer and a snapshot with their kinds', () => {
    const parsed = parseLockfile(lock());
    expect(parsed.importers.get('app')?.devDependencies.get('@neburyx-kit/contracts')?.version).toBe('file:vendor/neburyx-kit/neburyx-kit-contracts-0.1.0.tgz(peer@1.0.0)');
    expect(parsed.snapshots.get('deep@1.0.0')?.dependencies.size).toBe(0);
  });
});

describe('the lockfile of this checkout', () => {
  it('passes the resolution check, and the check is part of the lockfile run of the verifier', () => {
    expect(checkCheckout(repoRoot)).toEqual([]);
    expect(verifyArtifacts(repoRoot).problems).toEqual([]);
  });

  it('reaches the two libraries below agent-kit from the importer that depends on it, and none from an importer with no kit package', () => {
    const text = readFileSync(join(repoRoot, 'pnpm-lock.yaml'), 'utf8');
    const reached = [...kitClosure(text, 'ee/assistant-agent').keys()];
    expect(reached).toEqual(expect.arrayContaining(['@neburyx-kit/agent-kit', '@neburyx-kit/graph-analysis', '@neburyx-kit/screening']));
    expect(kitClosure(text, 'packages/test-containers').size).toBe(0);
  });

  it('fails the lockfile run of the verifier when an importer in the copy resolves a kit package from the registry', () => {
    const root = copyRoot();
    const path = join(root, 'pnpm-lock.yaml');
    const text = readFileSync(path, 'utf8');
    const changed = text.replace(/(\n {6}'@neburyx-kit\/contracts':\n {8}specifier: [^\n]+\n {8}version: )[^\n]+/, '$10.1.0');
    expect(changed).not.toBe(text);
    writeFileSync(path, changed);
    const reported = verifyArtifacts(root).problems.filter((problem) => problem.startsWith('pnpm-lock.yaml: importer '));
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatch(/^pnpm-lock\.yaml: importer [^:]+: @neburyx-kit\/contracts resolves to 0\.1\.0/);
    expect(verifyArtifacts(root, { lockfile: false }).problems.filter((problem) => problem.includes('importer '))).toEqual([]);
  });

  it('runs as its own command that exits 1 on a bad lockfile and 0 on this one', () => {
    const run = (root: string) => spawnSync(process.execPath, [join(root, 'tools', 'kit-artifacts', 'resolutions.mjs')], { encoding: 'utf8' });
    expect(run(repoRoot).status).toBe(0);
    const root = copyRoot();
    const path = join(root, 'pnpm-lock.yaml');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/(\n {6}'@neburyx-kit\/evals':\n {8}specifier: [^\n]+\n {8}version: )[^\n]+/, '$10.1.0'));
    const failed = run(root);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('kit resolutions: importer');
  });
});

describe('where the check runs', () => {
  it('is run by the lockfile step of CI and by pnpm check:kit-artifacts, and not by the install-time preinstall run', () => {
    const workflow = readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(workflow).toContain('node tools/kit-artifacts/verify.mjs --lockfile');
    const scripts = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['check:kit-artifacts']).toBe('node tools/kit-artifacts/verify.mjs --lockfile');
    expect(scripts['preinstall']).toBe('node tools/kit-artifacts/verify.mjs');
  });
});
