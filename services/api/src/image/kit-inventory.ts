import { kitClosure } from '../../../../tools/kit-artifacts/resolutions.mjs';

/** The version a vendored tarball name carries: `neburyx-kit-<name>-<version>.tgz`. */
const versionOf = (file: string): string => /-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/u.exec(file)?.[1] ?? file;

/** The kit packages one deployment's production install reaches, with the version of their vendored resolution, read from the lockfile text. */
export function expectedKitPackages(lockfile: string, importer: string): Map<string, string> {
  return new Map([...kitClosure(lockfile, importer)].map(([name, file]) => [name, versionOf(file)]));
}

/** What a node script run in the image prints for a dependency root: every `@neburyx-kit/*` package folder under it, nested store folders included, as name and version. */
export const WALK_INSTALLED = `
const fs = require('node:fs');
const path = require('node:path');
const found = {};
for (const entry of fs.readdirSync(process.argv[1], { recursive: true })) {
  const parts = String(entry).split(path.sep);
  if (parts.at(-1) !== 'package.json' || parts.at(-3) !== '@neburyx-kit') continue;
  const manifest = JSON.parse(fs.readFileSync(path.join(process.argv[1], String(entry)), 'utf8'));
  (found[manifest.name] ??= new Set()).add(manifest.version);
}
console.log(JSON.stringify(Object.fromEntries(Object.entries(found).map(([name, versions]) => [name, [...versions].sort().join(',')]))));
`;

/** One sentence per difference between the expected packages and the installed ones, naming the package and the kind: missing, unexpected or wrong version. */
export function inventoryProblems(expected: ReadonlyMap<string, string>, installed: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [name, version] of expected) {
    const found = installed.get(name);
    if (found === undefined) problems.push(`${name}: missing (expected ${version})`);
    else if (found !== version) problems.push(`${name}: wrong version (expected ${version}, found ${found})`);
  }
  for (const [name, version] of installed) if (!expected.has(name)) problems.push(`${name}: unexpected (found ${version})`);
  return problems;
}
