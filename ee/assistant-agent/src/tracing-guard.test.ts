import http from 'node:http';
import https from 'node:https';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { TRACING_OPT_IN_VARIABLE, applyTracingSetting, clearTracingVariables, isTracingVariable, readTracingOptIn, resetTracingGuardForTest, tracingNotice } from './tracing-guard.js';

/** A value that must appear nowhere in what the guard reports or sends. */
const CANARY = 'canary-secret-value-7f3a';

const OPERATOR_VARIABLES: Record<string, string> = {
  LANGSMITH_TRACING: 'true',
  LANGSMITH_API_KEY: `ls-${CANARY}`,
  LANGSMITH_ENDPOINT: 'https://api.smith.langchain.com',
  LANGSMITH_PROJECT: 'cases',
  LANGCHAIN_TRACING_V2: 'true',
  LANGCHAIN_TRACING: 'true',
  LANGCHAIN_API_KEY: `lc-${CANARY}`,
  LANGCHAIN_ENDPOINT: 'https://api.smith.langchain.com',
  LANGCHAIN_PROJECT: 'cases',
  LANGCHAIN_CALLBACKS_BACKGROUND: 'false',
};

describe('the names the guard takes out of an environment', () => {
  it('are those of the LangSmith and LangChain tracing stack, in any case, and nothing else', () => {
    for (const name of Object.keys(OPERATOR_VARIABLES)) expect(isTracingVariable(name)).toBe(true);
    expect(isTracingVariable('langsmith_tracing')).toBe(true);
    for (const name of ['NEBURYX_ASSISTANT_TRACING', 'PATH', 'LANGUAGE', 'LANGGRAPH_API_URL', 'MY_LANGSMITH_TRACING']) expect(isTracingVariable(name)).toBe(false);
  });
});

describe('clearing and applying the setting on an environment', () => {
  beforeEach(resetTracingGuardForTest);
  afterEach(resetTracingGuardForTest);

  it('removes every tracing variable, leaves the rest and reports names only', () => {
    const env: Record<string, string | undefined> = { ...OPERATOR_VARIABLES, KEEP: 'yes' };
    const taken = clearTracingVariables(env);
    expect([...taken].sort()).toEqual(Object.keys(OPERATOR_VARIABLES).sort());
    expect(env).toEqual({ KEEP: 'yes' });
    const outcome = applyTracingSetting(false, env);
    expect(outcome.enabled).toBe(false);
    const notice = tracingNotice(outcome) ?? '';
    expect(notice).toContain('LANGSMITH_API_KEY');
    expect(notice).toContain(TRACING_OPT_IN_VARIABLE);
    expect(notice).not.toContain(CANARY);
    expect(notice).not.toContain('api.smith');
  });

  it('keeps them out on every later call while the setting is off, including one set after the load', () => {
    const env: Record<string, string | undefined> = {};
    applyTracingSetting(false, env);
    env['LANGSMITH_TRACING'] = 'true';
    clearTracingVariables(env);
    expect(env).toEqual({});
  });

  it('puts the operator\'s variables back only when the setting is on, and says so by name', () => {
    const env: Record<string, string | undefined> = { ...OPERATOR_VARIABLES };
    clearTracingVariables(env);
    const outcome = applyTracingSetting(true, env);
    expect(outcome.enabled).toBe(true);
    expect(env['LANGSMITH_TRACING']).toBe('true');
    expect(clearTracingVariables(env)).toEqual([]);
    expect(env['LANGSMITH_TRACING']).toBe('true');
    expect(tracingNotice(outcome)).toContain('is on');
    expect(tracingNotice(outcome)).not.toContain(CANARY);
    // switched off again by a later configuration
    applyTracingSetting(false, env);
    expect(env).toEqual({});
  });

  it('is not enabled by the setting alone: with no variable of the operator there is nothing to send with', () => {
    const outcome = applyTracingSetting(true, {});
    expect(outcome.enabled).toBe(false);
    expect(tracingNotice(outcome)).toBeUndefined();
  });

  it('reads the setting: only "on" opts in; "off", empty and unset do not; anything else is a problem that names the variable only', () => {
    expect(readTracingOptIn({ [TRACING_OPT_IN_VARIABLE]: 'on' })).toEqual({ ok: true, optIn: true });
    for (const value of ['off', '', ' ', undefined]) expect(readTracingOptIn({ [TRACING_OPT_IN_VARIABLE]: value })).toEqual({ ok: true, optIn: false });
    expect(readTracingOptIn({ [TRACING_OPT_IN_VARIABLE]: `true-${CANARY}` })).toEqual({ ok: false, problem: `${TRACING_OPT_IN_VARIABLE} must be on or off` });
  });
});

