import { AGENT_PLAN_PATTERNS_MAX, type AGENT_RUN_CAUSES, type AGENT_STEP_NOT_RUN_REASONS, type AGENT_RUN_ENDED_STATES, type AgentRunEntry, type AgentRunLead, type AgentRunStepOutcome } from '@neburyx/contracts';

export type EndedState = (typeof AGENT_RUN_ENDED_STATES)[number];
export type RunCause = (typeof AGENT_RUN_CAUSES)[number];
export type RunState = 'running' | 'waiting' | EndedState;
export type StepState = 'not run' | 'waiting' | 'running' | 'done' | 'partial' | 'refused' | 'failed' | 'stopped';

export interface RunLimits {
  readonly reads: number;
  readonly timeMs: number;
  readonly steps: number;
  readonly rows: number;
  readonly references: number;
}

/** The documented defaults of a run until the run settings of the environment replace them: the fixed plan's budget of 40 gate reads in 60 seconds. */
export const DEFAULT_RUN_LIMITS: RunLimits = { reads: 40, timeMs: 60_000, steps: 20, rows: 2_000, references: 2_000 };

/** The heartbeat that renews the lease of a run, and how long a lease holds without one (the database clock judges it). */
export const HEARTBEAT_MS = 5_000;
export const LEASE_MS = 15_000;
/** How many due rows an expiry pass takes, and how long it holds them from other passes. */
export const EXPIRY_BATCH = 100;
export const EXPIRY_HOLD_MS = 30_000;

/** The most the durable audit writer can be given for one event (the ceiling of `NEBURYX_AUDIT_WRITE_TIMEOUT_MS`): the grace of a start without its closing event when the configured value is not given to the lifecycle. */
export const AUDIT_WRITE_TIMEOUT_MS = 60_000;

/** How long the shell of a run that ended without a result answers its owner, and how long a run with a result keeps its record. */
export const STATUS_WINDOW_MS = 10 * 60_000;
export const RETENTION_MS = 24 * 60 * 60_000;

export interface PlanStep {
  readonly key: string;
  readonly producesLeads: boolean;
}

/** What a plan declares when a run starts: its version and its ordered step keys, each with the neutral marker of the step that produces the leads. */
export interface PlanDescriptor {
  readonly version: string;
  readonly steps: readonly PlanStep[];
  /** How many patterns of the pack's list the plan will consider in this run, from the list bound at its start; absent, no outcome of the run carries a position. */
  readonly patterns?: number;
}

type CountQuality = 'exact' | 'estimated' | 'lowerBound' | 'unknown';

/** A count with its quality; a count whose quality is `unknown` has no number. */
export type StepCount = { readonly value: number; readonly quality: Exclude<CountQuality, 'unknown'> } | { readonly value?: undefined; readonly quality: 'unknown' };

export interface SummaryEntry {
  readonly key: string;
  readonly producesLeads: boolean;
  readonly state: StepState;
  readonly count?: StepCount;
  readonly reason?: (typeof AGENT_STEP_NOT_RUN_REASONS)[number];
  /** What the plan noted on the step, in order; absent when it noted nothing. */
  readonly outcomes?: readonly AgentRunStepOutcome[];
}

export interface RunUsage {
  readonly reads: number;
  readonly steps: number;
  readonly rows: number;
  readonly refusedSteps: number;
  readonly modelCalls: number;
  /** The calls that ended `done` or `partial`: the one stored fact that tells whether a run did any completed work, kept beside the other counts so the owner, the status and the reaper never disagree. */
  readonly completedCalls: number;
}

export const EMPTY_USAGE: RunUsage = { reads: 0, steps: 0, rows: 0, refusedSteps: 0, modelCalls: 0, completedCalls: 0 };

/** What a run is bound to, read from the request and never from the plan. */
export interface RunBinding {
  readonly userId: string;
  readonly investigationId: string;
  readonly sourceId: string;
  readonly mask: boolean;
  readonly policyVersion: string;
  readonly mappingVersion: string;
  /** The version of the pack's ordered pattern list at the start: a position an outcome stores holds only under it. */
  readonly patternListVersion: string;
}

/** The types of a source hidden from a person, by name. Kept on a run's row and never sent in an answer, an event or a log. */
export interface HiddenNames {
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
}

/** Which wait a run is in and what its waiting step is: identifiers and counts, never a value. The tool, the pattern's position and the declared maximum are absent for a wait that did not give them. */
export interface RunWait {
  readonly id: string;
  readonly stepKey: string;
  readonly tool: string | undefined;
  readonly position: number | undefined;
  readonly maxReads: number | undefined;
  /** The charged reads the run had left when the wait began. */
  readonly readsLeft: number;
}

