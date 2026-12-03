import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const sourceFolder = fileURLToPath(new URL('.', import.meta.url));
const packageFolder = join(sourceFolder, '..');

const importsTestingSupport = (text: string): boolean => /from\s+['"][^'"]*\/testing\/|import\(\s*['"][^'"]*\/testing\/|from\s+['"]\.\/testing\//.test(text);

function productionFilesOutsideTesting(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productionFilesOutsideTesting(path);
    return entry.name.endsWith('.ts') && !entry.name.includes('.test.') ? [path] : [];
  });
}

describe('the test support of the package', () => {
  it('is not built: the build configuration excludes src/testing', () => {
    expect(readFileSync(join(packageFolder, 'tsconfig.build.json'), 'utf8')).toContain('"src/testing/**"');
  });

  it('is not exported from the main entry', () => {
    const index = readFileSync(join(sourceFolder, 'index.ts'), 'utf8');
    expect(importsTestingSupport(index)).toBe(false);
    for (const name of ['createFixtureProvider', 'CONFORMANCE_CASES', 'createRecorder', 'checkRecording', 'writeRecording']) expect(index).not.toContain(name);
  });

  it('is imported by no production file', () => {
    const offenders = productionFilesOutsideTesting(sourceFolder).filter((file) => importsTestingSupport(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => relative(sourceFolder, file))).toEqual([]);
  });

  it('notices an import of it, by a static import, a re-export and a dynamic import', () => {
    expect(importsTestingSupport("import { createFixtureProvider } from './testing/fixture.js';")).toBe(true);
    expect(importsTestingSupport("export * from './testing/fixture.js';")).toBe(true);
    expect(importsTestingSupport("const m = await import('./testing/fixture.js');")).toBe(true);
    expect(importsTestingSupport("import { x } from './prompts.js';")).toBe(false);
  });
});

const readText = (file: string): string => readFileSync(file, 'utf8');
const productionFiles = (): string[] => productionFilesOutsideTesting(sourceFolder);

describe('the reach of the package to a source', () => {
  const importsOf = (text: string): string[] => [...text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
  const reaches = (specifier: string, from: string = join(sourceFolder, 'x.ts')): boolean =>
    /neo4j|bolt|^pg$|^postgres/i.test(specifier) || /(^|\/)services\/|@neburyx\/(api|core)\b/.test(specifier) || (specifier.startsWith('.') && !resolve(dirname(from), specifier).startsWith(sourceFolder));

  it('imports no Neo4j driver, Bolt client, service of the core or file outside the package: its only way to a source is the gate client', () => {
    const offenders = productionFiles().flatMap((file) => importsOf(readText(file)).filter((specifier) => reaches(specifier, file)).map((specifier) => `${relative(sourceFolder, file)} imports ${specifier}`));
    expect(offenders).toEqual([]);
  });

  it('declares no dependency that reaches a source, directly or by a package of the workspace that does', () => {
    const manifest = JSON.parse(readText(join(packageFolder, 'package.json'))) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const names = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    expect(names.filter((name) => /neo4j|bolt|^pg$|@neburyx\/(api|core|ee-ask|ee-audit|ee-assistant-agent)$/.test(name))).toEqual([]);
  });

  it('notices an import that reaches a source', () => {
    for (const specifier of ['neo4j-driver', 'neo4j-driver-bolt-connection', '../../services/api/src/gate/gate.js', '@neburyx/api']) expect(reaches(specifier)).toBe(true);
    for (const specifier of ['./gate-client.js', '@neburyx/contracts', '@neburyx-kit/contracts', 'node:crypto']) expect(reaches(specifier)).toBe(false);
  });

  it('exports of the reader only the factory, its error and its types, so the only way to read is `read` of the reader', () => {
    const exported = [...readText(join(sourceFolder, 'index.ts')).matchAll(/export \{([^}]*)\} from '\.\/gate-reader\.js'/g)].flatMap((match) => (match[1] ?? '').split(',').map((name) => name.trim()).filter((name) => !name.startsWith('type ')));
    expect(exported).toEqual(['GateReaderError', 'createGateReader']);
  });
});
