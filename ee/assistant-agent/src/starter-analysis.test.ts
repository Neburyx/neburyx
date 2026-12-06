import { DEFAULT_LIMITS, DEFAULT_MAX_WORKERS, LIMIT_CEILINGS } from '@neburyx-kit/agent-kit';
import { parseProjection } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { ANALYSIS_DEFAULT_WORKERS, ANALYSIS_LIMIT_CEILINGS, ANALYSIS_LIMIT_DEFAULTS, AnalysisRunnerConflictError, AnalysisSettingError, analysisInputSizeOf, analysisKeyScopesOf, analysisRunnerFor, analysisStopListedOf, checkAnalysisSettings, type AnalysisSettingNames } from './starter-analysis.js';
import { analysisRunnerForTest } from './testing.js';

const NAMES: AnalysisSettingNames = { maxElements: 'S_ELEMENTS', maxEdges: 'S_EDGES', maxPathLength: 'S_PATH', maxCycles: 'S_CYCLES', maxSteps: 'S_STEPS', deadlineMs: 'S_DEADLINE', maxWorkers: 'S_WORKERS' };
const defaults = { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: ANALYSIS_DEFAULT_WORKERS };
const WORKERS = Math.max(16, ANALYSIS_DEFAULT_WORKERS);
const KEYS = Object.keys(LIMIT_CEILINGS) as (keyof typeof LIMIT_CEILINGS)[];

describe('the analysis settings', () => {
  it('reads the defaults, the ceilings and the workers from the library and copies none', () => {
    expect(ANALYSIS_LIMIT_DEFAULTS).toBe(DEFAULT_LIMITS);
    expect(ANALYSIS_LIMIT_CEILINGS).toBe(LIMIT_CEILINGS);
    expect(ANALYSIS_DEFAULT_WORKERS).toBe(DEFAULT_MAX_WORKERS);
  });

  it.each(KEYS)('refuses %s above its ceiling, naming the setting and no value', (key) => {
    const settings = { ...defaults, limits: { ...ANALYSIS_LIMIT_DEFAULTS, [key]: LIMIT_CEILINGS[key] + 1 } };
    expect(() => checkAnalysisSettings(settings, NAMES, WORKERS)).toThrow(AnalysisSettingError);
    try {
      checkAnalysisSettings(settings, NAMES, WORKERS);
    } catch (error) {
      expect((error as AnalysisSettingError).setting).toBe(NAMES[key]);
      expect((error as Error).message).not.toMatch(/\d/);
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses a limit that is %s', (value) => {
    expect(() => checkAnalysisSettings({ ...defaults, limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxCycles: value } }, NAMES, WORKERS)).toThrow(AnalysisSettingError);
  });

  it('refuses workers that are not whole, below one or above the host ceiling, and accepts the ceilings themselves', () => {
    for (const maxWorkers of [0, 2.5, WORKERS + 1]) expect(() => checkAnalysisSettings({ ...defaults, maxWorkers }, NAMES, WORKERS)).toThrow(expect.objectContaining({ setting: 'S_WORKERS' }));
    expect(() => checkAnalysisSettings({ limits: LIMIT_CEILINGS, maxWorkers: WORKERS }, NAMES, WORKERS)).not.toThrow();
    expect(() => checkAnalysisSettings(defaults, NAMES, WORKERS)).not.toThrow();
  });
});

const POLICY = { names: NAMES, maxWorkersCeiling: WORKERS };

