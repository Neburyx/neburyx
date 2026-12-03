import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TRACING_OPT_IN_VARIABLE, applyTracingSetting, clearTracingVariables, isTracingVariable, readTracingOptIn, resetTracingGuardForTest, tracingNotice } from './tracing-guard.js';

const CANARY = 'canary-secret-value-7f3a';

const OPERATOR_VARIABLES: Record<string, string> = {
  LANGSMITH_TRACING: 'true',
  LANGSMITH_API_KEY: `ls-${CANARY}`,
  LANGSMITH_ENDPOINT: 'https://tracing.example.test',
  LANGSMITH_PROJECT: 'cases',
  LANGSMITH_RUNS_ENDPOINTS: `[{"api_url":"https://${CANARY}.example.test"}]`,
  LANGCHAIN_TRACING_V2: 'true',
  LANGCHAIN_API_KEY: `lc-${CANARY}`,
  LANGCHAIN_VERBOSE: 'true',
};

/** Seeds the guard as a start would find it: the variables in the environment, cleared at load. */
const seeded = (variables: Record<string, string> = OPERATOR_VARIABLES): void => {
  clearTracingVariables({ ...variables });
};

beforeEach(resetTracingGuardForTest);
afterEach(resetTracingGuardForTest);

describe('the names the guard takes out of an environment', () => {
  it('are those of the LangSmith and LangChain stack, in any case, and nothing else', () => {
    for (const name of Object.keys(OPERATOR_VARIABLES)) expect(isTracingVariable(name)).toBe(true);
    expect(isTracingVariable('langsmith_tracing')).toBe(true);
    for (const name of ['NEBURYX_ASSISTANT_TRACING', 'PATH', 'LANGUAGE', 'LANGGRAPH_API_URL', 'MY_LANGSMITH_TRACING']) expect(isTracingVariable(name)).toBe(false);
  });

  it('are removed from the given environment and the rest is left', () => {
    const env: Record<string, string | undefined> = { ...OPERATOR_VARIABLES, KEEP: 'yes' };
    clearTracingVariables(env);
    expect(env).toEqual({ KEEP: 'yes' });
  });
});

