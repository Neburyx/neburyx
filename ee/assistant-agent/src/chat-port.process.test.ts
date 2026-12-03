import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CANARY = 'canary-secret-value-5c1d';
const OPERATOR: Record<string, string> = {
  LANGSMITH_TRACING: 'true',
  LANGSMITH_API_KEY: `ls-${CANARY}`,
  LANGSMITH_ENDPOINT: 'https://tracing.example.test',
  LANGCHAIN_VERBOSE: 'true',
};

const packageFolder = fileURLToPath(new URL('..', import.meta.url));
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const names = "Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/i.test(name)).sort()";
const probe = `
  const before = ${names};
  const agent = await import(${JSON.stringify(entry)});
  const runtime = await import('@neburyx/ee-ai-runtime');
  const afterImport = ${names};
  const make = () => agent.createAuditedChatModel({
    configuration: { model: 'm', key: { kind: 'env', name: 'THE_KEY' }, cache: { enabled: false, ttl: '5m' }, limits: { timeoutMs: 1000, maxRetries: 0, maxTokens: 10, effort: 'low' } },
    env: { THE_KEY: 'a-synthetic-key' },
    baseUrl: 'http://127.0.0.1:9',
    audit: runtime.createProductAuditAdapter({ sink: { record: async () => undefined } }),
    hook: { context: () => ({ action: 'a', actorId: 'p', actorRole: 'investigator', traceId: 't' }), promptId: 'p', promptVersion: 1, modelRef: 'm' },
  });
  Object.assign(process.env, ${JSON.stringify(OPERATOR)});
  const setAfterImport = ${names};
  await make();
  const afterModel = ${names};
  Object.assign(process.env, ${JSON.stringify(OPERATOR)});
  agent.applyTracingSetting(true);
  const optedIn = ${names};
  await make();
  const optedInAfterModel = ${names};
  console.log(JSON.stringify({ before, afterImport, setAfterImport, afterModel, optedIn, optedInAfterModel }));
`;

const reported = z.object({ before: z.array(z.string()), afterImport: z.array(z.string()), setAfterImport: z.array(z.string()), afterModel: z.array(z.string()), optedIn: z.array(z.string()), optedInAfterModel: z.array(z.string()) });

describe('the audited chat model in a fresh process whose environment turns tracing on', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: packageFolder, env: { PATH: process.env['PATH'] ?? '', ...OPERATOR }, encoding: 'utf8' });

  it('runs clean', () => {
    expect(run.stderr).toBe('');
    expect(run.stdout).not.toContain(CANARY);
  });

  it('has none of the variables once the package is imported, and none after a model is made with variables set again after the import', () => {
    const seen = reported.parse(JSON.parse(run.stdout));
    expect(seen.before).toEqual(['LANGCHAIN_VERBOSE', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
    expect(seen.afterImport).toEqual([]);
    expect(seen.setAfterImport).toEqual(['LANGCHAIN_VERBOSE', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
    expect(seen.afterModel).toEqual([]);
  });

  it('keeps the supported variables of the opt-in through the making of a model, and drops the others', () => {
    const seen = reported.parse(JSON.parse(run.stdout));
    expect(seen.optedIn).toEqual(['LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
    expect(seen.optedInAfterModel).toEqual(['LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_TRACING']);
  });
});
