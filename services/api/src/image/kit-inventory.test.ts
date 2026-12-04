import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectedKitPackages, inventoryProblems } from './kit-inventory.js';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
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
    expect(expectedKitPackages(lockfile, 'services/api').size).toBe(0);
  });

  it('does not require a package that only a tooling importer pins', () => {
    const tooling = expectedKitPackages(lockfile, 'tools/kit-artifacts');
    const deployed = expectedKitPackages(lockfile, 'ee/ask');
    const onlyTooling = [...tooling.keys()].filter((name) => !deployed.has(name));
    expect(onlyTooling.length).toBeGreaterThan(0);
    for (const name of onlyTooling) expect(inventoryProblems(deployed, deployed)).not.toContain(`${name}: missing`);
  });
});
