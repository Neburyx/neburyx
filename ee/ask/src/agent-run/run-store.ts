import type { AgentRunEntry, AgentRunLead, AuditTransaction } from '@neburyx/contracts';
import { decisionLossOf, EXPIRY_BATCH, EXPIRY_HOLD_MS, LEASE_MS, type DecisionLoss, type EndedState, type HiddenNames, type RunBinding, type RunCause, type RunLimits, type RunRow, type RunUsage, type RunWait, type SummaryEntry } from './model.js';

/** What a failed statement says: a fixed message, never the driver's text or a stored value. */
export class AgentRunStoreError extends Error {
  readonly code = 'AGENT_RUN_STORE_FAILED';

  constructor() {
    super('an agent run could not be stored or read');
    this.name = 'AgentRunStoreError';
  }
}

/** A decision that won its compare-and-set and whose event could not be written: rolled back, so nothing was decided. */
export class DecisionNotRecordedError extends Error {
  readonly code = 'AGENT_RUN_DECISION_NOT_RECORDED';

  constructor() {
    super('a decision could not be recorded, so it was not made');
    this.name = 'DecisionNotRecordedError';
  }
}

/** A run to insert; one with no pattern list version is stored with the empty one. */
interface NewRun extends Omit<RunBinding, 'patternListVersion'> {
  readonly patternListVersion?: string;
  /** How many patterns the plan considers in the run; absent for a plan that considers none. */
  readonly patternsConsidered?: number;
  /** What is hidden from the person as the run starts; a row with none is one written before it was kept. */
  readonly hiddenTypes?: HiddenNames;
  readonly id: string;
  readonly planVersion: string;
  readonly limits: RunLimits;
  readonly ownerId: string;
  readonly summary: readonly SummaryEntry[];
}

type InsertResult = { readonly status: 'inserted' } | { readonly status: 'busy'; readonly runId: string } | { readonly status: 'unavailable'; readonly reason: 'missing' | 'closed' };

/** How a run's end is set: the record (steps and references) is kept or cleared, and when the row expires, counted from the store's own clock. */
interface FinalOutcome {
  readonly state: EndedState;
  readonly cause: RunCause | undefined;
  readonly clearRecord: boolean;
  readonly expiresInMs: number;
  readonly summary: readonly SummaryEntry[];
  readonly usage: RunUsage;
}

/**
 * The stored runs. Every write that a running owner makes is a compare-and-set on its owner ID and an unlapsed lease, judged on the store's clock, so an owner whose lease lapsed and was taken over changes nothing: a method answers `false` for that.
 * A failed statement is the fixed error.
 */
/** What a feature that keeps rows carrying a run ID registers to have them removed with the run, in the same transaction (`query` is the transaction's own; the memory store gives one that does nothing). */
export type RemovalHook = (runIds: readonly string[], query: (text: string, values?: readonly unknown[]) => Promise<unknown>) => Promise<void>;

/** What a store runs inside the transaction that sets a mark: the write of the event the mark stands for. It gets that transaction, or nothing in the memory store. */
export type LoggedWrite = (transaction?: AuditTransaction) => Promise<void>;

/** What takes a run out of a wait: the decision that was written, or the lapse of the wait. */
type WaitLeave = 'confirm' | 'decline' | 'lapse';

/** What a decision came to on the row: written, or the reason it lost. */
export type DecisionWrite = { readonly won: true } | { readonly won: false; readonly reason: DecisionLoss };

/** The answer of a marked write: stored now, stored before by another, or not the caller's to store. */
export type LogResult = 'logged' | 'already' | 'lost';

/** The marker a takeover finds on the row, and which of its two events were stored. */
interface TakenOver {
  readonly state: EndedState;
  readonly cause: RunCause | undefined;
  readonly closeLogged: boolean;
  readonly expiryLogged: boolean;
  /** The wait decision and the step summary the row holds at the instant of the takeover, which the final summary of a taken-over run is built from. */
  readonly waitDecision: RunRow['waitDecision'];
  readonly summary: readonly SummaryEntry[];
}

