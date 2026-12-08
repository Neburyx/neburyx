import './tracing-guard-load.js';
import { createFindCyclesTool, createFlowSummaryTool, createRankAndGroupTool, createSharedIdentifiersTool, createStarterAnalysisRunner, DEFAULT_LIMITS, DEFAULT_MAX_WORKERS, LIMIT_CEILINGS, type AgentControl, type AnalysisRunner, type Limits, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { isValidInstant, type CountLabel, type Coverage, type ElementRef, type Projection, type ToolResult } from '@neburyx-kit/contracts';
import { mergeRuns } from './analysis-merge.js';
import { fanKey, fanMembersOf, type FanMembers, type FanSide } from './fan-members.js';
import { MAX_NAMES, StepSlot, gateCodeOf, recordStepCounts, type HostTool } from './host-dispatch.js';

/** The parts of the sentence that gives the input's size, which `analysisInputSizeOf` reads back. */
const INPUT_HOLDS = 'The input read holds';
const GATE_RETURNED = 'The gate returned';
const ANALYSIS_USED = 'the analysis used';
const sizeWords = (nodes: number, edges: number): string => `${nodes} nodes and ${edges} links`;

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

/** The names an error gives a setting and the most workers the host allows, which every runner of the process is checked against. */
export interface AnalysisPolicy {
  readonly names: AnalysisSettingNames;
  readonly maxWorkersCeiling: number;
}

/** A second runner was asked for under settings other than those of the one the process holds: the process has one pool of workers, so the request is refused and no second pool is made. */
export class AnalysisRunnerConflictError extends Error {
  constructor() {
    super('the process holds one analysis runner under other settings');
    this.name = 'AnalysisRunnerConflictError';
  }
}

const settingsKey = (settings: AnalysisSettings): string => JSON.stringify([Object.entries(settings.limits).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), settings.maxWorkers]);
/** A runner under the settings given, outside the process's one: `analysisRunnerFor` holds the production one, and the package's `testing` entry gives tests their own. */
export const buildAnalysisRunner = (settings: AnalysisSettings, clock?: () => number, workerUrl?: URL): AnalysisRunner => createStarterAnalysisRunner({ limits: { defaults: settings.limits, ceilings: ANALYSIS_LIMIT_CEILINGS }, maxWorkers: settings.maxWorkers, ...(clock === undefined ? {} : { clock }), ...(workerUrl === undefined ? {} : { workerUrl }) });
let held: { readonly key: string; readonly runner: AnalysisRunner } | undefined;

/**
 * The process's one runner of the four analysis tools: its registry is the kit's and this module holds no algorithm. The settings are checked once, here, against the library's ceilings and the host's worker ceiling; the configured limits are the runner's defaults.
 * The first call builds it and later calls with the same settings return it; other settings are refused, never given a second pool.
 */
export function analysisRunnerFor(settings: AnalysisSettings, policy: AnalysisPolicy): AnalysisRunner {
  checkAnalysisSettings(settings, policy.names, policy.maxWorkersCeiling);
  const key = settingsKey(settings);
  if (held === undefined) held = { key, runner: buildAnalysisRunner(settings) };
  else if (held.key !== key) throw new AnalysisRunnerConflictError();
  return held.runner;
}

interface KeyCount {
  readonly key: string;
  readonly count: CountLabel;
}

/** What the gate returned for the references of one analysis and what it did not: counts only, never a value. */
export interface AnalysisRetrieval {
  /** The references asked for, after repeats were removed. */
  readonly references: number;
  /** The gate calls made. */
  readonly reads: number;
  /** The nodes and links the gate returned, which the projection may hold fewer of. */
  readonly nodes: number;
  readonly edges: number;
  /** References the gate did not resolve, counted once whatever the cause. */
  readonly unresolved: number;
  /** True when the gate left out elements the person may not export. */
  readonly leftOutForExport: boolean;
  /** References never asked for because a ceiling or a stop ended the reads. */
  readonly unread: number;
  /** References asked for in a call that failed or was stopped while it ran and returned no elements to the analysis. */
  readonly failed: number;
  readonly notRetrieved: CountLabel;
  readonly uncounted: number;
  /** Why the reads ended before all references were asked for, when they did. */
  readonly stoppedBy?: 'budget' | 'cancelled';
  /** True when the reads returned no relationship and the run has shown the entities have none: the input is then whole, not a read that missed them. */
  readonly relationshipsKnownNone?: true;
  /** True when the run's widening, which chose what the input reads, stopped or read only part of what it asked for: the input is then a lower bound of the neighbourhood asked for. */
  readonly wideningCut?: true;
}

