import type { UnavailableReason } from '../errors.js';
import type { Clock, GateLogger, Plan, Row } from '../gate/types.js';
import type { ExecuteCall, ExecuteOutcome, ReadContext, ReadExecutor } from '../gate/executor.js';
import type { SourceModel } from '../mapping/model.js';
import { credentialsOf, driverSettingsOf } from './credentials.js';
import { neo4jDriverFactory, type DriverFactory, type SourceDriver, type SourceSession, type SourceTransaction } from './driver.js';
import { PRIVILEGES_ID } from '../gate/templates/privileges.js';
import { AdapterError, classify, MISSING_ADMIN_COMMAND, serverCodeOf } from './errors.js';
import { prepareParameters } from './parameters.js';
import { OPERATIONS, type CancelResult } from './operations.js';

export interface Neo4jExecutorOptions {
  readonly sources: readonly SourceModel[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly logger: GateLogger;
  readonly clock?: Clock;
  readonly createDriver?: DriverFactory;
}

export interface Neo4jExecutor extends ReadExecutor {
  readonly operations: typeof OPERATIONS;
  cancel(operationId: string): Promise<CancelResult>;
  close(): Promise<void>;
}

/**
 * The longest the end of a read waits for the rollback of its transaction before it closes the session anyway. A rollback on a healthy source answers in a few milliseconds;
 * one that has not answered by now never delays the answer to the caller (the answer is given before the cleanup starts), only the close of the session, which must happen.
 */
const ROLLBACK_WAIT_MS = 1000;

const unavailable = (reason: UnavailableReason): ExecuteOutcome => ({ status: 'unavailable', reason });
const TIMEOUT: ExecuteOutcome = { status: 'timeout' };
const UNKNOWN_VERSION = 'unknown';
const CANCELLED: ExecuteOutcome = { status: 'cancelled' };

const startNow = (work: () => Promise<void>): Promise<void> => {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
};

/** One driver of a source, made for one set of connection settings, and the reads that still hold a connection of it. */
interface Pool {
  readonly sourceId: string;
  readonly settings: string;
  readonly driver: SourceDriver;
  reads: number;
}

export function createNeo4jExecutor(options: Neo4jExecutorOptions): Neo4jExecutor {
  const clock = options.clock ?? Date.now;
  const createDriver = options.createDriver ?? neo4jDriverFactory;
  const sources = new Map(options.sources.map((source) => [source.id, source]));
  const drivers = new Set<Pool>();
  /** Per source, the connection settings the newest read asked for. */
  const newest = new Map<string, string>();
  const pending = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;

  /** Runs a piece of cleanup, bounded by a timeout, the source's own unless a read gives its own; `now` starts the work in this call and not in the next microtask, for a close that must be asked before the caller goes on. */
  function cleanUp(source: SourceModel, work: () => Promise<void>, now = false, timeoutMs = source.budgets.timeoutMs): Promise<void> {
    const run = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooSlow = new Promise<'slow'>((resolve) => {
        timer = setTimeout(() => resolve('slow'), timeoutMs);
      });
      const started = now ? startNow(work) : Promise.resolve().then(work);
      const done = started
        .then(
          () => 'done' as const,
          () => 'failed' as const,
        );
      const result = await Promise.race([done, tooSlow]);
      clearTimeout(timer);
      if (result === 'failed') options.logger.warn({ event: 'source.cleanup_failed', sourceId: source.id }, 'source cleanup failed');
      if (result === 'slow') options.logger.warn({ event: 'source.cleanup_slow', sourceId: source.id }, 'source cleanup is taking too long');
    })();
    pending.add(run);
    void run.finally(() => pending.delete(run));
    return run;
  }

  /** The driver for a read: one per set of settings, so that a read is never ended earlier or let run longer by the settings of another. */
  function poolFor(source: SourceModel, call: ExecuteCall): Pool | undefined {
    const queueWaitMs = call.slots?.queueWaitMs ?? source.budgets.queueWaitMs;
    const timeoutMs = call.slots === undefined ? source.budgets.timeoutMs : call.timeoutMs;
    // the read slots bound the reads that run; a slot can also have one connection still closing behind the read that holds it, as when the next page of an expansion starts
    const poolSize = (call.slots?.sourceConcurrency ?? source.budgets.sourceConcurrency) * 2;
    const settings = settingsFor(queueWaitMs, timeoutMs, call.slots?.sourceConcurrency ?? source.budgets.sourceConcurrency);
    // a read of the system itself runs under the file's settings and says nothing of what people's reads ask for now
    if (call.slots !== undefined) newest.set(source.id, settings);
    const existing = [...drivers].find((pool) => pool.sourceId === source.id && pool.settings === settings);
    if (existing !== undefined) {
      retire(source);
      return existing;
    }
    const credentials = credentialsOf(source, options.env);
    if (credentials === undefined) {
      options.logger.warn({ event: 'source.credentials_missing', sourceId: source.id }, 'source credentials are not set');
      return undefined;
    }
    const driver = createDriver(driverSettingsOf({ ...source, budgets: { ...source.budgets, queueWaitMs, timeoutMs } }, credentials, poolSize));
    const pool: Pool = { sourceId: source.id, settings, driver, reads: 0 };
    drivers.add(pool);
    retire(source);
    return pool;
  }

  const settingsFor = (queueWaitMs: number, timeoutMs: number, sourceConcurrency: number): string => JSON.stringify([queueWaitMs, timeoutMs, sourceConcurrency * 2]);

  /** Closes the drivers of settings that neither the source's newest read nor the file asks for, once no read holds them. */
  function retire(source: SourceModel): void {
    for (const pool of drivers) {
      if (pool.sourceId !== source.id || pool.reads > 0 || pool.settings === newest.get(source.id) || pool.settings === settingsFor(source.budgets.queueWaitMs, source.budgets.timeoutMs, source.budgets.sourceConcurrency)) continue;
      drivers.delete(pool);
      void cleanUp(source, () => pool.driver.close());
    }
  }

  /**
   * Ends a read's session: rolls its transaction back first, so that the driver cancels a result that is still streaming, waiting at most `ROLLBACK_WAIT_MS` for the answer,
   * and then closes the session, whatever the rollback did (an answer, a failure, nothing). A transaction that the server has already ended answers the rollback with a
   * failure, which is the normal end of a read that failed and is not reported.
   */
  async function endRead(source: SourceModel, session: SourceSession, transaction: SourceTransaction | undefined): Promise<void> {
    if (transaction !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<'slow'>((resolve) => {
        timer = setTimeout(() => resolve('slow'), ROLLBACK_WAIT_MS);
      });
      const rolledBack = Promise.resolve()
        .then(() => transaction.rollback())
        .then(
          () => 'done' as const,
          () => 'done' as const,
        );
      const result = await Promise.race([rolledBack, waited]);
      clearTimeout(timer);
      if (result === 'slow') options.logger.warn({ event: 'source.rollback_slow', sourceId: source.id }, 'source rollback is taking too long');
    }
    await session.close();
  }

  function discard(source: SourceModel, pool: Pool): void {
    drivers.delete(pool);
    void cleanUp(source, () => pool.driver.close());
  }

  function read(source: SourceModel, pool: Pool, call: ExecuteCall, remainingMs: number): Promise<ExecuteOutcome> {
    const { driver } = pool;
    return new Promise<ExecuteOutcome>((resolve, reject) => {
      pool.reads += 1;
      const release = (): void => {
        pool.reads -= 1;
        retire(source);
      };
      const rows: Row[] = [];
      let settled = false;
      let guard: ReturnType<typeof setTimeout> | undefined;
      let session: SourceSession | undefined;
      let transaction: SourceTransaction | undefined;

      const settle = (finish: () => void, cancelled = false): void => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        call.signal?.removeEventListener('abort', onAbort);
        const toClose = session;
        const toRollBack = transaction;
        // said before the outcome, so the gate keeps the read's slots until its connection is back and a slot holder does not wait for a connection
        if (toClose !== undefined) {
          // a cancel closes the session at once, with no rollback first: a rollback of a running query does not free the caller (TAS §13), and the session's close stops the query
          const timeoutMs = call.slots === undefined ? source.budgets.timeoutMs : call.timeoutMs;
          const closed = cancelled ? cleanUp(source, () => toClose.close(), true, timeoutMs) : cleanUp(source, () => endRead(source, toClose, toRollBack), false, timeoutMs);
          void closed.then(release, release);
          call.onClosed?.(closed);
        } else release();
        finish();
      };
      const onAbort = (): void => settle(() => resolve(CANCELLED), true);
      const fail = (error: unknown): void => {
        settle(() => {
          const kind = classify(error);
          if (kind === 'timeout') resolve(timedOut());
          else if (kind === 'unreachable' || kind === 'pool-full') resolve(unavailable(kind));
          else if (kind === 'authentication') {
            options.logger.warn({ event: 'source.sign_in_refused', sourceId: source.id, serverCode: serverCodeOf(error) }, 'source sign-in refused');
            discard(source, pool);
            resolve(unavailable('authentication'));
          } else if (kind === 'database' || kind === 'refused') {
            const serverCode = serverCodeOf(error);
            const fields = { event: 'source.read_failed', sourceId: source.id, serverCode };
            // a Community server has no administration commands: its refusal of the check of the login's privileges (that template only) is expected, and is not a warning
            if (call.templateId === PRIVILEGES_ID && serverCode === MISSING_ADMIN_COMMAND && options.logger.info !== undefined) options.logger.info(fields, 'source read refused: the server has no such administration command');
            else options.logger.warn(fields, 'source read failed');
            resolve(unavailable(kind));
          } else {
            options.logger.warn({ event: 'source.read_failed', sourceId: source.id, serverCode: serverCodeOf(error) }, 'source read failed');
            reject(new AdapterError('READ_FAILED'));
          }
        });
      };

      const unreadContext = (): ReadContext => ({ database: source.database, serverVersion: UNKNOWN_VERSION, bookmarks: [] });
      const timedOut = (): ExecuteOutcome => {
        const context = call.withContext === true ? { readContext: unreadContext() } : {};
        return call.partialOnTimeout === true && rows.length > 0 ? { status: 'timeout', rows, ...context } : call.withContext === true ? { status: 'timeout', ...context } : TIMEOUT;
      };
      const answered = (plan: Plan | undefined, readContext: ReadContext | undefined): ExecuteOutcome => ({
        status: 'rows',
        rows,
        ...(call.profile === true ? { plan: plan ?? null } : {}),
        ...(readContext === undefined ? {} : { readContext }),
      });
      /** A completed read that wants its context is committed (it is read-only) so that its bookmark exists; a commit that fails costs the bookmark and nothing else. */
      const completed = (plan: Plan | undefined, serverVersion: string | undefined): void => {
        if (settled) return;
        const open = transaction;
        const owner = session;
        if (call.withContext !== true || open === undefined || owner === undefined) {
          settle(() => resolve(answered(plan, undefined)));
          return;
        }
        const version = serverVersion !== undefined && serverVersion !== '' ? serverVersion : UNKNOWN_VERSION;
        void open.commit().then(
          () => {
            transaction = undefined;
            settle(() => resolve(answered(plan, { database: source.database, serverVersion: version, bookmarks: [...owner.lastBookmarks()] })));
          },
          () => settle(() => resolve(answered(plan, { database: source.database, serverVersion: version, bookmarks: [], commitFailed: true }))),
        );
      };
      guard = setTimeout(() => settle(() => resolve(timedOut())), remainingMs);
      call.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        session = driver.session({ database: source.database, defaultAccessMode: 'READ', fetchSize: call.rowLimit });
        const timeout = Math.max(1, Math.floor(Math.min(call.timeoutMs, remainingMs)));
        session
          .beginTransaction({ timeout, metadata: { traceId: call.traceId, templateId: call.templateId, templateVersion: call.templateVersion } })
          .then((begun) => {
            if (settled) return;
            transaction = begun;
            begun.run(call.cypher, prepareParameters(call.parameters, call.integerParameters ?? [])).subscribe({
              onNext: (row) => {
                if (settled) return;
                rows.push(row);
                if (rows.length >= call.rowLimit) settle(() => resolve({ ...answered(null, call.withContext === true ? unreadContext() : undefined) }));
              },
              onCompleted: completed,
              onError: fail,
            });
          })
          .catch(fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  return {
    operations: OPERATIONS,
    cancel: () => Promise.resolve({ status: 'unsupported' }),
    async execute(call) {
      const mode: string = call.accessMode;
      if (mode !== 'READ') throw new AdapterError('NOT_READ_ONLY');
      const source = sources.get(call.sourceId);
      if (closing !== undefined || source === undefined) return unavailable('closed');
      if (call.signal?.aborted === true) return CANCELLED;
      const remainingMs = call.deadlineAt - clock();
      if (remainingMs <= 0) return TIMEOUT;
      let pool: Pool | undefined;
      try {
        pool = poolFor(source, call);
      } catch (error) {
        options.logger.warn({ event: 'source.read_failed', sourceId: source.id, serverCode: serverCodeOf(error) }, 'source read failed');
        throw new AdapterError('READ_FAILED');
      }
      if (pool === undefined) return unavailable('credentials');
      return await read(source, pool, call, remainingMs);
    },
    close() {
      closing ??= (async () => {
        await Promise.all([...pending]);
        const open = [...drivers];
        drivers.clear();
        const results = await Promise.allSettled(open.map((pool) => pool.driver.close()));
        results.forEach((result, index) => {
          if (result.status === 'rejected') options.logger.warn({ event: 'source.driver_close_failed', sourceId: open[index]?.sourceId }, 'source driver did not close');
        });
      })();
      return closing;
    },
  };
}
