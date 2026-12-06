import './tracing-guard-load.js';
import { createFindCyclesTool, createFlowSummaryTool, createRankAndGroupTool, createSharedIdentifiersTool, createStarterAnalysisRunner, DEFAULT_LIMITS, DEFAULT_MAX_WORKERS, LIMIT_CEILINGS, type AgentControl, type AnalysisRunner, type Limits, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { isValidInstant, type CountLabel, type Coverage, type Projection, type ToolResult } from '@neburyx-kit/contracts';
import { mergeRuns, stableText } from './analysis-merge.js';
import { recordStepCounts, type HostTool } from './host-dispatch.js';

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

interface KeyCount {
  readonly key: string;
  readonly count: CountLabel;
}

/** The turn's authorized input as the analysis tools read it: the projection the host built from what the gate returned, what its report says of the keys and of the values left unread, and the size of the input. */
export interface AnalysisInputOk {
  readonly status: 'ok';
  readonly projection: Projection;
  readonly report: {
    readonly identifierKeys: readonly { readonly key: string; readonly scope: 'class' | 'type'; readonly entityTypes: readonly string[] }[];
    readonly maskedValues: readonly KeyCount[];
    readonly unavailableValues: readonly KeyCount[];
    readonly omittedAmounts: readonly KeyCount[];
  };
  readonly retrieval: { readonly nodes: number; readonly edges: number };
}

export type AnalysisInputResult =
  | AnalysisInputOk
  | { readonly status: 'empty' }
  | { readonly status: 'refused'; readonly code: 'limit-elements' | 'limit-edges'; readonly counts: { readonly nodes: CountLabel; readonly edges: CountLabel; readonly maxElements: number; readonly maxEdges: number } }
  | { readonly status: 'failed'; readonly code: string };

export interface StarterAnalysisOptions {
  readonly settings: AnalysisSettings;
  /** Reads the input of this run through the host's gate and builds its projection; called when a tool is about to analyse, never for a call refused before. */
  readonly readInput: (control: AgentControl) => Promise<AnalysisInputResult>;
  /** Keeps a coverage record under one key of the turn's one namespace (`c` and digits) and returns the key. */
  readonly recordCoverage: (coverage: Coverage) => string;
  /** The projection's fixed neutral role strings, which the model never supplies. */
  readonly roles: { readonly actorRole: string; readonly identifierRole: string; readonly linkRole: string };
  /** The request's signal combined with the turn's deadline. */
  readonly signal?: AbortSignal;
  /** Milliseconds from any fixed point; the one the runner uses. */
  readonly clock?: () => number;
  /** The runner to use in place of the process's own, which is built from `settings`: a suite that scripts a run gives its own. */
  readonly runner?: AnalysisRunner;
}

export type StarterAnalysisTools = Readonly<Record<'find_cycles' | 'rank_and_group' | 'flow_summary' | 'shared_identifiers', HostTool>>;

/** The code of a run refused because the input held nothing to analyse. */
export const INPUT_EMPTY_CODE = 'input-empty';
const INVALID_ARGUMENTS: ToolResult = { status: 'failed', code: 'invalid-arguments' };
const INVALID_SETTINGS: ToolResult = { status: 'failed', code: 'invalid-settings' };
const READ_NOTE = 'Every count and list is of the input read (the elements of the view and of the earlier reads), never of the source.';

class InputStopped extends Error {
  readonly result: ToolResult;
  readonly sentences: readonly string[];
  constructor(result: ToolResult, sentences: readonly string[]) {
    super('the input stopped the analysis');
    this.result = result;
    this.sentences = sentences;
  }
}

const isUsable = (result: ToolResult): result is Extract<ToolResult, { status: 'ok' | 'partial' }> => result.status === 'ok' || result.status === 'partial';
const WEAKNESS: Readonly<Record<CountLabel['quality'], number>> = { exact: 0, lowerBound: 1, estimated: 2, unknown: 3 };
const labelText = (count: CountLabel): string => ('value' in count ? `${count.value} (${count.quality})` : 'unknown');

/** The sum of the counts, as weak as the weakest; an unknown one makes it unknown, and nothing is invented. */
function totalOf(items: readonly KeyCount[]): CountLabel | undefined {
  if (items.length === 0) return undefined;
  let quality: CountLabel['quality'] = 'exact';
  let value = 0;
  for (const { count } of items) {
    if (!('value' in count)) return { quality: 'unknown', scope: 'input' };
    value += count.value;
    if (WEAKNESS[count.quality] > WEAKNESS[quality]) quality = count.quality;
  }
  return { quality, value, scope: 'input' } as CountLabel;
}

const sentenceOfStop = (input: Exclude<AnalysisInputResult, AnalysisInputOk>): readonly string[] => {
  if (input.status === 'empty') return ['The input was empty: nothing in the view or in the earlier reads could be read, so no analysis was started. This does not say the source holds nothing.'];
  if (input.status === 'refused') return [`The input was over a limit and was not analysed: ${labelText(input.counts.nodes)} nodes and ${labelText(input.counts.edges)} links against limits of ${input.counts.maxElements} and ${input.counts.maxEdges}. Nothing was cut.`];
  return ['The input could not be read, so no analysis was started.'];
};

function recordStop(input: Exclude<AnalysisInputResult, AnalysisInputOk>): void {
  if (input.status !== 'refused') return;
  for (const [name, count] of [['inputNodes', input.counts.nodes], ['inputEdges', input.counts.edges]] as const) {
    if ('value' in count) recordStepCounts({ [name]: count.value }, [count.quality], { [name]: count.quality });
    else recordStepCounts({}, [count.quality]);
  }
}

function stopOf(input: Exclude<AnalysisInputResult, AnalysisInputOk>): InputStopped {
  recordStop(input);
  const result: ToolResult = input.status === 'empty' ? { status: 'refused', code: INPUT_EMPTY_CODE } : input.status === 'refused' ? { status: 'refused', code: input.code } : { status: 'failed', code: input.code };
  return new InputStopped(result, sentenceOfStop(input));
}

function withCoverageKey(result: ToolResult, record: (coverage: Coverage) => string): ToolResult {
  if (!isUsable(result) || result.coverage === undefined || !result.citations.some((citation) => citation.kind === 'coverage')) return result;
  const key = record(result.coverage);
  return { ...result, citations: result.citations.map((citation) => (citation.kind === 'coverage' ? { kind: 'coverage' as const, key } : citation)) };
}

const findingsOf = (result: ToolResult): number =>
  isUsable(result) ? Object.entries(result.output).reduce((total, [name, value]) => total + (name !== 'skipped' && Array.isArray(value) ? value.length : 0), 0) : 0;

function sentencesOf(input: AnalysisInputOk, result: ToolResult, extra: readonly string[]): readonly string[] {
  const size = `The input read holds ${input.retrieval.nodes} nodes and ${input.retrieval.edges} links; the result lists ${findingsOf(result)} findings.`;
  const stopped = result.status === 'partial' ? [`The analysis stopped early: ${result.omitted.map((entry) => (entry.count === undefined ? entry.code : `${entry.code} ${labelText(entry.count)}`)).join(', ')}. What it did not cover is not counted as none.`] : [];
  return [size, READ_NOTE, ...stopped, ...extra];
}

/**
 * The four starter analysis tools, as host tools of the kind `analysis`, built over the kit's tools and the process's one runner. Each reads the turn's input only when it is about to analyse, so a call refused for its arguments reads nothing; the projection is never an argument.
 * What the host adds is here: `flow_summary`'s link role is pinned and `shared_identifiers` gets the projection's actor and identifier roles and one instance for each key of identifier values the report names, merged into one result; the coverage citation of every result is
 * remapped to one key of the turn's namespace, so two results of one turn never share a key; and the model reads a sentence saying that every count is of the input read.
 */
export function starterAnalysisTools(options: StarterAnalysisOptions): StarterAnalysisTools {
  const runner = options.runner ?? analysisRunnerFor(options.settings);
  const runnerLimits = { defaults: options.settings.limits, ceilings: ANALYSIS_LIMIT_CEILINGS };
  const clock = options.clock ?? ((): number => performance.now());
  const signal = options.signal === undefined ? {} : { signal: options.signal };
  const said = new Map<string, readonly string[]>();
  const nothing = (): never => {
    throw new Error('the template reads nothing');
  };

  const inputCounts = (input: AnalysisInputOk): void =>
    recordStepCounts({ inputNodes: input.retrieval.nodes, inputEdges: input.retrieval.edges }, ['exact'], { inputNodes: 'exact', inputEdges: 'exact' });

  const hostTool = (template: ToolImplementation, run: (args: Readonly<Record<string, unknown>>, control: AgentControl) => Promise<{ readonly result: ToolResult; readonly sentences: readonly string[] }>): HostTool => ({
    kind: 'analysis',
    counts: (_args, result): Readonly<Record<string, number>> => (result === undefined || !isUsable(result) ? {} : { findings: findingsOf(result) }),
    implementation: {
      ...template,
      description: `${template.description} ${READ_NOTE}`,
      run: async (args, control) => {
        const key = stableText(args);
        try {
          const done = await run(args, control);
          said.set(key, done.sentences);
          if (isUsable(done.result)) recordStepCounts({}, [done.result.status === 'ok' ? 'exact' : 'lowerBound'], { findings: done.result.status === 'ok' ? 'exact' : 'lowerBound' });
          return withCoverageKey(done.result, options.recordCoverage);
        } catch (error) {
          if (!(error instanceof InputStopped)) throw error;
          said.set(key, error.sentences);
          return error.result;
        }
      },
    },
    describe: (args) => {
      const key = stableText(args);
      const held = said.get(key) ?? [];
      said.delete(key);
      return held;
    },
  });

  const lazy = (control: AgentControl, held: { input?: AnalysisInputOk }) => async (): Promise<Projection> => {
    const input = await options.readInput(control);
    if (input.status !== 'ok') throw stopOf(input);
    held.input = input;
    inputCounts(input);
    return input.projection;
  };

  const single = (template: ToolImplementation, make: (projection: () => Promise<Projection>) => ToolImplementation, prepare: (args: Readonly<Record<string, unknown>>) => { readonly args: Readonly<Record<string, unknown>> } | { readonly refusal: ToolResult }, extra: (input: AnalysisInputOk, result: ToolResult) => readonly string[]): HostTool =>
    hostTool(template, async (args, control) => {
      const prepared = prepare(args);
      if ('refusal' in prepared) return { result: prepared.refusal, sentences: [] };
      const held: { input?: AnalysisInputOk } = {};
      const result = await make(lazy(control, held)).run(prepared.args, control);
      return { result, sentences: held.input === undefined ? [] : sentencesOf(held.input, result, extra(held.input, result)) };
    });

  const pathLimit = (_input: AnalysisInputOk, result: ToolResult): readonly string[] =>
    result.status === 'partial' && result.omitted.some((entry) => entry.code === 'limit-path-length') ? ['A cycle length above the server\'s path limit was not searched, and how many such cycles exist is unknown.'] : [];

  const findCycles = single(
    createFindCyclesTool({ runner, projection: nothing, ...signal }),
    (projection) => createFindCyclesTool({ runner, projection, ...signal }),
    (args) => ({ args }),
    pathLimit,
  );
  const rankAndGroup = single(
    createRankAndGroupTool({ runner, projection: nothing, ...signal }),
    (projection) => createRankAndGroupTool({ runner, projection, ...signal }),
    (args) => ({ args }),
    () => [],
  );

  const amountsSentence = (input: AnalysisInputOk): readonly string[] => {
    const lost = totalOf(input.report.omittedAmounts);
    const masked = totalOf(input.report.maskedValues);
    const unavailable = totalOf(input.report.unavailableValues);
    for (const [name, total] of [['omittedAmounts', lost], ['maskedValues', masked], ['unavailableValues', unavailable]] as const) {
      if (total !== undefined && 'value' in total) recordStepCounts({ [name]: total.value }, [], { [name]: total.quality });
    }
    return [
      ...(lost === undefined ? [] : [`Link amounts that were masked, unavailable or unreadable: ${labelText(lost)}. A link with no amount is not read for rapid movement and is never scored, and it still counts as a link in the fan-in and fan-out.`]),
      ...(masked === undefined ? [] : [`Masked values in the input: ${labelText(masked)}; they are never compared or shown.`]),
      ...(unavailable === undefined ? [] : [`Unavailable values in the input: ${labelText(unavailable)}.`]),
    ];
  };
  const flowSummary = single(
    createFlowSummaryTool({ runner, projection: nothing, clock, ...signal }),
    (projection) => createFlowSummaryTool({ runner, projection, clock, ...signal }),
    (args) => {
      if (args.linkRole !== undefined && args.linkRole !== options.roles.linkRole) return { refusal: INVALID_ARGUMENTS };
      if ([args.windowStart, args.windowEnd].some((instant) => typeof instant === 'string' && !isValidInstant(instant))) return { refusal: INVALID_SETTINGS };
      return { args: { ...args, linkRole: options.roles.linkRole } };
    },
    (input) => amountsSentence(input),
  );

  const sharedTemplate = createSharedIdentifiersTool({ runner, project: async () => ({ ok: false, code: 'template' }), roles: { actorRole: options.roles.actorRole, identifierRole: options.roles.identifierRole } });
  const sharedIdentifiers = hostTool(sharedTemplate, async (args, control) => {
    const input = await options.readInput(control);
    if (input.status !== 'ok') throw stopOf(input);
    inputCounts(input);
    const basis = typeof args.basis === 'string' ? { basis: args.basis } : {};
    const keys = input.report.identifierKeys.map((entry) => entry.key);
    const instances: (string | undefined)[] = keys.length === 0 ? [undefined] : keys;
    const started = clock();
    const runs: ToolResult[] = [];
    let notStarted = 0;
    for (const [index, valueKey] of instances.entries()) {
      const remaining = Math.floor(options.settings.limits.deadlineMs - (clock() - started));
      if (index > 0 && remaining < 1) {
        notStarted = instances.length - index;
        break;
      }
      const tool = createSharedIdentifiersTool({
        runner,
        project: async () => ({ ok: true, projection: input.projection }),
        roles: { actorRole: options.roles.actorRole, identifierRole: options.roles.identifierRole, ...(valueKey === undefined ? {} : { valueKey }) },
        limits: { deadlineMs: Math.max(1, remaining) },
        runnerLimits,
        ...signal,
      });
      runs.push(await tool.run(basis, control));
    }
    const result = mergeRuns(runs, notStarted, keys.length > 0);
    const scopes = input.report.identifierKeys.map((entry) => `${entry.key} (${entry.scope === 'class' ? 'one data class' : 'one entity type'}: ${entry.entityTypes.join(', ')})`);
    const valueSentence = keys.length === 0 ? ['No identifier value was mapped, so only the groups of actors that share an identifier node are reported.'] : [`Values were compared only within these keys: ${scopes.join('; ')}. A masked or unavailable value is never grouped.`];
    return { result, sentences: sentencesOf(input, result, valueSentence) };
  });

  return { find_cycles: findCycles, rank_and_group: rankAndGroup, flow_summary: flowSummary, shared_identifiers: sharedIdentifiers };
}
