import { DEFAULT_LIMITS, DEFAULT_MAX_WORKERS, LIMIT_CEILINGS } from '@neburyx-kit/agent-kit';
import { parseProjection } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { ANALYSIS_DEFAULT_WORKERS, ANALYSIS_LIMIT_CEILINGS, ANALYSIS_LIMIT_DEFAULTS, AnalysisSettingError, analysisRunnerFor, checkAnalysisSettings, type AnalysisSettingNames } from './starter-analysis.js';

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

describe('the runner', () => {
  it('is built once for the same settings and again for others', () => {
    const first = analysisRunnerFor(defaults);
    expect(analysisRunnerFor({ limits: { ...ANALYSIS_LIMIT_DEFAULTS }, maxWorkers: ANALYSIS_DEFAULT_WORKERS })).toBe(first);
    expect(analysisRunnerFor({ ...defaults, maxWorkers: ANALYSIS_DEFAULT_WORKERS + 1 })).not.toBe(first);
  });

  it('runs a request with the configured limits as its defaults, refusing what exceeds them', async () => {
    const runner = analysisRunnerFor({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxElements: 2 }, maxWorkers: 1 });
    const counted = (value: number, scope: string) => ({ quality: 'exact', value, scope });
    const coverage = { scope: 'input', retrieved: counted(0, 'input'), notRetrieved: counted(0, 'not-retrieved'), uncounted: 0 };
    const node = (stableId: string) => ({ ref: { sourceId: 's', entityType: 'a', stableId }, values: [] });
    const parsed = parseProjection({ coverage, nodes: ['n1', 'n2', 'n3'].map(node), edges: [], incompleteLinks: [] });
    if (!parsed.ok) throw new Error('the fixture projection is not valid');
    const result = await runner.run({ algorithm: 'find_cycles', version: '1.0.0', settings: {}, projection: parsed.value });
    expect(result.completion).toMatchObject({ status: 'refused', code: 'limit-elements' });
  });
});