describe('the setting', () => {
  it('keeps everything out when off and reports the names found, never a value', () => {
    seeded();
    const outcome = applyTracingSetting(false);
    expect(outcome.state).toBe('off');
    const notice = tracingNotice(outcome) ?? '';
    for (const name of Object.keys(OPERATOR_VARIABLES)) expect(notice).toContain(name);
    expect(notice).toContain(TRACING_OPT_IN_VARIABLE);
    expect(notice).not.toContain(CANARY);
    expect(notice).not.toContain('example.test');
  });

  it('says nothing when off and nothing was found', () => {
    expect(tracingNotice(applyTracingSetting(false))).toBeUndefined();
  });

  it('passes on only the supported variables when on, and names the others as ignored', () => {
    seeded();
    const outcome = applyTracingSetting(true);
    expect(outcome.state).toBe('on');
    expect(outcome.ignored).toEqual(['LANGCHAIN_API_KEY', 'LANGCHAIN_TRACING_V2', 'LANGCHAIN_VERBOSE', 'LANGSMITH_RUNS_ENDPOINTS']);
    const notice = tracingNotice(outcome) ?? '';
    expect(notice).toContain('is on');
    expect(notice).toContain('LANGCHAIN_VERBOSE');
    expect(notice).not.toContain(CANARY);
  });

  it.each([
    ['no variable', {}, ['LANGSMITH_TRACING', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT']],
    ['no endpoint (the stack would use an address or a key of a file in the home folder)', { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'k' }, ['LANGSMITH_ENDPOINT']],
    ['a tracing flag that is not true', { LANGSMITH_TRACING: 'false', LANGSMITH_API_KEY: 'k', LANGSMITH_ENDPOINT: 'https://tracing.example.test' }, ['LANGSMITH_TRACING']],
    ['only the older names', { LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_API_KEY: 'k', LANGCHAIN_ENDPOINT: 'https://tracing.example.test' }, ['LANGSMITH_TRACING', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT']],
  ])('is incomplete with %s, and sends nothing', (_name, variables, missing) => {
    seeded(variables);
    const outcome = applyTracingSetting(true);
    expect(outcome).toMatchObject({ state: 'incomplete', missing });
    expect(tracingNotice(outcome)).toContain('sends no traces');
  });

  it('reads the setting: only "on" opts in; "off", empty and blank do not; anything else is a problem that names the variable only', () => {
    expect(readTracingOptIn({ [TRACING_OPT_IN_VARIABLE]: 'on' })).toEqual({ ok: true, optIn: true });
    for (const value of ['off', '', ' ', undefined]) expect(readTracingOptIn({ [TRACING_OPT_IN_VARIABLE]: value })).toEqual({ ok: true, optIn: false });
    expect(readTracingOptIn({ [TRACING_OPT_IN_VARIABLE]: `true-${CANARY}` })).toEqual({ ok: false, problem: `${TRACING_OPT_IN_VARIABLE} must be on or off` });
  });
});

// importing the built package loads the whole LangChain stack, and the old test, which started three processes, took over 5 s on a busy runner (CI run 47025828532, beside the tests of every other package); one fresh process makes every check below, and the timeout is for it
describe('the package loaded in a fresh process whose environment turns tracing on', { timeout: 30_000 }, () => {
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const names = 'Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/i.test(name))';
  const probe = `
    import { spawnSync } from 'node:child_process';
    const snapshot = () => ({ tracing: ${names}, keys: Object.keys(process.env).sort(), entries: Object.entries(process.env).sort(), spread: Object.keys({ ...process.env }).sort(), spreadEntries: Object.entries({ ...process.env }).sort(), inOperator: 'KEEP_ME' in process.env, own: Object.hasOwn(process.env, 'KEEP_ME'), read: process.env.KEEP_ME, key: process.env.LANGSMITH_API_KEY ?? null });
    const raw = snapshot();
    await import(${JSON.stringify(entry)});
    const guarded = snapshot();
    const rest = (list) => list.filter((item) => !/^(LANGSMITH|LANGCHAIN)_/i.test(Array.isArray(item) ? item[0] : item));
    process.env.NEW_ONE = '1';
    Object.assign(process.env, { NEW_TWO: '2' });
    process.env.KEEP_ME = 'changed';
    delete process.env.NEW_TWO;
    const child = JSON.parse(spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(process.env))'], { encoding: 'utf8' }).stdout);
    console.log(JSON.stringify({
      before: raw.tracing,
      imported: { tracing: guarded.tracing, key: guarded.key, copy: guarded.spread.filter((name) => /^(LANGSMITH|LANGCHAIN)_/i.test(name)) },
      others: { keys: JSON.stringify(rest(raw.keys)) === JSON.stringify(guarded.keys), entries: JSON.stringify(rest(raw.entries)) === JSON.stringify(guarded.entries), spread: JSON.stringify(guarded.spread) === JSON.stringify(guarded.keys), spreadValues: JSON.stringify(guarded.spreadEntries) === JSON.stringify(guarded.entries), inOperator: guarded.inOperator, own: guarded.own, read: guarded.read, written: process.env.NEW_ONE, assigned: process.env.NEW_TWO ?? null, changed: process.env.KEEP_ME },
      child: { KEEP_ME: child.KEEP_ME, NEW_ONE: child.NEW_ONE, NEW_TWO: child.NEW_TWO ?? null, path: child.PATH !== undefined, tracing: Object.keys(child).filter((name) => /^(LANGSMITH|LANGCHAIN)_/i.test(name)) },
    }));
  `;
  interface Reported {
    readonly before: string[];
    readonly imported: { readonly tracing: string[]; readonly key: unknown; readonly copy: string[] };
    readonly others: Record<string, unknown>;
    readonly child: Record<string, unknown>;
  }
  let result: Reported | undefined;
  const fresh = () => {
    if (result !== undefined) return result;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { env: { PATH: process.env['PATH'] ?? '', KEEP_ME: 'kept', OTHER_ONE: 'o', ...OPERATOR_VARIABLES }, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    // the output of the probe above, whose shape is written there
    result = JSON.parse(run.stdout) as Reported;
    return result;
  };

  it('has none of the variables as soon as the package is imported, in the process, a copy of its environment and a child process', () => {
    const seen = fresh();
    expect(seen.before).toEqual(expect.arrayContaining(['LANGSMITH_API_KEY', 'LANGCHAIN_TRACING_V2']));
    expect(seen.imported).toEqual({ tracing: [], key: null, copy: [] });
    expect(seen.child['tracing']).toEqual([]);
  });

  it('changes nothing for any other variable: read, write, delete, enumerate, spread, assign and what a child process inherits are as without the guard', () => {
    const seen = fresh();
    expect(seen.others).toEqual({ keys: true, entries: true, spread: true, spreadValues: true, inOperator: true, own: true, read: 'kept', written: '1', assigned: null, changed: 'changed' });
    expect(seen.child).toEqual({ KEEP_ME: 'changed', NEW_ONE: '1', NEW_TWO: null, path: true, tracing: [] });
  });
});
