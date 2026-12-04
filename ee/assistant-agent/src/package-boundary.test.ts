import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const sourceFolder = fileURLToPath(new URL('.', import.meta.url));
const manifest = JSON.parse(readFileSync(join(sourceFolder, '..', 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
const production = (): { name: string; text: string }[] =>
  readdirSync(sourceFolder)
    .filter((name) => name.endsWith('.ts') && !name.includes('.test.'))
    .map((name) => ({ name, text: readFileSync(join(sourceFolder, name), 'utf8') }));
const importsOf = (text: string): string[] => [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');

describe('the chat model of the assistant package', () => {
  it('is made by the libraries: the package declares them, and holds no copy of the audited chat wrapper, the chat constructors or the call recorder', () => {
    expect(Object.keys(manifest.dependencies).filter((name) => name.startsWith('@neburyx-kit/')).sort()).toEqual(['@neburyx-kit/agent-kit', '@neburyx-kit/contracts', '@neburyx-kit/llm-providers', '@neburyx-kit/llm-runtime']);
    for (const gone of ['chat-model.ts', 'audited-model.ts']) expect(existsSync(join(sourceFolder, gone))).toBe(false);
  });

  it('lists no client library of a provider other than the framework packages the libraries build on', () => {
    expect(Object.keys(manifest.dependencies)).not.toContain('@anthropic-ai/sdk');
    expect(Object.keys(manifest.dependencies)).not.toContain('openai');
  });

  it('imports from the ee packages only the model runtime of the product, and from no file outside its own folder', () => {
    for (const { name, text } of production()) {
      for (const specifier of importsOf(text)) {
        if (specifier.startsWith('@neburyx/ee-')) expect(specifier, name).toBe('@neburyx/ee-ai-runtime');
        expect(specifier.startsWith('../'), `${name} imports ${specifier}`).toBe(false);
      }
    }
  });

  it('loads the tracing guard first in every module that reaches the framework or the libraries', () => {
    const reaching = production().filter(({ text }) => importsOf(text).some((specifier) => /^(@langchain\/|langchain$|deepagents$|@neburyx-kit\/(llm-|agent-))/.test(specifier)));
    expect(reaching.map(({ name }) => name).sort()).toEqual(expect.arrayContaining(['agent-port.ts', 'chat-port.ts', 'index.ts']));
    for (const { name, text } of reaching) {
      if (name === 'tracing-guard.ts') continue;
      expect(importsOf(text)[0], name).toBe('./tracing-guard-load.js');
    }
  });

  it('holds no copy of the agent loop, no test entry of its own and no export of one, and no module of `ee/` holds a file of those names: the library has them', () => {
    const eeFolder = join(sourceFolder, '..', '..');
    const sourceOf = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sourceOf(join(folder, entry.name)) : [entry.name]));
    const named = readdirSync(eeFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(eeFolder, entry.name, 'src'))).flatMap((entry) => sourceOf(join(eeFolder, entry.name, 'src')).filter((file) => ['agent-run.ts', 'agent-run.test.ts'].includes(file)).map((file) => `${entry.name}/${file}`));
    expect(named).toEqual([]);
    for (const gone of ['agent-run.ts', 'agent-run.test.ts', 'testing.ts']) expect(existsSync(join(sourceFolder, gone))).toBe(false);
    expect(Object.keys((JSON.parse(readFileSync(join(sourceFolder, '..', 'package.json'), 'utf8')) as { exports: Record<string, unknown> }).exports)).toEqual(['.']);
  });

  it('runs the library loop behind one thin module that hands it the operator\'s tracing opt-in: the loop is imported from the library, never written here', () => {
    const port = readFileSync(join(sourceFolder, 'agent-port.ts'), 'utf8');
    expect(importsOf(port)).toContain('@neburyx-kit/agent-kit');
    expect(port).not.toMatch(/createDeepAgent|createMiddleware|wrapModelCall/);
  });
});
