import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkKitImports, checkKitManifests, KIT_IMPORT_EXCLUDE, KIT_IMPORT_SCAN_ROOTS, loadManifests, STARTER_SPEC_FACTORIES, STARTER_ANALYSIS_FACTORIES, STARTER_ANALYSIS_FILES, STARTER_SPEC_FILES, STARTER_TOOL_FACTORIES, TOOL_CATALOGUE_FILES, TOOL_SET_FILES } from './kit-imports.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const file = (path: string, text: string) => ({ path, text });
const check = (path: string, text: string) => checkKitImports([file(path, text)]);

describe('the imports of the vendored libraries', () => {
  it.each([
    ['a static import', "import { x } from '@neburyx-kit/graph-analysis';"],
    ['a type import', "import type { x } from '@neburyx-kit/screening';"],
    ['a subpath import', "import { x } from '@neburyx-kit/graph-analysis/testing';"],
    ['a dynamic import', "const x = await import('@neburyx-kit/screening');"],
    ['a require', "const x = require('@neburyx-kit/graph-analysis');"],
    ['a re-export', "export * from '@neburyx-kit/screening';"],
  ])('reports %s of a library that only agent-kit loads or that only the API imports, with the file and the line', (_label, text) => {
    expect(check('ee/ask/src/a.ts', `\n${text}`)).toMatchObject([{ rule: 'kit-imports', file: 'ee/ask/src/a.ts', line: 2 }]);
  });

  it.each([
    ['a package of the workspace other than the API', 'packages/contracts/src/a.ts', "import { x } from '@neburyx-kit/screening';"],
    ['ee', 'ee/ask/src/a.ts', "import { x } from '@neburyx-kit/screening';"],
    ['ee, the testing entry in a test file', 'ee/ask/src/a.test.ts', "import { x } from '@neburyx-kit/screening/testing';"],
    ['a tool', 'tools/kit-artifacts/src/a.ts', "import { x } from '@neburyx-kit/screening';"],
    ['the API, the testing entry in a file that is not a test', 'services/api/src/a.ts', "import { x } from '@neburyx-kit/screening/testing';"],
    ['the API, the testing entry in a support folder', 'services/api/src/testing/a.ts', "import { x } from '@neburyx-kit/screening/testing';"],
    ['the API, a path inside the package', 'services/api/src/a.ts', "import { x } from '@neburyx-kit/screening/dist/list.js';"],
    ['the API, graph-analysis', 'services/api/src/a.ts', "import { x } from '@neburyx-kit/graph-analysis';"],
    ['the API, graph-analysis in a test file', 'services/api/src/a.test.ts', "import { x } from '@neburyx-kit/graph-analysis/testing';"],
  ])('reports an import of the screening library or of graph-analysis from %s', (_label, path, text) => {
    expect(check(path, text)).toMatchObject([{ rule: 'kit-imports', file: path }]);
  });

  it.each([
    ['the package entry in a file of the API', 'services/api/src/a.ts', "import { parseScreeningList } from '@neburyx-kit/screening';"],
    ['a type import in a file of the API', 'services/api/src/watchlists/a.ts', "import type { ScreeningList } from '@neburyx-kit/screening';"],
    ['the testing entry in a test file of the API', 'services/api/src/a.test.ts', "import { generateScreeningSet } from '@neburyx-kit/screening/testing';"],
  ])('accepts %s', (_label, path, text) => {
    expect(check(path, text)).toEqual([]);
  });

  it.each(STARTER_TOOL_FACTORIES)('reports a use of the starter-tool factory %s next to an import of agent-kit', (factory) => {
    const violations = check('ee/ask/src/a.ts', `import { ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`);
    expect(violations).toMatchObject([{ rule: 'kit-imports', specifier: '@neburyx-kit/agent-kit', line: 1 }]);
  });

  it('accepts an import of agent-kit and of the other libraries that names no starter tool, and a product tool called expand', () => {
    expect(check('ee/ask/src/a.ts', "import { registerProfiles, DEFAULT_TOOL_NAMES, runAgent } from '@neburyx-kit/agent-kit';\nimport { z } from '@neburyx-kit/contracts';")).toEqual([]);
    expect(check('ee/ask/src/tool-templates.ts', "export const tools = [{ name: 'expand', template: 'expand' }];")).toEqual([]);
    expect(check('ee/ask/src/a.ts', "const names = ['@neburyx-kit/screening', 'createToolSet'];")).toEqual([]);
  });

  it.each(TOOL_SET_FILES)('accepts createToolSet in %s and reports every other starter-tool factory in it', (path) => {
    expect(check(path, "import { createToolSet } from '@neburyx-kit/agent-kit';\ncreateToolSet();")).toEqual([]);
    for (const factory of STARTER_TOOL_FACTORIES.filter((name) => name !== 'createToolSet')) {
      expect(check(path, `import { createToolSet, ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toMatchObject([{ rule: 'kit-imports', file: path, line: 1 }]);
    }
  });

  it.each(STARTER_SPEC_FILES)('accepts the four read-tool specs in %s and reports the other five factories and createToolSet in it', (path) => {
    for (const factory of STARTER_SPEC_FACTORIES) {
      expect(check(path, `import { ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toEqual([]);
    }
    for (const factory of STARTER_TOOL_FACTORIES.filter((name) => !STARTER_SPEC_FACTORIES.includes(name))) {
      expect(check(path, `import { createGetElementsSpec, ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toMatchObject([{ rule: 'kit-imports', file: path, line: 1 }]);
    }
  });

  it.each(STARTER_SPEC_FACTORIES)('reports %s in any other file, the host dispatch included', (factory) => {
    for (const path of ['ee/assistant-agent/src/other.ts', 'ee/ask/src/a.ts', ...TOOL_SET_FILES]) {
      expect(check(path, `import { ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toMatchObject([{ rule: 'kit-imports', file: path }]);
    }
  });

  it('names the four analysis tools and the runner factory as the factories of the one analysis module', () => {
    expect([...STARTER_ANALYSIS_FACTORIES].sort()).toEqual(['createFindCyclesTool', 'createFlowSummaryTool', 'createRankAndGroupTool', 'createSharedIdentifiersTool', 'createStarterAnalysisRunner']);
    expect(STARTER_TOOL_FACTORIES).toContain('createStarterAnalysisRunner');
    expect(STARTER_ANALYSIS_FILES).toEqual(['ee/assistant-agent/src/starter-analysis.ts']);
  });

  it.each(STARTER_ANALYSIS_FILES)('accepts the analysis tools and the runner factory in %s and reports every other starter-tool factory in it', (path) => {
    for (const factory of STARTER_ANALYSIS_FACTORIES) {
      expect(check(path, `import { ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toEqual([]);
    }
    for (const factory of STARTER_TOOL_FACTORIES.filter((name) => !STARTER_ANALYSIS_FACTORIES.includes(name))) {
      expect(check(path, `import { createFindCyclesTool, ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toMatchObject([{ rule: 'kit-imports', file: path, line: 1 }]);
    }
  });

  it.each(STARTER_ANALYSIS_FACTORIES)('reports %s in every other file, the dispatch, the specs and ee/ask included', (factory) => {
    for (const path of ['ee/assistant-agent/src/other.ts', 'ee/ask/src/a.ts', 'ee/ask/src/assistant/tool-registry.ts', 'services/api/src/a.ts', ...TOOL_SET_FILES, ...STARTER_SPEC_FILES]) {
      expect(check(path, `import { ${factory} } from '@neburyx-kit/agent-kit';\n${factory}();`)).toMatchObject([{ rule: 'kit-imports', file: path }]);
    }
  });

  it('still refuses graph-analysis in the analysis module, in ee/ask production code and in every other file', () => {
    for (const path of [...STARTER_ANALYSIS_FILES, 'ee/ask/src/assistant/projection/build.ts', 'ee/assistant-agent/src/other.ts', 'services/api/src/a.ts']) {
      expect(check(path, "import { createAlgorithmRegistry } from '@neburyx-kit/graph-analysis';")).toMatchObject([{ rule: 'kit-imports', file: path, specifier: '@neburyx-kit/graph-analysis' }]);
    }
  });

  it('keeps the tool catalogue free of the libraries when the analysis module exists', () => {
    for (const path of TOOL_CATALOGUE_FILES) {
      expect(check(path, "import { createFindCyclesTool } from '@neburyx-kit/agent-kit';")).toMatchObject([{ rule: 'kit-imports', file: path }]);
    }
  });

  it('adopts createPathToolSpec in the starter-spec file only', () => {
    expect(STARTER_SPEC_FACTORIES).toContain('createPathToolSpec');
    expect(check('ee/assistant-agent/src/starter-specs.ts', "import { createPathToolSpec } from '@neburyx-kit/agent-kit';\ncreatePathToolSpec({ recordCoverage: () => 'c1' });")).toEqual([]);
    for (const path of ['ee/assistant-agent/src/host-dispatch.ts', 'ee/assistant-agent/src/starter-find-paths.ts', 'ee/ask/src/a.ts', 'services/api/src/a.ts']) {
      expect(check(path, "import { createPathToolSpec } from '@neburyx-kit/agent-kit';\ncreatePathToolSpec({ recordCoverage: () => 'c1' });")).toMatchObject([{ rule: 'kit-imports', file: path }]);
    }
  });

  it('reports createToolSet in any other file', () => {
    expect(check('ee/assistant-agent/src/other.ts', "import { createToolSet } from '@neburyx-kit/agent-kit';\ncreateToolSet();")).toMatchObject([{ rule: 'kit-imports' }]);
  });

  it('does not name a factory in a file that does not import agent-kit', () => {
    expect(check('services/api/src/a.ts', 'function createToolSet() {}\ncreateToolSet();')).toEqual([]);
  });

  it.each(TOOL_CATALOGUE_FILES)('reports any import from the libraries in the tool catalogue file %s', (path) => {
    expect(check(path, "import { z } from '@neburyx-kit/contracts';")).toMatchObject([{ rule: 'kit-imports', file: path, specifier: '@neburyx-kit/contracts' }]);
    expect(check(path, "import { z } from 'zod';")).toEqual([]);
  });

  it.each([
    ['a hexadecimal escape', "import { x } from '\\x40neburyx-kit/graph-analysis';"],
    ['a unicode escape', "import { x } from '\\u0040neburyx-kit/graph-analysis';"],
    ['an escaped letter', "import { x } from '@neburyx\\-kit/graph-analysis';"],
    ['an escaped name', "const x = require('@neb\\u0075ryx-kit/graph-analysis');"],
    ['a line continuation', "import { x } from '@neburyx\\\n-kit/graph-analysis';"],
  ])('still reports a transitive library whose specifier is written with %s', (_label, text) => {
    expect(check('services/api/src/a.ts', text)).toMatchObject([{ rule: 'kit-imports', file: 'services/api/src/a.ts' }]);
  });

  it('parses only a file that can import a kit library: the name of the scope or an escape that could write it', () => {
    const parsed: string[] = [];
    const read = (path: string): [] => {
      parsed.push(path);
      return [];
    };
    const plain = "import { z } from 'zod';\nconst pattern = /\\d+\\s*\\n/;\nconst text = 'a\\tb\\n';";
    checkKitImports([file('a.ts', plain), file('b.ts', "import { z } from '@neburyx-kit/contracts';"), file('c.ts', "const s = '\\x40';"), file('d.ts', 'const s = `a\\u{40}`;')], read);
    expect(parsed).toEqual(['b.ts', 'c.ts', 'd.ts']);
  });

  it('reports a manifest that names a transitive library, and accepts one that names the others', () => {
    expect(checkKitManifests([file('services/api/package.json', '{"dependencies":{"@neburyx-kit/graph-analysis":"0.1.0"}}')])).toMatchObject([{ file: 'services/api/package.json', specifier: '@neburyx-kit/graph-analysis' }]);
    expect(checkKitManifests([file('ee/ask/package.json', '{"dependencies":{"@neburyx-kit/screening":"file:x"}}')])).toHaveLength(1);
    expect(checkKitManifests([file('tools/kit-artifacts/package.json', '{"dependencies":{"@neburyx-kit/screening":"file:x"}}')])).toHaveLength(1);
    expect(checkKitManifests([file('packages/contracts/package.json', '{"dependencies":{"@neburyx-kit/screening":"file:x"}}')])).toHaveLength(1);
    expect(checkKitManifests([file('services/api/package.json', '{"dependencies":{"@neburyx-kit/screening":"file:x","@neburyx-kit/graph-analysis":"file:y"}}')])).toMatchObject([{ file: 'services/api/package.json', specifier: '@neburyx-kit/graph-analysis' }]);
    expect(checkKitManifests([file('services/api/package.json', '{"dependencies":{"@neburyx-kit/screening":"file:x"}}')])).toEqual([]);
    expect(checkKitManifests([file('tools/kit-artifacts/package.json', '{"dependencies":{"@neburyx-kit/agent-kit":"file:x","@neburyx-kit/contracts":"file:y"}}')])).toEqual([]);
  });
});

describe('the test-only import of the analysis runner', () => {
  const HOME = 'ee/ask/src/assistant/projection';
  const runner = "import { createAnalysisRunner } from '@neburyx-kit/graph-analysis';";

  it('allows the package entry in a test file of the projection folder', () => {
    expect(check(`${HOME}/a.test.ts`, runner)).toEqual([]);
    expect(check(`${HOME}/deep/a.test.ts`, runner)).toEqual([]);
  });

  it.each([
    ['a non-test file of the folder', `${HOME}/a.ts`, runner],
    ['a support folder of the projection folder', `${HOME}/testing/a.ts`, runner],
    ['a test file elsewhere in ee/ask', 'ee/ask/src/assistant/a.test.ts', runner],
    ['a test file of another package', 'ee/assistant-agent/src/a.test.ts', runner],
    ['the testing entry, even in a test file of the folder', `${HOME}/a.test.ts`, "import { x } from '@neburyx-kit/graph-analysis/testing';"],
  ])('refuses it in %s', (_label, path, text) => {
    expect(check(path, text)).toMatchObject([{ rule: 'kit-imports', file: path }]);
  });

  it('allows the manifest of ee/ask to name it as a development dependency only', () => {
    expect(checkKitManifests([file('ee/ask/package.json', '{"devDependencies":{"@neburyx-kit/graph-analysis":"file:x"}}')])).toEqual([]);
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      expect(checkKitManifests([file('ee/ask/package.json', `{"${section}":{"@neburyx-kit/graph-analysis":"file:x"}}`)])).toMatchObject([{ file: 'ee/ask/package.json', specifier: '@neburyx-kit/graph-analysis' }]);
    }
    expect(checkKitManifests([file('ee/ask/package.json', '{"devDependencies":{"@neburyx-kit/graph-analysis":"file:x"},"dependencies":{"@neburyx-kit/graph-analysis":"file:x"}}')])).toHaveLength(1);
  });

  it.each(['ee/assistant-agent/package.json', 'ee/ai-runtime/package.json', 'services/api/package.json', 'package.json'])('refuses it in the manifest %s, even as a development dependency', (path) => {
    expect(checkKitManifests([file(path, '{"devDependencies":{"@neburyx-kit/graph-analysis":"file:x"}}')])).toMatchObject([{ file: path, specifier: '@neburyx-kit/graph-analysis' }]);
  });
});

describe('the real repository tree', () => {
  const files = loadTree(repoRoot, { include: KIT_IMPORT_SCAN_ROOTS, exclude: KIT_IMPORT_EXCLUDE });
  const manifests = loadManifests(repoRoot);

  it('reads the product source and the manifests', () => {
    expect(files.map((entry) => entry.path)).toEqual(expect.arrayContaining(['ee/ask/src/assistant/tool-registry.ts', 'ee/ask/src/assistant/tool-templates.ts', 'tools/kit-artifacts/src/vendor.test.ts']));
    expect(files.length).toBeGreaterThan(300);
    expect(manifests.map((entry) => entry.path)).toEqual(expect.arrayContaining(['package.json', 'tools/kit-artifacts/package.json', 'services/api/package.json']));
    expect(manifests.some((entry) => entry.path.includes('vendor/'))).toBe(false);
  });

  it('imports neither transitive library and no starter-tool factory, and no manifest names them', () => {
    expect(formatViolations([...checkKitImports(files), ...checkKitManifests(manifests)])).toBe('');
  }, 30_000);

  it('keeps the product template tool expand under its own name in the catalogue, which the check does not read as a starter tool', () => {
    expect(readFileSync(join(repoRoot, 'ee/ask/src/assistant/tool-templates.ts'), 'utf8')).toContain("name: 'expand'");
  });
});