/** Why a decision did not win: the wait has one already, its window has passed, it names another wait than the run's, the run does not wait, or the run has ended or is ending. */
export type DecisionLoss = 'decided' | 'lapsed' | 'other-wait' | 'not-waiting' | 'ended';

/**
 * Why a decision for a wait did not win, read from the row as it is after the compare-and-set and the store's clock. A Cancel written in the wait ends the run, so it reads `ended`; a wait that is the row's own, undecided and still open
 * cannot have lost, and reads `not-waiting` only if the row changed between the two reads.
 */
export function decisionLossOf(row: RunRow | undefined, waitId: string, nowMs: number): DecisionLoss {
  if (row === undefined || row.closing !== undefined || (row.state !== 'running' && row.state !== 'waiting') || row.waitDecision === 'cancel') return 'ended';
  if (row.state !== 'waiting' || row.wait === undefined) return 'not-waiting';
  if (row.wait.id !== waitId) return 'other-wait';
  if (row.waitDecision !== undefined) return 'decided';
  if (row.waitExpiresAtMs !== undefined && row.waitExpiresAtMs <= nowMs) return 'lapsed';
  return 'not-waiting';
}

export interface RunRow extends RunBinding {
  readonly id: string;
  readonly planVersion: string;
  /** How many patterns of the pack's list the plan considered, kept with the shell so a cleared record still lists the patterns never reached; absent on a row written before it was kept. */
  readonly patternsConsidered?: number;
  /** What was hidden from the person when the run started; absent on a row written before it was kept. */
  readonly hiddenTypes?: HiddenNames;
  readonly state: RunState;
  readonly cause: RunCause | undefined;
  readonly closing: { readonly state: EndedState; readonly cause: RunCause | undefined } | undefined;
  readonly limits: RunLimits;
  readonly usage: RunUsage;
  readonly released: boolean;
  readonly startedAtMs: number;
  readonly deadlineAtMs: number;
  readonly endedAtMs: number | undefined;
  readonly expiresAtMs: number | undefined;
  readonly ownerId: string;
  readonly leaseUntilMs: number;
  readonly cancelRequested: boolean;
  readonly waitStartedAtMs: number | undefined;
  readonly waitExpiresAtMs: number | undefined;
  readonly waitedMs: number;
  /** What was written to the row for the owner to apply: a decision of the investigator, or a Cancel that arrived while the run waited. */
  readonly waitDecision: 'confirm' | 'decline' | 'cancel' | undefined;
  /** The wait the run is in and its waiting step, while it waits; any copy describes and decides the wait from this. */
  readonly wait: RunWait | undefined;
  readonly summary: readonly SummaryEntry[];
  /** The record of the run: one entry for each step that ended, in order, and the leads. Cleared when the run ended without a result. */
  readonly entries: readonly AgentRunEntry[];
  readonly leads: readonly AgentRunLead[];
  readonly recordCleared: boolean;
  /** The durable `agent.run.closed` event of this run is stored, committed with this mark: a run taken over after it finalizes and writes nothing again. */
  readonly closeLogged: boolean;
  /** The durable `agent.run.expired` event of this run is stored, committed with this mark: the row may then be removed. */
  readonly expiryLogged: boolean;
}

const KEY_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;

/** The reasons a descriptor is refused; the start answers one code and the work notes keep the list. */
export type DescriptorFault = 'version' | 'no-steps' | 'key' | 'duplicate-key' | 'too-many-steps' | 'leads' | 'patterns';

/** Checks a plan's descriptor: a value-free version and keys, no duplicate key, no more keys than the steps limit and at most one step that produces the leads. */
export function descriptorFault(descriptor: PlanDescriptor, maxSteps: number): DescriptorFault | undefined {
  if (!/^[A-Za-z0-9._:/-]{1,64}$/.test(descriptor.version)) return 'version';
  if (descriptor.steps.length === 0) return 'no-steps';
  if (descriptor.steps.length > maxSteps) return 'too-many-steps';
  if (descriptor.steps.some((step) => !KEY_PATTERN.test(step.key))) return 'key';
  if (new Set(descriptor.steps.map((step) => step.key)).size !== descriptor.steps.length) return 'duplicate-key';
  if (descriptor.steps.filter((step) => step.producesLeads).length > 1) return 'leads';
  if (descriptor.patterns !== undefined && !(Number.isInteger(descriptor.patterns) && descriptor.patterns >= 0 && descriptor.patterns <= AGENT_PLAN_PATTERNS_MAX)) return 'patterns';
  return undefined;
}