describe('an assistant turn in a process whose environment turns tracing on', () => {
  const requests: string[] = [];
  const saved = { ...process.env };

  const urlOf = (input: unknown): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : typeof input === 'object' && input !== null && 'url' in input ? String((input as { url: unknown }).url) : String(input));

  beforeEach(() => {
    requests.length = 0;
    for (const name of Object.keys(process.env)) if (isTracingVariable(name)) delete process.env[name];
    Object.assign(process.env, OPERATOR_VARIABLES);
    vi.stubGlobal('fetch', (input: unknown) => {
      requests.push(urlOf(input));
      return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    // the other doors an HTTP client of the stack could use; each records the host and refuses
    for (const module of [http, https]) {
      vi.spyOn(module, 'request').mockImplementation(((...args: unknown[]) => {
        const first = args[0];
        requests.push(typeof first === 'string' || first instanceof URL ? String(first) : `${(first as { hostname?: string }).hostname ?? (first as { host?: string }).host ?? ''}`);
        throw new Error('no network in this test');
      }) as typeof module.request);
    }
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const name of Object.keys(process.env)) if (isTracingVariable(name)) delete process.env[name];
    Object.assign(process.env, saved);
  });

  /** One run of the real agent loop over a scripted model, with the packages loaded fresh (as at a start) after the environment was set. */
  async function runTurn(): Promise<string[]> {
    const { runAgent } = await import('./index.js');
    const { AIMessage, fakeModel } = await import('./testing.js');
    const { awaitAllCallbacks } = await import('@langchain/core/callbacks/promises');
    const log: string[] = [];
    const model = fakeModel().respond(new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { text: 'x' }, id: 'c1' }] })).respond(new AIMessage('Done.'));
    await runAgent({
      model,
      system: 'rules',
      user: 'the question about the case',
      tools: [{ name: 'answer', description: 'Gives the answer.', schema: z.object({ text: z.string() }), run: (args) => { log.push(String(args['text'])); return Promise.resolve('Checked.'); } }],
      control: { stop: false, calls: 0, extra: 0, answerOnly: false },
      maxCalls: 3,
      finalTool: 'answer',
      signal: new AbortController().signal,
    });
    await awaitAllCallbacks();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return log;
  }

  const toTracingHost = (): string[] => requests.filter((url) => /smith\.langchain|langchain\.com|langsmith/iu.test(url));

  it('sends no request to a LangSmith or LangChain host, though the variables were set before the packages were loaded', async () => {
    expect(await runTurn()).toEqual(['x']);
    expect(toTracingHost()).toEqual([]);
    expect(requests).toEqual([]);
    expect(Object.keys(process.env).filter(isTracingVariable)).toEqual([]);
  });

  it('sends none either when the variables are set after the packages were loaded', async () => {
    for (const name of Object.keys(process.env)) if (isTracingVariable(name)) delete process.env[name];
    await import('./index.js');
    Object.assign(process.env, OPERATOR_VARIABLES);
    expect(await runTurn()).toEqual(['x']);
    expect(requests).toEqual([]);
  });

  it('sends traces when, and only when, the setting is on and the operator\'s variables are set (the same rig sees the request)', async () => {
    const { applyTracingSetting: apply } = await import('./index.js');
    apply(true);
    expect(process.env['LANGSMITH_TRACING']).toBe('true');
    await runTurn();
    expect(toTracingHost().length).toBeGreaterThan(0);
  });

  it('does not send them with the setting on and no variable of the operator\'s', async () => {
    for (const name of Object.keys(process.env)) if (isTracingVariable(name)) delete process.env[name];
    const { applyTracingSetting: apply } = await import('./index.js');
    apply(true);
    await runTurn();
    expect(requests).toEqual([]);
  });
});
