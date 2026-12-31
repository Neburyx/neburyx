import { AI_LIMITS, MAX_READ_REFS, SUMMARY_DEFAULTS, THREAD_READ_TURNS_CEILING, THREAD_READ_TURNS_DEFAULT } from '@neburyx/contracts';
import { given, integerChoice, type Env } from '@neburyx/ee-ai-runtime';
import { ANALYSIS_DEFAULT_WORKERS, ANALYSIS_LIMIT_CEILINGS, ANALYSIS_LIMIT_DEFAULTS, analysisRunnerFor, type AnalysisPolicy, type AnalysisSettingNames, type AnalysisSettings } from '@neburyx/ee-assistant-agent';

export const ASSISTANT_VARIABLES = {
  model: 'NEBURYX_ASSISTANT_MODEL',
  timeoutMs: 'NEBURYX_ASSISTANT_TIMEOUT_MS',
  totalTimeoutMs: 'NEBURYX_ASSISTANT_TOTAL_TIMEOUT_MS',
  maxCalls: 'NEBURYX_ASSISTANT_MAX_CALLS',
  maxSteps: 'NEBURYX_ASSISTANT_MAX_STEPS',
  maxRows: 'NEBURYX_ASSISTANT_MAX_ROWS',
  maxPages: 'NEBURYX_ASSISTANT_MAX_PAGES',
  maxReferences: 'NEBURYX_ASSISTANT_MAX_REFERENCES',
  screeningComparisons: 'NEBURYX_ASSISTANT_SCREENING_COMPARISONS',
  screeningMatches: 'NEBURYX_ASSISTANT_SCREENING_MATCHES',
  concurrentReads: 'NEBURYX_ASSISTANT_CONCURRENT_READS',
  analysisMaxElements: 'NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS',
  analysisMaxEdges: 'NEBURYX_ASSISTANT_ANALYSIS_MAX_EDGES',
  analysisMaxPathLength: 'NEBURYX_ASSISTANT_ANALYSIS_MAX_PATH_LENGTH',
  analysisMaxCycles: 'NEBURYX_ASSISTANT_ANALYSIS_MAX_CYCLES',
  analysisMaxSteps: 'NEBURYX_ASSISTANT_ANALYSIS_MAX_STEPS',
  analysisDeadlineMs: 'NEBURYX_ASSISTANT_ANALYSIS_DEADLINE_MS',
  analysisMaxWorkers: 'NEBURYX_ASSISTANT_ANALYSIS_MAX_WORKERS',
  contextTurns: 'NEBURYX_ASSISTANT_CONTEXT_TURNS',
  contextText: 'NEBURYX_ASSISTANT_CONTEXT_TEXT',
  maxMessageWords: 'NEBURYX_ASSISTANT_MAX_MESSAGE_WORDS',
  maxInputTokens: 'NEBURYX_ASSISTANT_MAX_INPUT_TOKENS',
  maxOutputTokens: 'NEBURYX_ASSISTANT_MAX_OUTPUT_TOKENS',
  runRetentionDays: 'NEBURYX_ASSISTANT_RUN_RETENTION_DAYS',
  threadRetention: 'NEBURYX_ASSISTANT_THREAD_RETENTION',
  threadReadTurns: 'NEBURYX_ASSISTANT_THREAD_READ_TURNS',
} as const;

/** Defaults and ceilings are hypotheses to be measured, except the timeout of a call, the words of a message and the turns of context, which are given, and the calls and the input tokens of a call, which were measured. */
export const DEFAULTS = {
  model: SUMMARY_DEFAULTS.model,
  timeoutMs: 60_000,
  totalTimeoutMs: SUMMARY_DEFAULTS.totalTimeoutMs,
  // 7: the trial's 72 agent turns took at most 6 calls with the acknowledging call (95th percentile 5) and at most 5 without it (which the product now drops after an answer the checks accept whole); plus the router's one or two calls. A turn whose last answer still loses a sentence keeps that call and may need 8; the ceiling stays 10
  maxCalls: 7,
  maxSteps: 4,
  maxPages: 5,
  maxReferences: MAX_READ_REFS,
  /** The screening library's own default of one run's matcher calls, spent across the elements of one screening. */
  screeningComparisons: 1_000_000,
  /** The matches one screening keeps: the frame's cap of 10 (the library's own limit of one call is 1 to 100). */
  screeningMatches: 10,
  concurrentReads: 1,
  contextTurns: 3,
  maxMessageWords: 1000,
  // 45,000 estimated tokens (the estimate counts about 1.6 times what the provider reports): about a third above the largest call measured on a 12-turn thread, about 20,500 provider tokens or 34,000 estimated.
  maxInputTokens: 45_000,
  maxOutputTokens: SUMMARY_DEFAULTS.maxOutputTokens,
  runRetentionDays: SUMMARY_DEFAULTS.retentionDays,
} as const;

