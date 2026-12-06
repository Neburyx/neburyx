import { DEFAULT_RUN_LIMITS, type RunLimits } from './model.js';

type Env = Readonly<Record<string, string | undefined>>;

export const RUN_VARIABLES = {
  reads: 'NEBURYX_AGENT_RUN_READS',
  timeMs: 'NEBURYX_AGENT_RUN_TIME_MS',
  steps: 'NEBURYX_AGENT_RUN_STEPS',
  rows: 'NEBURYX_AGENT_RUN_ROWS',
  references: 'NEBURYX_AGENT_RUN_REFERENCES',
  waitExpiryMs: 'NEBURYX_AGENT_RUN_WAIT_EXPIRY_MS',
} as const;

/** The floor and the server's ceiling of each run-only setting: a value outside them stops the API at start-up. */
export const RUN_RANGES = {
  reads: { min: 1, max: 100 },
  timeMs: { min: 1_000, max: 300_000 },
  steps: { min: 1, max: 100 },
  rows: { min: 1, max: 20_000 },
  references: { min: 1, max: 20_000 },
  waitExpiryMs: { min: 1_000, max: 1_800_000 },
} as const;

/** How long a heavy step waits for the investigator's decision before it is dropped and the run goes on. */
export const DEFAULT_WAIT_EXPIRY_MS = 600_000;

export interface RunSettings {
  readonly limits: RunLimits;
  readonly waitExpiryMs: number;
}

export type RunSettingsRead = { readonly ok: true; readonly settings: RunSettings } | { readonly ok: false; readonly problems: readonly string[] };

function whole(env: Env, name: string, range: { readonly min: number; readonly max: number }, fallback: number, problems: string[]): number {
  const text = env[name];
  if (text === undefined || text.trim() === '') return fallback;
  const parsed = /^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < range.min || parsed > range.max) {
    problems.push(`${name} must be a whole number from ${range.min} to ${range.max}`);
    return fallback;
  }
  return parsed;
}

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
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, settings: Object.freeze({ limits: Object.freeze(limits), waitExpiryMs }) };
}
