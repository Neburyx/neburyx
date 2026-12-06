import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { readImports } from './imports.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const KIT_IMPORT_SCAN_ROOTS: readonly string[] = ['apps', 'services', 'packages', 'ee', 'tools'];
export const KIT_IMPORT_EXCLUDE: readonly string[] = ['vendor'];

/** The library that Neburyx loads only through `agent-kit`'s own imports at run time. */
const GRAPH_ANALYSIS = '@neburyx-kit/graph-analysis';
const TRANSITIVE_KIT_PACKAGES: readonly string[] = [GRAPH_ANALYSIS];
/** The one exception, for tests: the test files of the projection import the library's package entry (its runner), to prove that a projection fits the runner the analysis tools use. Nothing else imports it, and only this manifest names it, as a development dependency. */
const GRAPH_ANALYSIS_TEST_HOME = 'ee/ask/src/assistant/projection/';
const GRAPH_ANALYSIS_TEST_MANIFEST = 'ee/ask/package.json';
/** The library that only the API imports, directly: the lists the operator approves are checked with it. */
const SCREENING = '@neburyx-kit/screening';
const SCREENING_HOME = 'services/api/src/';
const SCREENING_MANIFEST = 'services/api/package.json';
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
/** The factories of the starter tools, and the one that builds the set. Four read-tool specs are adopted in `STARTER_SPEC_FILES`, the four analysis tools and the runner in `STARTER_ANALYSIS_FILES`, and `createToolSet` in `TOOL_SET_FILES`; every other factory stays banned everywhere until the feature that adopts it decides. */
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
  'createStarterAnalysisRunner',
];
/** The files that list the tools Neburyx registers; they import nothing from the libraries in this change. */
export const TOOL_CATALOGUE_FILES: readonly string[] = ['ee/ask/src/assistant/tool-registry.ts', 'ee/ask/src/assistant/tool-templates.ts'];

/** The one file that may use `createToolSet`: it assembles the tools the host supplies and adopts none of the starter tools, so every other factory stays banned in it. */
export const TOOL_SET_FILES: readonly string[] = ['ee/assistant-agent/src/host-dispatch.ts'];
const TOOL_SET_FACTORY = 'createToolSet';

/** The four read-tool specs Neburyx adopts: pure descriptions of a tool (descriptor, schema, parameters, result) that do no I/O; the read itself runs through the host dispatch and its gate reader. */
export const STARTER_SPEC_FACTORIES: readonly string[] = ['createGetElementsSpec', 'createSearchEntitiesSpec', 'createExpandToolSpec', 'createPathToolSpec'];
/** The one file that may use them. */
export const STARTER_SPEC_FILES: readonly string[] = ['ee/assistant-agent/src/starter-specs.ts'];

/** The four analysis tools and the factory of the runner that serves them: adopted in one module, which writes no algorithm and no registry (the runner and its registry are the kit's). */
export const STARTER_ANALYSIS_FACTORIES: readonly string[] = ['createFindCyclesTool', 'createRankAndGroupTool', 'createFlowSummaryTool', 'createSharedIdentifiersTool', 'createStarterAnalysisRunner'];
/** The one file that may use them. */
export const STARTER_ANALYSIS_FILES: readonly string[] = ['ee/assistant-agent/src/starter-analysis.ts'];

const KIT_SCOPE = '@neburyx-kit/';
const factoryPattern = (names: readonly string[]): RegExp => new RegExp(`\\b(?:${names.join('|')})\\b`);
const FACTORY = factoryPattern(STARTER_TOOL_FACTORIES);
const FACTORY_IN_TOOL_SET_FILE = factoryPattern(STARTER_TOOL_FACTORIES.filter((name) => name !== TOOL_SET_FACTORY));
const FACTORY_IN_SPEC_FILE = factoryPattern(STARTER_TOOL_FACTORIES.filter((name) => !STARTER_SPEC_FACTORIES.includes(name)));
const FACTORY_IN_ANALYSIS_FILE = factoryPattern(STARTER_TOOL_FACTORIES.filter((name) => !STARTER_ANALYSIS_FACTORIES.includes(name)));

/**
 * Whether a file can import a kit library at all: its text holds the name of the scope, or an escape that could write a character of it (`\x40`, `\u0040`, an octal, a line continuation, or a letter or `-` that a string takes as itself).
 * The escapes of a regular expression or of a control character (`\n`, `\t`, `\r`, `\b`) and of characters the name does not hold cannot, so most files are not parsed.
 */
