import { randomUUID } from 'node:crypto';
import { AGENT_COUNT_QUALITIES, AGENT_RUN_EXPIRY_REASONS, type AgentStepOutcomeCode, AGENT_STEP_OUTCOMES_MAX, type AgentStepFinding, SYSTEM_ACTOR_ID, agentRunEntrySchema, agentRunStepOutcomeSchema, type AgentRunStepOutcome, agentRunLeadsSchema, AGENT_RUN_MAX_LEADS, ExtensionRefusal, rulesFailureOf, type AgentRunEntry, type AgentRunLead, type AuditEvent, type AuditResult, type AuditSink, type AuditTransaction, type ExtensionRequest, type SchemaReadsCost, rethrowRulesFailure } from '@neburyx/contracts';
import type { createHostDispatch } from '@neburyx/ee-assistant-agent';
import { z } from 'zod';
import {
  combineStepStates,
  REFUSED_OUTCOMES,
  stepStateOf,
  descriptorFault,
  AUDIT_WRITE_TIMEOUT_MS,
  EMPTY_USAGE,
  LEASE_MS,
  HEARTBEAT_MS,
  initialSummary,
  FAILED_STEP_STATES,
  sumCounts,
  RETENTION_MS,
  STATUS_WINDOW_MS,
  hasResultOf,
  type EndedState,
  type PlanDescriptor,
  type RunBinding,
  type RunCause,
  type RunLimits,
  type RunRow,
  type RunUsage,
  type RunWait,
  type StepCount,
  type StepState,
  type SummaryEntry,
  recordedMappingVersion,
} from './model.js';
import { narrowedFrom } from './status.js';
import { isAuditComplete, runTraceOf, type RunAuditReader } from './audit-reader.js';
import { DEFAULT_WAIT_EXPIRY_MS } from './settings.js';
import { AgentRunStoreError, type AgentRunStore, type DecisionWrite, type LoggedWrite, type RemovalHook } from './run-store.js';
import { writeLook } from './write-look.js';

type HostDispatch = ReturnType<typeof createHostDispatch>;
export type StepRequest = Parameters<HostDispatch['run']>[0];
type StepControl = Parameters<HostDispatch['run']>[1];

export const RUN_STARTED_ACTION = 'agent.run.started';
export const RUN_CLOSED_ACTION = 'agent.run.closed';
export const RUN_REFUSED_ACTION = 'agent.run.refused';
export const RUN_UNCONFIRMED_ACTION = 'agent.run.unconfirmed';
export const RUN_EXPIRED_ACTION = 'agent.run.expired';
export const RUN_REMOVAL_FAILED_ACTION = 'agent.run.removal-failed';

/** What a plan answers when it finishes: the plan's own declaration, never inferred by the run. */
export type PlanResult = 'finished' | 'found-nothing';

/** What a step came to. A dispatch answer, whatever its outcome, carries the step's references as its entry holds them and its typed, value-free findings (none for a refusal, a failure or a read); a refusal of the handle carries nothing more. */
export type StepAnswer = { readonly ok: true; readonly text: string; readonly stepId: string; readonly outcome: Awaited<ReturnType<HostDispatch['run']>>['outcome']; readonly references: readonly string[]; readonly findings: readonly AgentStepFinding[]; /** The count qualities of the step's coverage, value-free; absent when the step gave none. */ readonly coverage?: readonly (typeof AGENT_COUNT_QUALITIES)[number][] } | { readonly ok: false; readonly code: 'undeclared-key' | 'run-stopped' | 'run-waiting' | 'invalid-outcome' };

/** A value-free tag of a step that calls a pattern: the pattern's position in the pack's list bound at the start. The run writes the `pattern-called` outcome with the call's own entry. */
export interface StepTag {
  readonly position: number;
}

/** What a note answers: stored, or the reason it was refused with nothing stored. */
export type NoteAnswer = { readonly ok: true } | { readonly ok: false; readonly code: 'undeclared-key' | 'run-stopped' | 'invalid-outcome' };

/** What a plan gets: the one way to take a step. Every call is made through the run's dispatch, under one declared key. */
export interface RunHandle {
  readonly signal: AbortSignal;
  step(key: string, call: StepRequest, tag?: StepTag): Promise<StepAnswer>;
  /** Records a value-free outcome of the plan's own on the summary entry of a declared step: a code of the closed list, and where it has them a position in the pack's list, a step entry of this run under the same key and a labelled count. */
  note(key: string, outcome: AgentRunStepOutcome): Promise<NoteAnswer>;
  /** What the run has left, read-only: the charged read units, the entry slots (every dispatched call takes one, a refused one included) and the element keys its record may still take. */
  remaining(): RunRemaining;
  /** Sets the leads of the run's record: value-free reason codes and references the record already holds. Answers the reason it refused, never a partial write. */
  setLeads(leads: readonly AgentRunLead[]): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: 'invalid-leads' | 'record-size' | 'run-stopped' }>;
  /**
   * Waits for the investigator's decision on a heavy call of a declared step, through the run's one wait (its decision, its lapse and Cancel). A pre-call wait (`call` given) records a new pending call under the key and makes no read; a
   * post-probe wait (no `call`) holds the dispatch's continuation of the key's last call, which answered `waited`. On a confirm the call runs once, filling the pending call, only if it still fits what the run has left; otherwise the
   * pending call is `not run` with the reason `over-allowance`. A decline, a lapse and a confirm that does not fit read nothing and discard a held continuation.
   */
  wait(key: string, pending: PendingCall): Promise<WaitAnswer>;
}

/** A heavy call that waits for the investigator. */
export interface PendingCall {
  /** The call a pre-call wait holds; absent for a post-probe wait, whose confirm runs the dispatch's own continuation of the probe. */
  readonly call?: StepRequest;
  readonly tag?: StepTag;
  /** Whether the call still fits what the run has left, judged once the investigator confirms. */
  readonly fits: (left: RunRemaining) => boolean;
  /** What the waiting call reads, by its tool's name on the run's dispatch, and the most gate reads it declares. Value-free. */
  readonly description: { readonly reads: string; readonly maxReads: number };
}

/** The waiting step of a run as the investigator is asked about it: the wait's ID, the step's key from the plan, what the call reads and its declared maximum. No value. */
export interface WaitDescription {
  readonly waitId: string;
  readonly key: string;
  readonly reads: string;
  readonly maxReads: number;
}

/** What the run's row keeps of a waiting step besides its key: the tool the call reads through, the pattern's position and the declared maximum, where the wait has them. */
interface WaitStep {
  readonly tool: string | undefined;
  readonly position: number | undefined;
  readonly maxReads: number | undefined;
}

/** What a wait came to: the confirmed call's answer, or the reason it did not run; or the reason the wait was refused or ended with the run. */
export type WaitAnswer =
  | { readonly ok: true; readonly decision: 'confirm'; readonly answer: StepAnswer }
  | { readonly ok: true; readonly decision: 'declined' | 'confirmation-expired' | 'over-allowance' }
  | { readonly ok: false; readonly code: 'undeclared-key' | 'run-stopped' | 'invalid-wait' };

export type RunPlan = (run: RunHandle) => Promise<PlanResult>;

export interface RunRemaining {
  readonly reads: number;
  readonly entries: number;
  readonly references: number;
  /** The distinct element keys the run's record holds so far: the most an analysis of what the run read takes as its input. */
  readonly held: number;
  /** The analysis tools installed on the run's dispatch, by name: the ones the source's roles allow. Value-free. */
  readonly analyses: readonly string[];
}

/** The request of the person who starts a run, without the signal of that request: a run outlives it and has a signal of its own. */
export type StartRequest = Omit<ExtensionRequest, 'signal'>;

export interface StartInput {
  readonly request: StartRequest;
  readonly investigationId: string;
  readonly descriptor: PlanDescriptor;
  readonly plan: RunPlan;
  /** The version of the pattern list the plan was built from; a start whose scope gives another (the list changed in between) is refused as not available. */
  readonly patternListVersion?: string;
}

/** The scope a run is bound to now; a scope with no pattern list version has the empty one. `unavailable`: the source cannot be served now, which is no loss of the person's access. */
export type ScopeResolution = { readonly status: 'ok'; readonly scope: Omit<RunBinding, 'userId' | 'investigationId' | 'patternListVersion'> & { readonly patternListVersion?: string } } | /** `fault`: the checks could not be made, which says nothing of the person. */ { readonly status: 'not-available'; readonly fault?: true } | { readonly status: 'unavailable' } | { readonly status: 'closed' };

/** What the run gives the code that builds the dispatch: the request with the run's own signal, the scope, the run's limits as ceilings and its usage. */
export interface RunDispatchContext {
  readonly request: ExtensionRequest;
  /** The run's binding: the source, the investigation, the mask and the version of the pack's pattern list the run is bound to. */
  readonly scope: { readonly sourceId: string; readonly investigationId: string; readonly mask: boolean; readonly patternListVersion: string };
  readonly limits: RunLimits;
  readonly runCeilings: { readonly steps: number; readonly reads: number; readonly rows: number };
  readonly usage: () => { readonly steps: number; readonly reads: number; readonly rows: number };
  /** The dispatch reports each model call it makes within the run here; the run counts it exactly, and the plan can never set the count. */
  readonly modelCall: () => void;
  /** Aborts when the run's active time is spent, with the reason `deadline`: the dispatch stops its reads and refuses later steps as over the time limit. */
  readonly deadline: AbortSignal;
  /** The element keys the run's record may still take: the dispatch admits each page of a tool that declares its keys per page against it. */
  readonly referencesLeft: () => number;
  /** Whether the plan has noted an outcome of this code on a step of the run so far: a value-free fact a later step may act on. */
  readonly noted: (code: AgentStepOutcomeCode) => boolean;
}

