import type { AgentPlanResponse, AgentRunContinuationResponse, AgentRunDecisionRequest, AgentRunStartRequest, AgentRunStatusResponse } from '@neburyx/contracts';
import type { Held } from '../access/gate.js';
import { readKeptLeadCount, readKeptRunStatus, readKeptRunWait, type RunStatus, type RunWait, type ShownLeads } from '../access/kept-reads.js';
import { isServerFailure, type AgentCallResult, type ApiClient, type ApiFailure } from '../api/client.js';
import { reasonOf } from '../failure-words.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import { anchorAfterPoll, type ElapsedAnchor } from './run-elapsed.js';
import { answerOfFailure } from '../leads/leads-read.js';

/** How often the status of a run going is read. */
export const POLL_INTERVAL_MS = 1000;
/** How many failed reads in a row before the view says contact is lost. */
export const LOST_CONTACT_AFTER = 3;

export const ENDED_STATES: ReadonlySet<AgentRunStatusResponse['state']> = new Set(['finished', 'found-nothing', 'cancelled', 'failed', 'limit-reached']);

/** Why a start was refused, one kind for each answer the start route can give and for no contact. */
export type StartRefusal =
  | { readonly kind: 'read-only' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'access-denied' }
  | { readonly kind: 'source-unavailable' }
  | { readonly kind: 'run-in-progress'; readonly runId?: string }
  | { readonly kind: 'audit-unavailable' }
  | { readonly kind: 'invalid-request' }
  | { readonly kind: 'key-conflict' }
  | { readonly kind: 'internal-error' }
  | { readonly kind: 'no-contact' }
  | { readonly kind: 'session-ended' };

/** The leads of an ended run whose lead step completed: how many the result shows and whether it says more were found, that the result is no longer valid, so that reading it again cannot help, or that it was not released or could not be read. */
type LeadsOfRun = { readonly kind: 'shown'; readonly held: Held<ShownLeads> } | { readonly kind: 'no-longer-valid' } | { readonly kind: 'not-read' };

/** The leads of a run as they are drawn, once they may be. */
/** `shown` is left out where a type is restricted for the person: no figure of the leads is drawn then. */
export type DrawnLeads = { readonly kind: 'shown'; readonly shown?: number; readonly moreNotShown: boolean } | Exclude<LeadsOfRun, { readonly kind: 'shown' }>;

/** Why a decision on the waiting step was not taken: the wait can no longer be decided, the decision could not be recorded, the server failed, or it could not be reached. */
type DecisionRefusal = 'unavailable' | 'audit' | 'server-error' | 'no-contact';

type Decision = AgentRunDecisionRequest['decision'];

/** The step a waiting run waits on, as the panel holds it: the description once read (absent while it is read), the local time it was read at, the decision being sent or accepted, and why the last one was not taken. */
export interface ContinuationState {
  readonly description?: RunWait;
  readonly readAtMs?: number;
  readonly sending?: Decision;
  readonly accepted?: Decision;
  readonly refusal?: DecisionRefusal;
}

/** The waiting step as it is drawn, once its description may be. */
export type DrawnContinuation = Omit<ContinuationState, 'description'> & { readonly description?: AgentRunContinuationResponse };

/** What Cancel has come to on the run shown. */
export type CancelState = 'none' | 'pending' | 'cancelling' | 'failed';

type RunStage =
  | { readonly kind: 'ready'; readonly starting: boolean; readonly refusal?: StartRefusal }
  | {
      readonly kind: 'following';
      readonly runId: string;
      readonly status?: RunStatus;
      readonly anchor?: ElapsedAnchor;
      readonly failedPolls: number;
      readonly cancel: CancelState;
      /** Cancel answered that the run had already ended. */
      readonly alreadyEnded: boolean;
      /** The leads as the run's result gives them: read once when the run is seen ended with its lead step completed. */
      readonly leads?: LeadsOfRun;
      /** The waiting step, held only while the status says the run waits. */
      readonly continuation?: ContinuationState;
    }
  | { readonly kind: 'session-ended' }
  | { readonly kind: 'gone' };

export interface RunSessionState {
  readonly stage: RunStage;
  readonly plan?: AgentPlanResponse;
  /** The person has not looked at the end of a run since it ended. */
  readonly endUnseen: boolean;
}

/** The run ID remembered for one person and one investigation: an ID, never a value. */
export interface RunMemory {
  read(): string | undefined;
  write(runId: string): void;
  clear(): void;
}

