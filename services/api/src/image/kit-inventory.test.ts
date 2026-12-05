import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { directKitDependencies, expectedKitPackages, inventoryProblems } from './kit-inventory.js';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const SCOPE = '@neburyx-kit/';
const lockfile = readFileSync(join(repository, 'pnpm-lock.yaml'), 'utf8');

describe('the kit packages an image deployment must hold', () => {
  it('names a missing package, an unexpected one and one at another version', () => {
    const expected = new Map([['@scope/a', '1.0.0'], ['@scope/b', '2.0.0'], ['@scope/c', '3.0.0']]);
    const installed = new Map([['@scope/a', '1.0.0'], ['@scope/b', '2.0.1'], ['@scope/d', '4.0.0']]);
    expect(inventoryProblems(expected, installed)).toEqual(['@scope/b: wrong version (expected 2.0.0, found 2.0.1)', '@scope/c: missing (expected 3.0.0)', '@scope/d: unexpected (found 4.0.0)']);
  });

  it('passes an inventory equal to the expected one', () => {
    expect(inventoryProblems(new Map([['@scope/a', '1.0.0']]), new Map([['@scope/a', '1.0.0']]))).toEqual([]);
  });

  it('reads the expected packages of each deployment from the lockfile, with the version of the vendored file', () => {
    const closure = expectedKitPackages(lockfile, 'ee/ask');
    expect(closure.size).toBeGreaterThan(0);
    const checksums = readFileSync(join(repository, 'vendor/neburyx-kit/checksums.txt'), 'utf8');
    for (const [name, version] of closure) {
      expect(name.startsWith('@neburyx-kit/')).toBe(true);
      expect(checksums, `${name} is vendored at ${version}`).toContain(`${name.replace('@neburyx-kit/', 'neburyx-kit-')}-${version}.tgz`);
    }
    expect([...expectedKitPackages(lockfile, 'services/api').keys()].sort()).toEqual([`${SCOPE}contracts`, `${SCOPE}screening`]);
  });

  it('does not require a package that only a tooling importer or a development dependency pins', () => {
    const entry = (name: string, version: string): string[] => [`      '@neburyx-kit/${name}':`, `        specifier: file:../vendor/neburyx-kit/neburyx-kit-${name}-${version}.tgz`, `        version: file:vendor/neburyx-kit/neburyx-kit-${name}-${version}.tgz`];
    const fixture = ['importers:', '', '  app:', '    dependencies:', ...entry('a', '1.0.0'), '    devDependencies:', ...entry('dev', '3.0.0'), '', '  tooling:', '    dependencies:', ...entry('x', '2.0.0'), '', 'snapshots:', ''].join('\n');
    const reached = new Map([[`${SCOPE}a`, '1.0.0']]);
    const expected = expectedKitPackages(fixture, 'app');
    expect(expected).toEqual(reached);
    expect(inventoryProblems(expected, reached)).toEqual([]);
    expect(inventoryProblems(expected, new Map([...reached, [`${SCOPE}x`, '2.0.0']]))).toEqual([`${SCOPE}x: unexpected (found 2.0.0)`]);
  });

  it('lists the direct kit dependencies of an importer, without its development dependencies', () => {
    expect(directKitDependencies(lockfile, 'services/api')).toEqual([`${SCOPE}contracts`, `${SCOPE}screening`]);
    expect(directKitDependencies(lockfile, 'ee/ask')).toEqual([`${SCOPE}contracts`, `${SCOPE}grounded-answers`, `${SCOPE}llm-runtime`]);
  });
});
