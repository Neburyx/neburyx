import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const made: string[] = [];

/** A copy of what the check reads (the vendored folder, the workspace file, the package manifest and the scripts), so a case can change it. */
export function copyRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'kit-artifacts-'));
  made.push(root);
  cpSync(join(repoRoot, 'vendor'), join(root, 'vendor'), { recursive: true });
  mkdirSync(join(root, 'tools', 'kit-artifacts'), { recursive: true });
  for (const file of ['verify.mjs', 'resolutions.mjs', 'tarball.mjs', 'package.json']) cpSync(join(repoRoot, 'tools', 'kit-artifacts', file), join(root, 'tools', 'kit-artifacts', file));
  for (const file of ['pnpm-workspace.yaml', 'pnpm-lock.yaml', 'package.json']) cpSync(join(repoRoot, file), join(root, file));
  return root;
}

export function removeCopies(): void {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
}