/** The turn's authorized input as the analysis tools read it: the projection the host built from what the gate returned, what its report says of the keys and of the values left unread, and what was read. */
export interface AnalysisInputOk {
  readonly status: 'ok';
  readonly projection: Projection;
  readonly report: {
    readonly identifierKeys: readonly { readonly key: string; readonly scope: 'class' | 'type'; readonly entityTypes: readonly string[] }[];
    readonly maskedValues: readonly KeyCount[];
    readonly unavailableValues: readonly KeyCount[];
    readonly omittedAmounts: readonly KeyCount[];
    /** The relationships read that the projection left out because an end of theirs was not read: absent or zero when none was. */
    readonly edgesWithoutEnd?: CountLabel;
    /** The identifier nodes left out of `shared_identifiers`' input because the gate marked them on the mapping's stop list: exact when every reference was read, a lower bound otherwise; absent when none was left out. */
    readonly stopListedIdentifiers?: CountLabel;
  };
  readonly retrieval: AnalysisRetrieval;
}

/** The names of the analysis tools, which the host's input read is told, so that it can build the input the tool needs. */
export type AnalysisToolName = 'find_cycles' | 'rank_and_group' | 'flow_summary' | 'shared_identifiers';

export type AnalysisInputResult =
  | AnalysisInputOk
  | { readonly status: 'empty'; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'stopped'; readonly reason: 'budget' | 'cancelled'; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'refused'; readonly code: 'limit-elements' | 'limit-edges'; readonly counts: { readonly nodes: CountLabel; readonly edges: CountLabel; readonly maxElements: number; readonly maxEdges: number }; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'failed'; readonly code: string; readonly retrieval?: AnalysisRetrieval };

/** Coverage kept under a key of the turn's namespace once the step's event is stored, and not before. */
export interface StagedCoverage {
  readonly key: string;
  readonly publish: () => void;
}

export interface StarterAnalysisOptions {
  readonly settings: AnalysisSettings;
  readonly policy: AnalysisPolicy;
  /** Reads the input of this run through the host's gate and builds its projection; called when a tool is about to analyse, never for a call refused before. */
  readonly readInput: (control: AgentControl, tool: AnalysisToolName) => Promise<AnalysisInputResult>;
  /** Reserves a key of the turn's one namespace (`c` and digits) for a coverage record; the record is kept only when `publish` is called. */
  readonly stageCoverage: (coverage: Coverage) => StagedCoverage;
  /** The projection's fixed neutral role strings, which the model never supplies. */
  readonly roles: { readonly actorRole: string; readonly identifierRole: string; readonly linkRole: string };
  /** The request's signal combined with the turn's deadline. */
  readonly signal?: AbortSignal;
  /** Why the turn stopped, when it did: the request was cancelled, or the turn's time was spent. */
  readonly stopped?: () => 'cancelled' | 'deadline' | undefined;
  /** Milliseconds from any fixed point; the one the runner uses. */
  readonly clock?: () => number;
  /** The runner to use in place of the process's own: a suite that scripts a run gives its own. */
  readonly runner?: AnalysisRunner;
}

export type StarterAnalysisTools = Readonly<Record<'find_cycles' | 'rank_and_group' | 'flow_summary' | 'shared_identifiers', HostTool>>;

/** The code of a run refused because the input held nothing to analyse. */
export const INPUT_EMPTY_CODE = 'input-empty';
const BUDGET_CODE = 'budget';
/** The arguments of the analysis tools an event writes as a count: lengths, thresholds of links and time, and a list size. `seed`, `resolution` and every other argument are hashed. */
const ANALYSIS_COUNT_FIELDS: readonly string[] = ['maxLength', 'minLinks', 'maxDelaySeconds', 'top'];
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

interface KeyScopes {
  readonly identifierKeys: readonly string[];
  readonly classScopedKeys: readonly string[];
  readonly typeScopedKeys: readonly string[];
}

const NO_SCOPES: KeyScopes = { identifierKeys: [], classScopedKeys: [], typeScopedKeys: [] };

interface StepNotes {
  readonly sentences: readonly string[];
  /** What the input says alone, true whatever the result: kept when the result is rejected. */
  readonly inputSentences: readonly string[];
  /** Whether the tool's own result was usable, so a result the kit then rejected is known. */
  readonly usable: boolean;
  readonly scopes: KeyScopes;
  readonly staged?: StagedCoverage;
}

const stepNotes = new StepSlot<StepNotes>();
/** Kept apart from the notes, which are cleared once the step is recorded: the step's findings are made after that. */
const stepFans = new StepSlot<FanMembers>();

/** The counterparties of a fan the current step's flow summary found, as the projection it ran on joins them to its centre. */
export const fanCounterparties = (side: FanSide, centre: ElementRef): readonly ElementRef[] => stepFans.get()?.get(fanKey(side, centre)) ?? [];

