import { ANALYSIS_DEFAULT_WORKERS, ANALYSIS_LIMIT_CEILINGS, ANALYSIS_LIMIT_DEFAULTS, AnalysisRunnerConflictError, AnalysisSettingError } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { ANALYSIS_POLICY, ANALYSIS_SETTING_NAMES, ANALYSIS_WORKERS_CEILING, ASSISTANT_VARIABLES, analysisRunnerOf, DEFAULTS, RANGES, readAssistantSettings, rowsAllowed } from './settings.js';

const ANALYSIS = { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: ANALYSIS_DEFAULT_WORKERS };

const read = (env: Record<string, string | undefined> = {}) => readAssistantSettings(env);
const settingsOf = (env: Record<string, string | undefined> = {}) => {
  const result = read(env);
  if (!result.ok) throw new Error(result.problems.join('; '));
  return result.settings;
};

describe('the default of the input limit', () => {
  it('is about a third above the largest call of the trial\'s thread (about 34,000 estimated tokens) and stays under the ceiling', () => {
    expect(DEFAULTS.maxInputTokens).toBeGreaterThanOrEqual(34_000 * 1.3);
    expect(DEFAULTS.maxInputTokens).toBeLessThanOrEqual(RANGES.maxInputTokens.max);
  });
});

describe('the assistant settings by environment', () => {
  it('have the default of each setting when none is given', () => {
    expect(settingsOf()).toEqual({ model: 'claude-sonnet-5-5', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 7, maxSteps: 4, maxPages: 5, maxReferences: 100, screeningComparisons: 1_000_000, screeningMatches: 10, concurrentReads: 1, analysis: ANALYSIS, contextTurns: 3, contextText: true, maxMessageWords: 1000, maxInputTokens: 45_000, maxOutputTokens: 4000, runRetentionDays: 30, threadRetention: 'close', threadReadTurns: 100 });
  });

  it('take a value of every setting, and treat an empty value as not given', () => {
    const settings = settingsOf({
      [ASSISTANT_VARIABLES.model]: 'claude-haiku-5-5',
      [ASSISTANT_VARIABLES.timeoutMs]: '30000',
      [ASSISTANT_VARIABLES.totalTimeoutMs]: '90000',
      [ASSISTANT_VARIABLES.maxCalls]: '3',
      [ASSISTANT_VARIABLES.maxSteps]: '2',
      [ASSISTANT_VARIABLES.maxRows]: '40',
      [ASSISTANT_VARIABLES.contextTurns]: '5',
      [ASSISTANT_VARIABLES.contextText]: 'true',
      [ASSISTANT_VARIABLES.maxMessageWords]: '500',
      [ASSISTANT_VARIABLES.maxInputTokens]: '10000',
      [ASSISTANT_VARIABLES.maxOutputTokens]: '2000',
      [ASSISTANT_VARIABLES.runRetentionDays]: '7',
      [ASSISTANT_VARIABLES.threadReadTurns]: '20',
    });
    expect(settings).toEqual({ model: 'claude-haiku-5-5', timeoutMs: 30_000, totalTimeoutMs: 90_000, maxCalls: 3, maxSteps: 2, maxPages: 5, maxReferences: 100, screeningComparisons: 1_000_000, screeningMatches: 10, concurrentReads: 1, analysis: ANALYSIS, maxRows: 40, contextTurns: 5, contextText: true, maxMessageWords: 500, maxInputTokens: 10_000, maxOutputTokens: 2000, runRetentionDays: 7, threadRetention: 'close', threadReadTurns: 20 });
    expect(settingsOf({ [ASSISTANT_VARIABLES.maxCalls]: '' }).maxCalls).toBe(7);
  });

  it.each([
    ['maxCalls', 10],
    ['maxSteps', 8],
    ['contextTurns', 6],
    ['maxMessageWords', 3000],
    ['maxInputTokens', 100_000],
    ['maxOutputTokens', 32_000],
    ['totalTimeoutMs', 600_000],
  ] as const)('accept the ceiling of %s and refuse one above it, naming the setting and never the value', (key, ceiling) => {
    const name = ASSISTANT_VARIABLES[key];
    expect(read({ [name]: String(ceiling) }).ok).toBe(true);
    const over = read({ [name]: String(ceiling + 1) });
    expect(over.ok).toBe(false);
    expect(over.ok ? '' : over.problems.join(' ')).toContain(name);
    expect(JSON.stringify(over)).not.toContain(String(ceiling + 1));
  });

  it('turn the text of the thread on by default: absent and empty are on, `false` is off, and any other value is refused, naming the setting and never the value', () => {
    for (const on of [undefined, '', 'true']) expect(settingsOf({ [ASSISTANT_VARIABLES.contextText]: on }).contextText).toBe(true);
    expect(settingsOf({ [ASSISTANT_VARIABLES.contextText]: 'false' }).contextText).toBe(false);
    for (const value of ['yes', '1', 'TRUE', ' true', 'on']) {
      const result = read({ [ASSISTANT_VARIABLES.contextText]: value });
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.problems.join(' ')).toContain(ASSISTANT_VARIABLES.contextText);
      expect(JSON.stringify(result)).not.toContain(`"${value}"`);
    }
  });

  it.each(['0', '-1', '1.5', 'many', ' 3', '3 '])('refuse %j for a whole-number setting, naming it', (value) => {
    const result = read({ [ASSISTANT_VARIABLES.maxSteps]: value });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.problems.join(' ')).toContain(ASSISTANT_VARIABLES.maxSteps);
  });

  it('refuse a rows figure that is not a positive whole number, and accept any positive one', () => {
    expect(read({ [ASSISTANT_VARIABLES.maxRows]: '0' }).ok).toBe(false);
    expect(read({ [ASSISTANT_VARIABLES.maxRows]: 'x' }).ok).toBe(false);
    expect(read({ [ASSISTANT_VARIABLES.maxRows]: '1000000' }).ok).toBe(true);
  });

  it('refuse a per-call timeout above the total of the turn, naming the per-call setting', () => {
    const result = read({ [ASSISTANT_VARIABLES.timeoutMs]: '120000', [ASSISTANT_VARIABLES.totalTimeoutMs]: '60000' });
    expect(result).toEqual({ ok: false, problems: [`${ASSISTANT_VARIABLES.timeoutMs} must not be above ${ASSISTANT_VARIABLES.totalTimeoutMs}`] });
  });

  it('report every problem at once, never a value', () => {
    const result = read({ [ASSISTANT_VARIABLES.maxCalls]: 'SENTINEL-ONE', [ASSISTANT_VARIABLES.maxSteps]: 'SENTINEL-TWO' });
    expect(result.ok ? [] : result.problems).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });

  it('give one frozen object that no caller can change', () => {
    const settings = settingsOf();
    expect(Object.isFrozen(settings)).toBe(true);
  });
});

