import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const SOURCE_DRIVER = /neo4j|bolt/i;

/** The production dependencies of a package and of each of them, found as node would find them from the real path of the one that asks. */
function productionClosure(folder: string): Set<string> {
  const seen = new Set<string>();
  const visited = new Set<string>();
  const visit = (from: string): void => {
    const manifest = JSON.parse(readText(join(from, 'package.json'))) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      seen.add(name);
      for (let dir = from; ; dir = dirname(dir)) {
        const found = join(dir, 'node_modules', name);
        if (existsSync(join(found, 'package.json'))) {
          const resolved = realpathSync(found);
          if (!visited.has(resolved)) {
            visited.add(resolved);
            visit(resolved);
          }
          break;
        }
        if (dirname(dir) === dir) break;
      }
    }
  };
  visit(folder);
  return seen;
}
const productionFiles = (): string[] => productionFilesOutsideTesting(sourceFolder);

describe('the reach of the package to a source', () => {
  const importsOf = (text: string): string[] => [...text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
  const reaches = (specifier: string, from: string = join(sourceFolder, 'x.ts')): boolean =>
    /neo4j|bolt|^pg$|^postgres/i.test(specifier) || /(^|\/)services\/|@neburyx\/(api|core)\b/.test(specifier) || (specifier.startsWith('.') && !resolve(dirname(from), specifier).startsWith(sourceFolder));

  it('imports no Neo4j driver, Bolt client, service of the core or file outside the package: its only way to a source is the gate client', () => {
    const offenders = productionFiles().flatMap((file) => importsOf(readText(file)).filter((specifier) => reaches(specifier, file)).map((specifier) => `${relative(sourceFolder, file)} imports ${specifier}`));
    expect(offenders).toEqual([]);
  });

  it('has no production dependency, direct or through the dependencies of those, that is a Neo4j driver or a Bolt client', () => {
    expect([...productionClosure(packageFolder)].filter((name) => SOURCE_DRIVER.test(name))).toEqual([]);
  });

  it('notices a driver that is only reached through another package', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-'));
    const install = (folder: string, name: string, dependencies: Record<string, string>): void => {
      const target = join(folder, 'node_modules', name);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'package.json'), JSON.stringify({ name, dependencies }));
    };
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(join(root, 'app', 'package.json'), JSON.stringify({ name: 'app', dependencies: { helper: '1' } }));
    install(join(root, 'app'), 'helper', { 'neo4j-driver': '5' });
    install(join(root, 'app', 'node_modules', 'helper'), 'neo4j-driver', {});
    expect([...productionClosure(join(root, 'app'))].filter((name) => SOURCE_DRIVER.test(name))).toEqual(['neo4j-driver']);
  });

  it('follows each installed version of a package, not only the first of its name', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-'));
    const install = (folder: string, name: string, dependencies: Record<string, string>): void => {
      const target = join(folder, 'node_modules', name);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'package.json'), JSON.stringify({ name, dependencies }));
    };
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(join(root, 'app', 'package.json'), JSON.stringify({ name: 'app', dependencies: { first: '1', second: '1' } }));
    install(join(root, 'app'), 'first', { shared: '1' });
    install(join(root, 'app'), 'second', { shared: '2' });
    install(join(root, 'app', 'node_modules', 'first'), 'shared', {});
    install(join(root, 'app', 'node_modules', 'second'), 'shared', { 'neo4j-driver': '5' });
    expect([...productionClosure(join(root, 'app'))].filter((name) => SOURCE_DRIVER.test(name))).toEqual(['neo4j-driver']);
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