const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const isUsable = (result: ToolResult): result is Extract<ToolResult, { status: 'ok' | 'partial' }> => result.status === 'ok' || result.status === 'partial';
const WEAKNESS: Readonly<Record<CountLabel['quality'], number>> = { exact: 0, lowerBound: 1, estimated: 2, unknown: 3 };
const labelText = (count: CountLabel): string => ('value' in count ? `${count.value} (${count.quality})` : 'unknown');
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const exactCount = (value: number): CountLabel => ({ quality: 'exact', value, scope: 'input' });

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
  return { quality, value, scope: 'input' };
}

function leftOutSentence(retrieval: AnalysisRetrieval): readonly string[] {
  const parts = [
    ...(retrieval.unread > 0 ? [`${retrieval.unread} references were not asked for because a read limit or a stop ended the reads`] : []),
    ...(retrieval.failed > 0 ? [`${retrieval.failed} references were asked for in a call that failed or was stopped and returned no elements to the analysis`] : []),
    ...(retrieval.unresolved > 0 ? [`${retrieval.unresolved} references did not resolve`] : []),
    ...(retrieval.leftOutForExport ? ['some elements the person may not export were left out'] : []),
  ];
  return parts.length === 0 ? [] : [`Not all of the input was read: ${parts.join('; ')}. The result is of what was read only, and what was left out is not counted as none.`];
}

function recordRetrieval(retrieval: AnalysisRetrieval): void {
  const counts = { readNodes: retrieval.nodes, readEdges: retrieval.edges, inputReads: retrieval.reads, unreadReferences: retrieval.unread, ...(retrieval.failed > 0 ? { failedReferences: retrieval.failed } : {}), unresolvedReferences: retrieval.unresolved, ...(retrieval.reads > 0 ? { uncountedElements: retrieval.uncounted } : {}) };
  recordStepCounts(counts, ['exact'], { readNodes: 'exact', readEdges: 'exact', inputReads: 'exact', unreadReferences: 'exact', ...(retrieval.failed > 0 ? { failedReferences: 'exact' as const } : {}), unresolvedReferences: 'exact', ...(retrieval.reads > 0 ? { uncountedElements: 'exact' as const } : {}) });
  if (retrieval.reads === 0) return;
  const { notRetrieved } = retrieval;
  if ('value' in notRetrieved) recordStepCounts({ notRetrievedElements: notRetrieved.value }, [notRetrieved.quality], { notRetrievedElements: notRetrieved.quality });
  else recordStepCounts({}, [notRetrieved.quality]);
}

function coverageSentence(retrieval: AnalysisRetrieval): readonly string[] {
  if (retrieval.reads === 0) return [];
  return [`What the reads did not retrieve of the input was ${labelText(retrieval.notRetrieved)}, never none, and ${retrieval.uncounted} elements could not be counted.`];
}

const sentenceOfStop = (input: Exclude<AnalysisInputResult, AnalysisInputOk>): readonly string[] => {
  const left = input.retrieval === undefined ? [] : [...leftOutSentence(input.retrieval), ...coverageSentence(input.retrieval)];
  if (input.status === 'empty') return ['The input was empty: nothing in the view or in the earlier reads could be read, so no analysis was started. This does not say the source holds nothing.', ...left];
  if (input.status === 'stopped') {
    const begun = input.retrieval.reads > 0;
    const said = input.reason === 'budget'
      ? (begun ? `The turn\'s read limit was reached after ${input.retrieval.reads} reads that returned no element, so no analysis was started. This does not say the input is empty.` : 'The turn\'s read limit was reached before any of the input was read, so no analysis was started. This does not say the input is empty.')
      : (!begun ? 'The turn stopped before any of the input was read, so no analysis was started.' : input.retrieval.nodes + input.retrieval.edges > 0
        ? `The turn stopped while the input was being read: ${input.retrieval.nodes} nodes and ${input.retrieval.edges} links were returned before the stop, and the read that was stopped returned no elements to the analysis, so no analysis was started.`
        : 'The turn stopped while the input was being read and no read returned an element, so no analysis was started.');
    return [said, ...left];
  }
  if (input.status === 'refused') return [`The input was over a limit and was not analysed: ${labelText(input.counts.nodes)} nodes and ${labelText(input.counts.edges)} links against limits of ${input.counts.maxElements} and ${input.counts.maxEdges}. Nothing was cut.`, ...left];
  const counted = input.retrieval !== undefined && input.retrieval.nodes + input.retrieval.edges > 0 ? `${input.retrieval.nodes} nodes and ${input.retrieval.edges} links were returned` : undefined;
  if (input.retrieval !== undefined && input.retrieval.failed === 0) return [`The input was read but could not be prepared for analysis, so no analysis was started.${counted === undefined ? '' : ` ${counted}.`}`, ...left];
  const returned = counted === undefined ? '' : ` ${counted} before the failure, and the call that failed returned no elements to the analysis.`;
  return [`The input could not be read, so no analysis was started.${returned}`, ...left];
};