describe('the rows a turn may read', () => {
  it('are the source\'s page limit times the steps, and lower only when the operator says so', () => {
    expect(rowsAllowed(settingsOf(), 50)).toBe(200);
    expect(rowsAllowed(settingsOf({ [ASSISTANT_VARIABLES.maxRows]: '120' }), 50)).toBe(120);
    expect(rowsAllowed(settingsOf({ [ASSISTANT_VARIABLES.maxRows]: '5000' }), 50)).toBe(200);
    expect(rowsAllowed(settingsOf({ [ASSISTANT_VARIABLES.maxSteps]: '2' }), 25)).toBe(50);
  });
});

describe('the retention of the stored turn runs', () => {
  it('is 30 days when not given, and a positive whole number when given', () => {
    expect(settingsOf().runRetentionDays).toBe(30);
    expect(settingsOf({ [ASSISTANT_VARIABLES.runRetentionDays]: '1' }).runRetentionDays).toBe(1);
    expect(settingsOf({ [ASSISTANT_VARIABLES.runRetentionDays]: '' }).runRetentionDays).toBe(30);
  });

  it.each(['0', '-1', '1.5', '30d', 'abc', '99999999999999999999'])('stops the start for %s and names the setting, not the value', (value) => {
    const result = read({ [ASSISTANT_VARIABLES.runRetentionDays]: value });
    expect(result).toEqual({ ok: false, problems: [`${ASSISTANT_VARIABLES.runRetentionDays} must be a positive whole number`] });
  });
});