export const RANGES = {
  timeoutMs: AI_LIMITS.timeoutMs,
  totalTimeoutMs: AI_LIMITS.timeoutMs,
  maxCalls: { min: 1, max: 10 },
  maxSteps: { min: 1, max: 8 },
  maxPages: { min: 1, max: 20 },
  maxReferences: { min: 1, max: MAX_READ_REFS },
  screeningComparisons: { min: 1, max: 50_000_000 },
  screeningMatches: { min: 1, max: 100 },
  concurrentReads: { min: 1, max: 2 },
  contextTurns: { min: 1, max: 6 },
  maxMessageWords: { min: 1, max: 3000 },
  maxInputTokens: { min: 1, max: 100_000 },
  maxOutputTokens: { min: 1, max: 32_000 },
} as const;

/** The setting that holds each analysis limit and the workers of the analysis runner, for the errors that name a setting. */
export const ANALYSIS_SETTING_NAMES: AnalysisSettingNames = {
  maxElements: ASSISTANT_VARIABLES.analysisMaxElements,
  maxEdges: ASSISTANT_VARIABLES.analysisMaxEdges,
  maxPathLength: ASSISTANT_VARIABLES.analysisMaxPathLength,
  maxCycles: ASSISTANT_VARIABLES.analysisMaxCycles,
  maxSteps: ASSISTANT_VARIABLES.analysisMaxSteps,
  deadlineMs: ASSISTANT_VARIABLES.analysisDeadlineMs,
  maxWorkers: ASSISTANT_VARIABLES.analysisMaxWorkers,
};

/** The most workers an operator may give the analysis runner: a hypothesis to be measured, never below the library's own default for the machine. */
export const ANALYSIS_WORKERS_CEILING = Math.max(32, ANALYSIS_DEFAULT_WORKERS);

/** The names an error gives the analysis settings and the host's worker ceiling: every analysis runner of the process is checked against them. */
export const ANALYSIS_POLICY: AnalysisPolicy = Object.freeze({ names: ANALYSIS_SETTING_NAMES, maxWorkersCeiling: ANALYSIS_WORKERS_CEILING });

/** The process's one analysis runner under the operator's settings: the same settings give the same runner, and other settings are refused with `AnalysisRunnerConflictError`, never given a second pool of workers. */
export const analysisRunnerOf = (settings: AnalysisSettings): ReturnType<typeof analysisRunnerFor> => analysisRunnerFor(settings, ANALYSIS_POLICY);

export interface AssistantSettings {
  readonly model: string;
  /** One model call. */
  readonly timeoutMs: number;
  /** A whole turn. */
  readonly totalTimeoutMs: number;
  /** Model calls a turn. */
  readonly maxCalls: number;
  /** Reads (tool steps) a turn. */
  readonly maxSteps: number;
  /** Pages one read follows: the library's page limit (5 by default, at most 20), lowered or raised within that ceiling by the operator. */
  readonly maxPages: number;
  /** Element references one tool call may name: the product's limit of a read by references by default, never above it. */
  readonly maxReferences: number;
  /** Matcher calls one screening may make across its elements; the elements it does not reach are reported as not reached. */
  readonly screeningComparisons: number;
  /** Matches one screening keeps, in the order the elements were screened; the others are counted and not shown. */
  readonly screeningMatches: number;
  /** Reads of a turn that may run at once: one (sequential) by default, never above the gate's two slots of a person. */
  readonly concurrentReads: number;
  /** The limits of one analysis and the workers of its runner: the library's own defaults, lowered or raised by the operator, no limit above the library's ceiling. */
  readonly analysis: AnalysisSettings;
  /** Rows read a turn, lowered by the operator; absent, the bound is the source's own `max_page` times the steps. */
  readonly maxRows?: number;
  readonly contextTurns: number;
  /** Whether the loop is also given the earlier turns' question and answer text, as the thread read presents it under this message's mask. On unless the operator sets it to `false`. */
  readonly contextText: boolean;
  readonly maxMessageWords: number;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  /** How many days the stored records of the turns' model calls are kept. */
  readonly runRetentionDays: number;
  /** The variable as the deployment sets it, `close` when it is not set. The application reads it too and applies it at a close. */
  readonly threadRetention: 'close' | 'keep';
  /** How many of the most recent turns of a thread one read gives; nothing stored is trimmed. */
  readonly threadReadTurns: number;
}