const CAN_IMPORT_KIT = /neburyx-kit|\\(?![ntrbdswDSWB.[\](){}|*+?^$/\\'"`])/;

const isPackage = (specifier: string, name: string): boolean => specifier === name || specifier.startsWith(`${name}/`);

function screeningRefusal(path: string, specifier: string): string | undefined {
  if (!isPackage(specifier, SCREENING)) return undefined;
  if (!path.startsWith(SCREENING_HOME)) return 'only services/api imports this library';
  if (specifier === SCREENING) return undefined;
  if (specifier === `${SCREENING}/testing`) return TEST_FILE.test(path) ? undefined : 'the testing entry of this library is imported by test files only';
  return 'only the package entry and its testing entry are imported';
}

export function checkKitImports(files: readonly SourceFile[], read: typeof readImports = readImports): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (!CAN_IMPORT_KIT.test(file.text)) continue;
    const refs = read(file.path, file.text);
    const catalogue = TOOL_CATALOGUE_FILES.includes(file.path);
    for (const ref of refs) {
      const screening = screeningRefusal(file.path, ref.specifier);
      if (screening !== undefined) {
        violations.push({ rule: 'kit-imports', file: file.path, line: ref.line, specifier: ref.specifier, reason: screening });
      } else if (TRANSITIVE_KIT_PACKAGES.some((name) => isPackage(ref.specifier, name))) {
        if (ref.specifier === GRAPH_ANALYSIS && TEST_FILE.test(file.path) && file.path.startsWith(GRAPH_ANALYSIS_TEST_HOME)) continue;
        violations.push({ rule: 'kit-imports', file: file.path, line: ref.line, specifier: ref.specifier, reason: 'Neburyx loads this library only through the imports of @neburyx-kit/agent-kit, never itself' });
      } else if (catalogue && ref.specifier.startsWith(KIT_SCOPE)) {
        violations.push({ rule: 'kit-imports', file: file.path, line: ref.line, specifier: ref.specifier, reason: 'the tool catalogue lists only the product tools and imports nothing from the libraries' });
      } else if (isPackage(ref.specifier, '@neburyx-kit/agent-kit')) {
        const banned = TOOL_SET_FILES.includes(file.path) ? FACTORY_IN_TOOL_SET_FILE : STARTER_SPEC_FILES.includes(file.path) ? FACTORY_IN_SPEC_FILE : STARTER_ANALYSIS_FILES.includes(file.path) ? FACTORY_IN_ANALYSIS_FILE : FACTORY;
        const line = file.text.split('\n').findIndex((text) => banned.test(text));
        if (line !== -1) violations.push({ rule: 'kit-imports', file: file.path, line: line + 1, specifier: ref.specifier, reason: 'this starter-tool factory is not adopted here: only the four read-tool specs in their one file, the four analysis tools and the runner factory in their one module, and createToolSet in the host dispatch are' });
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

/** The package manifests that name a transitive library: no manifest does, since it is a dependency of `@neburyx-kit/agent-kit` alone and the workspace pins it only through `overrides`; the one exception is the manifest of the API, which names the screening library it imports. */
export function checkKitManifests(manifests: readonly SourceFile[]): Violation[] {
  return manifests
    .flatMap((manifest) => (manifest.path === SCREENING_MANIFEST ? TRANSITIVE_KIT_PACKAGES : [...TRANSITIVE_KIT_PACKAGES, SCREENING]).filter((name) => (name === GRAPH_ANALYSIS && manifest.path === GRAPH_ANALYSIS_TEST_MANIFEST ? namedOutsideDevDependencies(manifest.text, name) : manifest.text.includes(`"${name}"`))).map((name) => ({ rule: 'kit-imports' as const, file: manifest.path, line: 1, specifier: name, reason: name === SCREENING ? 'only the manifest of services/api names this library' : 'no manifest names this library; it is a dependency of @neburyx-kit/agent-kit alone, and the workspace pins it only through overrides' })));
}

/** Whether a manifest names a library anywhere but its `devDependencies`: a manifest that cannot be read counts as naming it. */
function namedOutsideDevDependencies(text: string, name: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text.includes(`"${name}"`);
  }
  if (typeof parsed !== 'object' || parsed === null) return text.includes(`"${name}"`);
  return Object.entries(parsed).some(([section, value]) => section !== 'devDependencies' && JSON.stringify(value ?? null).includes(`"${name}"`));
}