describe('the audit adapter of the package', () => {
  const index = readFileSync(join(sourceFolder, 'index.ts'), 'utf8');
  const manifest = JSON.parse(readFileSync(join(packageFolder, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };

  it('is exported by the main entry with the values and the types of its interface, and no other name of its module', () => {
    const line = index.split('\n').find((candidate) => candidate.includes("from './audit-adapter.js'")) ?? '';
    const names = line.replace(/^export \{|\} from.*$/g, '').split(',').map((name) => name.trim().replace(/^type /, ''));
    expect(names.sort()).toEqual(['AuditDetailRefusedError', 'ProductAuditAdapter', 'ProductAuditScope', 'ProductCallAudit', 'createProductAuditAdapter', 'isAuditUnavailable', 'productEventOf']);
  });

  it('declares the kit libraries it imports as dependencies, and the audit adapter itself does not load the model stack of the kit', () => {
    expect(Object.keys(manifest.dependencies).filter((name) => name.startsWith('@neburyx-kit/')).sort()).toEqual(['@neburyx-kit/contracts', '@neburyx-kit/llm-providers', '@neburyx-kit/llm-runtime']);
    expect(readFileSync(join(sourceFolder, 'audit-adapter.ts'), 'utf8')).not.toContain('@neburyx-kit/llm-runtime');
  });

  it('imports no package of ee/ and no file of the gate', () => {
    const text = readFileSync(join(sourceFolder, 'audit-adapter.ts'), 'utf8');
    expect(text).not.toMatch(/@neburyx\/ee-|services\/api/);
  });
});

describe('the sources of the package', () => {
  const sourceFolder = fileURLToPath(new URL('.', import.meta.url));
  const filesUnder = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(folder, entry.name)) : entry.name.endsWith('.ts') && !entry.name.includes('.test.') ? [join(folder, entry.name)] : []));
  const productionFiles = filesUnder(sourceFolder).map((path) => relative(sourceFolder, path));
  const STUB_FILE = join('testing', 'local-stub.ts');
  const FORBIDDEN = [/@anthropic-ai\//, /node:http/, /node:https/, /node:net\b/, /node:tls/, /\bundici\b/, /\bfetch\(/];

  it('includes the testing folder in what is scanned', () => {
    expect(productionFiles).toContain(join('testing', 'fixture.ts'));
  });

  it.each(productionFiles.filter((file) => file !== STUB_FILE))('%s imports no provider SDK and no network module', (file) => {
    const text = readFileSync(join(sourceFolder, file), 'utf8');
    for (const pattern of FORBIDDEN) expect(text, `${file} matches ${pattern}`).not.toMatch(pattern);
  });

  it('lists no network package and no client library of a provider: the libraries it depends on make the calls', () => {
    const manifest = readFileSync(join(sourceFolder, '..', 'package.json'), 'utf8');
    for (const pattern of [/undici/, /"openai"/, /langchain/i, /@anthropic-ai\//]) expect(manifest).not.toMatch(pattern);
    const { dependencies } = JSON.parse(manifest) as { dependencies: Record<string, string> };
    expect(Object.keys(dependencies).filter((name) => name.startsWith('@neburyx-kit/')).sort()).toEqual(['@neburyx-kit/contracts', '@neburyx-kit/llm-providers', '@neburyx-kit/llm-runtime']);
  });
});

describe('the model runtime and providers that moved to the kit libraries', () => {
  const GONE = [
    'ai-runtime/src/provider.ts',
    'ai-runtime/src/provider.test.ts',
    'ai-runtime/src/anthropic.ts',
    'ai-runtime/src/anthropic.test.ts',
    'ai-runtime/src/local.ts',
    'ai-runtime/src/local.test.ts',
    'ai-runtime/src/audited.ts',
    'ai-runtime/src/audited.test.ts',
    'ai-runtime/src/eval/recording.ts',
    'ai-runtime/src/eval/replay.ts',
    'ai-runtime/src/testing/conformance.ts',
    'ai-runtime/src/testing/conformance.test.ts',
    'assistant-agent/src/chat-model.ts',
    'assistant-agent/src/chat-model.test.ts',
    'assistant-agent/src/audited-model.ts',
    'assistant-agent/src/audited-model.test.ts',
  ];
  const presentUnder = (root: string): string[] => GONE.filter((path) => existsSync(join(root, path)));

  it('are no longer files of ee/: the libraries hold them', () => {
    expect(presentUnder(join(packageFolder, '..'))).toEqual([]);
  });

  it('notices a file restored under the same name', () => {
    const root = mkdtempSync(join(tmpdir(), 'moved-files-'));
    mkdirSync(join(root, 'assistant-agent', 'src'), { recursive: true });
    writeFileSync(join(root, 'assistant-agent', 'src', 'chat-model.ts'), 'export {};\n');
    expect(presentUnder(root)).toEqual(['assistant-agent/src/chat-model.ts']);
  });
});