describe('the runner', () => {
  it('refuses settings above a ceiling by the host\'s own name for the setting, on the same path as the settings check, before any runner is built', () => {
    expect(() => analysisRunnerFor({ ...defaults, maxWorkers: WORKERS + 1 }, POLICY)).toThrow(expect.objectContaining({ setting: 'S_WORKERS' }));
    expect(() => analysisRunnerFor({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxCycles: LIMIT_CEILINGS.maxCycles + 1 }, maxWorkers: 1 }, POLICY)).toThrow(expect.objectContaining({ setting: 'S_CYCLES' }));
  });

  it('is the process\'s one runner: the same settings give the same runner, and other settings are refused and never given a second pool', () => {
    const first = analysisRunnerFor(defaults, POLICY);
    expect(analysisRunnerFor({ limits: { ...ANALYSIS_LIMIT_DEFAULTS }, maxWorkers: ANALYSIS_DEFAULT_WORKERS }, POLICY)).toBe(first);
    expect(() => analysisRunnerFor({ ...defaults, maxWorkers: ANALYSIS_DEFAULT_WORKERS === 1 ? 2 : 1 }, POLICY)).toThrow(AnalysisRunnerConflictError);
    expect(() => analysisRunnerFor({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxSteps: 5 }, maxWorkers: ANALYSIS_DEFAULT_WORKERS }, POLICY)).toThrow(AnalysisRunnerConflictError);
    expect(analysisRunnerFor(defaults, POLICY)).toBe(first);
  });

  it('gives a suite a runner of its own through the test entry, never the process\'s', () => {
    expect(analysisRunnerForTest(defaults)).not.toBe(analysisRunnerFor(defaults, POLICY));
  });

  it('runs a request with the configured limits as its defaults, refusing what exceeds them', async () => {
    const runner = analysisRunnerForTest({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxElements: 2 }, maxWorkers: 1 });
    const counted = (value: number, scope: string) => ({ quality: 'exact', value, scope });
    const coverage = { scope: 'input', retrieved: counted(0, 'input'), notRetrieved: counted(0, 'not-retrieved'), uncounted: 0 };
    const node = (stableId: string) => ({ ref: { sourceId: 's', entityType: 'a', stableId }, values: [] });
    const parsed = parseProjection({ coverage, nodes: ['n1', 'n2', 'n3'].map(node), edges: [], incompleteLinks: [] });
    if (!parsed.ok) throw new Error('the fixture projection is not valid');
    const result = await runner.run({ algorithm: 'find_cycles', version: '1.0.0', settings: {}, projection: parsed.value });
    expect(result.completion).toMatchObject({ status: 'refused', code: 'limit-elements' });
  });
});

describe('the size of the input an analysis used, from its sentences', () => {
  it('reads the stop-list count back from its own sentence only, with its label', () => {
    expect(analysisStopListedOf(['The input read holds 4 nodes and 3 links.'])).toBeUndefined();
    expect(analysisStopListedOf(['Identifiers left out because they are on a stop list: 2.'])).toBeUndefined();
    expect(analysisStopListedOf(['Identifiers left out because they are on a stop list: 2 (estimated).'])).toBeUndefined();
    expect(analysisStopListedOf(['x', 'Identifiers left out because they are on a stop list: 2 (exact).'])).toEqual({ quality: 'exact', value: 2, scope: 'input' });
    expect(analysisStopListedOf(['Identifiers left out because they are on a stop list: 7 (lowerBound).'])).toEqual({ quality: 'lowerBound', value: 7, scope: 'input' });
  });

  it('reads the nodes and links of the input sentence, or of the sentence of what the gate returned and the analysis used', () => {
    expect(analysisInputSizeOf(['{"status":"ok"}', 'The input read holds 4 nodes and 3 links; the result lists 1 findings.'])).toEqual({ nodes: 4, edges: 3 });
    expect(analysisInputSizeOf(['The gate returned 9 nodes and 8 links; the analysis used 6 nodes and 5 links.'])).toEqual({ nodes: 6, edges: 5 });
  });

  it('is undefined where no sentence opens with the size: a stop before the input was read, or the words elsewhere in a sentence', () => {
    expect(analysisInputSizeOf([])).toBeUndefined();
    expect(analysisInputSizeOf(['{"status":"refused","code":"cancelled"}'])).toBeUndefined();
    expect(analysisInputSizeOf(['It says The input read holds 4 nodes and 3 links.'])).toBeUndefined();
  });
});

describe('the keys shared_identifiers compared values within, from its sentences', () => {
  it('reads each key with its scope, none where no value was mapped, and nothing where no sentence says either', () => {
    expect(analysisKeyScopesOf(['The input read holds 4 nodes and 2 links; the result lists 1 findings.', 'Values were compared only within these keys: k:class:c (one data class: t1, t2); k:type:t3 (one entity type: t3). A masked or unavailable value is never grouped.'])).toEqual(['k:class:c (one data class: t1, t2)', 'k:type:t3 (one entity type: t3)']);
    expect(analysisKeyScopesOf(['No identifier value was mapped, so only the groups of actors that share an identifier node are reported.'])).toEqual([]);
    expect(analysisKeyScopesOf(['{"status":"refused","code":"cancelled"}'])).toBeUndefined();
  });
});
