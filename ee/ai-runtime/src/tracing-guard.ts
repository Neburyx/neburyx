export const TRACING_OPT_IN_VARIABLE = 'NEBURYX_ASSISTANT_TRACING';

// LangChain sends a trace (the question, the case data read, the model's replies) to a tracing service when these variables ask for it; a case's data leaves the deployment only by the operator's opt-in
const TRACING_PREFIX = /^(LANGSMITH|LANGCHAIN)_/iu;

/** The only variables an opt-in passes on. The rest of the stack's (verbose logging of run payloads, extra endpoints, OpenTelemetry export) stay out even then. */
const SUPPORTED = ['LANGSMITH_TRACING', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGSMITH_PROJECT'] as const;
/** The endpoint is required so that the stack never falls back to an address or a key in a file of the user's home folder. */
const REQUIRED = ['LANGSMITH_TRACING', 'LANGSMITH_API_KEY', 'LANGSMITH_ENDPOINT'] as const;

type MutableEnv = Record<string, string | undefined>;

const seen = new Map<string, string>();
const active = new Map<string, string>();

export const isTracingVariable = (name: string): boolean => TRACING_PREFIX.test(name);

/**
 * Makes the environment hold no tracing variable but the ones an opt-in passes on (restored to their values if something changed them), and keeps what was removed for the notice and the opt-in. Only tracing names are touched.
 * Runs at load, before the stack, and again when a turn or a model starts, which catches a variable set after the load.
 */
export function clearTracingVariables(env: MutableEnv = process.env): void {
  const isProcess = env === process.env;
  for (const name of Object.keys(env).filter(isTracingVariable)) {
    if (isProcess && active.get(name) === env[name]) continue;
    seen.set(name, env[name] ?? '');
    delete env[name];
  }
  if (isProcess) for (const [name, value] of active) env[name] = value;
}

export interface TracingOutcome {
  readonly state: 'off' | 'incomplete' | 'on';
  /** Names found in the environment since the process started, never values. */
  readonly found: readonly string[];
  /** Names that are found but not passed on, because only the supported ones are. */
  readonly ignored: readonly string[];
  /** For `incomplete`: the variables the opt-in still needs. */
  readonly missing: readonly string[];
}

/** Sets what the stack may see: nothing, or with the opt-in the operator's supported variables when the required ones are all there. */
export function applyTracingSetting(optIn: boolean): TracingOutcome {
  active.clear();
  clearTracingVariables();
  const found = [...seen.keys()].sort();
  const outcome = (state: TracingOutcome['state'], ignored: readonly string[] = [], missing: readonly string[] = []): TracingOutcome => ({ state, found, ignored, missing });
  if (!optIn) return outcome('off');
  const missing = REQUIRED.filter((name) => (name === 'LANGSMITH_TRACING' ? seen.get(name) !== 'true' : (seen.get(name) ?? '') === ''));
  if (missing.length > 0) return outcome('incomplete', [], missing);
  for (const name of SUPPORTED) {
    const value = seen.get(name);
    if (value !== undefined) active.set(name, value);
  }
  clearTracingVariables();
  return outcome('on', found.filter((name) => !active.has(name)));
}

/** The host, with a custom port, of the address traces go to while tracing is on; never the address's login, path or query. Null when it is off or the address is not a web address. */
export function tracingEndpointHost(): string | null {
  const endpoint = active.get('LANGSMITH_ENDPOINT');
  if (endpoint === undefined || !URL.canParse(endpoint)) return null;
  const { protocol, host } = new URL(endpoint);
  return (protocol === 'https:' || protocol === 'http:') && host !== '' ? host : null;
}

export function readTracingOptIn(env: Readonly<Record<string, string | undefined>>): { readonly ok: true; readonly optIn: boolean } | { readonly ok: false; readonly problem: string } {
  const value = env[TRACING_OPT_IN_VARIABLE]?.trim() ?? '';
  if (value === '') return { ok: true, optIn: false };
  return value === 'on' || value === 'off' ? { ok: true, optIn: value === 'on' } : { ok: false, problem: `${TRACING_OPT_IN_VARIABLE} must be on or off` };
}

export function tracingNotice(outcome: TracingOutcome): string | undefined {
  const list = (names: readonly string[]): string => names.join(', ');
  const ignored = outcome.ignored.length === 0 ? '' : `; ignored (not supported): ${list(outcome.ignored)}`;
  if (outcome.state === 'on') return `${TRACING_OPT_IN_VARIABLE} is on: the assistant sends traces (the questions, the case data it reads and the model's replies) to the service LANGSMITH_ENDPOINT names; used: ${list(outcome.found.filter((name) => !outcome.ignored.includes(name)))}${ignored}`;
  if (outcome.state === 'incomplete') return `${TRACING_OPT_IN_VARIABLE} is on but the assistant sends no traces: these variables are missing or not set as needed: ${list(outcome.missing)}`;
  return outcome.found.length === 0 ? undefined : `the assistant does not send traces; these variables of the tracing stack were found in the environment and ignored: ${list(outcome.found)}. Set ${TRACING_OPT_IN_VARIABLE}=on and the LANGSMITH_* variables it needs to let the assistant send traces`;
}

export function resetTracingGuardForTest(): void {
  active.clear();
  clearTracingVariables();
  seen.clear();
}