/** The plan step that runs the pack's patterns. */
export const RUN_PATTERNS = 'run-patterns';

/** The states of a step that gave no usable answer: a run that holds one never found nothing, since that step checked nothing. */
export const FAILED_STEP_STATES: ReadonlySet<SummaryEntry['state']> = new Set(['failed', 'refused', 'stopped']);
/** The states of a step that did not complete its check: those that gave no usable answer, and one that answered for part of what it checked. A run that holds one is partial. */
export const INCOMPLETE_STEP_STATES: ReadonlySet<SummaryEntry['state']> = new Set([...FAILED_STEP_STATES, 'partial']);

export const initialSummary = (descriptor: PlanDescriptor): readonly SummaryEntry[] => descriptor.steps.map((step) => ({ key: step.key, producesLeads: step.producesLeads, state: 'not run' }));

/** The one state of a plan step from the states of its calls: running if any is in flight, else waiting, failed, stopped, refused (all refused), partial (any partial, or refused mixed with others), else done. */
export function combineStepStates(all: readonly StepState[]): StepState {
  // a call that was dropped (declined, or its confirmation lapsed) never ran: it counts for nothing beside the calls that did
  const calls = all.filter((state) => state !== 'not run');
  if (calls.length === 0) return 'not run';
  if (calls.includes('running')) return 'running';
  if (calls.includes('waiting')) return 'waiting';
  if (calls.includes('failed')) return 'failed';
  if (calls.includes('stopped')) return 'stopped';
  if (calls.every((state) => state === 'refused')) return 'refused';
  if (calls.includes('partial') || calls.includes('refused')) return 'partial';
  return 'done';
}

/** The outcomes of a call that was refused, by the dispatch or by the tool. */
export const REFUSED_OUTCOMES: ReadonlySet<string> = new Set(['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments']);

/**
 * The state of one call from its outcome, the one mapping the run's steps and its checked list share: a call stopped by the run's signal is `stopped` unless it returned a result, and an `ok` whose own read stopped at a ceiling (a page
 * limit, the read budget) answered for part of what it asked: `partial`.
 */
export const stepStateOf = (outcome: string, stopped: boolean, reached?: string): StepState => {
  if (stopped && outcome !== 'ok' && outcome !== 'partial') return 'stopped';
  if (outcome === 'ok') return reached === undefined ? 'done' : 'partial';
  if (outcome === 'partial') return 'partial';
  if (outcome === 'waited') return 'waiting';
  if (REFUSED_OUTCOMES.has(outcome)) return 'refused';
  return 'failed';
};

const SEVERITY: Readonly<Record<CountQuality, number>> = { exact: 0, estimated: 1, lowerBound: 2, unknown: 3 };

/** The sum of the counts of the calls of one step, with the weakest of their qualities: `exact` only if all are. A call whose quality is unknown makes the sum unknown, with no number: a known subtotal never stands for the total. */
export function sumCounts(counts: readonly (StepCount | undefined)[]): StepCount | undefined {
  const held = counts.filter((count): count is StepCount => count !== undefined);
  if (held.length === 0) return undefined;
  if (held.some((count) => count.quality === 'unknown')) return { quality: 'unknown' };
  const weakest = held.reduce<Exclude<CountQuality, 'unknown'>>((worst, count) => (count.quality !== 'unknown' && SEVERITY[count.quality] > SEVERITY[worst] ? count.quality : worst), 'exact');
  return { value: held.reduce((total, count) => total + (count.value ?? 0), 0), quality: weakest };
}

/** Whether a run holds a result: it finished, found nothing, or reached a limit after completed work. Decided from stored facts only, so a record that was not yet physically cleared is still withheld from a run that has none. */
export const hasResultOf = (row: Pick<RunRow, 'state' | 'usage'>): boolean => row.state === 'finished' || row.state === 'found-nothing' || (row.state === 'limit-reached' && row.usage.completedCalls > 0);

/** The mapping's version as an event holds it. The version is a plain hash of the source's configuration, address included, so a guess could be confirmed from it: what is stored is keyed by the application. */
export const recordedMappingVersion = (request: { readonly signText?: (canonical: string) => string }, version: string): string => request.signText?.(JSON.stringify(['audit-mapping-version', 1, version])) ?? 'unkeyed';
