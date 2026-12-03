import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const OPERATOR: Record<string, string> = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'ls-a-synthetic-value', LANGSMITH_ENDPOINT: 'https://tracing.example.test', LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_VERBOSE: 'true' };
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));

// A hook puts a snapshot of the tracing variables at the start of the body of every module of the LangChain packages, so it records what the environment held when the first of them was evaluated (evaluation, not loading, which comes first for the whole graph).
const probe = `
  import { registerHooks } from 'node:module';
  const names = () => Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/i.test(name)).sort();
  globalThis.__snapshots = [];
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (result.format !== 'module' || !/[\\\\/]node_modules[\\\\/].*@langchain[\\\\/]/.test(url.replaceAll('%2F', '/')) || result.source == null) return result;
      return { ...result, source: 'globalThis.__snapshots.push(Object.keys(process.env).filter((n) => /^(LANGSMITH|LANGCHAIN)_/i.test(n)).sort());\\n' + result.source.toString() };
    },
  });
  const before = names();
  await import(${JSON.stringify(entry)});
  console.log(JSON.stringify({ before, evaluated: globalThis.__snapshots.length, first: globalThis.__snapshots[0] ?? null, afterImport: names() }));
`;

describe('importing the runtime package alone, in a fresh process whose environment turns tracing on', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { env: { PATH: process.env['PATH'] ?? '', ...OPERATOR }, encoding: 'utf8' });
  // the output of the probe above, whose shape is written there
  const seen = (): { before: string[]; evaluated: number; first: string[] | null; afterImport: string[] } => JSON.parse(run.stdout) as { before: string[]; evaluated: number; first: string[] | null; afterImport: string[] };

  it('runs clean and does load the LangChain packages, so the check below is not empty', () => {
    expect(run.stderr).toBe('');
    expect(seen().before).toEqual(['LANGCHAIN_TRACING_V2', 'LANGCHAIN_VERBOSE', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
    expect(seen().evaluated).toBeGreaterThan(0);
  });

  it('has no tracing variable when the first module of a LangChain package is evaluated, and none afterwards', () => {
    expect(seen().first).toEqual([]);
    expect(seen().afterImport).toEqual([]);
  });
});