export type AssistantSettingsRead = { readonly ok: true; readonly settings: AssistantSettings } | { readonly ok: false; readonly problems: readonly string[] };

function wholeNumber(env: Env, name: string, range: { readonly min: number; readonly max: number }, fallback: number, problems: string[]): number {
  return integerChoice(env, name, range, fallback, problems);
}

/** A switch with a default for an absent or empty value; a value that is neither `true` nor `false` is a problem, which names the variable and never the value. */
function switchOf(env: Env, name: string, fallback: boolean, problems: string[]): boolean {
  const value = given(env, name);
  if (value === undefined) return fallback;
  if (value === 'false') return false;
  if (value === 'true') return true;
  problems.push(`${name} must be true or false`);
  return fallback;
}

function positiveWholeNumber(env: Env, name: string, fallback: number, problems: string[]): number {
  const value = given(env, name);
  if (value === undefined) return fallback;
  const parsed = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    problems.push(`${name} must be a positive whole number`);
    return fallback;
  }
  return parsed;
}

/** The limits of one analysis and the workers of its runner, by the assistant's own rules: read for the assistant and, in every load that composes it, for the agent. A problem names the variable and its range, never the value. */
function analysisSettingsOf(env: Env, problems: string[]): AnalysisSettings {
  const analysisLimit = (variable: string, key: keyof typeof ANALYSIS_LIMIT_DEFAULTS): number => wholeNumber(env, variable, { min: 1, max: ANALYSIS_LIMIT_CEILINGS[key] }, ANALYSIS_LIMIT_DEFAULTS[key], problems);
  return {
    limits: {
      maxElements: analysisLimit(ASSISTANT_VARIABLES.analysisMaxElements, 'maxElements'),
      maxEdges: analysisLimit(ASSISTANT_VARIABLES.analysisMaxEdges, 'maxEdges'),
      maxPathLength: analysisLimit(ASSISTANT_VARIABLES.analysisMaxPathLength, 'maxPathLength'),
      maxCycles: analysisLimit(ASSISTANT_VARIABLES.analysisMaxCycles, 'maxCycles'),
      maxSteps: analysisLimit(ASSISTANT_VARIABLES.analysisMaxSteps, 'maxSteps'),
      deadlineMs: analysisLimit(ASSISTANT_VARIABLES.analysisDeadlineMs, 'deadlineMs'),
    },
    maxWorkers: wholeNumber(env, ASSISTANT_VARIABLES.analysisMaxWorkers, { min: 1, max: ANALYSIS_WORKERS_CEILING }, ANALYSIS_DEFAULT_WORKERS, problems),
  };
}

/** The analysis settings alone, for the agent: the same rules and messages as the assistant's. */
export function readAnalysisSettings(env: Env): { readonly ok: true; readonly settings: AnalysisSettings } | { readonly ok: false; readonly problems: readonly string[] } {
  const problems: string[] = [];
  const settings = analysisSettingsOf(env, problems);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings: Object.freeze(settings) };
}

/** How long the record of an assistant turn is kept, read on its own: the removal runs with the assistant off too. Undefined for a value that cannot be read, so nothing is removed on a guess. */
export function readAssistantRunRetentionDays(env: Env): number | undefined {
  const problems: string[] = [];
  const days = positiveWholeNumber(env, ASSISTANT_VARIABLES.runRetentionDays, DEFAULTS.runRetentionDays, problems);
  return problems.length > 0 ? undefined : days;
}

