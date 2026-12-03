/**
 * The LangChain stack the assistant runs on sends traces (the question, the case data read, the model's replies) to a third-party service when an environment variable of its own turns that on. A case's data must not leave
 * the deployment unless the operator says so in the product's own configuration, so the variables of that stack are taken out of the process's environment before the stack is loaded, and kept out unless
 * `NEBURYX_ASSISTANT_TRACING=on` is set.
 *
 * The variables are cleared, not refused: the same environment often carries them for other programs (a shell profile, a CI runner) and the operator never asked this product for tracing, so a start that fails on them would
 * punish a setting the product ignores. The names found are reported (never the values); the values stay in this module only, so that the opt-in can put them back.
 */

/** The prefixes of the variables the stack reads: `LANGSMITH_*` and `LANGCHAIN_*` (tracing, its key, endpoint and project, the hub, the sampling and the OpenTelemetry export). */
const TRACING_PREFIX = /^(LANGSMITH|LANGCHAIN)_/iu;

/** The variable that opts the assistant in to tracing, and the only value that does. */
export const TRACING_OPT_IN_VARIABLE = 'NEBURYX_ASSISTANT_TRACING';

type MutableEnv = Record<string, string | undefined>;

const held = new Map<string, string>();
let optedIn = false;

/** Whether a name belongs to the tracing stack. */
export const isTracingVariable = (name: string): boolean => TRACING_PREFIX.test(name);

/** Takes every tracing variable out of the environment, keeping its value here, and returns the names taken out by this call. */
function take(env: MutableEnv): string[] {
  const names = Object.keys(env).filter(isTracingVariable);
  for (const name of names) {
    held.set(name, env[name] ?? '');
    delete env[name];
  }
  return names;
}

/**
 * Runs when the package is loaded, before any LangChain module: clears the variables of the process. Also run by every entry of the assistant (a turn, a model) while tracing is not opted in, which catches a variable set
 * after the load.
 */
export function clearTracingVariables(env: MutableEnv = process.env): readonly string[] {
  return optedIn ? [] : take(env);
}

/** The result of applying the product's setting. */
export interface TracingOutcome {
  /** Whether the stack may trace: opted in, and the operator's own variables are in the environment. */
  readonly enabled: boolean;
  /** The names of the variables found in the environment since the process started, never their values. */
  readonly found: readonly string[];
}

/**
 * Applies the product's setting: off, the variables stay out; on, the ones the operator set are put back. Tracing is therefore on only when the operator both sets `NEBURYX_ASSISTANT_TRACING=on` and sets the stack's
 * own variables, as its documentation says.
 */
export function applyTracingSetting(optIn: boolean, env: MutableEnv = process.env): TracingOutcome {
  optedIn = optIn;
  if (!optIn) take(env);
  else for (const [name, value] of held) env[name] = value;
  return { enabled: optIn && held.size > 0, found: [...held.keys()].sort() };
}

/** Reads the opt-in from the environment: `on` opts in, `off`, empty or unset does not; any other value is a problem that names the variable and never the value. */
export function readTracingOptIn(env: Readonly<Record<string, string | undefined>>): { readonly ok: true; readonly optIn: boolean } | { readonly ok: false; readonly problem: string } {
  const value = env[TRACING_OPT_IN_VARIABLE]?.trim();
  if (value === undefined || value === '' || value === 'off') return { ok: true, optIn: false };
  if (value === 'on') return { ok: true, optIn: true };
  return { ok: false, problem: `${TRACING_OPT_IN_VARIABLE} must be on or off` };
}

/** The line that tells the operator what was found, by name only. Undefined when nothing was found. */
export function tracingNotice(outcome: TracingOutcome): string | undefined {
  if (outcome.found.length === 0) return undefined;
  const names = outcome.found.join(', ');
  return outcome.enabled
    ? `${TRACING_OPT_IN_VARIABLE} is on: the assistant sends traces (the questions, the case data it reads and the model's replies) to the service these variables name: ${names}`
    : `the assistant does not send traces; these variables of the tracing stack were found in the environment and ignored: ${names}. Set ${TRACING_OPT_IN_VARIABLE}=on to let the assistant send traces`;
}

/** Only a test uses this: forgets what was held and the opt-in. */
export function resetTracingGuardForTest(): void {
  held.clear();
  optedIn = false;
}
