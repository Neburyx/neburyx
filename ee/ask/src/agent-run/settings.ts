import { DEFAULT_HEAVY_STEP_PERCENT, HEAVY_STEP_PERCENT_RANGE, HEAVY_STEP_PERCENT_VARIABLE, RUN_RANGES, RUN_VARIABLES, wholeSetting as whole } from '@neburyx/contracts';
import { DEFAULT_RUN_LIMITS, type RunLimits } from './model.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The names and ranges are the table Community start-up checks before the load decision: one table, so the two can never disagree. */
export { RUN_RANGES, RUN_VARIABLES } from '@neburyx/contracts';

/** How long a heavy step waits for the investigator's decision before it is dropped and the run goes on. */
export const DEFAULT_WAIT_EXPIRY_MS = 600_000;

export interface RunSettings {
  readonly limits: RunLimits;
  readonly waitExpiryMs: number;
  /** The share of the run's reads, in percent, above which one call's declared maximum makes it heavy. */
  readonly heavyStepPercent: number;
}

export type RunSettingsRead = { readonly ok: true; readonly settings: RunSettings } | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Reads the run-only settings: a default and the server's ceiling for each. A problem names the variable and its range and never the value, nor any other setting. Pages, concurrent reads and bytes are the dispatch's own per-read bounds
 * and are read from its settings, not here; there is no hops setting, as hops are a limit of one call and no aggregate of a run exists.
 */
export function readRunSettings(env: Env): RunSettingsRead {
  const problems: string[] = [];
  const limits: RunLimits = {
    reads: whole(env, RUN_VARIABLES.reads, RUN_RANGES.reads, DEFAULT_RUN_LIMITS.reads, problems),
    timeMs: whole(env, RUN_VARIABLES.timeMs, RUN_RANGES.timeMs, DEFAULT_RUN_LIMITS.timeMs, problems),
    steps: whole(env, RUN_VARIABLES.steps, RUN_RANGES.steps, DEFAULT_RUN_LIMITS.steps, problems),
    rows: whole(env, RUN_VARIABLES.rows, RUN_RANGES.rows, DEFAULT_RUN_LIMITS.rows, problems),
    references: whole(env, RUN_VARIABLES.references, RUN_RANGES.references, DEFAULT_RUN_LIMITS.references, problems),
  };
  const waitExpiryMs = whole(env, RUN_VARIABLES.waitExpiryMs, RUN_RANGES.waitExpiryMs, DEFAULT_WAIT_EXPIRY_MS, problems);
  const heavyStepPercent = whole(env, HEAVY_STEP_PERCENT_VARIABLE, HEAVY_STEP_PERCENT_RANGE, DEFAULT_HEAVY_STEP_PERCENT, problems);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, settings: Object.freeze({ limits: Object.freeze(limits), waitExpiryMs, heavyStepPercent }) };
}