function recordStop(input: Exclude<AnalysisInputResult, AnalysisInputOk>): void {
  if (input.retrieval !== undefined) recordRetrieval(input.retrieval);
  if (input.status !== 'refused') return;
  for (const [name, count] of [['inputNodes', input.counts.nodes], ['inputEdges', input.counts.edges]] as const) {
    if ('value' in count) recordStepCounts({ [name]: count.value }, [count.quality], { [name]: count.quality });
    else recordStepCounts({}, [count.quality]);
  }
}

function findingsOf(result: ToolResult): number {
  return isUsable(result) ? Object.entries(result.output).reduce((total, [name, value]) => total + (name !== 'skipped' && Array.isArray(value) ? value.length : 0), 0) : 0;
}

/** What a list cut for display left out, as the kit's counts of the whole and the sizes of the lists it returned give it; nothing is inferred where the kit gave no exact count. */
function displayCuts(result: ToolResult): { readonly groups: number; readonly members: number } {
  if (!isUsable(result)) return { groups: 0, members: 0 };
  const groups = listOf(result.output.groups);
  const total = result.output.groupCount;
  const groupsCut = isRecord(total) && total.quality === 'exact' && typeof total.value === 'number' ? Math.max(0, total.value - groups.length) : 0;
  const membersCut = groups.reduce<number>((sum, group) => (isRecord(group) && typeof group.size === 'number' ? sum + Math.max(0, group.size - listOf(group.members).length) : sum), 0);
  return { groups: groupsCut, members: membersCut };
}

function withDisplayCuts(result: ToolResult): ToolResult {
  const cuts = displayCuts(result);
  if (!isUsable(result) || cuts.groups + cuts.members === 0) return result;
  const added = [...(cuts.groups > 0 ? [{ code: 'groups-cut', count: exactCount(cuts.groups) }] : []), ...(cuts.members > 0 ? [{ code: 'members-cut', count: exactCount(cuts.members) }] : [])];
  return { ...result, status: 'partial', omitted: [...(result.status === 'partial' ? result.omitted : []), ...added] };
}

interface Sentences {
  readonly all: readonly string[];
  readonly input: readonly string[];
}

const rapidMovementStopped = (result: ToolResult): boolean => result.status === 'partial' && result.omitted.some((entry) => entry.code.startsWith('rapid-movement-'));

function sentencesOf(input: AnalysisInputOk, result: ToolResult, extra: readonly string[]): Sentences {
  const used = { nodes: input.projection.nodes.length, edges: input.projection.edges.length };
  const differs = used.nodes !== input.retrieval.nodes || used.edges !== input.retrieval.edges;
  const read = differs ? `${GATE_RETURNED} ${sizeWords(input.retrieval.nodes, input.retrieval.edges)}; ${ANALYSIS_USED} ${sizeWords(used.nodes, used.edges)}` : `${INPUT_HOLDS} ${sizeWords(used.nodes, used.edges)}`;
  const size = result.status === 'refused' ? `${read}; the analysis was refused with the code ${result.code} and gives no findings, which says nothing about what the input holds.` : `${read}; the result lists ${findingsOf(result)} findings${rapidMovementStopped(result) ? ' in the parts that were done' : ''}.`;
  const stopped = result.status === 'partial' ? [`The analysis stopped early or its lists were cut: ${result.omitted.map((entry) => (entry.count === undefined ? entry.code : `${entry.code} ${labelText(entry.count)}`)).join(', ')}. What it left out is not counted as none.`] : [];
  const cuts = displayCuts(result);
  const lists = cuts.groups + cuts.members > 0 ? [`The lists are cut for display: ${cuts.groups} groups and ${cuts.members} members of groups are in the input and not listed.`] : [];
  return { all: [size, READ_NOTE, ...leftOutSentence(input.retrieval), ...stopped, ...lists, ...extra], input: [`${read}.`, READ_NOTE, ...leftOutSentence(input.retrieval)] };
}

const NO_VALUE_KEY = 'No identifier value was mapped, so only the groups of actors that share an identifier node are reported.';
const KEY_SCOPES_OPENING = 'Values were compared only within these keys: ';
const KEY_SCOPES_JOIN = '; ';
const KEY_SCOPES_CLOSING = '. A masked or unavailable value is never grouped.';

/** The opening of the sentence that counts the identifiers left out for the stop list, which `analysisStopListedOf` reads back. */
const STOP_LISTED_OPENING = 'Identifiers left out because they are on a stop list: ';
const STOP_LISTED = new RegExp(`^${STOP_LISTED_OPENING}(\\d+) \\((exact|lowerBound)\\)\\.$`, 'u');