describe('the retention of the threads', () => {
  it('is `close` when not given, and when given as close', () => {
    expect(settingsOf().threadRetention).toBe('close');
    expect(settingsOf({ [ASSISTANT_VARIABLES.threadRetention]: 'close' }).threadRetention).toBe('close');
    expect(settingsOf({ [ASSISTANT_VARIABLES.threadRetention]: '' }).threadRetention).toBe('close');
    expect(settingsOf({ [ASSISTANT_VARIABLES.threadRetention]: 'keep' }).threadRetention).toBe('keep');
  });

  it.each(['forever', '30', 'Close', 'close '])('stops the start for %s and names the setting, not the value', (value) => {
    expect(read({ [ASSISTANT_VARIABLES.threadRetention]: value })).toEqual({ ok: false, problems: [`${ASSISTANT_VARIABLES.threadRetention} must be close or keep`] });
  });
});

describe('how many turns of a thread one read gives', () => {
  it('is 100 when not given, and a whole number from 1 to 500 when given', () => {
    expect(settingsOf().threadReadTurns).toBe(100);
    expect(settingsOf({ [ASSISTANT_VARIABLES.threadReadTurns]: '1' }).threadReadTurns).toBe(1);
    expect(settingsOf({ [ASSISTANT_VARIABLES.threadReadTurns]: '500' }).threadReadTurns).toBe(500);
  });

  it.each(['0', '501', '-1', '1.5', 'many'])('stops the start for %s and names the setting, not the value', (value) => {
    const result = read({ [ASSISTANT_VARIABLES.threadReadTurns]: value });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain(ASSISTANT_VARIABLES.threadReadTurns);
    expect(JSON.stringify(result)).not.toContain(`"${value}"`);
  });
});

describe('the screening bounds', () => {
  it('default to the library\'s one-run budget and the frame\'s cap of ten matches, and are enforced in code, not by a prompt', () => {
    expect(DEFAULTS.screeningComparisons).toBe(1_000_000);
    expect(DEFAULTS.screeningMatches).toBe(10);
    expect(RANGES.screeningComparisons).toEqual({ min: 1, max: 50_000_000 });
    expect(RANGES.screeningMatches).toEqual({ min: 1, max: 100 });
  });

  it('take a value inside the range and refuse one outside it, naming the variable and never the value', () => {
    expect(settingsOf({ [ASSISTANT_VARIABLES.screeningComparisons]: '5000', [ASSISTANT_VARIABLES.screeningMatches]: '25' })).toMatchObject({ screeningComparisons: 5000, screeningMatches: 25 });
    for (const [variable, value] of [[ASSISTANT_VARIABLES.screeningComparisons, '0'], [ASSISTANT_VARIABLES.screeningComparisons, '50000001'], [ASSISTANT_VARIABLES.screeningMatches, '101'], [ASSISTANT_VARIABLES.screeningMatches, 'ten']] as const) {
      const result = read({ [variable]: value });
      expect(result.ok).toBe(false);
      const text = result.ok ? '' : result.problems.join(' ');
      expect(text).toContain(variable);
      expect(text.replace(variable, '')).not.toContain(`'${value}'`);
      expect(text).toMatch(/^NEBURYX_ASSISTANT_SCREENING_[A-Z]+ must be a whole number from \d+ to \d+$/);
    }
  });
});

