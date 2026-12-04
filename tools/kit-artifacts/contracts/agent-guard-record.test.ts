import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinProblems, recordProblems } from '@neburyx-kit/agent-kit/testing';
import { describe, expect, it } from 'vitest';
import { packageFolder } from './versions.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const RECORD_PATH = join(root, 'ee', 'assistant-agent', 'tool-guard-versions.json');
const here = dirname(fileURLToPath(import.meta.url));

const lockText = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
const manifestText = readFileSync(join(packageFolder('@neburyx-kit/agent-kit'), 'package.json'), 'utf8');
const record = (): Record<string, string> => (JSON.parse(readFileSync(RECORD_PATH, 'utf8')) as { versions: Record<string, string> }).versions;

describe('the framework versions the installed agent kit was proved against', () => {
  it('are pinned exactly in the installed manifest and are the versions the record and the lockfile hold', () => {
    expect(pinProblems(manifestText)).toEqual([]);
    expect(recordProblems(record(), lockText)).toEqual([]);
  });

  it('fail by package name when a pin is missing from the manifest', () => {
    const without = JSON.stringify({ ...JSON.parse(manifestText), dependencies: {}, devDependencies: {} });
    expect(pinProblems(without).map((line) => line.split(' ')[0])).toEqual(['deepagents', 'langchain', '@langchain/core']);
    expect(pinProblems(JSON.stringify({ dependencies: { deepagents: '^1.17.0', langchain: '1.6.7', '@langchain/core': '1.5.0' } }))).toEqual([expect.stringContaining('deepagents')]);
  });

  it('fail by package name when a recorded version differs from the lockfile\'s', () => {
    expect(recordProblems({ ...record(), deepagents: '0.0.1' }, lockText)).toEqual([expect.stringMatching(/^deepagents: recorded 0\.0\.1, resolved /u)]);
  });

  it('fail by package name when a package resolves to two versions', () => {
    const doubled = lockText.replace(/^packages:\n/mu, 'packages:\n\n  deepagents@9.9.9:\n    resolution: {integrity: sha512-synthetic}\n');
    expect(recordProblems(record(), doubled)).toEqual([expect.stringMatching(/^deepagents resolves to .* and .* in pnpm-lock\.yaml/u)]);
  });

  it('fail by package name when a package is missing from the lockfile', () => {
    const version = record()['langsmith'] ?? '';
    const missing = lockText.replace(`\n  langsmith@${version}:\n`, `\n  langsmith-synthetic@${version}:\n`);
    expect(missing).not.toBe(lockText);
    expect(recordProblems(record(), missing)).toEqual([expect.stringMatching(/^langsmith resolves to no version/u)]);
  });
});

describe('the imports of the folder', () => {
  const files = readdirSync(here).filter((name) => /\.(?:ts|mjs)$/u.test(name));
  const importsOf = (name: string): string[] => [...readFileSync(join(here, name), 'utf8').matchAll(/(?:from|import\s*\(?|require\()\s*(['"])([^'"]+)\1/gu)].map((match) => match[2] ?? '');

  it('name no package of the product and no folder of it: the helpers come from the pinned libraries', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const own = importsOf(name).filter((specifier) => specifier.startsWith('@neburyx/') || /(^|\/)ee\//u.test(specifier) || specifier.startsWith('../..'));
      expect(own, `${name} imports`).toEqual([]);
    }
    expect(importsOf('agent-guard.test.ts')).toEqual(expect.arrayContaining(['@neburyx-kit/agent-kit', '@neburyx-kit/agent-kit/testing', '@neburyx-kit/llm-runtime']));
  });

  it('never write the record: the update mode is not called', () => {
    for (const name of files.filter((entry) => entry !== 'agent-guard-record.test.ts')) expect(readFileSync(join(here, name), 'utf8')).not.toMatch(/updateRecord|UPDATE_TOOL_GUARD/u);
  });
});
