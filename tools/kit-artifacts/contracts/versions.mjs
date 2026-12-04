import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DIRECT_PACKAGES = ['contracts', 'llm-runtime', 'llm-providers', 'grounded-answers', 'agent-kit', 'evals'];

/** The folder of an installed package: its manifest is outside the export map, so the folder is found from the entry the package resolves to. */
export function packageFolder(name) {
  let folder = dirname(fileURLToPath(import.meta.resolve(name)));
  while (!existsSync(join(folder, 'package.json')) || JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name !== name) {
    const parent = dirname(folder);
    if (parent === folder) throw new Error(`the manifest of ${name} was not found`);
    folder = parent;
  }
  return folder;
}

/** The version of each direct package, read from the manifest the install placed. */
export function installedVersions() {
  return Object.fromEntries(DIRECT_PACKAGES.map((short) => [`@neburyx-kit/${short}`, JSON.parse(readFileSync(join(packageFolder(`@neburyx-kit/${short}`), 'package.json'), 'utf8')).version]));
}

export function reportLine(versions = installedVersions()) {
  return `kit contracts: ${Object.entries(versions).map(([name, version]) => `${name}@${version}`).join(', ')}`;
}