describe('the analysis settings', () => {
  const LIMIT_VARIABLES = [
    ['maxElements', ASSISTANT_VARIABLES.analysisMaxElements],
    ['maxEdges', ASSISTANT_VARIABLES.analysisMaxEdges],
    ['maxPathLength', ASSISTANT_VARIABLES.analysisMaxPathLength],
    ['maxCycles', ASSISTANT_VARIABLES.analysisMaxCycles],
    ['maxSteps', ASSISTANT_VARIABLES.analysisMaxSteps],
    ['deadlineMs', ASSISTANT_VARIABLES.analysisDeadlineMs],
  ] as const;

  it.each(LIMIT_VARIABLES)('refuse %s above the library ceiling at start-up, naming the variable and never the value', (key, variable) => {
    for (const value of [String(ANALYSIS_LIMIT_CEILINGS[key] + 1), '0', '-1', '1.5', 'many']) {
      const result = read({ [variable]: value });
      expect(result.ok).toBe(false);
      expect(result.ok ? [] : result.problems).toEqual([`${variable} must be a whole number from 1 to ${ANALYSIS_LIMIT_CEILINGS[key]}`]);
    }
  });

  it('refuse workers above the ceiling of the host', () => {
    for (const value of [String(ANALYSIS_WORKERS_CEILING + 1), '0']) {
      const result = read({ [ASSISTANT_VARIABLES.analysisMaxWorkers]: value });
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.problems.join(' ')).toContain(ASSISTANT_VARIABLES.analysisMaxWorkers);
    }
  });

  it.each(LIMIT_VARIABLES)('default %s to the library default and take a lower value or the ceiling itself', (key, variable) => {
    expect(settingsOf({}).analysis.limits[key]).toBe(ANALYSIS_LIMIT_DEFAULTS[key]);
    expect(settingsOf({ [variable]: '1' }).analysis.limits[key]).toBe(1);
    expect(settingsOf({ [variable]: String(ANALYSIS_LIMIT_CEILINGS[key]) }).analysis.limits[key]).toBe(ANALYSIS_LIMIT_CEILINGS[key]);
  });

  it('give the runner the library default workers unless the operator sets them', () => {
    expect(settingsOf({}).analysis.maxWorkers).toBe(ANALYSIS_DEFAULT_WORKERS);
    expect(settingsOf({ [ASSISTANT_VARIABLES.analysisMaxWorkers]: '2' }).analysis.maxWorkers).toBe(2);
  });

  it('name each setting once, apart from the other settings', () => {
    const names = Object.values(ANALYSIS_SETTING_NAMES);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => name.startsWith('NEBURYX_ASSISTANT_ANALYSIS_'))).toBe(true);
  });
});

describe('the analysis policy and the process\'s one runner', () => {
  it('exports the policy of the setting names and the host\'s worker ceiling', () => {
    expect(ANALYSIS_POLICY).toEqual({ names: ANALYSIS_SETTING_NAMES, maxWorkersCeiling: ANALYSIS_WORKERS_CEILING });
    expect(Object.isFrozen(ANALYSIS_POLICY)).toBe(true);
  });

  it('gives the same runner for the same settings, refuses other settings without a second pool, and checks the settings against the policy', () => {
    const settings = settingsOf().analysis;
    const runner = analysisRunnerOf(settings);
    expect(analysisRunnerOf({ limits: { ...settings.limits }, maxWorkers: settings.maxWorkers })).toBe(runner);
    expect(() => analysisRunnerOf({ ...settings, maxWorkers: settings.maxWorkers === 1 ? 2 : 1 })).toThrow(AnalysisRunnerConflictError);
    expect(() => analysisRunnerOf({ ...settings, maxWorkers: ANALYSIS_WORKERS_CEILING + 1 })).toThrow(AnalysisSettingError);
    expect(() => analysisRunnerOf({ ...settings, maxWorkers: ANALYSIS_WORKERS_CEILING + 1 })).toThrow(ASSISTANT_VARIABLES.analysisMaxWorkers);
    expect(analysisRunnerOf(settings)).toBe(runner);
  });
});