/** The identifiers `shared_identifiers` left out for the stop list, from the step's sentence: the host writes them as a labelled count of its own line. Undefined when the step left none out. */
export function analysisStopListedOf(sentences: readonly string[]): CountLabel | undefined {
  for (const sentence of sentences) {
    const found = STOP_LISTED.exec(sentence);
    if (found !== null) return { quality: found[2] === 'exact' ? 'exact' : 'lowerBound', value: Number(found[1]), scope: 'input' };
  }
  return undefined;
}

/** The keys whose values `shared_identifiers` compared, each with its scope (one data class or one entity type, never a value), from the sentence the step gives the model; none when no value was mapped, and undefined when no sentence says either (the tool did not run). */
export function analysisKeyScopesOf(sentences: readonly string[]): readonly string[] | undefined {
  for (const sentence of sentences) {
    if (sentence === NO_VALUE_KEY) return [];
    if (sentence.startsWith(KEY_SCOPES_OPENING) && sentence.endsWith(KEY_SCOPES_CLOSING)) return sentence.slice(KEY_SCOPES_OPENING.length, sentence.length - KEY_SCOPES_CLOSING.length).split(KEY_SCOPES_JOIN);
  }
  return undefined;
}

const SIZE = String.raw`(\d+) nodes and (\d+) links`;
const INPUT_SIZE = new RegExp(`^(?:${INPUT_HOLDS} ${SIZE}|${GATE_RETURNED} \\d+ nodes and \\d+ links; ${ANALYSIS_USED} ${SIZE})[;.]`, 'u');

/** The nodes and links an analysis used, from the sentence the step gives the model after its result: the host renders them in its own line, and nothing else of the sentences is read. Undefined when no sentence states them (a stop before the input was read). */
export function analysisInputSizeOf(sentences: readonly string[]): { readonly nodes: number; readonly edges: number } | undefined {
  for (const sentence of sentences) {
    const found = INPUT_SIZE.exec(sentence);
    if (found !== null) return { nodes: Number(found[1] ?? found[3]), edges: Number(found[2] ?? found[4]) };
  }
  return undefined;
}

const EDGES_WITHOUT_END_CODE = 'edges-without-end';
const NO_RELATIONSHIP_CODE = 'no-relationship-read';
const WIDENING_CUT_CODE = 'widening-cut';
/** An input whose reads returned entities and no relationship: the reads asked for none of theirs, so an analysis of it finds nothing it could have found, and never an exact nothing. A relationship read and then left out (a stop-listed or unread end) is not this. */
const noRelationship = (input: AnalysisInputOk): boolean => input.retrieval.nodes > 0 && input.retrieval.edges === 0 && input.retrieval.relationshipsKnownNone !== true;
/** The count of the relationships read that the projection left out for an end not read, when there are any. */
const droppedOf = (input: AnalysisInputOk): CountLabel | undefined => {
  const dropped = input.report.edgesWithoutEnd;
  return dropped === undefined || ('value' in dropped && dropped.value === 0) ? undefined : dropped;
};

/**
 * A usable result over an input that is not the whole of what was asked for: partial, with what is missing named, so the findings stand as what was found in the part that was analysed and no count reads as complete. The budget is named when a read limit ended the reads, and
 * `edges-without-end`, with its count, when the projection left out relationships whose ends were not read, `no-relationship-read` when it holds entities and no relationship, and `widening-cut` when the run's widening that chose the input stopped or read only part.
 */
function withInputStop(result: ToolResult, input: AnalysisInputOk): ToolResult {
  if (!isUsable(result)) return result;
  const held = result.status === 'partial' ? result.omitted : [];
  const dropped = droppedOf(input);
  const added = [
    ...(input.retrieval.stoppedBy === 'budget' && !held.some((entry) => entry.code === BUDGET_CODE) ? [{ code: BUDGET_CODE }] : []),
    ...(dropped !== undefined && !held.some((entry) => entry.code === EDGES_WITHOUT_END_CODE) ? [{ code: EDGES_WITHOUT_END_CODE, count: dropped }] : []),
    ...(noRelationship(input) && !held.some((entry) => entry.code === NO_RELATIONSHIP_CODE) ? [{ code: NO_RELATIONSHIP_CODE }] : []),
    ...(input.retrieval.wideningCut === true && !held.some((entry) => entry.code === WIDENING_CUT_CODE) ? [{ code: WIDENING_CUT_CODE }] : []),
  ];
  return added.length === 0 ? result : { ...result, status: 'partial', omitted: [...held, ...added] };
}

/** What the model reads of the relationships the projection left out, when it left any out. */
const droppedSentence = (input: AnalysisInputOk): readonly string[] => {
  const dropped = droppedOf(input);
  if (noRelationship(input)) return ['No relationship of the entities in the input was read, so this analysis had nothing to look at: what it found is not a finding that there is nothing, and every count it gives is a lower bound.'];
  return dropped === undefined ? [] : [`Relationships read but left out of the analysis because an end of theirs was not read: ${labelText(dropped)}. The findings are of the rest only, and none of them shows that the left-out relationships hold nothing.`];
};