export interface AgentRunStore {
  /** Inserts a `running` run, unreleased, with its lease, only while its investigation is open; one run in progress a person: a second answers the ID of the person's own run, and a closed or deleted investigation answers `unavailable`. */
  insert(run: NewRun, beforeWrite?: () => Promise<void>): Promise<InsertResult>;
  /** Sets `released` by compare-and-set on the owner. */
  release(id: string, ownerId: string): Promise<boolean>;
  /** Deletes a row that was never released. */
  remove(id: string, ownerId: string): Promise<boolean>;
  /** Writes the usage and the step summary of a run the owner still holds. */
  progress(id: string, ownerId: string, usage: RunUsage, summary: readonly SummaryEntry[]): Promise<boolean>;
  /** Adds one entry to the record of a run the owner still holds, in the step's order. `beforeWrite` is asked inside the write, after its waits, and one that rejects keeps nothing; so it is for `setLeads`, `amendEnd` and `finalize`. */
  appendEntry(id: string, ownerId: string, entry: AgentRunEntry, beforeWrite?: () => Promise<void>): Promise<boolean>;
  /** Sets the leads of the record of a run the owner still holds. */
  setLeads(id: string, ownerId: string, leads: readonly AgentRunLead[], beforeWrite?: () => Promise<void>): Promise<boolean>;
  /** Sets the cancel flag of a run in progress, on any copy; while the run waits and nothing is decided it also takes the wait's decision, so a decision and a Cancel are one race with one winner. False when the run is not in progress. */
  requestCancel(id: string, beforeWrite?: () => Promise<void>): Promise<boolean>;
  /**
   * Writes a decision of the investigator for the named wait of a waiting step to the row, by one compare-and-set on the wait: it wins only while that wait is the row's, nothing is decided and the wait's expiry is still ahead on the
   * store's clock. A loss is answered with its reason, read from the row in the same call. The owner applies a win at its heartbeat or before its next step. With `write`, the decision's event is written in the same transaction: a win
   * that cannot write it is rolled back, nothing is decided, and the call rejects with `DecisionNotRecordedError`.
   */
  requestDecision(id: string, waitId: string, decision: 'confirm' | 'decline', write?: LoggedWrite): Promise<DecisionWrite>;
  /** Extends the lease of a run the owner still holds. */
  renew(id: string, ownerId: string): Promise<boolean>;
  /** Claims the end: one compare-and-set moves the row to the closing marker holding the intended state and cause. */
  claimEnd(id: string, ownerId: string, state: EndedState, cause: RunCause | undefined): Promise<boolean>;
  /** Changes the end a claimed run holds, while the owner still holds it: a run taken over afterwards ends this way, not as first claimed. */
  amendEnd(id: string, ownerId: string, state: EndedState, cause: RunCause | undefined, beforeWrite?: () => Promise<void>): Promise<boolean>;
  /** Sets the final state of a claimed run, clears the record when told to, and sets the expiry. */
  finalize(id: string, ownerId: string, outcome: FinalOutcome, beforeWrite?: () => Promise<void>): Promise<boolean>;
  /** Moves a running run to `waiting`, sets when the wait expires and keeps the wait's identity and its waiting step on the row, in one statement. */
  enterWait(id: string, ownerId: string, expiresInMs: number, wait: RunWait): Promise<boolean>;
  /** Moves a waiting run back to `running` by one compare-and-set on the wait's decision: `confirm` and `decline` only when that decision is the one written, `lapse` only once the wait's expiry has passed on the store's clock with nothing decided. The time waited is kept and the deadline moves forward by it. The summary the wait's end produces is written in the same statement, so a crash never leaves the decision gone and the summary unchanged. */
  leaveWait(id: string, ownerId: string, mode: WaitLeave, summary?: readonly SummaryEntry[]): Promise<boolean>;
  /** The one check before a step starts, on one statement and the store's clock: `ok` only while the owner holds an unlapsed lease on a running, unclaimed run with no Cancel pending and time left; a pending Cancel is `cancel`, an elapsed deadline `deadline`, anything else `lost`. */
  admit(id: string, ownerId: string): Promise<'ok' | 'cancel' | 'deadline' | 'lost'>;
  /** Ended runs without a result whose record is still in the row (the expiry event of a failed write is not stored yet, or the clearing did not follow it): a bounded number. */
  unclearedRecords(): Promise<readonly RunRow[]>;
  /** Clears the record of an ended run without a result, once its expiry event is stored; the shell and its status stay. False when the run is not one or its expiry event is not stored. */
  clearRecord(id: string): Promise<boolean>;
  /** What is left of a run whose row is gone: when its lease last held, on the store's clock. Nothing else. Absent for a run that never had a row, or one removed before this was kept. */
  tombstone(id: string): Promise<{ readonly leaseLastHeldMs: number } | undefined>;
  /** The runs in progress whose lease has lapsed on the store's clock, released or not; of one person when given. Oldest first, a bounded number. */
  lapsed(userId?: string): Promise<readonly RunRow[]>;
  /** Takes a lapsed run over by one compare-and-set on the lapse: the caller becomes its owner with a fresh lease, and the answer is the closing marker now on the row (the intended end of a run claimed and left, else `failed` with cause `restart`). Another caller of the same instant gets nothing. */
  takeOver(id: string, ownerId: string): Promise<TakenOver | undefined>;
  /** Deletes a lapsed row that was never released. */
  removeLapsed(id: string): Promise<boolean>;
  /** Runs that ended `failed` with cause `audit` longer ago than `olderThanMs` on the store's clock: their closing event could not be stored. */
  unconfirmed(olderThanMs: number): Promise<readonly RunRow[]>;
  /**
   * Removes the named rows that are past their `expires_at` on the store's clock, in one transaction with the removal hook, and answers the rows removed. A failure of the hook rolls the whole removal back and is the fixed error: nothing was removed.
   */
  removeExpired(ids: readonly string[], hook?: RemovalHook): Promise<readonly RunRow[]>;
  /** The rows past their expiry that no other pass holds, a bounded number: each is held for this pass for a while, so two copies never take the same row and a row that keeps failing does not starve the others; the caller writes the durable events of the rows before it removes them. */
  expired(): Promise<readonly RunRow[]>;
  /**
   * Stores the closing event of a claimed run and sets its mark in one transaction, by one compare-and-set on the owner, the lease and the mark: a second writer, a takeover after the commit or a stale owner stores nothing. A failure of the write rolls the mark back and is the fixed error.
   */
  logClose(id: string, ownerId: string, write: LoggedWrite): Promise<LogResult>;
  /**
   * Stores the expiry event and sets its mark in one transaction. With an owner it is the claimed run it ends; without one it is an ended run past its expiry, and the lock on the row is what keeps two copies from storing it twice.
   */
  logExpiry(id: string, ownerId: string | undefined, write: LoggedWrite): Promise<LogResult>;
  get(id: string): Promise<RunRow | undefined>;
  /** The store's own clock in milliseconds, the one that judges leases, deadlines and expiry. */
  now(): Promise<number>;
}