export interface AgentRunDeps {
  readonly store: AgentRunStore;
  readonly durable: () => AuditSink | undefined;
  /** Writes a loss-tolerant event: it returns at once and a failed write never changes an answer. */
  readonly queue: (event: AuditEvent) => void;
  readonly resolveScope: (request: StartRequest, investigationId: string) => Promise<ScopeResolution>;
  readonly createDispatch: (context: RunDispatchContext) => Pick<HostDispatch, 'run' | 'counts' | 'takeFailedStep'> & Partial<Pick<HostDispatch, 'waits' | 'resume'>> & { /** The analysis tools the dispatch installed, by name; none when absent. */ readonly analyses?: readonly string[] };
  readonly limits: RunLimits;
  readonly waitExpiryMs?: number;
  readonly ownerId?: string;
  readonly newId?: () => string;
  readonly now?: () => number;
  /** Removes the rows that carry a run ID beside the run, in the transaction of the removal (the continuation rows of a heavy step register theirs here). */
  readonly removalHook?: RemovalHook;
  /** Reads the durable events of a run by its ID: the reaper counts the steps of a run it takes over from them (without a reader it takes none over), and `verify` checks a run against them. */
  readonly runEvents: RunAuditReader;
  /** The configured time the durable audit writer is given for one event; a start without its closing event is not called unconfirmed before this has passed after the lease. Absent, the ceiling of the setting. */
  readonly auditWriteTimeoutMs?: number;
}

export type StartResult =
  | { readonly ok: true; readonly runId: string; /** Resolves when the run has ended and its end was reported; for a test and for a shutdown. */ readonly settled: Promise<void> }
  | { readonly ok: false; readonly code: 'NOT_AVAILABLE' | 'INVESTIGATION_CLOSED' | 'INVALID_PLAN' | 'AUDIT_UNAVAILABLE' | 'STORE_UNAVAILABLE' }
  | { readonly ok: false; readonly code: 'RUN_IN_PROGRESS'; readonly runId: string };

const startSchema = z.strictObject({
  request: z.custom<StartRequest>((value) => typeof value === 'object' && value !== null),
  investigationId: z.string().min(1).max(64),
  descriptor: z.strictObject({ version: z.string(), steps: z.array(z.strictObject({ key: z.string(), producesLeads: z.boolean() })), patterns: z.number().optional() }),
  plan: z.custom<RunPlan>((value) => typeof value === 'function'),
  patternListVersion: z.string().optional(),
});

const RESULT_OF_STATE: Readonly<Record<EndedState, AuditResult>> = { finished: 'success', 'found-nothing': 'success', cancelled: 'partial', failed: 'failed', 'limit-reached': 'partial' };

/** How a run ends when the check of its person does not let it go on. A check that could not be made says nothing of the person, and neither does a source that cannot be served now, so neither is lost access. */
const CHECK_ENDS = { lost: { state: 'cancelled', cause: 'access-lost' }, unchecked: { state: 'failed', cause: 'access-unchecked' }, unserved: { state: 'failed', cause: 'dispatch-error' } } as const;
type CheckFailure = keyof typeof CHECK_ENDS;

const isFault = (current: ScopeResolution): boolean => current.status === 'not-available' && current.fault === true;

/** Why a run's record went, from how it ended: the closed list of the expiry event. */
const expiryReasonOf = (state: EndedState, cause: RunCause | undefined): (typeof AGENT_RUN_EXPIRY_REASONS)[number] => {
  if (state === 'cancelled') return 'cancelled';
  if (state === 'failed') return cause === 'restart' ? 'restart' : 'failed';
  return cause === 'time' ? 'time-limit' : 'limit';
};

const isAuditFailure = (error: unknown): boolean => error instanceof ExtensionRefusal && error.code === 'AUDIT_UNAVAILABLE';

interface Call {
  readonly state: StepState;
  readonly count?: StepCount;
  readonly reason?: SummaryEntry['reason'];
}

/** The ceilings and budgets a dispatch names that end a run, and the cause each gives. A page stop, a byte stop and a concurrent-reads refusal are not here: the step is partial or refused and the run continues. */
const LIMIT_CAUSE: Readonly<Record<string, RunCause>> = { reads: 'reads', 'run-reads': 'reads', steps: 'steps', 'run-steps': 'steps', rows: 'rows', 'run-rows': 'rows', time: 'time' };
const MAX_TIMER_MS = 2_147_483_647;
/** The runs a process remembers reporting; the database decides on a restart, so the memory is bounded. */
const REPORTED_CAP = 1_000;
/** How long a closing event waits for a step stopped by the signal to store its own event. */
const STEP_STOP_WAIT_MS = 2_000;


const QUALITY_RANK = ['exact', 'estimated', 'lowerBound', 'unknown'] as const;

/** The count a step reports for its own call: the rows the run retrieved, labelled with the weakest quality the gate gave this call's coverage (a partial step is a lower bound at best); a count whose quality is `unknown` has no number. */
const countOf = (state: StepState, rows: number, coverage: readonly (typeof QUALITY_RANK)[number][]): StepCount | undefined => {
  if (state !== 'done' && state !== 'partial') return undefined;
  const weakest = coverage.reduce<(typeof QUALITY_RANK)[number]>((worst, each) => (QUALITY_RANK.indexOf(each) > QUALITY_RANK.indexOf(worst) ? each : worst), state === 'partial' ? 'lowerBound' : 'exact');
  return weakest === 'unknown' ? { quality: 'unknown' } : { value: rows, quality: weakest };
};

/** The outcomes a plan notes when it stopped a step short of what it meant to read. */
export const STOPPED_SHORT: ReadonlySet<string> = new Set(['widening-stopped-at-budget', 'widening-cut']);

/** The count of an analysis step: its findings, exact when it ran to the end, a lower bound when it was partial; none when nothing was counted. */
const findingsCountOf = (state: StepState, findings: number): StepCount | undefined => (state === 'done' ? { value: findings, quality: 'exact' } : state === 'partial' ? { value: findings, quality: 'lowerBound' } : undefined);

/** Raised inside a plan when the run has ended under it, so the plan stops where it is. */
class RunEnded extends Error {
  constructor() {
    super('the run has ended');
    this.name = 'RunEnded';
  }
}

