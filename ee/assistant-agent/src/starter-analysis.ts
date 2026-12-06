import './tracing-guard-load.js';
import { createStarterAnalysisRunner, DEFAULT_LIMITS, DEFAULT_MAX_WORKERS, LIMIT_CEILINGS, type AnalysisRunner, type Limits } from '@neburyx-kit/agent-kit';

/** The library's own figures, read from agent-kit and never copied: the limits of one analysis, the ceilings above which a request is refused, and the workers one runner may use. */
export const ANALYSIS_LIMIT_DEFAULTS: Limits = DEFAULT_LIMITS;
export const ANALYSIS_LIMIT_CEILINGS: Limits = LIMIT_CEILINGS;
export const ANALYSIS_DEFAULT_WORKERS: number = DEFAULT_MAX_WORKERS;

export interface AnalysisSettings {
  readonly limits: Limits;
  readonly maxWorkers: number;
}

/** An analysis setting that is not a whole number of at least one, or is above its ceiling: the analysis does not start, and the error names the setting, never a value. */
export class AnalysisSettingError extends Error {
  readonly setting: string;
  constructor(setting: string) {
    super(`the setting ${setting} is not allowed`);
    this.name = 'AnalysisSettingError';
    this.setting = setting;
  }
}

/** The host's own name for each limit and for the workers, which an error names. */
export type AnalysisSettingNames = Readonly<Record<keyof Limits | 'maxWorkers', string>>;

const whole = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;

/** Checks each limit against its ceiling and the workers against the host's own highest figure, once, before a runner is built. */
export function checkAnalysisSettings(settings: AnalysisSettings, names: AnalysisSettingNames, maxWorkersCeiling: number): void {
  for (const key of Object.keys(ANALYSIS_LIMIT_CEILINGS) as (keyof Limits)[]) {
    const value = settings.limits[key];
    if (!whole(value) || value > ANALYSIS_LIMIT_CEILINGS[key]) throw new AnalysisSettingError(names[key]);
  }
  if (!whole(settings.maxWorkers) || settings.maxWorkers > maxWorkersCeiling) throw new AnalysisSettingError(names.maxWorkers);
}

const runners = new Map<string, AnalysisRunner>();

/**
 * The runner of the four analysis tools for these settings, built once and then reused: its registry is the kit's and this module holds no algorithm. The configured limits are the runner's defaults, and its ceilings are the library's.
 */
export function analysisRunnerFor(settings: AnalysisSettings): AnalysisRunner {
  const key = JSON.stringify([Object.entries(settings.limits).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), settings.maxWorkers]);
  const known = runners.get(key);
  if (known !== undefined) return known;
  const runner = createStarterAnalysisRunner({ limits: { defaults: settings.limits, ceilings: ANALYSIS_LIMIT_CEILINGS }, maxWorkers: settings.maxWorkers });
  runners.set(key, runner);
  return runner;
}