/**
 * The four starter analysis tools, as host tools of the kind `analysis`, built over the kit's tools and the process's one runner. Each reads the turn's input only when it is about to analyse, so a call refused for its arguments reads nothing; the projection is never an argument.
 * What the host adds is here: `flow_summary`'s link role is pinned and `shared_identifiers` gets the projection's actor and identifier roles and one instance for each key of identifier values the report names, merged into one result; the coverage citation of every result is
 * remapped to one key of the turn's namespace, kept only after the step's event is stored; and the model reads a sentence, kept with the step, saying that every count is of the input read.
 */
export function starterAnalysisTools(options: StarterAnalysisOptions): StarterAnalysisTools {
  const runner = options.runner ?? analysisRunnerFor(options.settings, options.policy);
  const runnerLimits = { defaults: options.settings.limits, ceilings: ANALYSIS_LIMIT_CEILINGS };
  const clock = options.clock ?? ((): number => performance.now());
  const signal = options.signal === undefined ? {} : { signal: options.signal };
  const stoppedBy = options.stopped ?? ((): 'cancelled' | undefined => (options.signal?.aborted === true ? 'cancelled' : undefined));
  const nothing = (): never => {
    throw new Error('the template reads nothing');
  };
  const stopResult = (): ToolResult => ({ status: 'refused', code: stoppedBy() ?? 'cancelled' });

  const stopOf = (input: Exclude<AnalysisInputResult, AnalysisInputOk>): InputStopped => {
    recordStop(input);
    const result: ToolResult =
      input.status === 'empty' ? { status: 'refused', code: INPUT_EMPTY_CODE } : input.status === 'stopped' ? (input.reason === 'budget' ? { status: 'refused', code: BUDGET_CODE } : stopResult()) : input.status === 'refused' ? { status: 'refused', code: input.code } : { status: 'failed', code: input.code };
    return new InputStopped(result, sentenceOfStop(input));
  };

  const inputCounts = (input: AnalysisInputOk): void => {
    recordRetrieval(input.retrieval);
    recordStepCounts({ inputNodes: input.projection.nodes.length, inputEdges: input.projection.edges.length }, ['exact'], { inputNodes: 'exact', inputEdges: 'exact' });
  };

  const readInput = async (control: AgentControl, tool: AnalysisToolName): Promise<AnalysisInputOk> => {
    let input: AnalysisInputResult;
    try {
      input = await options.readInput(control, tool);
    } catch (error) {
      if (gateCodeOf(error) === undefined && stoppedBy() !== undefined) throw new InputStopped(stopResult(), ['The turn stopped while the input was being read, so no analysis was started.']);
      throw error;
    }
    if (input.status !== 'ok') throw stopOf(input);
    inputCounts(input);
    return input;
  };

  const stage = (result: ToolResult): { readonly result: ToolResult; readonly staged?: StagedCoverage } => {
    if (!isUsable(result) || result.coverage === undefined || !result.citations.some((citation) => citation.kind === 'coverage')) return { result };
    const staged = options.stageCoverage(result.coverage);
    return { result: { ...result, citations: result.citations.map((citation) => (citation.kind === 'coverage' ? { kind: 'coverage' as const, key: staged.key } : citation)) }, staged };
  };
  const cites = (result: ToolResult | undefined, key: string): boolean => result !== undefined && isUsable(result) && result.citations.some((citation) => citation.kind === 'coverage' && citation.key === key);

  const hostTool = (template: ToolImplementation, run: (args: Readonly<Record<string, unknown>>, control: AgentControl) => Promise<{ readonly result: ToolResult; readonly sentences: readonly string[]; readonly inputSentences?: readonly string[]; readonly scopes?: KeyScopes }>): HostTool => ({
    kind: 'analysis',
    countFields: ANALYSIS_COUNT_FIELDS,
    counts: (_args, result): Readonly<Record<string, number>> => (result === undefined || !isUsable(result) ? {} : { findings: findingsOf(result) }),
    names: () => {
      const scopes = stepNotes.get()?.scopes ?? NO_SCOPES;
      return Object.fromEntries(Object.entries(scopes).filter(([, names]) => names.length > 0).map(([name, names]) => [name, names.slice(0, MAX_NAMES)]));
    },
    implementation: {
      ...template,
      description: `${template.description} ${READ_NOTE}`,
      run: async (args, control) => {
        try {
          const done = await run(args, control);
          const result = done.result.status === 'refused' && done.result.code === 'cancelled' ? stopResult() : done.result;
          if (isUsable(result)) recordStepCounts({}, [result.status === 'ok' ? 'exact' : 'lowerBound'], { findings: result.status === 'ok' ? 'exact' : 'lowerBound' });
          const staged = stage(result);
          const scopes = done.scopes ?? NO_SCOPES;
          for (const [name, names] of Object.entries(scopes)) {
            if (names.length > MAX_NAMES) recordStepCounts({ [`${name}NotListed`]: names.length - MAX_NAMES }, [], { [`${name}NotListed`]: 'exact' });
          }
          stepNotes.set({ sentences: done.sentences, inputSentences: done.inputSentences ?? done.sentences, usable: isUsable(result), scopes, ...(staged.staged === undefined ? {} : { staged: staged.staged }) });
          return staged.result;
        } catch (error) {
          if (!(error instanceof InputStopped)) throw error;
          stepNotes.set({ sentences: error.sentences, inputSentences: error.sentences, usable: false, scopes: NO_SCOPES });
          return error.result;
        }
      },
    },
    describe: (_args, result) => {
      const notes = stepNotes.get();
      if (notes === undefined) return [];
      if (notes.usable && (result === undefined || !isUsable(result))) {
        stepNotes.set({ sentences: notes.inputSentences, inputSentences: notes.inputSentences, usable: false, scopes: NO_SCOPES });
        return notes.inputSentences;
      }
      if (notes.staged !== undefined && !cites(result, notes.staged.key)) stepNotes.set({ sentences: notes.sentences, inputSentences: notes.inputSentences, usable: notes.usable, scopes: notes.scopes });
      return notes.sentences;
    },
    settled: (recorded) => {
      if (recorded) stepNotes.get()?.staged?.publish();
      stepNotes.clear();
    },
  });

  const single = (tool: AnalysisToolName, template: ToolImplementation, make: (projection: () => Promise<Projection>) => ToolImplementation, prepare: (args: Readonly<Record<string, unknown>>) => { readonly args: Readonly<Record<string, unknown>> } | { readonly refusal: ToolResult }, extra: (input: AnalysisInputOk, result: ToolResult) => readonly string[], finish: (result: ToolResult) => ToolResult = (result) => result): HostTool =>
    hostTool(template, async (args, control) => {
      const prepared = prepare(args);
      if ('refusal' in prepared) return { result: prepared.refusal, sentences: [] };
      const held: { input?: AnalysisInputOk } = {};
      const projection = async (): Promise<Projection> => {
        held.input = await readInput(control, tool);
        return held.input.projection;
      };
      const made = await make(projection).run(prepared.args, control);
      const result = finish(held.input === undefined ? made : withInputStop(made, held.input));
      if (tool === 'flow_summary' && held.input !== undefined) stepFans.set(fanMembersOf(held.input.projection, result, { start: textOf(prepared.args['windowStart']), end: textOf(prepared.args['windowEnd']) }));
      const said = held.input === undefined ? undefined : sentencesOf(held.input, result, [...extra(held.input, result), ...droppedSentence(held.input)]);
      return { result, sentences: said?.all ?? [], ...(said === undefined ? {} : { inputSentences: said.input }) };
    });

  const pathLimit = (_input: AnalysisInputOk, result: ToolResult): readonly string[] =>
    result.status === 'partial' && result.omitted.some((entry) => entry.code === 'limit-path-length') ? ['A cycle length above the server\'s path limit was not searched, and how many such cycles exist is unknown.'] : [];

  const findCycles = single(
    'find_cycles',
    createFindCyclesTool({ runner, projection: nothing, ...signal }),
    (projection) => createFindCyclesTool({ runner, projection, ...signal }),
    (args) => ({ args }),
    pathLimit,
  );
  const rankAndGroup = single(
    'rank_and_group',
    createRankAndGroupTool({ runner, projection: nothing, ...signal }),
    (projection) => createRankAndGroupTool({ runner, projection, ...signal }),
    (args) => ({ args }),
    () => [],
    withDisplayCuts,
  );

  const amountsSentence = (input: AnalysisInputOk): readonly string[] => {
    const lost = totalOf(input.report.omittedAmounts);
    const masked = totalOf(input.report.maskedValues);
    const unavailable = totalOf(input.report.unavailableValues);
    for (const [name, total] of [['omittedAmounts', lost], ['maskedValues', masked], ['unavailableValues', unavailable]] as const) {
      if (total !== undefined && 'value' in total) recordStepCounts({ [name]: total.value }, [], { [name]: total.quality });
    }
    return [
      ...(lost === undefined ? [] : [`Link values that were masked, unavailable or unreadable: ${labelText(lost)}. A link with no value is not read for rapid movement and is never scored, and it still counts as a link in the fan-in and fan-out.`]),
      ...(masked === undefined ? [] : [`Masked values in the input: ${labelText(masked)}; they are never compared or shown.`]),
      ...(unavailable === undefined ? [] : [`Unavailable values in the input: ${labelText(unavailable)}.`]),
    ];
  };
  const rapidMovementSentence = (result: ToolResult): readonly string[] => {
    if (!rapidMovementStopped(result)) return [];
    const counted = result.status === 'partial' && result.omitted.some((entry) => entry.code.startsWith('rapid-movement-') && entry.count !== undefined);
    if (isUsable(result) && (counted || listOf(result.output.rapidMovement).length > 0)) return ['The rapid-movement part of this summary stopped before it finished: the rapid-movement findings listed are partial, with the counts and labels the result gives, and what it left out is counted only as the omitted entries say, never as none or zero.'];
    return ['The rapid-movement part of this summary was not done or not finished, so it is not covered: no count or finding is given for it, and its absence shows nothing about it.'];
  };
  const flowSummary = single(
    'flow_summary',
    createFlowSummaryTool({ runner, projection: nothing, clock, ...signal }),
    (projection) => createFlowSummaryTool({ runner, projection, clock, ...signal }),
    (args) => {
      if (args.linkRole !== undefined && args.linkRole !== options.roles.linkRole) return { refusal: INVALID_ARGUMENTS };
      if ([args.windowStart, args.windowEnd].some((instant) => typeof instant === 'string' && !isValidInstant(instant))) return { refusal: INVALID_SETTINGS };
      return { args: { ...args, linkRole: options.roles.linkRole } };
    },
    (input, result) => [...amountsSentence(input), ...rapidMovementSentence(result)],
  );

  const sharedTemplate = createSharedIdentifiersTool({ runner, project: async () => ({ ok: false, code: 'template' }), roles: { actorRole: options.roles.actorRole, identifierRole: options.roles.identifierRole } });
  const sharedIdentifiers = hostTool(sharedTemplate, async (args, control) => {
    const input = await readInput(control, 'shared_identifiers');
    const stopListed = input.report.stopListedIdentifiers;
    if (stopListed !== undefined && 'value' in stopListed) recordStepCounts({ stopListedIdentifiers: stopListed.value }, [], { stopListedIdentifiers: stopListed.quality });
    const stopSentence = stopListed === undefined ? [] : [`${STOP_LISTED_OPENING}${labelText(stopListed)}.`];
    const basis = typeof args.basis === 'string' ? { basis: args.basis } : {};
    const keys = input.report.identifierKeys.map((entry) => entry.key);
    const keyScopes: KeyScopes = { identifierKeys: keys, classScopedKeys: input.report.identifierKeys.filter((entry) => entry.scope === 'class').map((entry) => entry.key), typeScopedKeys: input.report.identifierKeys.filter((entry) => entry.scope === 'type').map((entry) => entry.key) };
    const instances: (string | undefined)[] = keys.length === 0 ? [undefined] : keys;
    const started = clock();
    const runs: ToolResult[] = [];
    let notStarted = 0;
    for (const [index, valueKey] of instances.entries()) {
      if (stoppedBy() !== undefined) return { result: stopResult(), sentences: [], scopes: keyScopes };
      const remaining = Math.floor(options.settings.limits.deadlineMs - (clock() - started));
      if (remaining < 1) {
        notStarted = instances.length - index;
        break;
      }
      const tool = createSharedIdentifiersTool({
        runner,
        project: async () => ({ ok: true, projection: input.projection }),
        roles: { actorRole: options.roles.actorRole, identifierRole: options.roles.identifierRole, ...(valueKey === undefined ? {} : { valueKey }) },
        limits: { deadlineMs: remaining },
        runnerLimits,
        ...signal,
      });
      const done = await tool.run(basis, control);
      if (done.status === 'refused' && done.code === 'cancelled') return { result: done, sentences: [], scopes: keyScopes };
      runs.push(done);
    }
    const result: ToolResult = runs.length === 0 ? { status: 'refused', code: 'deadline' } : withInputStop(mergeRuns(runs, notStarted, keys.length > 0), input);
    const scopes = input.report.identifierKeys.map((entry) => `${entry.key} (${entry.scope === 'class' ? 'one data class' : 'one entity type'}: ${entry.entityTypes.join(', ')})`);
    const valueSentence = runs.length === 0 ? [] : keys.length === 0 ? [NO_VALUE_KEY] : [`${KEY_SCOPES_OPENING}${scopes.join(KEY_SCOPES_JOIN)}${KEY_SCOPES_CLOSING}`];
    const said = sentencesOf(input, result, [...stopSentence, ...valueSentence, ...droppedSentence(input)]);
    return { result, sentences: said.all, inputSentences: said.input, scopes: keyScopes };
  });

  return { find_cycles: findCycles, rank_and_group: rankAndGroup, flow_summary: flowSummary, shared_identifiers: sharedIdentifiers };
}