export function createAgentRuns(deps: AgentRunDeps) {
  const { store } = deps;
  const newId = deps.newId ?? randomUUID;
  const now = deps.now ?? Date.now;
  const ownerId = deps.ownerId ?? randomUUID();
  const waitExpiryMs = deps.waitExpiryMs ?? DEFAULT_WAIT_EXPIRY_MS;
  const auditGraceMs = deps.auditWriteTimeoutMs ?? AUDIT_WRITE_TIMEOUT_MS;
  /** The longest a run can stay open, from the configured limits: its active time, a wait for each step it may take, the lease that lapses after it and the time the audit writer is given. */
  const longestRunMs = deps.limits.timeMs + deps.limits.steps * waitExpiryMs + LEASE_MS + auditGraceMs;
  /** The runs this process owns, by ID: the entries of a wait and a decision reach a run through it. */
  const live = new Map<string, { readonly enterWait: (key: string) => Promise<boolean>; readonly leaveWait: (outcome: 'resumed' | 'declined' | 'lapsed') => Promise<'left' | 'not-waiting' | 'failed'>; readonly end: (state: EndedState, cause: RunCause | undefined) => Promise<EndedState | undefined>; readonly waiting: () => WaitDescription | undefined }>();
  /** The runs already reported unconfirmed by this process, so a pass does not report one twice. */
  const reported = new Set<string>();
  /** The runs whose unconfirmed event this process stored before an expiry event, so a retry of the expiry does not store it twice. */
  const written = new Set<string>();
  const remember = (runId: string): void => {
    if (reported.size >= REPORTED_CAP) reported.clear();
    reported.add(runId);
  };

  const systemEvent = (row: RunRow, action: string, result: AuditResult, run: NonNullable<Extract<AuditEvent['detail'], { run: unknown }>['run']>): AuditEvent => ({
    actorId: row.userId,
    actorRole: 'system',
    action,
    result,
    sourceId: row.sourceId,
    investigationId: row.investigationId,
    traceId: `run-${row.id}`,
    detail: { run },
  });

  /** Stores an event on the durable writer; false when it could not be stored, so the caller keeps what it was about to remove. */
  const writeDurable = async (event: AuditEvent): Promise<boolean> => {
    const writer = deps.durable();
    if (writer === undefined) return false;
    try {
      await writer.record(event);
      return true;
    } catch {
      return false;
    }
  };

  /** The write a marked store call runs: the event, through the transaction of the mark when the store gives one. */
  const logged = (event: AuditEvent) => async (transaction?: AuditTransaction): Promise<void> => {
    const writer = deps.durable();
    if (writer === undefined) throw new Error('no durable audit writer is attached');
    if (transaction === undefined) await writer.record(event);
    else await writer.record(event, { transaction });
  };

  /** The one grace rule for a start with no closing event: when its lease last held (a run in progress: its lease; an ended run: its end and one lease), the audit write timeout must have passed since. */
  const graceElapsed = (lastHeldMs: number, at: number): boolean => at - lastHeldMs > auditGraceMs;
  const lastHeldOf = (row: RunRow): number => (row.state === 'running' || row.state === 'waiting' ? row.leaseUntilMs : (row.endedAtMs ?? row.leaseUntilMs) + LEASE_MS);

  /** Whether the closing event of a run is stored: its mark, else the audit itself; undefined when the audit cannot be read. */
  const closeStored = async (row: RunRow): Promise<boolean | undefined> => {
    if (row.closeLogged) return true;
    const evidence = await deps.runEvents(row.id).catch(() => undefined);
    return evidence === undefined ? undefined : evidence.closed !== undefined;
  };

  /** Ends one run whose lease lapsed: a row never released is deleted with no event; otherwise one compare-and-set takes the run over, its closing event is stored and its final state set. Whoever loses the compare-and-set does nothing. */
  async function reapOne(row: RunRow): Promise<boolean> {
    if (!row.released) return store.removeLapsed(row.id).catch(() => false);
    let marker;
    try {
      marker = await store.takeOver(row.id, ownerId);
    } catch {
      return false;
    }
    if (marker === undefined) return false;
    const at = await store.now().catch(() => row.startedAtMs);
    // the closing counts come from the durable step events: a crash between a step's event and its progress write leaves the row behind the audit
    const evidence = await deps.runEvents(row.id).catch(() => undefined);
    // the audit cannot be read: the counts would be the row's, which the step events may be ahead of, so the run stays claimed and the next pass takes it over again
    if (evidence === undefined) return false;
    const usage: RunUsage = { ...row.usage, steps: evidence.steps, refusedSteps: evidence.refusedSteps };
    let state = marker.state;
    let cause = marker.cause;
    if (!marker.closeLogged) {
      try {
        const closedEvent = systemEvent(row, RUN_CLOSED_ACTION, RESULT_OF_STATE[state], { phase: 'closed', runId: row.id, state, ...(cause === undefined ? {} : { cause }), steps: usage.steps, refusedSteps: usage.refusedSteps, cost: { reads: usage.reads, rows: usage.rows, timeMs: Math.max(0, at - row.startedAtMs - row.waitedMs), modelCalls: usage.modelCalls, schemaReads: { quality: 'unknown' } } });
        // the event and its mark are one commit: a run taken over again after it writes nothing a second time
        if ((await store.logClose(row.id, ownerId, logged(closedEvent))) === 'lost') return false;
      } catch {
        // the run ends failed with cause audit; it is reported unconfirmed by the pass that finds it once the lease and audit grace have passed, never before
        state = 'failed';
        cause = 'audit';
      }
    }
    const withResult = hasResultOf({ state, usage });
    // a decline that won the wait before the owner died stands: the step never ran
    // from the row as the takeover found it, not from the list the pass started from: a decline and a Cancel can land between the two
    const summary = marker.summary.map((entry) => (entry.state === 'waiting' && marker.waitDecision === 'decline' ? { key: entry.key, producesLeads: entry.producesLeads, state: 'not run' as const, reason: 'declined' as const } : entry.state === 'running' || entry.state === 'waiting' ? { ...entry, state: 'stopped' as const } : entry));
    const expiryStored = withResult ? false : marker.expiryLogged || (await store.logExpiry(row.id, ownerId, logged(systemEvent(row, RUN_EXPIRED_ACTION, 'success', { phase: 'expired', runId: row.id, reason: expiryReasonOf(state, cause) }))).then((result) => result !== 'lost', () => false));
    await store.finalize(row.id, ownerId, { state, cause, clearRecord: !withResult && expiryStored, expiresInMs: withResult ? RETENTION_MS : STATUS_WINDOW_MS, summary, usage }).catch(() => false);
    return true;
  }

  /**
   * The reaper: ends every run whose lease has lapsed (of one person when given), and reports once the runs whose closing event could not be stored. It runs when a person starts a run, when a lapsed run is read or cancelled and from an expiry pass; the database clock decides what has lapsed.
   * Answers how many runs it ended.
   */
  async function reap(userId?: string): Promise<number> {
    let ended = 0;
    let lapsed: readonly RunRow[] = [];
    try {
      lapsed = await store.lapsed(userId);
    } catch {
      return 0;
    }
    for (const row of lapsed) if (await reapOne(row).catch(() => false)) ended += 1;
    if (userId === undefined) {
      const missing = await store.unconfirmed(LEASE_MS + auditGraceMs).catch(() => [] as readonly RunRow[]);
      for (const row of missing) {
        if (reported.has(row.id)) continue;
        // a closing event that is stored, whatever the row says, is not unconfirmed; one that cannot be checked is left for the next pass
        if ((await closeStored(row)) !== false) continue;
        remember(row.id);
        deps.queue(systemEvent(row, RUN_UNCONFIRMED_ACTION, 'failed', { phase: 'unconfirmed', runId: row.id }));
      }
    }
    return ended;
  }

  /** A failed audit run whose closing event is not stored has its `agent.run.unconfirmed` event stored before its expiry event; one whose closing event is stored has none. False when the audit cannot say or the write failed: the caller leaves the run for the next pass. */
  const unconfirmedSettled = async (row: RunRow): Promise<boolean> => {
    if (row.state !== 'failed' || row.cause !== 'audit' || row.expiryLogged) return true;
    const stored = await closeStored(row);
    if (stored === undefined) return false;
    if (stored || written.has(row.id)) return true;
    const at = await store.now().catch(() => undefined);
    if (at === undefined || !graceElapsed(lastHeldOf(row), at)) return false;
    if (!(await writeDurable(systemEvent(row, RUN_UNCONFIRMED_ACTION, 'failed', { phase: 'unconfirmed', runId: row.id })))) return false;
    if (written.size >= REPORTED_CAP) written.clear();
    written.add(row.id);
    return true;
  };

  /** Writes the missing expiry event of each ended run without a result whose record is still in its row, and then clears the record: never the other way round. A failure leaves the record for the next pass. */
  async function clearRecords(): Promise<void> {
    const left = await store.unclearedRecords().catch(() => [] as readonly RunRow[]);
    for (const row of left) {
      if (row.state === 'running' || row.state === 'waiting' || hasResultOf(row)) continue;
      if (!(await unconfirmedSettled(row))) continue;
      if (!row.expiryLogged) {
        const stored = await store.logExpiry(row.id, undefined, logged(systemEvent(row, RUN_EXPIRED_ACTION, 'success', { phase: 'expired', runId: row.id, reason: expiryReasonOf(row.state, row.cause) }))).catch(() => 'lost' as const);
        if (stored === 'lost') continue;
      }
      await store.clearRecord(row.id).catch(() => false);
    }
  }

  /**
   * The removal of the rows past their expiry. A row goes only after its `agent.run.expired` event is stored on the durable writer (a run that ended with its record cleared stored it then; a kept record, reason `retention`, stores it here), a failed audit run also has its `agent.run.unconfirmed`
   * stored first, and the removal and the hook's rows are one transaction. A row whose event could not be stored stays, and the next pass tries again (a start, end or read of a run, or the hourly removal of old run records); one failure event is queued for the pass.
   * Answers how many runs it removed.
   */
  async function expire(): Promise<number> {
    const failure = (): void => deps.queue({ actorId: SYSTEM_ACTOR_ID, actorRole: 'system', action: RUN_REMOVAL_FAILED_ACTION, result: 'failed', traceId: 'run-expiry', detail: { run: { phase: 'removal-failed' } } });
    // a lapsed run is ended by whoever runs the pass, as by a start or a read
    await reap();
    // the record of a run without a result whose expiry event or clearing did not follow its end goes now, not when its shell expires; the shell and its status stay
    await clearRecords();
    let due: readonly RunRow[];
    try {
      due = await store.expired();
    } catch {
      failure();
      return 0;
    }
    const ready: string[] = [];
    let held = false;
    for (const row of due) {
      if (!(await unconfirmedSettled(row))) {
        held = true;
        continue;
      }
      if (!row.expiryLogged) {
        const reason = hasResultOf(row) ? 'retention' : expiryReasonOf(row.state === 'running' || row.state === 'waiting' ? 'failed' : row.state, row.cause);
        const stored = await store.logExpiry(row.id, undefined, logged(systemEvent(row, RUN_EXPIRED_ACTION, 'success', { phase: 'expired', runId: row.id, reason }))).catch(() => 'lost' as const);
        if (stored === 'lost') {
          held = true;
          continue;
        }
      }
      ready.push(row.id);
    }
    let removed: readonly RunRow[] = [];
    if (ready.length > 0) {
      try {
        removed = await store.removeExpired(ready, deps.removalHook);
      } catch {
        held = true;
      }
    }
    if (held) failure();
    return removed.length;
  }

  const refusedEvent = (request: StartRequest, reason: 'not-available' | 'closed' | 'already-running' | 'invalid-plan', binding?: { readonly sourceId: string; readonly investigationId: string }, result: AuditResult = 'refused'): AuditEvent => ({
    actorId: request.principalId,
    actorRole: request.principalRole,
    action: RUN_REFUSED_ACTION,
    result,
    ...(binding === undefined ? {} : binding),
    traceId: request.traceId,
    detail: { run: { phase: 'refused', reason } },
  });

  /** The scope a start would run under, or the refusal of the start with its event. Records past their time go first, as at every start. */
  async function scopeOfStart(request: StartRequest, investigationId: string) {
    await reap(request.principalId);
    await expire();
    const resolved = await deps.resolveScope(request, investigationId).catch((error: unknown) => {
      // a scope that could not be asked for decides nothing about the person, and the attempt is recorded all the same
      deps.queue(refusedEvent(request, 'not-available', undefined, 'failed'));
      throw error;
    });
    if (resolved.status === 'ok') return { ok: true as const, scope: resolved.scope };
    // a source that cannot be served now is not a refusal of the person
    deps.queue(resolved.status === 'closed' ? refusedEvent(request, 'closed') : refusedEvent(request, 'not-available', undefined, resolved.status === 'unavailable' ? 'refused' : resolved.fault === true ? 'failed' : 'denied'));
    return { ok: false as const, code: resolved.status === 'closed' ? ('INVESTIGATION_CLOSED' as const) : ('NOT_AVAILABLE' as const) };
  }

  /**
   * A start whose selection leaves nothing to plan, asked about as a start is, so that a source the person may not read or that cannot be served is answered and recorded as such rather than as keys that cannot be used.
   * `notHad` is the result to record where nothing of the source came into view and the scope refuses nothing: the view was not had all the same.
   */
  async function refuseUnplanned(request: StartRequest, investigationId: string, notHad: 'refused' | 'failed' | undefined) {
    const resolved = await scopeOfStart(request, investigationId);
    if (!resolved.ok) return resolved;
    if (notHad !== undefined) deps.queue(refusedEvent(request, 'not-available', undefined, notHad));
    return undefined;
  }

  async function start(raw: StartInput): Promise<StartResult> {
    const parsed = startSchema.safeParse(raw);
    if (!parsed.success) {
      const request = (raw as { readonly request?: StartRequest }).request;
      if (request !== undefined) deps.queue(refusedEvent(request, 'invalid-plan'));
      return { ok: false, code: 'INVALID_PLAN' };
    }
    const input = raw;
    const { request, descriptor } = input;
    if (descriptorFault(descriptor, deps.limits.steps) !== undefined) {
      deps.queue(refusedEvent(request, 'invalid-plan'));
      return { ok: false, code: 'INVALID_PLAN' };
    }
    const resolved = await scopeOfStart(request, input.investigationId);
    if (!resolved.ok) return resolved;
    if (input.patternListVersion !== undefined && input.patternListVersion !== (resolved.scope.patternListVersion ?? '')) {
      deps.queue(refusedEvent(request, 'not-available'));
      return { ok: false, code: 'NOT_AVAILABLE' };
    }
    const binding: RunBinding = { userId: request.principalId, investigationId: input.investigationId, ...resolved.scope, patternListVersion: resolved.scope.patternListVersion ?? '' };
    // Kept only what was hidden both when the plan was made and now. Read now, since the request's catalogs hide every type when the policy could not be asked, and a row saying so would never be narrowed again; held to the catalogs,
    // since a type hidden after them was in view of the plan, so the run is narrowed for it
    let hidden;
    try {
      hidden = request.hiddenTypesNow === undefined ? request.hiddenTypes?.(binding.sourceId) : await request.hiddenTypesNow(binding.sourceId);
    } catch (error) {
      deps.queue(refusedEvent(request, 'not-available', binding, 'failed'));
      rethrowRulesFailure(error);
      return { ok: false, code: 'NOT_AVAILABLE' };
    }
    const planned = request.hiddenTypes === undefined ? hidden : request.hiddenTypes(binding.sourceId);
    const hiddenTypes = {
      entityTypes: (hidden?.entityTypes ?? []).filter((type) => planned?.entityTypes.includes(type)),
      relationshipTypes: (hidden?.relationshipTypes ?? []).filter((type) => planned?.relationshipTypes.includes(type)),
    };
    const id = newId();
    const summary = initialSummary(descriptor);
    // the person is read again inside the insert, while it holds the investigation's row: a refusal of that is no fault of the store
    const look = writeLook(() => request.confirmBeforeKeeping?.());
    let inserted;
    try {
      inserted = await store.insert({ ...binding, hiddenTypes, id, planVersion: descriptor.version, ...(descriptor.patterns === undefined ? {} : { patternsConsidered: descriptor.patterns }), limits: deps.limits, ownerId, summary }, look.beforeWrite);
    } catch {
      look.throwRefusal();
      return { ok: false, code: 'STORE_UNAVAILABLE' };
    }
    if (inserted.status === 'unavailable') {
      // a deleted investigation and a closed one stay two refusals, as the scope check gives them
      deps.queue(refusedEvent(request, inserted.reason === 'closed' ? 'closed' : 'not-available', binding));
      return { ok: false, code: inserted.reason === 'closed' ? 'INVESTIGATION_CLOSED' : 'NOT_AVAILABLE' };
    }
    if (inserted.status === 'busy') {
      deps.queue(refusedEvent(request, 'already-running', binding));
      return { ok: false, code: 'RUN_IN_PROGRESS', runId: inserted.runId };
    }
    // counted before any read of the run, and released however the run ends
    const schemaReads = request.schemaReadsFor?.(runTraceOf(id));
    const schemaReadsNow = (): SchemaReadsCost => {
      const value = schemaReads?.count();
      return value === undefined ? { quality: 'unknown' } : { quality: 'exact', value };
    };
    const record = async (detail: AuditEvent['detail'], action: string, result: AuditResult, transaction?: AuditTransaction): Promise<void> => {
      const writer = deps.durable();
      if (writer === undefined) throw new Error('no durable audit writer is attached');
      const event: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, action, result, sourceId: binding.sourceId, investigationId: binding.investigationId, traceId: runTraceOf(id), ...(detail === undefined ? {} : { detail }) };
      if (transaction === undefined) await writer.record(event);
      else await writer.record(event, { transaction });
    };
    try {
      await record({ run: { phase: 'started', runId: id, planVersion: descriptor.version, limits: deps.limits, versions: { policy: binding.policyVersion, mapping: recordedMappingVersion(request, binding.mappingVersion), mask: binding.mask, ...(binding.patternListVersion === '' ? {} : { patternList: binding.patternListVersion }) } } }, RUN_STARTED_ACTION, 'success');
    } catch {
      await store.remove(id, ownerId).catch(() => false);
      schemaReads?.release();
      return { ok: false, code: 'AUDIT_UNAVAILABLE' };
    }
    let released = false;
    try {
      released = await store.release(id, ownerId);
    } catch {
      released = false;
    }
    if (!released) {
      const vanished = await store.get(id).then((found) => found === undefined, () => false);
      if (vanished) {
        await record({ run: { phase: 'closed', runId: id, state: 'cancelled', cause: 'access-lost', steps: 0, refusedSteps: 0, cost: { reads: 0, rows: 0, timeMs: 0, modelCalls: 0, schemaReads: schemaReadsNow() } } }, RUN_CLOSED_ACTION, 'partial').catch(() => undefined);
        schemaReads?.release();
        return { ok: false, code: 'NOT_AVAILABLE' };
      }
      await record({ run: { phase: 'closed', runId: id, state: 'failed', cause: 'store', steps: 0, refusedSteps: 0, cost: { reads: 0, rows: 0, timeMs: 0, modelCalls: 0, schemaReads: schemaReadsNow() } } }, RUN_CLOSED_ACTION, 'failed').catch(() => undefined);
      schemaReads?.release();
      return { ok: false, code: 'STORE_UNAVAILABLE' };
    }

    const controller = new AbortController();
    /** The start request with what it asks about the person built again for the run, so the run's checks ask about the person as they are when it asks, not as they were at the start. */
    const standing: StartRequest = { ...request, ...request.gateFor?.({ traceId: runTraceOf(id), signal: controller.signal }) };
    const resolveNow = (): Promise<ScopeResolution> => deps.resolveScope(standing, input.investigationId).catch((error: unknown): ScopeResolution => (rulesFailureOf(error) === undefined ? { status: 'not-available', fault: true } : { status: 'unavailable' }));
    const started = now();
    let usage: RunUsage = EMPTY_USAGE;
    const calls = new Map<string, Call[]>();
    /** The outcomes the plan noted on each step, and the step key of each entry of the run, which an outcome's link must name. */
    const outcomes = new Map<string, AgentRunStepOutcome[]>();
    const keyOfStep = new Map<string, string>();
    let ending = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new AbortController();
    let limitHit: RunCause | undefined;
    let inFlight = 0;
    /** Steps stopped by the signal whose event the dispatch could not store: the closing event says so. */
    let unconfirmedSteps = 0;
    const stepsInFlight = new Set<Promise<void>>();
    /** The writes of the row after a step (its entry and the usage): a close waits for them as for the step, and one that failed or is still pending at the bound ends the run `failed` with cause `store`, never `audit`, since the step's event is durable. */
    const writesInFlight = new Set<Promise<void>>();
    let storeFailed = false;
    let waitingNow = false;
    /** The plan's wait in progress through its handle: told how the wait ended, and described to the investigator meanwhile. */
    let waiter: ((end: 'resumed' | 'declined' | 'lapsed' | 'stopped') => void) | undefined;
    let waitingFor: WaitDescription | undefined;
    const endWaiter = (end: 'resumed' | 'declined' | 'lapsed' | 'stopped'): void => {
      const told = waiter;
      waiter = undefined;
      told?.(end);
    };
    const stopHeartbeat = (): void => {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      heartbeat = undefined;
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
    };
    const summaryOf = (source: ReadonlyMap<string, readonly Call[]>): readonly SummaryEntry[] =>
      descriptor.steps.map((step) => {
        const list = source.get(step.key) ?? [];
        const noted = outcomes.get(step.key) ?? [];
        // a step the plan stopped short of what it meant to read answered for part of it: partial, its count a lower bound, however its calls ended
        const stopped = noted.some((outcome) => STOPPED_SHORT.has(outcome.code));
        const summed = sumCounts(list.map((call) => call.count));
        const combined = combineStepStates(list.map((call) => call.state));
        const state = stopped && combined === 'done' ? 'partial' : combined;
        const count = stopped && summed !== undefined && summed.quality === 'exact' ? { ...summed, quality: 'lowerBound' as const } : summed;
        const reason = state === 'not run' ? list.find((call) => call.reason !== undefined)?.reason : undefined;
        return { key: step.key, producesLeads: step.producesLeads, state, ...(count === undefined ? {} : { count }), ...(reason === undefined ? {} : { reason }), ...(noted.length === 0 ? {} : { outcomes: [...noted] }) };
      });
    const summaryNow = (): readonly SummaryEntry[] => summaryOf(calls);
    const completed = (): number => [...calls.values()].flat().filter((call) => call.state === 'done' || call.state === 'partial').length;

    /** The row is gone (the investigation was closed, archived or deleted and the trigger removed it): this owner is the sole closer, so it writes the closing event with cause `access-lost` with no compare-and-set. If the row still exists the claim was lost to another copy, which closes it. */
    const closeVanished = async (): Promise<void> => {
      const gone = await store.get(id).then((found) => found === undefined, () => false);
      if (!gone) return;
      // only a confirmed closing or deletion of the investigation is an access loss; a row the reaper removed or a store that cannot answer is not
      const current = await resolveNow();
      if (current.status === 'ok' || current.status === 'unavailable' || isFault(current)) return;
      await record({ run: { phase: 'closed', runId: id, state: 'cancelled', cause: 'access-lost', steps: usage.steps, refusedSteps: usage.refusedSteps, ...(unconfirmedSteps > 0 ? { unconfirmedSteps } : {}), cost: { reads: usage.reads, rows: usage.rows, timeMs: Math.max(0, now() - started), modelCalls: usage.modelCalls, schemaReads: schemaReadsNow() } } }, RUN_CLOSED_ACTION, 'partial').catch(() => undefined);
    };

    /** Gives a step stopped by the signal the time to store its own event before the closing event is written, so the closing event can say whether it was stored. */
    const settleSteps = async (): Promise<void> => {
      if (stepsInFlight.size === 0 && writesInFlight.size === 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all([...stepsInFlight, ...writesInFlight]), new Promise<void>((resolve) => (timer = setTimeout(resolve, STEP_STOP_WAIT_MS)))]);
      if (timer !== undefined) clearTimeout(timer);
      // a step whose event write is still pending is not confirmed either: the closing event says so and the run fails closed
      unconfirmedSteps += stepsInFlight.size;
      if (writesInFlight.size > 0) storeFailed = true;
    };

    /** The look made inside a write of the run, after the waits on the way to it: one that finds the run's person no longer as it was started for them keeps nothing of the write. */
    const lookedInside = (): { readonly look: () => Promise<void>; readonly broken: () => CheckFailure | undefined } => {
      let broken: CheckFailure | undefined;
      return {
        look: async () => {
          broken = await bindingBroken();
          if (broken !== undefined) throw new Error('the run is not as it was started');
        },
        broken: () => broken,
      };
    };
    /** The transition out of a wait that is in progress: a close waits for it, so it never finalizes from a summary older than the one the row already holds. */
    let leaving: Promise<unknown> = Promise.resolve();
    /** The end in progress, whichever path started it: `settled` waits for it, so a run ended by its heartbeat or Cancel while the plan returns is reported only once its row holds the final state. */
    let ended: Promise<unknown> = Promise.resolve();
    const endRun = (intended: EndedState, intendedCause: RunCause | undefined, withinLeave = false): Promise<EndedState | undefined> => {
      if (ending) return Promise.resolve(undefined);
      ending = true;
      const end = closeRun(intended, intendedCause, withinLeave);
      ended = end.catch(() => undefined).finally(() => schemaReads?.release());
      return end;
    };
    const closeRun = async (intended: EndedState, intendedCause: RunCause | undefined, withinLeave: boolean): Promise<EndedState | undefined> => {
      stopHeartbeat();
      live.delete(id);
      endWaiter('stopped');
      controller.abort(intendedCause === 'cancelled-by-user' ? 'cancel' : (intendedCause ?? intended));
      await settleSteps();
      if (!withinLeave) await leaving;
      // a step the signal stopped whose own event could not be stored leaves the audit short of the run: the run ends failed with cause audit and its result is withheld
      let state: EndedState = unconfirmedSteps > 0 || storeFailed ? 'failed' : intended;
      let cause: RunCause | undefined = unconfirmedSteps > 0 ? 'audit' : storeFailed ? 'store' : intendedCause;
      // a result is released only to the person as the run was started for them
      const beforeClosing = hasResultOf({ state, usage: { ...usage, completedCalls: completed() } }) ? await bindingBroken() : undefined;
      if (beforeClosing !== undefined) ({ state, cause } = CHECK_ENDS[beforeClosing]);
      // until the person is asked about once more, after the closing event, the row claims no result: whoever takes the run over from an owner lost before then ends it `failed` and gives none
      const unconfirmed = hasResultOf({ state, usage: { ...usage, completedCalls: completed() } });
      let claimed: boolean;
      try {
        claimed = await store.claimEnd(id, ownerId, unconfirmed ? 'failed' : state, unconfirmed ? 'store' : cause);
      } catch {
        return undefined;
      }
      if (!claimed) {
        await closeVanished();
        return undefined;
      }
      let finalState = state;
      let finalCause = cause;
      try {
        const closed = (transaction?: AuditTransaction) => record({ run: { phase: 'closed', runId: id, state, ...(cause === undefined ? {} : { cause }), steps: usage.steps, refusedSteps: usage.refusedSteps, ...(unconfirmedSteps > 0 ? { unconfirmedSteps } : {}), cost: { reads: usage.reads, rows: usage.rows, timeMs: Math.max(0, now() - started), modelCalls: usage.modelCalls, schemaReads: schemaReadsNow() } } }, RUN_CLOSED_ACTION, RESULT_OF_STATE[state], transaction);
        // the event and its mark are one commit, so a reaper that takes the run over after it writes nothing a second time
        if ((await store.logClose(id, ownerId, closed)) === 'lost') return undefined;
      } catch {
        finalState = 'failed';
        finalCause = 'audit';
      }
      const finalUsage: RunUsage = { ...usage, completedCalls: completed() };
      // the closing event is written before the row is finalized: a person who changed while it was written is given no result
      const afterClosing = hasResultOf({ state: finalState, usage: finalUsage }) ? await bindingBroken() : undefined;
      if (afterClosing !== undefined) ({ state: finalState, cause: finalCause } = CHECK_ENDS[afterClosing]);
      // the end as it now stands goes on the row before anything else, so that whoever takes the run over ends it the same way; one that claims a result is looked at again inside its write
      const amend = async (): Promise<void> => {
        const inside = lookedInside();
        await store.amendEnd(id, ownerId, finalState, finalCause, hasResultOf({ state: finalState, usage: finalUsage }) ? inside.look : undefined).catch(() => false);
        const changed = inside.broken();
        if (changed === undefined) return;
        ({ state: finalState, cause: finalCause } = CHECK_ENDS[changed]);
        await store.amendEnd(id, ownerId, finalState, finalCause).catch(() => false);
      };
      if (unconfirmed) await amend();
      // a decline that won the wait before this end stands in the summary: the step is `not run` with its reason, not stopped
      if (waitingNow && (await store.get(id).then((row) => row?.waitDecision, () => undefined)) === 'decline') {
        const declined = afterWait('declined');
        calls.clear();
        for (const [key, list] of declined) calls.set(key, list);
      }
      const summaryFinal = summaryNow().map((entry) => (entry.state === 'running' || entry.state === 'waiting' ? { ...entry, state: 'stopped' as const } : entry));
      /** Stores the end. One that gives a result is looked at inside the write; one that gives none stores the expiry's event first and clears the record. */
      const finalize = async (look?: () => Promise<void>): Promise<boolean> => {
        const withResult = hasResultOf({ state: finalState, usage: finalUsage });
        const expiryStored = withResult ? false : await store.logExpiry(id, ownerId, (transaction) => record({ run: { phase: 'expired', runId: id, reason: expiryReasonOf(finalState, finalCause) } }, RUN_EXPIRED_ACTION, 'success', transaction)).then((result) => result !== 'lost', () => false);
        // the end is reported only once the row holds its final state; a finalize that failed leaves the claim for the reaper
        return store.finalize(id, ownerId, { state: finalState, cause: finalCause, clearRecord: !withResult && expiryStored, expiresInMs: withResult ? RETENTION_MS : STATUS_WINDOW_MS, summary: summaryFinal, usage: finalUsage }, withResult ? look : undefined).catch(() => false);
      };
      const inside = lookedInside();
      let finalized = await finalize(inside.look);
      const changed = inside.broken();
      if (changed !== undefined) {
        ({ state: finalState, cause: finalCause } = CHECK_ENDS[changed]);
        if (unconfirmed) await amend();
        finalized = await finalize();
      }
      void expire();
      return finalized ? finalState : undefined;
    };

    /** Writes of usage and summary go one after another, each with the latest figures, so a slow write never lands after a newer one and a count never decreases. */
    let writes: Promise<void> = Promise.resolve();
    const persist = (onFailure?: () => void): Promise<void> => {
      const next = writes.then(async () => {
        let held = false;
        try {
          held = await store.progress(id, ownerId, { ...usage, completedCalls: completed() }, summaryNow());
        } catch {
          held = false;
        }
        if (!held) {
          onFailure?.();
          await endRun('failed', 'store');
          throw new RunEnded();
        }
      });
      writes = next.catch(() => undefined);
      return next;
    };

    const persisted = (): Promise<boolean> => persist().then(() => true, (error: unknown) => (error instanceof RunEnded ? false : Promise.reject(error)));

    /** What the run had used before this dispatch: the dispatch counts its own calls on top, so the run's usage so far must not be given to it again. */
    const baseline = usage;
    let dispatch: ReturnType<AgentRunDeps['createDispatch']>;
    try {
      dispatch = deps.createDispatch({
      // every event of the run, the steps' and the gate's included, carries the run's own trace, so the audit can be read by run ID
      request: { ...request, traceId: runTraceOf(id), signal: controller.signal },
      scope: { sourceId: binding.sourceId, investigationId: binding.investigationId, mask: binding.mask, patternListVersion: binding.patternListVersion },
      limits: deps.limits,
      deadline: deadline.signal,
      modelCall: () => {
        if (ending) return;
        usage = { ...usage, modelCalls: usage.modelCalls + 1 };
        void persist().catch(() => undefined);
      },
      runCeilings: { steps: deps.limits.steps, reads: deps.limits.reads, rows: deps.limits.rows },
      referencesLeft: () => Math.max(0, deps.limits.references - referenceCount),
      noted: (code) => [...outcomes.values()].some((list) => list.some((outcome) => outcome.code === code)),
      usage: () => ({ steps: baseline.steps, reads: baseline.reads, rows: baseline.rows }),
    });
    } catch {
      // the run is released and its start stored: it is closed here, since no dispatch exists to take a step
      await endRun('failed', 'dispatch-error');
      return { ok: false, code: 'NOT_AVAILABLE' };
    }
    const entries: AgentRunEntry[] = [];
    const recorded = new Set<string>();
    let referenceCount = 0;
    const control: StepControl = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
    const declared = new Set(descriptor.steps.map((step) => step.key));
    let chain: Promise<unknown> = Promise.resolve();

    const bindingBroken = async (): Promise<CheckFailure | undefined> => {
      const current = await resolveNow();
      if (current.status === 'unavailable') return 'unserved';
      if (isFault(current)) return 'unchecked';
      const holds = current.status === 'ok' && current.scope.policyVersion === binding.policyVersion && current.scope.mappingVersion === binding.mappingVersion && (current.scope.patternListVersion ?? '') === binding.patternListVersion && current.scope.mask === binding.mask && current.scope.sourceId === binding.sourceId;
      if (!holds) return 'lost';
      try {
        return narrowedFrom(hiddenTypes, await standing.hiddenTypesNow?.(binding.sourceId)) ? 'lost' : undefined;
      } catch (error) {
        return rulesFailureOf(error) === undefined ? 'unchecked' : 'unserved';
      }
    };
    let checking = false;
    const checkBinding = async (): Promise<void> => {
      if (ending || checking) return;
      checking = true;
      try {
        const broken = await bindingBroken();
        // a waiting run releases nothing, so a check that could not be made does not end it
        if (broken !== undefined && !(broken === 'unchecked' && waitingNow)) await endRun(CHECK_ENDS[broken].state, CHECK_ENDS[broken].cause);
      } finally {
        checking = false;
      }
    };

    /** Whether one more outcome with this position fits the step: a position needs the descriptor's count and lies within it, and a step holds at most the bound. */
    const outcomeFits = (key: string, position: number | undefined): boolean =>
      (outcomes.get(key)?.length ?? 0) < AGENT_STEP_OUTCOMES_MAX && (position === undefined || (descriptor.patterns !== undefined && Number.isInteger(position) && position >= 0 && position < descriptor.patterns));
    /** Writes `pattern-called` with the entry of the call it links to, before the write that stores the step's summary. */
    const linkCall = (key: string, tag: StepTag | undefined, stepId: string): void => {
      if (tag === undefined) return;
      outcomes.set(key, [...(outcomes.get(key) ?? []), { code: 'pattern-called', position: tag.position, stepId }]);
    };

    /** The host's continuations held for a key: the wait of the key's last call, which answered `waited`. */
    const heldWaits = new Map<string, string>();
    type DispatchAnswer = Awaited<ReturnType<HostDispatch['run']>>;
    /** A confirmed pending call: the call under the key it fills, and for a post-probe wait the dispatch's continuation that runs in place of a new call. */
    interface Filling {
      readonly index: number;
      readonly exec?: () => Promise<DispatchAnswer>;
    }

    const takeStep = async (key: string, call: StepRequest | undefined, tag?: StepTag, filling?: Filling): Promise<StepAnswer> => {
      if (!declared.has(key)) return { ok: false, code: 'undeclared-key' };
      if (ending || controller.signal.aborted) return { ok: false, code: 'run-stopped' };
      if (tag !== undefined && (typeof tag !== 'object' || tag === null || Object.keys(tag).some((name) => name !== 'position') || !outcomeFits(key, tag.position))) return { ok: false, code: 'invalid-outcome' };
      if (limitHit !== undefined) {
        await endRun('limit-reached', limitHit);
        throw new RunEnded();
      }
      let leased = false;
      try {
        leased = await store.renew(id, ownerId);
      } catch {
        leased = false;
      }
      if (!leased) {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
      let pending: RunRow | undefined;
      try {
        pending = await store.get(id);
      } catch {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
      if (pending === undefined) {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
      if (await applyPending(pending)) throw new RunEnded();
      if (pending.state !== 'running') return { ok: false, code: 'run-waiting' };
      const broken = await bindingBroken();
      if (broken !== undefined) {
        await endRun(CHECK_ENDS[broken].state, CHECK_ENDS[broken].cause);
        throw new RunEnded();
      }
      if (ending || controller.signal.aborted) throw new RunEnded();
      const list = calls.get(key) ?? [];
      const index = filling?.index ?? list.length;
      // a confirmed pending call is filled in place: no second call exists under the key
      calls.set(key, filling === undefined ? [...list, { state: 'running' }] : list.map((each, at) => (at === index ? { state: 'running' as const } : each)));
      await persist();
      // the summary write is an await: a decision or a Cancel can land in it, and the last look is one statement on the store: owner, unlapsed lease, running, no claim, no Cancel pending and time left, all on the store's clock
      const latest = await store.get(id).catch(() => undefined);
      if (latest === undefined) {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
      if (await applyPending(latest)) throw new RunEnded();
      let verdict: 'ok' | 'cancel' | 'deadline' | 'lost';
      try {
        verdict = await store.admit(id, ownerId);
      } catch {
        verdict = 'lost';
      }
      if (verdict === 'cancel') {
        await endRun('cancelled', 'cancelled-by-user');
        throw new RunEnded();
      }
      if (verdict === 'deadline') {
        limitHit = 'time';
        await endRun('limit-reached', 'time');
        throw new RunEnded();
      }
      if (verdict === 'lost') {
        await endRun('failed', 'store');
        throw new RunEnded();
      }
      if (ending || controller.signal.aborted) throw new RunEnded();
      const before = dispatch.counts();
      let answer: Awaited<ReturnType<HostDispatch['run']>>;
      inFlight += 1;
      // the writes of the row after the step (its entry and the usage) are tracked from the start, so a close that begins while the step runs waits for them as well as for the dispatch
      let writesDone: () => void = () => undefined;
      const writing = new Promise<void>((resolve) => (writesDone = resolve));
      writesInFlight.add(writing);
      void writing.then(() => writesInFlight.delete(writing));
      /** Ends the run once this step's writes are settled, so the close never waits on the step that closes it. */
      const end = (state: EndedState, cause: RunCause | undefined): Promise<EndedState | undefined> => {
        writesDone();
        return endRun(state, cause);
      };
      /** A write of the row after a durable step event failed: the run ends `failed` with cause `store`, in place of a cause a close under way has not yet written. */
      const writeFailed = (): void => {
        storeFailed = true;
        writesDone();
      };
      const waitsBefore = new Set((dispatch.waits?.() ?? []).map((each) => each.waitId));
      const running = filling?.exec !== undefined ? filling.exec() : call !== undefined ? dispatch.run(call, control) : Promise.reject(new Error('a step names no call'));
      const tracked = running.then(
        () => undefined,
        (failure: unknown) => {
          // a step whose own event was not stored: the dispatch counts the ones the signal stopped, and a normal write that the audit refused is one more whether or not a Cancel raced it
          const unrecorded = dispatch.counts().unrecorded ?? 0;
          unconfirmedSteps = Math.max(unconfirmedSteps, unrecorded);
          if (isAuditFailure(failure) && unrecorded <= (before.unrecorded ?? 0)) unconfirmedSteps += 1;
        },
      );
      stepsInFlight.add(tracked);
      void tracked.then(() => stepsInFlight.delete(tracked));
      /** Appends a step's entry within the record's bounds and counts it in the usage; what it answers says how the run goes on. */
      const appendStep = async (step: { readonly stepId: string; readonly outcome: string; readonly entry: Awaited<ReturnType<HostDispatch['run']>>['entry'] }): Promise<{ readonly kept: AgentRunEntry } | 'over' | 'malformed' | 'store' | CheckFailure> => {
        const after = dispatch.counts();
        const refused = REFUSED_OUTCOMES.has(step.outcome);
        const parsedEntry = agentRunEntrySchema.safeParse({ stepId: step.stepId, stepKey: key, tool: step.entry.tool, ...(step.entry.kind === undefined ? {} : { kind: step.entry.kind }), outcome: step.outcome, coverage: step.entry.coverage, cost: step.entry.cost, references: step.entry.references, ...(step.entry.reached === undefined ? {} : { reached: step.entry.reached }), ...(step.entry.codes === undefined || step.entry.codes.length === 0 ? {} : { codes: [...step.entry.codes] }) });
        // more references than an entry holds is the record's size, as the run's allowance is; any other malformed entry is the dispatch's error
        const overEntryMaximum = !parsedEntry.success && parsedEntry.error.issues.every((issue) => issue.code === 'too_big' && issue.path.length === 1 && issue.path[0] === 'references');
        if (!parsedEntry.success && !overEntryMaximum) return 'malformed';
        const entry: AgentRunEntry | undefined = parsedEntry.success ? parsedEntry.data : undefined;
        usage = { ...usage, steps: usage.steps + Math.max(0, after.steps - before.steps - (refused ? 1 : 0)), reads: usage.reads + (after.reads - before.reads), rows: usage.rows + (after.rows - before.rows), refusedSteps: usage.refusedSteps + (refused ? 1 : 0) };
        // what was read is counted above; nothing of it is stored for a person who is no longer as the run was started for them
        const changed = await bindingBroken();
        if (changed !== undefined) return changed;
        if (entry === undefined || entries.length >= deps.limits.steps || referenceCount + entry.references.length > deps.limits.references) return 'over';
        let appended = false;
        const inside = lookedInside();
        try {
          appended = await store.appendEntry(id, ownerId, entry, inside.look);
        } catch {
          appended = false;
        }
        if (!appended) return inside.broken() ?? 'store';
        entries.push(entry);
        keyOfStep.set(entry.stepId, key);
        linkCall(key, tag, entry.stepId);
        for (const each of entry.references) recorded.add(each);
        referenceCount += entry.references.length;
        return { kept: entry };
      };
      try {
        try {
          answer = await running;
        } catch (error) {
          const failed = calls.get(key) ?? [];
          const stopped = limitHit !== undefined || controller.signal.aborted;
          calls.set(key, failed.map((call, at) => (at === index ? { state: stopped ? ('stopped' as const) : ('failed' as const) } : call)));
          inFlight -= 1;
          // a step that ran and whose own event was stored has its entry in the record, in its order, and counts in the usage, so the closing counts equal the step events; one whose event was not stored has none
          const carried = dispatch.takeFailedStep();
          const appended = carried === undefined ? undefined : await appendStep(carried);
          const broken = appended === 'lost' || appended === 'unchecked' || appended === 'unserved' ? appended : appended === undefined ? await bindingBroken() : undefined;
          if (broken !== undefined) await end(CHECK_ENDS[broken].state, CHECK_ENDS[broken].cause);
          else if (appended === 'store') {
            writeFailed();
            await endRun('failed', 'store');
          } else if (appended !== undefined && typeof appended !== 'string') {
            await persist(writeFailed).catch((failure: unknown) => {
              if (!(failure instanceof RunEnded)) throw failure;
            });
          }
          if (limitHit !== undefined) await end('limit-reached', limitHit);
          else if (appended === 'over') await end('limit-reached', 'record-size');
          else await end('failed', isAuditFailure(error) ? 'audit' : 'dispatch-error');
          throw new RunEnded();
        }
        inFlight -= 1;
        const after = dispatch.counts();
        const settled = calls.get(key) ?? [];
        const endCause: RunCause | undefined = limitHit ?? LIMIT_CAUSE[answer.entry.limit ?? ''];
        const appended = await appendStep(answer);
        if (appended === 'malformed') {
          await end('failed', 'dispatch-error');
          throw new RunEnded();
        }
        if (appended === 'lost' || appended === 'unchecked' || appended === 'unserved') {
          calls.set(key, settled.map((call, at) => (at === index ? { state: 'stopped' as const } : call)));
          await end(CHECK_ENDS[appended].state, CHECK_ENDS[appended].cause);
          throw new RunEnded();
        }
        if (appended === 'over') {
          calls.set(key, settled.map((call, at) => (at === index ? { state: 'stopped' as const } : call)));
          await end('limit-reached', endCause ?? 'record-size');
          throw new RunEnded();
        }
        if (appended === 'store') {
          writeFailed();
          await endRun('failed', 'store');
          throw new RunEnded();
        }
        const stopped = controller.signal.aborted || limitHit === 'time';
        const finalState = stepStateOf(answer.outcome, stopped, appended.kept.reached);
        const rowsRead = after.rows - before.rows;
        // an analysis counts its findings, never the rows its input read: a measured zero is exact, a partial result a lower bound
        const count = appended.kept.kind === 'analysis' ? findingsCountOf(finalState, answer.findings?.length ?? 0) : countOf(finalState, rowsRead, appended.kept.coverage);
        calls.set(key, settled.map((call, at) => (at === index ? { state: finalState, ...(count === undefined ? {} : { count }) } : call)));
        // a call the operation answered heavy after its probe holds the dispatch's continuation until the plan's wait on the key decides it
        const held = answer.outcome === 'waited' ? (dispatch.waits?.() ?? []).find((each) => !waitsBefore.has(each.waitId)) : undefined;
        if (held !== undefined) heldWaits.set(key, held.waitId);
        await persist(writeFailed);
        writesDone();
        if (endCause !== undefined) {
          await endRun('limit-reached', endCause);
          throw new RunEnded();
        }
        return { ok: true, text: answer.text, stepId: answer.stepId, outcome: answer.outcome, references: answer.references ?? answer.entry.references, findings: answer.findings ?? [], ...(answer.entry.coverage === undefined ? {} : { coverage: answer.entry.coverage }) };
      } finally {
        writesDone();
      }
    };

    const remainingNow = (): RunRemaining => ({ reads: Math.max(0, deps.limits.reads - usage.reads), entries: Math.max(0, deps.limits.steps - entries.length), references: Math.max(0, deps.limits.references - referenceCount), held: recorded.size, analyses: [...(dispatch.analyses ?? [])] });

    /** Enters the run's one wait for a key: a fresh pending call for a pre-call wait, the key's last call for a post-probe one. The store's compare-and-set decides; nothing changes when it refuses. */
    const enterWait = async (key: string, fresh: boolean, step?: WaitStep): Promise<string | undefined> => {
      const list = calls.get(key) ?? [];
      if (ending || (!fresh && list.length === 0)) return undefined;
      const wait: RunWait = { id: randomUUID(), stepKey: key, tool: step?.tool, position: step?.position, maxReads: step?.maxReads, readsLeft: remainingNow().reads };
      const entered = await store.enterWait(id, ownerId, waitExpiryMs, wait).catch(() => false);
      if (!entered) return undefined;
      waitingNow = true;
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
      const now = calls.get(key) ?? [];
      calls.set(key, fresh ? [...now, { state: 'waiting' as const }] : list.map((call, at) => (at === list.length - 1 ? { state: 'waiting' as const } : call)));
      return (await persisted()) ? wait.id : undefined;
    };

    /** Discards a held continuation through the dispatch's single-use resume: it reads nothing and can never run later. */
    const discard = async (waitId: string | undefined): Promise<void> => {
      if (waitId !== undefined) await dispatch.resume?.(waitId, 'skip', control).catch(() => undefined);
    };

    const waitFor = async (key: string, pending: PendingCall): Promise<WaitAnswer> => {
      if (!declared.has(key)) return { ok: false, code: 'undeclared-key' };
      if (ending || controller.signal.aborted) return { ok: false, code: 'run-stopped' };
      const preCall = pending.call !== undefined;
      const held = preCall ? undefined : heldWaits.get(key);
      if (!preCall && (held === undefined || calls.get(key)?.at(-1)?.state !== 'waiting')) return { ok: false, code: 'invalid-wait' };
      heldWaits.delete(key);
      const waitEnd = new Promise<'resumed' | 'declined' | 'lapsed' | 'stopped'>((resolve) => (waiter = resolve));
      const waitId = await enterWait(key, preCall, { tool: pending.description.reads, position: pending.tag?.position, maxReads: pending.description.maxReads });
      if (waitId === undefined) {
        waiter = undefined;
        await discard(held);
        return { ok: false, code: 'run-stopped' };
      }
      const index = (calls.get(key)?.length ?? 1) - 1;
      waitingFor = { waitId, key, reads: pending.description.reads, maxReads: pending.description.maxReads };
      const end = await waitEnd;
      waitingFor = undefined;
      if (end === 'stopped') {
        await discard(held);
        return { ok: false, code: 'run-stopped' };
      }
      if (end !== 'resumed') {
        await discard(held);
        return { ok: true, decision: end === 'declined' ? 'declined' : 'confirmation-expired' };
      }
      if (!pending.fits(remainingNow())) {
        await discard(held);
        calls.set(key, (calls.get(key) ?? []).map((each, at) => (at === index ? { state: 'not run' as const, reason: 'over-allowance' as const } : each)));
        return (await persisted()) ? { ok: true, decision: 'over-allowance' } : { ok: false, code: 'run-stopped' };
      }
      let reached = false;
      const exec =
        held === undefined
          ? undefined
          : async (): Promise<DispatchAnswer> => {
              reached = true;
              const resolution = await (dispatch.resume?.(held, 'confirm', control) ?? Promise.resolve({ status: 'unknown-wait' as const }));
              if (resolution.status !== 'resumed' && resolution.status !== 'refused') throw new Error('the held continuation could not be resumed');
              const { status: _status, ...resumed } = resolution;
              return resumed;
            };
      try {
        const answer = await takeStep(key, pending.call, pending.tag, { index, ...(exec === undefined ? {} : { exec }) });
        // a confirmed call that never reached the dispatch is stopped in place: the resume set it running, and nothing else will end it
        if (!answer.ok && calls.get(key)?.[index]?.state === 'running') {
          calls.set(key, (calls.get(key) ?? []).map((each, at) => (at === index ? { state: 'stopped' as const } : each)));
          if (!ending) await persisted();
        }
        return { ok: true, decision: 'confirm', answer };
      } finally {
        if (!reached) await discard(held);
      }
    };

    const handle: RunHandle = {
      signal: controller.signal,
      wait: (key, pending) => {
        const next = chain.then(() => waitFor(key, pending));
        chain = next.catch(() => undefined);
        return next;
      },
      step: (key, call, tag) => {
        const next = chain.then(() => takeStep(key, call, tag));
        chain = next.catch(() => undefined);
        return next;
      },
      remaining: remainingNow,
      note: (key, outcome) => {
        const next = chain.then(async (): Promise<NoteAnswer> => {
          if (!declared.has(key)) return { ok: false, code: 'undeclared-key' };
          if (ending || controller.signal.aborted) return { ok: false, code: 'run-stopped' };
          const parsed = agentRunStepOutcomeSchema.safeParse(outcome);
          // the call's own outcome is written by the run with its entry, never by the plan
          if (!parsed.success || parsed.data.code === 'pattern-called' || !outcomeFits(key, parsed.data.position)) return { ok: false, code: 'invalid-outcome' };
          if (parsed.data.stepId !== undefined && keyOfStep.get(parsed.data.stepId) !== key) return { ok: false, code: 'invalid-outcome' };
          outcomes.set(key, [...(outcomes.get(key) ?? []), parsed.data]);
          return (await persisted()) ? { ok: true } : { ok: false, code: 'run-stopped' };
        });
        chain = next.catch(() => undefined);
        return next;
      },
      setLeads: (leads) => {
        const next = chain.then(async () => {
          if (ending || controller.signal.aborted) return { ok: false as const, code: 'run-stopped' as const };
          const broken = await bindingBroken();
          if (broken !== undefined) {
            await endRun(CHECK_ENDS[broken].state, CHECK_ENDS[broken].cause);
            return { ok: false as const, code: 'run-stopped' as const };
          }
          if (Array.isArray(leads) && leads.length > AGENT_RUN_MAX_LEADS) {
            await endRun('limit-reached', 'record-size');
            return { ok: false as const, code: 'record-size' as const };
          }
          const parsedLeads = agentRunLeadsSchema.safeParse(leads);
          if (!parsedLeads.success || !descriptor.steps.some((step) => step.producesLeads && (calls.get(step.key) ?? []).some((each) => each.state === 'done' || each.state === 'partial')) || parsedLeads.data.some((lead) => lead.references.some((reference) => !recorded.has(reference)))) return { ok: false as const, code: 'invalid-leads' as const };
          let held = false;
          const inside = lookedInside();
          try {
            held = await store.setLeads(id, ownerId, parsedLeads.data, inside.look);
          } catch {
            held = false;
          }
          const lost = inside.broken();
          if (lost !== undefined) {
            await endRun(CHECK_ENDS[lost].state, CHECK_ENDS[lost].cause);
            return { ok: false as const, code: 'run-stopped' as const };
          }
          if (!held) {
            await endRun('failed', 'store');
            return { ok: false as const, code: 'run-stopped' as const };
          }
          return { ok: true as const };
        });
        chain = next.catch(() => undefined);
        return next;
      },
    };

    /** Judges the run's active time on the store's clock: past the deadline, the deadline signal fires and the run ends `limit-reached` with cause `time` once no step is in flight; otherwise a timer is set for what is left. A waiting run is not judged. */
    const checkDeadline = async (): Promise<void> => {
      if (ending || limitHit !== undefined) return;
      let row;
      let at: number;
      try {
        row = await store.get(id);
        at = await store.now();
      } catch {
        return;
      }
      if (row === undefined || ending) return;
      if (await applyPending(row)) return;
      if (row.state === 'waiting') return;
      const remaining = row.deadlineAtMs - at;
      if (remaining <= 0) {
        limitHit = 'time';
        deadline.abort('deadline');
        if (inFlight === 0) await endRun('limit-reached', 'time');
        return;
      }
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      deadlineTimer = setTimeout(() => void checkDeadline(), Math.min(remaining, MAX_TIMER_MS));
      deadlineTimer.unref();
    };

    /** The calls as they stand once a wait ends: a waiting step runs on after a confirm, and a decline or a lapse leaves it `not run` with the reason. Nothing changes until the store has taken the end of the wait. */
    const afterWait = (outcome: 'resumed' | 'declined' | 'lapsed'): Map<string, Call[]> => {
      const dropped = outcome === 'declined' ? ('declined' as const) : ('confirmation-expired' as const);
      return new Map([...calls].map(([key, list]) => [key, list.map((call): Call => (call.state === 'waiting' ? (outcome === 'resumed' ? { state: 'running' } : { state: 'not run', reason: dropped }) : call))]));
    };

    /** Applies what another copy wrote to the row for this owner: a decision of the investigator first, then a Cancel; the first of them to reach the row is the one that stands. Answers whether the run ended. */
    const applyPending = async (row: RunRow): Promise<boolean> => {
      if (ending) return true;
      if (row.state === 'waiting' && (row.waitDecision === 'confirm' || row.waitDecision === 'decline')) await leave(row.waitDecision === 'confirm' ? 'resumed' : 'declined');
      if (row.cancelRequested) {
        await endRun('cancelled', 'cancelled-by-user');
        return true;
      }
      return false;
    };

    const leaveNow = async (outcome: 'resumed' | 'declined' | 'lapsed'): Promise<'left' | 'not-waiting' | 'failed'> => {
      if (ending || !waitingNow) return 'not-waiting';
      const next = afterWait(outcome);
      // the decision is cleared and the summary it produces is written in one statement, so a crash between the two cannot lose a winning decline
      let left: boolean;
      try {
        left = await store.leaveWait(id, ownerId, outcome === 'resumed' ? 'confirm' : outcome === 'declined' ? 'decline' : 'lapse', summaryOf(next));
      } catch {
        // a store that failed is not a compare-and-set that was lost: the run ends failed with cause store, and the reaper recovers the row
        await endRun('failed', 'store', true);
        return 'failed';
      }
      if (!left) return 'not-waiting';
      waitingNow = false;
      calls.clear();
      for (const [key, list] of next) calls.set(key, list);
      void checkDeadline();
      endWaiter(outcome);
      return 'left';
    };
    /** One transition at a time, in the order they arrive: the first one starts at once, as the compare-and-set it makes reaches the store in the order the callers came. */
    let leaves = 0;
    const leave = (outcome: 'resumed' | 'declined' | 'lapsed'): Promise<'left' | 'not-waiting' | 'failed'> => {
      const previous = leaving;
      const next = leaves === 0 ? leaveNow(outcome) : previous.then(() => leaveNow(outcome));
      leaves += 1;
      leaving = next.then(
        () => undefined,
        () => undefined,
      ).then(() => {
        leaves -= 1;
      });
      return next;
    };

    live.set(id, {
      enterWait: async (key) => (await enterWait(key, false)) !== undefined,
      leaveWait: leave,
      end: endRun,
      waiting: () => waitingFor,
    });
    void checkDeadline();
    heartbeat = setInterval(() => {
      store
        .renew(id, ownerId)
        .then((held) => {
          if (!held) throw new AgentRunStoreError();
          if (waitingNow) void live.get(id)?.leaveWait('lapsed');
          void checkDeadline();
          void checkBinding();
        })
        .catch(() => {
          stopHeartbeat();
          void endRun('failed', 'store');
        });
    }, HEARTBEAT_MS);
    heartbeat.unref();

    const settled = (async (): Promise<void> => {
      try {
        const result = await input.plan(handle);
        if (result !== 'finished' && result !== 'found-nothing') await endRun('failed', 'plan-error');
        // a plan that found nothing while one of its steps gave no usable answer did not check everything: it ends finished, partial by its steps; a step that answered in part leaves found nothing, partial by that step
        else await endRun(result === 'found-nothing' && summaryNow().some((entry) => FAILED_STEP_STATES.has(entry.state)) ? 'finished' : result, undefined);
      } catch (error) {
        if (!(error instanceof RunEnded)) await endRun('failed', isAuditFailure(error) ? 'audit' : 'plan-error');
      }
      await ended;
    })();
    return { ok: true, runId: id, settled };
  }

  /**
   * Reads the durable audit of one run by its ID and classifies it. `complete`: the closing event's counts equal the step events, each step has exactly one event, no step is named missing, and the run did not end by a restart. `incomplete`: the run ended and any of those fails (a crashed run reads incomplete even when its counts agree). `unconfirmed`: the start has no closing event and more time has passed than the rule allows (DR4: the row is absent, or ended without a closing event, or its lease lapsed, plus the audit write timeout; a live run, a waiting one included, never is). `pending`: the start has no closing event yet and the rule does not call it unconfirmed. Nothing in the audit for the run, or no way to read it, answers undefined.
   */
  const verify = async (runId: string): Promise<'complete' | 'incomplete' | 'unconfirmed' | 'pending' | undefined> => {
    const evidence = await deps.runEvents(runId).catch(() => undefined);
    if (evidence === undefined || evidence.started === undefined) return undefined;
    if (evidence.closed !== undefined) {
      return isAuditComplete(evidence.closed, evidence) ? 'complete' : 'incomplete';
    }
    const at = await store.now().catch(() => undefined);
    const row = await store.get(runId).then((found) => ({ found }), () => undefined);
    if (at === undefined || row === undefined) return undefined;
    const { found } = row;
    // a row that is gone: no run stays open longer than its configured limits and waits allow, then the lease and the writer's time
    if (found === undefined) {
      const stone = await store.tombstone(runId).then((found) => ({ found }), () => undefined);
      // a failed lookup is not an absent tombstone: it answers undefined, never the fallback
      if (stone === undefined) return undefined;
      // the tombstone holds when the lease last held, which does not move with the configuration; a run with none is judged by the longest run the limits allow
      if (stone.found !== undefined) return graceElapsed(stone.found.leaseLastHeldMs, at) ? 'unconfirmed' : 'pending';
      return at - evidence.started.atMs > longestRunMs ? 'unconfirmed' : 'pending';
    }
    return graceElapsed(lastHeldOf(found), at) ? 'unconfirmed' : 'pending';
  };

  /** The wait entry: a step of the run waits for the investigator, and the run's clock stops. Only the process that owns the run can enter it. */
  const wait = (runId: string, key: string): Promise<boolean> => live.get(runId)?.enterWait(key) ?? Promise.resolve(false);

  /** The decision entry: a confirm returns the run to `running`; a decline drops the waiting step (`not run`, reason `declined`) and does the same. On the copy that owns the run it applies at once; on another copy it is written to the row by one compare-and-set on the wait and the owner applies it within a heartbeat. One compare-and-set decides between a decision, a lapse and Cancel. */
  const decide = async (runId: string, waitId: string, decision: 'confirm' | 'decline', write?: LoggedWrite): Promise<DecisionWrite> => {
    // the owner and any other copy contend through the same compare-and-set on the wait: the first to write a decision wins, a lapse or a Cancel in the wait included
    // with its event, a failure of the store or of the event's write is the caller's to answer: nothing was decided
    const written = write === undefined ? await store.requestDecision(runId, waitId, decision).catch((): DecisionWrite => ({ won: false, reason: 'ended' })) : await store.requestDecision(runId, waitId, decision, write);
    if (!written.won) return written;
    const entry = live.get(runId);
    // the decision is applied at once on the owner, only after it and its event are committed; one whose application failed in the store ended the run failed, and without an event it is not reported as made
    if (entry !== undefined && (await entry.leaveWait(decision === 'confirm' ? 'resumed' : 'declined')) === 'failed' && write === undefined) return { won: false, reason: 'ended' };
    return written;
  };

  /** The lapse entry: once the wait's expiry has passed on the store's clock it drops the waiting step (`not run`, reason `confirmation-expired`) and returns the run to `running`; before that, and after a decision, it changes nothing. The owner also calls it at each heartbeat. */
  const lapse = async (runId: string): Promise<boolean> => (await live.get(runId)?.leaveWait('lapsed')) === 'left';

  /** The waiting step of a run this process owns, as the investigator is asked about it; nothing when the run does not wait through its plan's handle. */
  const waiting = (runId: string): WaitDescription | undefined => live.get(runId)?.waiting();

  /** A graceful stop: every run this process owns is aborted and ended `failed` with cause `restart`, its closing event stored, within `timeoutMs`; a crash instead leaves the lease to lapse and the reaper ends the run. */
  const shutdown = async (timeoutMs = 5_000): Promise<void> => {
    const ends = [...live.values()].map((entry) => entry.end('failed', 'restart'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(ends), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
    if (timer !== undefined) clearTimeout(timer);
  };

  /** Cancel: on the copy that owns the run it ends it at once as `cancelled` with cause `cancelled-by-user`; on another copy it sets the flag the owner reads at its heartbeat and before its next step (and the reaper honours, if the owner is dead). Answers `not-in-progress` for a run that is not. */
  const cancel = async (runId: string, beforeWrite?: () => Promise<void>): Promise<'cancelled' | 'cancelling' | 'not-in-progress'> => {
    const entry = live.get(runId);
    if (entry !== undefined) {
      // a person's cancel goes on the row first, where they are read again while it is held
      if (beforeWrite !== undefined) await store.requestCancel(runId, beforeWrite);
      // the answer is what the end committed: a close that failed its audit write ended the run `failed`, and a close that was claimed by another end is still in progress
      const ended = await entry.end('cancelled', 'cancelled-by-user');
      if (ended === undefined) return 'cancelling';
      return ended === 'cancelled' ? 'cancelled' : 'not-in-progress';
    }
    return (await store.requestCancel(runId, beforeWrite)) ? 'cancelling' : 'not-in-progress';
  };

  /** The access-lost entry the caller of the wait entry calls when a re-authorization fails: the run this process owns ends `cancelled` with cause `access-lost`. A run another copy owns ends at that copy's own check of the bindings at its heartbeat. */
  const accessLost = async (runId: string): Promise<boolean> => {
    const entry = live.get(runId);
    if (entry === undefined) return false;
    await entry.end('cancelled', 'access-lost');
    return true;
  };

  return { start, refuseUnplanned, wait, decide, lapse, waiting, cancel, accessLost, reap, expire, shutdown, verify };
}
