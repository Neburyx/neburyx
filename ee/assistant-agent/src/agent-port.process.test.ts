import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CANARY = 'canary-secret-value-7e2a';
const OPERATOR: Record<string, string> = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: `ls-${CANARY}`, LANGSMITH_ENDPOINT: 'http://127.0.0.1:9', LANGSMITH_PROJECT: 'a-project', LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_VERBOSE: 'true' };
const SUPPORTED = ['LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_PROJECT', 'LANGSMITH_TRACING'];

const packageFolder = fileURLToPath(new URL('..', import.meta.url));
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const names = "Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/i.test(name)).sort()";

// The hook records the tracing variables at the start of the body of every module of the LangChain packages, so that `firstEvaluated` is what the environment held when the first of them was evaluated.
// The turn runs the library's loop through the product's `runAgent`, on a scripted model: a tool records what the environment holds while it runs, and the environment is read again after the turn.
const probe = (setting: 'off' | 'on', variables: Readonly<Record<string, string>>, when: 'before' | 'after'): string => `
  import { registerHooks } from 'node:module';
  globalThis.__snapshots = [];
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (result.format !== 'module' || !/[\\\\/]node_modules[\\\\/].*@langchain[\\\\/]/.test(url.replaceAll('%2F', '/')) || result.source == null) return result;
      return { ...result, source: 'globalThis.__snapshots.push(Object.keys(process.env).filter((n) => /^(LANGSMITH|LANGCHAIN)_/i.test(n)).sort());\\n' + result.source.toString() };
    },
  });
  const variables = ${JSON.stringify(variables)};
  const before = ${names};
  const agent = await import(${JSON.stringify(entry)});
  const { fakeModel } = await import('@langchain/core/testing');
  const { AIMessage } = await import('@langchain/core/messages');
  const { z } = await import('zod');
  const firstEvaluated = globalThis.__snapshots[0] ?? null;
  const afterImport = ${names};
  if (${JSON.stringify(when)} === 'before') Object.assign(process.env, variables);
  agent.applyTracingSetting(${setting === 'on'});
  if (${JSON.stringify(when)} === 'after') Object.assign(process.env, variables);
  const inTool = [];
  const read = { name: 'read', description: 'Reads.', schema: z.object({}), run: async () => { inTool.push(${names}); return 'one'; } };
  const answer = { name: 'answer', description: 'Answers.', schema: z.object({ text: z.string() }), run: async () => { inTool.push(${names}); return 'Checked.'; } };
  const atFirstCall = [];
  const model = fakeModel().respond(() => { atFirstCall.push(${names}); return new AIMessage({ content: '', tool_calls: [{ name: 'read', args: {}, id: 'first-call' }] }); }).respondWithTools([{ name: 'answer', args: { text: 'x' } }]).respond(new AIMessage('Done.'));
  const control = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
  const run = await agent.runAgent({ model, system: 's', user: 'u', tools: [read, answer], control, maxCalls: 5, finalTool: 'answer', signal: new AbortController().signal });
  const afterTurn = ${names};
  console.log(JSON.stringify({ before, afterImport, firstEvaluated, atFirstCall, inTool, afterTurn, called: run.called.map((entry) => entry.name) }));
  // an opted-in tracing client keeps retrying its unreachable endpoint after the turn: the probe ends here
  process.exit(0);
`;

const reported = z.object({ before: z.array(z.string()), afterImport: z.array(z.string()), firstEvaluated: z.array(z.string()).nullable(), atFirstCall: z.array(z.array(z.string())), inTool: z.array(z.array(z.string())), afterTurn: z.array(z.string()), called: z.array(z.string()) });

const runProbe = (setting: 'off' | 'on', variables: Readonly<Record<string, string>>, when: 'before' | 'after' = 'before', environment: Readonly<Record<string, string>> = OPERATOR) => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe(setting, variables, when)], { cwd: packageFolder, env: { PATH: process.env['PATH'] ?? '', ...environment }, encoding: 'utf8', timeout: 30_000 });
  return { run, seen: () => reported.parse(JSON.parse(run.stdout)) };
};

describe('a turn of the library loop through runAgent, in a fresh process whose environment turns tracing on', () => {
  it('has no tracing variable when the first module of a LangChain package is evaluated, and none in a tool or after the turn, when the operator did not opt in', () => {
    const { run, seen } = runProbe('off', {});
    expect(run.status).toBe(0);
    expect(run.stderr).toBe('');
    expect(run.stdout).not.toContain(CANARY);
    expect(seen().before).toEqual(['LANGCHAIN_TRACING_V2', 'LANGCHAIN_VERBOSE', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_PROJECT', 'LANGSMITH_TRACING']);
    expect(seen().firstEvaluated).toEqual([]);
    expect(seen().afterImport).toEqual([]);
    expect(seen().called).toEqual(['read', 'answer']);
    expect(seen().atFirstCall).toEqual([[]]);
    expect(seen().inTool).toEqual([[], []]);
    expect(seen().afterTurn).toEqual([]);
  });

  it('removes a variable set after the import when the operator did not opt in, before any tool runs', () => {
    const { seen } = runProbe('off', OPERATOR, 'after');
    expect(seen().atFirstCall).toEqual([[]]);
    expect(seen().called).toEqual(['read', 'answer']);
    expect(seen().inTool).toEqual([[], []]);
    expect(seen().afterTurn).toEqual([]);
  });

  it('keeps the supported variables of the opt-in through the library loop, in the tools and after the turn, and never the others', () => {
    for (const when of ['before', 'after'] as const) {
      const { seen } = runProbe('on', OPERATOR, when);
      expect(seen().firstEvaluated).toEqual([]);
      expect(seen().atFirstCall).toEqual([SUPPORTED]);
      expect(seen().called).toEqual(['read', 'answer']);
      expect(seen().inTool).toEqual([SUPPORTED, SUPPORTED]);
      expect(seen().afterTurn).toEqual(SUPPORTED);
    }
  });

  it('passes on the required variables only, without the project, when the operator set none', () => {
    const { LANGSMITH_PROJECT: _project, ...withoutProject } = OPERATOR;
    const { seen } = runProbe('on', {}, 'before', withoutProject);
    expect(seen().atFirstCall).toEqual([SUPPORTED.filter((name) => name !== 'LANGSMITH_PROJECT')]);
  });

  it('removes every variable when the opt-in is on but a required one is missing (the endpoint): the same as the product guard alone', () => {
    const { LANGSMITH_ENDPOINT: _endpoint, ...incomplete } = OPERATOR;
    const { seen } = runProbe('on', {}, 'before', incomplete);
    expect(seen().atFirstCall).toEqual([[]]);
    expect(seen().inTool).toEqual([[], []]);
    expect(seen().afterTurn).toEqual([]);
  });
});