type StoreOperation = 'insert' | 'release' | 'remove' | 'progress' | 'requestCancel' | 'requestDecision' | 'appendEntry' | 'setLeads' | 'renew' | 'claimEnd' | 'amendEnd' | 'finalize' | 'get' | 'enterWait' | 'leaveWait' | 'now' | 'lapsed' | 'takeOver' | 'removeLapsed' | 'unconfirmed' | 'removeExpired' | 'expired' | 'logClose' | 'logExpiry' | 'admit' | 'unclearedRecords' | 'clearRecord' | 'tombstone';

export interface MemoryAgentRunStore extends AgentRunStore {
  readonly rows: Map<string, RunRow>;
  /** Makes the named operations fail, as an unreachable database does, until the set is emptied. */
  readonly failing: Set<StoreOperation>;
  /** Investigations a test closed: an insert on one answers `unavailable`. */
  readonly closedInvestigations: Set<string>;
  /** Moves the store's own clock. */
  advance(ms: number): void;
  /** Removes a row as the cascade of a closed investigation does, leaving its tombstone. */
  drop(id: string): void;
}

const inProgress = (row: RunRow): boolean => row.state === 'running' || row.state === 'waiting';

/** The same behaviour in memory, for the tests of the lifecycle. The clock is the store's own, as the database's is. */
export function createMemoryAgentRunStore(startMs = 1_000_000): MemoryAgentRunStore {
  const rows = new Map<string, RunRow>();
  const failing = new Set<StoreOperation>();
  let clock = startMs;
  const check = (operation: StoreOperation): void => {
    if (failing.has(operation)) throw new AgentRunStoreError();
  };
  const expiryHeld = new Map<string, number>();
  const tombstones = new Map<string, number>();
  const lastHeld = (row: RunRow): number => (row.state === 'running' || row.state === 'waiting' ? row.leaseUntilMs : (row.endedAtMs ?? row.leaseUntilMs) + LEASE_MS);
  const leaveTombstone = (id: string): void => {
    const row = rows.get(id);
    if (row === undefined) return;
    tombstones.set(id, lastHeld(row));
    rows.delete(id);
  };
  const held = (id: string, ownerId: string): RunRow | undefined => {
    const row = rows.get(id);
    return row !== undefined && row.ownerId === ownerId && row.leaseUntilMs > clock ? row : undefined;
  };
  /** One marked write at a time for a row, as the lock of a row is in the database: a second caller waits for the first and then sees its mark. */
  const writing = new Map<string, Promise<unknown>>();
  const locked = async <T>(id: string, operation: StoreOperation, work: () => Promise<T>): Promise<T> => {
    check(operation);
    const before = writing.get(id) ?? Promise.resolve();
    const run = before.then(work, work);
    writing.set(id, run.catch(() => undefined));
    return run;
  };
  /** A compare-and-set on a row waits for the row's write in progress, as one in the database waits for the row's lock, and then sees what it committed. */
  const afterWrites = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const pending = writing.get(id);
    return pending === undefined ? work() : pending.then(work);
  };
  /** A write of a held run that no end has claimed: looked at, then made of the row as it is after the look, as under the row's lock in the database. */
  const writeOpen = async (id: string, ownerId: string, next: (row: RunRow) => RunRow, beforeWrite: (() => Promise<void>) | undefined): Promise<boolean> => {
    const open = (): RunRow | undefined => {
      const row = held(id, ownerId);
      return row === undefined || row.closing !== undefined || !inProgress(row) ? undefined : row;
    };
    if (open() === undefined) return false;
    if (beforeWrite !== undefined) await beforeWrite();
    const row = open();
    if (row === undefined) return false;
    rows.set(id, next(row));
    return true;
  };
  const store: MemoryAgentRunStore = {
    rows,
    failing,
    closedInvestigations: new Set<string>(),
    advance: (ms) => {
      clock += ms;
    },
    drop: (id) => leaveTombstone(id),
    insert: async (run, beforeWrite) => {
      check('insert');
      await beforeWrite?.();
      if (store.closedInvestigations.has(run.investigationId)) return Promise.resolve({ status: 'unavailable', reason: 'closed' });
      const busy = [...rows.values()].find((row) => row.userId === run.userId && inProgress(row));
      if (busy !== undefined) return Promise.resolve({ status: 'busy', runId: busy.id });
      rows.set(run.id, {
        ...run,
        patternListVersion: run.patternListVersion ?? '',
        cause: undefined,
        closing: undefined,
        state: 'running',
        usage: { reads: 0, steps: 0, rows: 0, refusedSteps: 0, modelCalls: 0, completedCalls: 0 },
        released: false,
        startedAtMs: clock,
        deadlineAtMs: clock + run.limits.timeMs,
        endedAtMs: undefined,
        expiresAtMs: undefined,
        leaseUntilMs: clock + LEASE_MS,
        cancelRequested: false,
        waitStartedAtMs: undefined,
        waitExpiresAtMs: undefined,
        waitedMs: 0,
        wait: undefined,
        waitDecision: undefined,
        entries: [],
        leads: [],
        recordCleared: false,
        closeLogged: false,
        expiryLogged: false,
      });
      return Promise.resolve({ status: 'inserted' });
    },
    release: (id, ownerId) => {
      try {
        check('release');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = held(id, ownerId);
      if (row === undefined || row.released) return Promise.resolve(false);
      rows.set(id, { ...row, released: true, deadlineAtMs: clock + row.limits.timeMs });
      return Promise.resolve(true);
    },
    remove: (id, ownerId) => {
      try {
        check('remove');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = rows.get(id);
      if (row === undefined || row.ownerId !== ownerId || row.released) return Promise.resolve(false);
      leaveTombstone(id);
      return Promise.resolve(true);
    },
    progress: (id, ownerId, usage, summary) => {
      try {
        check('progress');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = held(id, ownerId);
      if (row === undefined || row.closing !== undefined) return Promise.resolve(false);
      rows.set(id, { ...row, usage, summary });
      return Promise.resolve(true);
    },
    requestCancel: (id, beforeWrite) => {
      const cancel = (): Promise<boolean> => {
        try {
          check('requestCancel');
        } catch (error) {
          return Promise.reject(error);
        }
        const row = rows.get(id);
        if (row === undefined || !inProgress(row) || row.closing !== undefined) return Promise.resolve(false);
        rows.set(id, { ...row, cancelRequested: true, waitDecision: row.state === 'waiting' && row.waitDecision === undefined ? 'cancel' : row.waitDecision });
        return Promise.resolve(true);
      };
      // with no look to make, the cancel keeps its place among the writes of the row
      return afterWrites(id, beforeWrite === undefined ? cancel : () => beforeWrite().then(cancel));
    },
    requestDecision: (id, waitId, decision, write) =>
      locked(id, 'requestDecision', async () => {
        const row = rows.get(id);
        const open = row !== undefined && row.state === 'waiting' && row.closing === undefined && row.waitDecision === undefined && row.wait?.id === waitId && row.waitExpiresAtMs !== undefined && row.waitExpiresAtMs > clock;
        if (!open) return { won: false, reason: decisionLossOf(row, waitId, clock) };
        // the store's one transaction: the decision is committed only once its event is written, and nothing else on the row moves in between
        if (write !== undefined) await write().catch(() => Promise.reject(new DecisionNotRecordedError()));
        const after = rows.get(id);
        if (after !== undefined) rows.set(id, { ...after, waitDecision: decision });
        return { won: true as const };
      }),
    appendEntry: async (id, ownerId, entry, beforeWrite) => {
      check('appendEntry');
      return writeOpen(id, ownerId, (row) => ({ ...row, entries: [...row.entries, entry] }), beforeWrite);
    },
    setLeads: async (id, ownerId, leads, beforeWrite) => {
      check('setLeads');
      return writeOpen(id, ownerId, (row) => ({ ...row, leads }), beforeWrite);
    },
    renew: (id, ownerId) => {
      try {
        check('renew');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = held(id, ownerId);
      if (row === undefined) return Promise.resolve(false);
      rows.set(id, { ...row, leaseUntilMs: clock + LEASE_MS });
      return Promise.resolve(true);
    },
    claimEnd: (id, ownerId, state, cause) =>
      afterWrites(id, () => {
        try {
          check('claimEnd');
        } catch (error) {
          return Promise.reject(error);
        }
        const row = held(id, ownerId);
        if (row === undefined || row.closing !== undefined || !inProgress(row)) return Promise.resolve(false);
        rows.set(id, { ...row, closing: { state, cause } });
        return Promise.resolve(true);
      }),
    amendEnd: (id, ownerId, state, cause, beforeWrite) =>
      afterWrites(id, async () => {
        try {
          check('amendEnd');
        } catch (error) {
          return Promise.reject(error);
        }
        const row = held(id, ownerId);
        if (row === undefined || row.closing === undefined || !inProgress(row)) return Promise.resolve(false);
        if (beforeWrite !== undefined) await beforeWrite();
        rows.set(id, { ...row, closing: { state, cause } });
        return Promise.resolve(true);
      }),
    finalize: (id, ownerId, outcome, beforeWrite) =>
      afterWrites(id, async () => {
        try {
          check('finalize');
        } catch (error) {
          return Promise.reject(error);
        }
        const row = rows.get(id);
        if (row === undefined || row.ownerId !== ownerId || row.closing === undefined) return Promise.resolve(false);
        if (beforeWrite !== undefined) await beforeWrite();
        const openWait = row.waitStartedAtMs === undefined ? 0 : Math.max(0, clock - row.waitStartedAtMs);
        rows.set(id, { ...row, waitedMs: row.waitedMs + openWait, waitStartedAtMs: undefined, waitExpiresAtMs: undefined, wait: undefined, planVersion: outcome.clearRecord ? '' : row.planVersion, state: outcome.state, cause: outcome.cause, closing: undefined, usage: outcome.usage, summary: outcome.summary, endedAtMs: clock, expiresAtMs: clock + outcome.expiresInMs, recordCleared: outcome.clearRecord, entries: outcome.clearRecord ? [] : row.entries, leads: outcome.clearRecord ? [] : row.leads });
        return Promise.resolve(true);
      }),
    enterWait: (id, ownerId, expiresInMs, wait) => {
      try {
        check('enterWait');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = held(id, ownerId);
      if (row === undefined || row.state !== 'running' || row.closing !== undefined) return Promise.resolve(false);
      rows.set(id, { ...row, state: 'waiting', waitStartedAtMs: clock, waitExpiresAtMs: clock + expiresInMs, wait });
      return Promise.resolve(true);
    },
    leaveWait: (id, ownerId, mode, summary) =>
      afterWrites(id, () => {
        try {
          check('leaveWait');
        } catch (error) {
          return Promise.reject(error);
        }
        const row = held(id, ownerId);
        if (row === undefined || row.state !== 'waiting' || row.closing !== undefined || row.waitStartedAtMs === undefined) return Promise.resolve(false);
        if (mode === 'lapse' ? row.waitExpiresAtMs === undefined || row.waitExpiresAtMs > clock || row.waitDecision !== undefined : row.waitDecision !== mode) return Promise.resolve(false);
        const waited = clock - row.waitStartedAtMs;
        rows.set(id, { ...row, state: 'running', waitDecision: undefined, waitStartedAtMs: undefined, waitExpiresAtMs: undefined, wait: undefined, waitedMs: row.waitedMs + waited, deadlineAtMs: row.deadlineAtMs + waited, summary: summary ?? row.summary });
        return Promise.resolve(true);
      }),
    admit: (id, ownerId) => {
      try {
        check('admit');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = held(id, ownerId);
      if (row === undefined || row.state !== 'running' || row.closing !== undefined) return Promise.resolve('lost');
      if (row.cancelRequested) return Promise.resolve('cancel');
      return Promise.resolve(row.deadlineAtMs <= clock ? 'deadline' : 'ok');
    },
    tombstone: (id) => {
      try {
        check('tombstone');
      } catch (error) {
        return Promise.reject(error);
      }
      const at = tombstones.get(id);
      return Promise.resolve(at === undefined ? undefined : { leaseLastHeldMs: at });
    },
    unclearedRecords: () => {
      try {
        check('unclearedRecords');
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.resolve([...rows.values()].filter((row) => (row.state === 'cancelled' || row.state === 'failed' || (row.state === 'limit-reached' && row.usage.completedCalls === 0)) && row.planVersion !== '' && row.closing === undefined && row.endedAtMs !== undefined).slice(0, 50));
    },
    clearRecord: (id) => {
      try {
        check('clearRecord');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = rows.get(id);
      if (row === undefined || row.closing !== undefined || !(row.state === 'cancelled' || row.state === 'failed' || (row.state === 'limit-reached' && row.usage.completedCalls === 0)) || !row.expiryLogged) return Promise.resolve(false);
      rows.set(id, { ...row, entries: [], leads: [], planVersion: '', recordCleared: true });
      return Promise.resolve(true);
    },
    lapsed: (userId) => {
      try {
        check('lapsed');
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.resolve([...rows.values()].filter((row) => inProgress(row) && row.leaseUntilMs <= clock && (userId === undefined || row.userId === userId)).sort((a, b) => a.startedAtMs - b.startedAtMs).slice(0, 50));
    },
    takeOver: (id, ownerId) =>
      afterWrites(id, () => {
        try {
          check('takeOver');
        } catch (error) {
          return Promise.reject(error);
        }
        const row = rows.get(id);
        if (row === undefined || !row.released || !inProgress(row) || row.leaseUntilMs > clock) return Promise.resolve(undefined);
        const closing = row.closing ?? (row.cancelRequested ? { state: 'cancelled' as const, cause: 'cancelled-by-user' as const } : { state: 'failed' as const, cause: 'restart' as const });
        rows.set(id, { ...row, ownerId, leaseUntilMs: clock + LEASE_MS, closing, wait: undefined });
        return Promise.resolve({ ...closing, closeLogged: row.closeLogged, expiryLogged: row.expiryLogged, waitDecision: row.waitDecision, summary: row.summary });
      }),
    removeLapsed: (id) => {
      try {
        check('removeLapsed');
      } catch (error) {
        return Promise.reject(error);
      }
      const row = rows.get(id);
      if (row === undefined || row.released || row.leaseUntilMs > clock) return Promise.resolve(false);
      leaveTombstone(id);
      return Promise.resolve(true);
    },
    unconfirmed: (olderThanMs) => {
      try {
        check('unconfirmed');
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.resolve([...rows.values()].filter((row) => row.state === 'failed' && row.cause === 'audit' && !row.closeLogged && row.endedAtMs !== undefined && row.endedAtMs <= clock - olderThanMs));
    },
    now: () => {
      try {
        check('now');
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.resolve(clock);
    },
    expired: () => {
      try {
        check('expired');
      } catch (error) {
        return Promise.reject(error);
      }
      const due = [...rows.values()].filter((row) => row.expiresAtMs !== undefined && row.expiresAtMs <= clock && (expiryHeld.get(row.id) ?? 0) <= clock).sort((a, b) => (expiryHeld.get(a.id) ?? 0) - (expiryHeld.get(b.id) ?? 0) || (a.expiresAtMs ?? 0) - (b.expiresAtMs ?? 0)).slice(0, EXPIRY_BATCH);
      for (const row of due) expiryHeld.set(row.id, clock + EXPIRY_HOLD_MS);
      return Promise.resolve(due);
    },
    logClose: (id, ownerId, write) =>
      locked(id, 'logClose', async () => {
        const row = held(id, ownerId);
        if (row === undefined || row.closing === undefined) return 'lost';
        if (row.closeLogged) return 'already';
        await write().catch(() => {
          throw new AgentRunStoreError();
        });
        const after = rows.get(id);
        if (after !== undefined) rows.set(id, { ...after, closeLogged: true });
        return 'logged';
      }),
    logExpiry: (id, ownerId, write) =>
      locked(id, 'logExpiry', async () => {
        const row = rows.get(id);
        if (row === undefined) return 'lost';
        if (row.expiryLogged) return 'already';
        const mine = ownerId === undefined ? row.closing === undefined && row.expiresAtMs !== undefined : held(id, ownerId) !== undefined && row.closing !== undefined;
        if (!mine) return 'lost';
        await write().catch(() => {
          throw new AgentRunStoreError();
        });
        const after = rows.get(id);
        if (after !== undefined) rows.set(id, { ...after, expiryLogged: true });
        return 'logged';
      }),
    removeExpired: async (ids, hook) => {
      check('removeExpired');
      const gone = [...rows.values()].filter((row) => ids.includes(row.id) && row.expiresAtMs !== undefined && row.expiresAtMs <= clock);
      if (gone.length === 0) return [];
      try {
        await hook?.(gone.map((row) => row.id), () => Promise.resolve(undefined));
      } catch {
        throw new AgentRunStoreError();
      }
      for (const row of gone) {
        tombstones.set(row.id, lastHeld(row));
        rows.delete(row.id);
      }
      return gone;
    },
    get: (id) => {
      try {
        check('get');
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.resolve(rows.get(id));
    },
  };
  return store;
}
