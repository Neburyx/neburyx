import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BUILD_ARGS } from './up.js';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const ENTRY = join(ROOT, 'tools/dev/entry/enterprise-entry.mjs');
const IMPORTED_PATH = /\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g;

function packageNameOf(file: string): string {
  let folder = dirname(file);
  while (!existsSync(join(folder, 'package.json'))) folder = dirname(folder);
  return z.object({ name: z.string() }).parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))).name;
}

describe('the sign-in code of the entry script', () => {
  it('composes the sealing of the audit trail with the sign-in code and the role policy, as the entry point of the image does', () => {
    expect(readFileSync(ENTRY, 'utf8')).toContain('composeProfileExtensions([createIdentityExtension(), createPolicyExtension(), createAuditSealExtension()])');
  });
});

describe('the build before the app starts', () => {
  it('builds every workspace package the entry script imports from', () => {
    const imported = [...readFileSync(ENTRY, 'utf8').matchAll(IMPORTED_PATH)].map((match) => packageNameOf(resolve(dirname(ENTRY), match[1] ?? '')));
    const selection = BUILD_ARGS.slice(0, -1);
    const listed = execFileSync('pnpm', [...selection, 'ls', '--depth', '-1', '--json'], { cwd: ROOT, encoding: 'utf8' });
    const built = new Set(z.array(z.object({ name: z.string() })).parse(JSON.parse(listed)).map((pkg) => pkg.name));

    expect(imported).toContain('@neburyx/ee-ask');
    expect(imported).toContain('@neburyx/ee-audit');
    expect(imported.filter((name) => !built.has(name))).toEqual([]);
  });
});