/** Reads the assistant's settings from the environment; a problem names the variable and the accepted range, never the value. The result is frozen. */
export function readAssistantSettings(env: Env): AssistantSettingsRead {
  const problems: string[] = [];
  const model = given(env, ASSISTANT_VARIABLES.model) ?? DEFAULTS.model;
  const timeoutMs = wholeNumber(env, ASSISTANT_VARIABLES.timeoutMs, RANGES.timeoutMs, DEFAULTS.timeoutMs, problems);
  const totalTimeoutMs = wholeNumber(env, ASSISTANT_VARIABLES.totalTimeoutMs, RANGES.totalTimeoutMs, DEFAULTS.totalTimeoutMs, problems);
  const maxCalls = wholeNumber(env, ASSISTANT_VARIABLES.maxCalls, RANGES.maxCalls, DEFAULTS.maxCalls, problems);
  const maxSteps = wholeNumber(env, ASSISTANT_VARIABLES.maxSteps, RANGES.maxSteps, DEFAULTS.maxSteps, problems);
  const maxPages = wholeNumber(env, ASSISTANT_VARIABLES.maxPages, RANGES.maxPages, DEFAULTS.maxPages, problems);
  const maxReferences = wholeNumber(env, ASSISTANT_VARIABLES.maxReferences, RANGES.maxReferences, DEFAULTS.maxReferences, problems);
  const screeningComparisons = wholeNumber(env, ASSISTANT_VARIABLES.screeningComparisons, RANGES.screeningComparisons, DEFAULTS.screeningComparisons, problems);
  const screeningMatches = wholeNumber(env, ASSISTANT_VARIABLES.screeningMatches, RANGES.screeningMatches, DEFAULTS.screeningMatches, problems);
  const concurrentReads = wholeNumber(env, ASSISTANT_VARIABLES.concurrentReads, RANGES.concurrentReads, DEFAULTS.concurrentReads, problems);
  const analysis = analysisSettingsOf(env, problems);
  const contextTurns = wholeNumber(env, ASSISTANT_VARIABLES.contextTurns, RANGES.contextTurns, DEFAULTS.contextTurns, problems);
  const contextText = switchOf(env, ASSISTANT_VARIABLES.contextText, true, problems);
  const maxMessageWords = wholeNumber(env, ASSISTANT_VARIABLES.maxMessageWords, RANGES.maxMessageWords, DEFAULTS.maxMessageWords, problems);
  const maxInputTokens = wholeNumber(env, ASSISTANT_VARIABLES.maxInputTokens, RANGES.maxInputTokens, DEFAULTS.maxInputTokens, problems);
  const maxOutputTokens = wholeNumber(env, ASSISTANT_VARIABLES.maxOutputTokens, RANGES.maxOutputTokens, DEFAULTS.maxOutputTokens, problems);
  const runRetentionDays = positiveWholeNumber(env, ASSISTANT_VARIABLES.runRetentionDays, DEFAULTS.runRetentionDays, problems);
  const threadReadTurns = wholeNumber(env, ASSISTANT_VARIABLES.threadReadTurns, { min: 1, max: THREAD_READ_TURNS_CEILING }, THREAD_READ_TURNS_DEFAULT, problems);
  const retention = given(env, ASSISTANT_VARIABLES.threadRetention);
  if (retention !== undefined && retention !== 'close' && retention !== 'keep') problems.push(`${ASSISTANT_VARIABLES.threadRetention} must be close or keep`);
  const rows = given(env, ASSISTANT_VARIABLES.maxRows);
  const maxRows = rows === undefined ? undefined : /^\d+$/.test(rows) && Number(rows) >= 1 && Number.isSafeInteger(Number(rows)) ? Number(rows) : undefined;
  if (rows !== undefined && maxRows === undefined) problems.push(`${ASSISTANT_VARIABLES.maxRows} must be a positive whole number`);
  if (timeoutMs > totalTimeoutMs) problems.push(`${ASSISTANT_VARIABLES.timeoutMs} must not be above ${ASSISTANT_VARIABLES.totalTimeoutMs}`);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, settings: Object.freeze({ model, timeoutMs, totalTimeoutMs, maxCalls, maxSteps, maxPages, maxReferences, screeningComparisons, screeningMatches, concurrentReads, analysis, ...(maxRows === undefined ? {} : { maxRows }), contextTurns, contextText, maxMessageWords, maxInputTokens, maxOutputTokens, runRetentionDays, threadRetention: retention === 'keep' ? 'keep' as const : 'close' as const, threadReadTurns }) };
}

/** The rows a turn may read from a source: the source's own page limit times the steps, or less when the operator set a lower figure. */
export function rowsAllowed(settings: AssistantSettings, maxPage: number): number {
  const bound = maxPage * settings.maxSteps;
  return settings.maxRows === undefined ? bound : Math.min(bound, settings.maxRows);
}
