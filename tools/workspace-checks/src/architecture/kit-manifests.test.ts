import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { readImports } from './imports.js';
import { loadTree } from './tree.js';

const PACKAGES = ['ee/ai-runtime', 'ee/ask', 'ee/assistant-agent', 'services/api'] as const;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const KIT = /^@neburyx-kit\/[^/]+/;
const AUDIT_ADAPTER_HOME = '@neburyx/ee-ai-runtime';

interface Manifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

const manifestOf = (folder: string): Manifest => JSON.parse(readFileSync(join(repoRoot, folder, 'package.json'), 'utf8')) as Manifest;
const packageNameOf = (specifier: string): string => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');

describe('the declared dependencies of the packages that use the library packages', () => {
  const tree = loadTree(repoRoot, { include: ['ee', 'services'] });

  it.each(PACKAGES)('%s declares each kit package its production and its test files import, a production import as a dependency', (folder) => {
    const manifest = manifestOf(folder);
    const declared = { ...manifest.devDependencies, ...manifest.dependencies };
    const missing: string[] = [];
    for (const file of tree.filter((entry) => entry.path.startsWith(`${folder}/`))) {
      const production = !TEST_FILE.test(file.path) && !file.path.split('/').includes('testing');
      for (const ref of readImports(file.path, file.text)) {
        const name = KIT.test(ref.specifier) ? packageNameOf(ref.specifier) : undefined;
        if (name === undefined) continue;
        const home = production ? manifest.dependencies : declared;
        if (home?.[name] === undefined) missing.push(`${file.path}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  }, 30_000);

  it('services/api declares the package that exports the audit adapter, as it imports it in its tests', () => {
    const manifest = manifestOf('services/api');
    const imports = tree.filter((entry) => entry.path.startsWith('services/api/')).flatMap((file) => readImports(file.path, file.text).map((ref) => packageNameOf(ref.specifier)));
    expect(imports).toContain(AUDIT_ADAPTER_HOME);
    expect({ ...manifest.devDependencies, ...manifest.dependencies }[AUDIT_ADAPTER_HOME]).toBeDefined();
  }, 30_000);
});
