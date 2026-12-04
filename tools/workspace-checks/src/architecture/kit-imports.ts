import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { readImports } from './imports.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const KIT_IMPORT_SCAN_ROOTS: readonly string[] = ['apps', 'services', 'packages', 'ee', 'tools'];
export const KIT_IMPORT_EXCLUDE: readonly string[] = ['vendor'];

/** The two libraries that Neburyx loads only through `agent-kit`'s own imports. */
const TRANSITIVE_KIT_PACKAGES: readonly string[] = ['@neburyx-kit/graph-analysis', '@neburyx-kit/screening'];
/** The factories of the nine starter tools, and the one that builds the set: Neburyx adopts none of them. */
export const STARTER_TOOL_FACTORIES: readonly string[] = [
  'createToolSet',
  'createExpandToolSpec',
  'createGetElementsSpec',
  'createPathToolSpec',
  'createSearchEntitiesSpec',
  'createFindCyclesTool',
  'createFlowSummaryTool',
  'createRankAndGroupTool',
  'createScreenListTool',
  'createSharedIdentifiersTool',
];
/** The files that list the tools Neburyx registers; they import nothing from the libraries in this change. */
export const TOOL_CATALOGUE_FILES: readonly string[] = ['ee/ask/src/assistant/tool-registry.ts', 'ee/ask/src/assistant/tool-templates.ts'];

const KIT_SCOPE = '@neburyx-kit/';
const FACTORY = new RegExp(`\\b(?:${STARTER_TOOL_FACTORIES.join('|')})\\b`);

/**
 * Whether a file can import a kit library at all: its text holds the name of the scope, or an escape that could write a character of it (`\x40`, `\u0040`, an octal, a line continuation, or a letter or `-` that a string takes as itself).
 * The escapes of a regular expression or of a control character (`\n`, `\t`, `\r`, `\b`) and of characters the name does not hold cannot, so most files are not parsed.
 */
const CAN_IMPORT_KIT = /neburyx-kit|\\(?![ntrbdswDSWB.[\](){}|*+?^$/\\'"`])/;

const isPackage = (specifier: string, name: string): boolean => specifier === name || specifier.startsWith(`${name}/`);

export function checkKitImports(files: readonly SourceFile[], read: typeof readImports = readImports): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (!CAN_IMPORT_KIT.test(file.text)) continue;
    const refs = read(file.path, file.text);
    const catalogue = TOOL_CATALOGUE_FILES.includes(file.path);
    for (const ref of refs) {
      if (TRANSITIVE_KIT_PACKAGES.some((name) => isPackage(ref.specifier, name))) {
        violations.push({ rule: 'kit-imports', file: file.path, line: ref.line, specifier: ref.specifier, reason: 'Neburyx loads this library only through the imports of @neburyx-kit/agent-kit, never itself' });
      } else if (catalogue && ref.specifier.startsWith(KIT_SCOPE)) {
        violations.push({ rule: 'kit-imports', file: file.path, line: ref.line, specifier: ref.specifier, reason: 'the tool catalogue lists only the product tools and imports nothing from the libraries' });
      } else if (isPackage(ref.specifier, '@neburyx-kit/agent-kit')) {
        const line = file.text.split('\n').findIndex((text) => FACTORY.test(text));
        if (line !== -1) violations.push({ rule: 'kit-imports', file: file.path, line: line + 1, specifier: ref.specifier, reason: 'Neburyx adopts none of the starter tools, so no starter-tool factory is used' });
      }
    }
  }
  return violations;
}

/** The `package.json` files of a repository root, by repo-relative path (the vendored folder and the installed packages are not product manifests). */
export function loadManifests(root: string): SourceFile[] {
  const found: SourceFile[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === '.' ? entry.name : posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'vendor'].includes(entry.name) && !entry.name.startsWith('.')) walk(path);
      } else if (entry.isFile() && entry.name === 'package.json') found.push({ path, text: readFileSync(join(root, path), 'utf8') });
    }
  };
  walk('.');
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** The package manifests that name a transitive library: no manifest does, since it is a dependency of `@neburyx-kit/agent-kit` alone and the workspace pins it only through `overrides`. */
export function checkKitManifests(manifests: readonly SourceFile[]): Violation[] {
  return manifests
    .flatMap((manifest) => TRANSITIVE_KIT_PACKAGES.filter((name) => manifest.text.includes(`"${name}"`)).map((name) => ({ rule: 'kit-imports' as const, file: manifest.path, line: 1, specifier: name, reason: 'no manifest names this library; it is a dependency of @neburyx-kit/agent-kit alone, and the workspace pins it only through overrides' })));
}
