type Env = Readonly<Record<string, string | undefined>>;

/** The switch of the agent: `on`, `off`, or not set (empty counts as not set). */
export const AGENT_ENABLED_VARIABLE = 'NEBURYX_AGENT_ENABLED';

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

/** The share of a run's reads above which one call is heavy and waits for the investigator, in percent. */
export const HEAVY_STEP_PERCENT_VARIABLE = 'NEBURYX_AGENT_HEAVY_STEP_PERCENT';
export const HEAVY_STEP_PERCENT_RANGE = { min: 1, max: 100 } as const;
export const DEFAULT_HEAVY_STEP_PERCENT = 25;

export type AgentSwitch = 'on' | 'off' | 'unset';

export type AgentSettingsCheck = { readonly ok: true; readonly agent: AgentSwitch } | { readonly ok: false; readonly problems: readonly string[] };

/**
 * A whole-number setting within its range: absent or blank gives the fallback; anything else outside the range or not a whole number is a problem that names the variable and its range and never the value.
 */
export function wholeSetting(env: Env, name: string, range: { readonly min: number; readonly max: number }, fallback: number, problems: string[]): number {
  const text = env[name];
  if (text === undefined || text.trim() === '') return fallback;
  const parsed = /^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < range.min || parsed > range.max) {
    problems.push(`${name} must be a whole number from ${range.min} to ${range.max}`);
    return fallback;
  }
  return parsed;
}

/** The switch alone: a value other than `on`, `off` or blank is a problem that names the variable and never the value. */
export function agentSwitchOf(env: Env, problems: string[]): AgentSwitch {
  const value = env[AGENT_ENABLED_VARIABLE];
  if (value === undefined || value === '') return 'unset';
  if (value === 'on' || value === 'off') return value;
  problems.push(`${AGENT_ENABLED_VARIABLE} must be on or off`);
  return 'unset';
}

/** Checks every setting of the agent, whatever the switch says: the switch, the run settings and the heavy share. The checked values are read again where they are used. */
export function checkAgentSettings(env: Env): AgentSettingsCheck {
  const problems: string[] = [];
  const agent = agentSwitchOf(env, problems);
  for (const key of Object.keys(RUN_VARIABLES) as (keyof typeof RUN_VARIABLES)[]) wholeSetting(env, RUN_VARIABLES[key], RUN_RANGES[key], RUN_RANGES[key].min, problems);
  wholeSetting(env, HEAVY_STEP_PERCENT_VARIABLE, HEAVY_STEP_PERCENT_RANGE, DEFAULT_HEAVY_STEP_PERCENT, problems);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, agent };
}