export interface Timers {
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

export interface RunSessionOptions {
  readonly client: ApiClient;
  readonly investigationId: string;
  /** The source of the investigation, for what is held of its replies; without one a tagged record cannot be compared with them. */
  readonly sourceId?: () => string | null;
  readonly memory: RunMemory;
  readonly timers: Timers;
  readonly newKey: () => string;
}

export interface RunSession {
  readonly view: ReadableStore<RunSessionState>;
  /** The local monotonic clock the elapsed time is anchored to. */
  now(): number;
  /** Reads the plan, and the remembered run of this person and investigation if there is one. */
  open(): void;
  start(body: AgentRunStartRequest): void;
  cancel(): void;
  /** Reads the status once now, after contact was lost. */
  checkAgain(): void;
  /** Forgets what was read of the run and reads it again: it is not drawn from before. The step a decision is out on stays, to be matched with its answer. */
  reread(): void;
  /** Reads the leads of the ended run once more, after its result could not be read. */
  readLeadsAgain(): void;
  /** Confirms or declines the wait the description named, once: a press while a decision is out, accepted or no longer possible sends nothing. */
  decide(decision: Decision): void;
  /** Follows a run the start refusal named as the person's own. */
  showRun(runId: string): void;
  /** Back to the ready view, starting nothing. */
  runAgain(): void;
  markSeen(): void;
  dispose(): void;
}

/** The refusal of a start in the normalized shape: one kind for each code and reason the route can answer. */
export function startRefusalOf(result: { readonly failure: ApiFailure; readonly sessionEnded?: true }): StartRefusal {
  if (result.sessionEnded === true) return { kind: 'session-ended' };
  const { failure } = result;
  if (!isServerFailure(failure)) return { kind: 'no-contact' };
  switch (failure.code) {
    case 'CONFLICT': {
      const reason = reasonOf(failure);
      if (reason === 'investigation-read-only') return { kind: 'read-only' };
      if (reason === 'run-in-progress') return failure.details?.runId === undefined ? { kind: 'run-in-progress' } : { kind: 'run-in-progress', runId: failure.details.runId };
      return { kind: 'key-conflict' };
    }
    case 'NOT_FOUND':
      return { kind: 'not-found' };
    case 'ACCESS_DENIED':
      return { kind: 'access-denied' };
    case 'SOURCE_UNAVAILABLE':
      return { kind: 'source-unavailable' };
    case 'AUDIT_UNAVAILABLE':
      return { kind: 'audit-unavailable' };
    case 'INVALID_REQUEST':
      return { kind: 'invalid-request' };
    default:
      return { kind: 'internal-error' };
  }
}

/** Whether a start's answer was not kept by its key, so the same key and body may be sent again (no contact, the audit, a server error). */
const isUnkept = (refusal: StartRefusal): boolean => refusal.kind === 'no-contact' || refusal.kind === 'audit-unavailable' || refusal.kind === 'internal-error';

const isNotFound = (result: AgentCallResult<unknown>): boolean => !result.ok && isServerFailure(result.failure) && result.failure.code === 'NOT_FOUND';
const sessionEnded = (result: AgentCallResult<unknown>): boolean => !result.ok && 'sessionEnded' in result;

/** Whether a decision on the card can still be sent: its description is read and live, nothing is out or accepted, and no answer said it can no longer be taken. A decision that could not be recorded may be sent again by hand, with the same wait ID. */
export const decisionOpen = (continuation: ContinuationState | DrawnContinuation | undefined): boolean =>
  continuation?.description !== undefined &&
  !continuation.description.decided &&
  continuation.sending === undefined &&
  continuation.accepted === undefined &&
  continuation.refusal !== 'unavailable';

function decisionRefusalOf(result: { readonly failure: ApiFailure }): DecisionRefusal {
  const { failure } = result;
  if (!isServerFailure(failure)) return 'no-contact';
  if (failure.code === 'CONTINUATION_UNAVAILABLE') return 'unavailable';
  if (failure.code === 'AUDIT_UNAVAILABLE') return 'audit';
  return 'server-error';
}

/** One person's run on one investigation, outside React: the start, the polls while it goes, Cancel, and what is remembered across a reload. */
export function createRunSession(options: RunSessionOptions): RunSession {
  const { client, investigationId, memory, timers } = options;
  const store = createStore<RunSessionState>({ stage: { kind: 'ready', starting: false }, endUnseen: false });
  let poll: unknown;
  let disposed = false;
  let generation = 0;
  let leadsAsked: string | undefined;
  /** The latest read of the status issued; an answer to an earlier one is dropped, so a slow answer never overwrites a newer one. */
  let latestRead = 0;
  /** The latest read of the waiting step's description issued; an earlier answer is dropped. */
  let latestDescribe = 0;
  /** A run followed from a start refusal that named it, not yet read: it may be on another investigation, whose status this one cannot read. */
  let namedByRefusal: string | undefined;
  let lastAttempt: { readonly key: string; readonly body: string; readonly unkept: boolean } | undefined;

  const set = (next: Partial<RunSessionState>): void => {
    if (!disposed) store.setState({ ...store.getState(), ...next });
  };
  const stopPolling = (): void => {
    if (poll !== undefined) timers.clearTimeout(poll);
    poll = undefined;
  };
  const following = (): Extract<RunStage, { kind: 'following' }> | undefined => {
    const { stage } = store.getState();
    return stage.kind === 'following' ? stage : undefined;
  };
  const gone = (): void => {
    stopPolling();
    memory.clear();
    set({ stage: { kind: 'gone' }, endUnseen: false });
  };
  /** A run the refusal named that this investigation cannot read (a run goes on another investigation): back to the refusal, without the offer to show it. */
  const notReadable = (): void => {
    namedByRefusal = undefined;
    stopPolling();
    memory.clear();
    set({ stage: { kind: 'ready', starting: false, refusal: { kind: 'run-in-progress' } } });
  };
  const ended = (): void => {
    stopPolling();
    set({ stage: { kind: 'session-ended' } });
  };

  const schedule = (): void => {
    stopPolling();
    poll = timers.setTimeout(() => {
      poll = undefined;
      void readStatus();
    }, POLL_INTERVAL_MS);
  };

  async function readStatus(): Promise<void> {
    const current = following();
    if (current === undefined) return;
    const asked = generation;
    latestRead += 1;
    const read = latestRead;
    const result = await readKeptRunStatus(client, options.sourceId?.() ?? null, investigationId, current.runId);
    const now = following();
    if (disposed || asked !== generation || read !== latestRead || now === undefined || now.runId !== current.runId) return;
    if (sessionEnded(result)) return ended();
    if (isNotFound(result) && namedByRefusal === now.runId) return notReadable();
    if (isNotFound(result)) return gone();
    if (result.ok) namedByRefusal = undefined;
    if (!result.ok) {
      set({ stage: { ...now, failedPolls: now.failedPolls + 1 } });
      schedule();
      return;
    }
    const status = result.value;
    const isEnded = ENDED_STATES.has(status.state);
    const advancing = now.status?.state === 'running' && now.failedPolls === 0;
    // a status with no elapsed time takes the clock down with it: a time held from an earlier read is not drawn
    const { elapsedMs } = status;
    const anchor = elapsedMs === undefined ? undefined : isEnded ? { ms: elapsedMs, atMs: timers.now(), held: false } : anchorAfterPoll(now.anchor, elapsedMs, timers.now(), advancing, status.timeLimitMs);
    const cancel: CancelState = isEnded ? 'none' : now.cancel;
    const waiting = status.state === 'waiting';
    const { continuation: _left, ...rest } = now;
    set({
      stage: { ...rest, status, anchor, failedPolls: 0, cancel, ...(waiting ? { continuation: now.continuation ?? {} } : {}) },
      ...(isEnded && now.status !== undefined && !ENDED_STATES.has(now.status.state) ? { endUnseen: true } : {}),
    });
    if (waiting && now.continuation?.sending === undefined) void describe(now.runId);
    if (!isEnded) schedule();
    else if (leadsAsked !== status.runId && (status.state === 'finished' || (status.state === 'limit-reached' && status.leadStepDone))) void readLeads(status.runId);
  }

  /** Reads the description of the waiting step; a new wait ID draws the card again from it, so an older wait is never sent. */
  async function describe(runId: string): Promise<void> {
    const asked = generation;
    latestDescribe += 1;
    const read = latestDescribe;
    const result = await readKeptRunWait(client, options.sourceId?.() ?? null, investigationId, runId);
    const now = following();
    if (disposed || asked !== generation || read !== latestDescribe || now === undefined || now.runId !== runId || now.continuation === undefined) return;
    if (sessionEnded(result)) return ended();
    if (isNotFound(result)) return gone();
    if (!result.ok || now.continuation.sending !== undefined) return;
    const description = result.value;
    const sameWait = now.continuation.description?.waitId === description.waitId;
    set({ stage: { ...now, continuation: sameWait ? { ...now.continuation, description, readAtMs: timers.now() } : { description, readAtMs: timers.now() } } });
  }

  async function readLeads(runId: string): Promise<void> {
    leadsAsked = runId;
    const asked = generation;
    const result = await readKeptLeadCount(client, options.sourceId?.() ?? null, investigationId, runId);
    const now = following();
    if (disposed || asked !== generation || now === undefined || now.runId !== runId) return;
    if (sessionEnded(result)) return ended();
    const leads: LeadsOfRun = result.ok ? { kind: 'shown', held: result.value } : { kind: answerOfFailure(result.failure).kind === 'no-longer-valid' ? 'no-longer-valid' : 'not-read' };
    set({ stage: { ...now, leads } });
  }

  const follow = (runId: string): void => {
    generation += 1;
    leadsAsked = undefined;
    namedByRefusal = undefined;
    stopPolling();
    memory.write(runId);
    set({ stage: { kind: 'following', runId, failedPolls: 0, cancel: 'none', alreadyEnded: false }, endUnseen: false });
    void readStatus();
  };

  return {
    view: readable(store),
    now: () => timers.now(),
    open() {
      void client.getAgentPlan().then((result) => {
        if (result.ok) set({ plan: result.value });
      });
      const remembered = memory.read();
      if (remembered !== undefined) follow(remembered);
    },
    start(body) {
      const { stage } = store.getState();
      if (stage.kind === 'ready' && stage.starting) return;
      const text = JSON.stringify(body);
      const key = lastAttempt !== undefined && lastAttempt.unkept && lastAttempt.body === text ? lastAttempt.key : options.newKey();
      lastAttempt = { key, body: text, unkept: false };
      generation += 1;
      const asked = generation;
      set({ stage: { kind: 'ready', starting: true } });
      void client.startAgentRun(investigationId, body, key).then((result) => {
        if (disposed || asked !== generation) return;
        if (result.ok) {
          lastAttempt = undefined;
          follow(result.value.runId);
          return;
        }
        const refusal = startRefusalOf(result);
        lastAttempt = { key, body: text, unkept: isUnkept(refusal) };
        set({ stage: { kind: 'ready', starting: false, refusal } });
      });
    },
    cancel() {
      const current = following();
      if (current === undefined || current.cancel === 'pending' || current.cancel === 'cancelling') return;
      if (current.status !== undefined && ENDED_STATES.has(current.status.state)) return;
      set({ stage: { ...current, cancel: 'pending' } });
      void client.cancelAgentRun(investigationId, current.runId).then((result) => {
        const now = following();
        if (disposed || now === undefined || now.runId !== current.runId) return;
        if (sessionEnded(result)) return ended();
        if (isNotFound(result)) return gone();
        if (!result.ok) {
          set({ stage: { ...now, cancel: 'failed' } });
          return;
        }
        if (result.value.outcome === 'already-ended') set({ stage: { ...now, cancel: 'none', alreadyEnded: true } });
        else set({ stage: { ...now, cancel: 'cancelling' } });
        stopPolling();
        void readStatus();
      });
    },
    decide(decision) {
      const current = following();
      const description = current?.continuation?.description;
      if (current === undefined || description === undefined || !decisionOpen(current.continuation)) return;
      const { refusal: _cleared, ...held } = current.continuation ?? {};
      set({ stage: { ...current, continuation: { ...held, sending: decision } } });
      void client.decideAgentRun(investigationId, current.runId, { waitId: description.waitId, decision }).then((result) => {
        const now = following();
        if (disposed || now === undefined || now.runId !== current.runId || now.continuation?.description?.waitId !== description.waitId) return;
        if (sessionEnded(result)) return ended();
        if (isNotFound(result)) return gone();
        const { sending: _sent, ...after } = now.continuation;
        set({ stage: { ...now, continuation: result.ok ? { ...after, accepted: decision } : { ...after, refusal: decisionRefusalOf(result) } } });
        stopPolling();
        void readStatus();
      });
    },
    reread() {
      const current = following();
      if (current?.status === undefined) return;
      leadsAsked = undefined;
      const { status: _status, leads: _leads, continuation, ...rest } = current;
      const decided = continuation?.sending !== undefined || continuation?.accepted !== undefined;
      set({ stage: decided ? { ...rest, continuation } : rest });
      stopPolling();
      void readStatus();
    },
    readLeadsAgain() {
      const current = following();
      if (current?.leads?.kind !== 'not-read') return;
      const { leads: _dropped, ...rest } = current;
      set({ stage: rest });
      void readLeads(current.runId);
    },
    checkAgain() {
      if (following() === undefined) return;
      stopPolling();
      void readStatus();
    },
    showRun(runId) {
      follow(runId);
      namedByRefusal = runId;
    },
    runAgain() {
      generation += 1;
      stopPolling();
      memory.clear();
      lastAttempt = undefined;
      set({ stage: { kind: 'ready', starting: false }, endUnseen: false });
    },
    markSeen() {
      if (store.getState().endUnseen) set({ endUnseen: false });
    },
    dispose() {
      stopPolling();
      disposed = true;
    },
  };
}
