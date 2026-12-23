import { getEventListeners } from 'node:events';
import type { AskCallOptions, AskRun } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCancelled } from '../errors.js';
import { parseMapping } from '../mapping/load.js';
import type { AuditEvent, AuditSink, Coordinator, ReadAdmission, ReadOutcome } from '../seams/seams.js';
import { fakeClock, gateRequest, harness, rowsOf, TestExecutor } from '../testing/gate.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { wholeViewsOf } from '../testing/source-access.js';
import { createAskRunnerFactory, type AskRunnerServices } from './ask-runner.js';

const SOURCE = 'demo';
const PREVIEW = { templateId: 'degree-preview' as const, params: { ref: { entityType: 'node_a', stableId: 'a-1' } } };
const mapping = parseMapping(fileOf(baseSource({ id: SOURCE })), 'neburyx.yaml');
const never = (): Promise<never> => Promise.reject(new Error('not used'));

/**
 * The runner of one request over the real gate with a scripted executor: a service that is read through the gate is the one the test names (`degree-preview`), and it hands the gate the signal the runner gave it, as the services of
 * the manual routes do.
 */
function rig(options: { readonly executor?: TestExecutor; readonly coordinator?: Coordinator; readonly requestSignal?: AbortSignal; readonly readAudit?: AuditSink; readonly afterGate?: () => Promise<void>; readonly clock?: () => number; readonly services?: Partial<AskRunnerServices> } = {}) {
  const executor = options.executor ?? new TestExecutor((call) => Promise.resolve(rowsOf(call.rowLimit - 1)));
  const seams = { ...(options.coordinator === undefined ? {} : { coordinator: options.coordinator }), ...(options.readAudit === undefined ? {} : { readAudit: options.readAudit }) };
  const { gate, logs } = harness({ executor, seams, ...(options.clock === undefined ? {} : { clock: options.clock }) });
  const signals: (AbortSignal | undefined)[] = [];
  // asserted, because these stubs answer only what the runner calls here; the whole set of services needs a built application
  const services = {
    templateRuns: { run: never },
    entities: { read: never },
    degrees: {
      preview: async (request: { readonly signal?: AbortSignal }) => {
        signals.push(request.signal);
        await gate.run(gateRequest({ ...(request.signal === undefined ? {} : { signal: request.signal }) }));
        await options.afterGate?.();
        return { total: { quality: 'exact', value: 1, scope: 'x' } };
      },
    },
    expansions: { expand: never },
    derivedNeighbors: { derive: never },
    edges: { read: never },
    searching: { search: never, more: never },
    paths: { find: never },
    savedRuns: { find: never, run: never },
    fileQueries: { run: never },
    mapping,
    views: wholeViewsOf(mapping),
    ...options.services,
  } as unknown as AskRunnerServices;
  const runner = createAskRunnerFactory(services)({ principal: principalFixture, traceId: 'tr-call', ...(options.requestSignal === undefined ? {} : { signal: options.requestSignal }) })({ sourceId: SOURCE, mask: false });
  return { executor, runner, signals, logs };
}

const grant = (released: ReadOutcome[] = []): ReadAdmission => ({ status: 'granted', lease: { release: (outcome) => (released.push(outcome ?? 'other'), Promise.resolve()) } });
const run = (runner: ReturnType<typeof rig>['runner'], options?: AskCallOptions): Promise<AskRun> => runner.run(PREVIEW, options);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('a call with a signal of its own', () => {
  it('that is already aborted takes no slot, makes no read and throws RequestCancelled', async () => {
    let acquired = 0;
    const coordinator: Coordinator = { acquireRead: () => (acquired++, Promise.resolve(grant())) };
    const { runner, executor } = rig({ coordinator });
    const call = new AbortController();
    call.abort();
    await expect(run(runner, { signal: call.signal })).rejects.toBeInstanceOf(RequestCancelled);
    expect(acquired).toBe(0);
    expect(executor.calls).toHaveLength(0);
  });

  it('that aborts while the call waits for a slot leaves the queue holding nothing and throws RequestCancelled', async () => {
    let waiting = 0;
    let left = 0;
    const coordinator: Coordinator = {
      acquireRead: (request) =>
        new Promise<ReadAdmission>((resolve) => {
          waiting += 1;
          request.signal?.addEventListener('abort', () => {
            waiting -= 1;
            left += 1;
            resolve({ status: 'cancelled' });
          });
        }),
    };
    const { runner, executor } = rig({ coordinator });
    const call = new AbortController();
    const pending = run(runner, { signal: call.signal });
    await tick();
    expect(waiting).toBe(1);
    call.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    expect(waiting).toBe(0);
    expect(left).toBe(1);
    expect(executor.calls).toHaveLength(0);
  });

  it('that aborts while the read runs stops the read through the signal the executor was given, throws RequestCancelled and returns no result', async () => {
    const released: ReadOutcome[] = [];
    const coordinator: Coordinator = { acquireRead: () => Promise.resolve(grant(released)) };
    const executor = new TestExecutor(
      (call) =>
        new Promise((resolve) => {
          call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }));
        }),
    );
    const { runner } = rig({ executor, coordinator });
    const call = new AbortController();
    const pending = run(runner, { signal: call.signal });
    await tick();
    call.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    expect(executor.calls).toHaveLength(1);
    expect(executor.calls[0]?.signal?.aborted).toBe(true);
    await tick();
    expect(released).toEqual(['other']);
  });

  it('releases the lease once, after the source connection is back, and the next read is answered', async () => {
    const released: ReadOutcome[] = [];
    const coordinator: Coordinator = { acquireRead: () => Promise.resolve(grant(released)) };
    let closeSession: () => void = () => undefined;
    let first = true;
    const executor = new TestExecutor((call) => {
      if (!first) return Promise.resolve(rowsOf(call.rowLimit - 1));
      first = false;
      call.onClosed?.(new Promise<void>((resolve) => (closeSession = resolve)));
      return new Promise((resolve) => call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' })));
    });
    const { runner } = rig({ executor, coordinator });
    const call = new AbortController();
    const pending = run(runner, { signal: call.signal });
    await tick();
    call.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    await tick();
    expect(released).toEqual([]);
    closeSession();
    await tick();
    expect(released).toEqual(['other']);
    expect(await run(runner)).toMatchObject({ status: 'ok' });
  });

  it('stops only its own call: a second call of the runner is answered, and the request\'s own signal stops both', async () => {
    const executor = new TestExecutor((call) => new Promise((resolve) => call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }))));
    const request = new AbortController();
    const { runner } = rig({ executor, requestSignal: request.signal });
    const firstCall = new AbortController();
    const first = run(runner, { signal: firstCall.signal });
    const second = run(runner, { signal: new AbortController().signal });
    await tick();
    firstCall.abort();
    await expect(first).rejects.toBeInstanceOf(RequestCancelled);
    await tick();
    expect(executor.calls[1]?.signal?.aborted).toBe(false);
    request.abort();
    await expect(second).rejects.toBeInstanceOf(RequestCancelled);
  });
});

describe('a call with no option', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is given the request\'s own signal as it is, builds no timer and no listener', async () => {
    const request = new AbortController();
    const { runner, signals } = rig({ requestSignal: request.signal });
    expect(await run(runner)).toMatchObject({ status: 'ok' });
    expect(await run(runner, {})).toMatchObject({ status: 'ok' });
    expect(signals).toEqual([request.signal, request.signal]);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(request.signal, 'abort')).toHaveLength(0);
  });
});

describe('listeners and timers of finished calls', () => {
  it('leave nothing on the request\'s signal or on any call\'s signal after N calls', async () => {
    const request = new AbortController();
    const { runner } = rig({ requestSignal: request.signal });
    const calls: AbortController[] = [];
    for (let index = 0; index < 50; index += 1) {
      const call = new AbortController();
      calls.push(call);
      expect(await run(runner, { signal: call.signal, deadlineMs: 60_000 })).toMatchObject({ status: 'ok' });
    }
    expect(getEventListeners(request.signal, 'abort')).toHaveLength(0);
    for (const call of calls) expect(getEventListeners(call.signal, 'abort')).toHaveLength(0);
  });

  it('leave no timer after a call that ended before its deadline, or one that was stopped', async () => {
    vi.useFakeTimers();
    try {
      const { runner } = rig();
      expect(await run(runner, { deadlineMs: 60_000 })).toMatchObject({ status: 'ok' });
      expect(vi.getTimerCount()).toBe(0);
      const call = new AbortController();
      call.abort();
      await expect(run(runner, { signal: call.signal, deadlineMs: 60_000 })).rejects.toBeInstanceOf(RequestCancelled);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a call with a deadline', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is stopped when the deadline passes while the read runs: RequestCancelled, no result, and the breaker is told `other`', async () => {
    const released: ReadOutcome[] = [];
    const coordinator: Coordinator = { acquireRead: () => Promise.resolve(grant(released)) };
    const executor = new TestExecutor((call) => new Promise((resolve) => call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }))));
    const { runner } = rig({ executor, coordinator });
    const pending = run(runner, { deadlineMs: 500 });
    const settled = pending.then(() => 'answered', (error: unknown) => (error instanceof RequestCancelled ? 'cancelled' : 'other'));
    await vi.advanceTimersByTimeAsync(499);
    expect(executor.calls[0]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await settled).toBe('cancelled');
    expect(released).toEqual(['other']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never extends the gate\'s own bound: when the request\'s own deadline passes first, the gate\'s own answer decides with or without a deadline of 2^31-1', async () => {
    const answerOf = async (options?: AskCallOptions): Promise<AskRun> => {
      const clock = fakeClock();
      const executor = new TestExecutor(() => {
        clock.advance(10 * 60_000);
        return Promise.resolve({ status: 'timeout' as const });
      });
      const { runner } = rig({ executor, clock: clock.now });
      return run(runner, options);
    };
    const without = await answerOf();
    expect(without).toMatchObject({ status: 'refused', refusal: { code: 'QUERY_TIMEOUT' } });
    expect(await answerOf({ deadlineMs: 2 ** 31 - 1 })).toEqual(without);
  });

  it.each([[0], [-1], [1.5], [Number.NaN], [2 ** 31], [Number.POSITIVE_INFINITY], [Number.MAX_SAFE_INTEGER + 1], ['5'], [null]])('refuses a deadline of %s as invalid, with no slot taken and no read made', async (deadlineMs) => {
    let acquired = 0;
    const coordinator: Coordinator = { acquireRead: () => (acquired++, Promise.resolve(grant())) };
    const { runner, executor } = rig({ coordinator });
    const answer = await run(runner, { deadlineMs } as unknown as AskCallOptions);
    expect(answer).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(acquired).toBe(0);
    expect(executor.calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('options that are not the call\'s', () => {
  it.each([
    ['a field other than the three', { query: 'MATCH (n) RETURN n' }],
    ['an actor', { actor: 'someone' }],
    ['a source', { sourceId: 'other' }],
    ['a signal that is not a signal', { signal: { aborted: false } }],
  ])('refuses %s as invalid before any read', async (_name, options) => {
    let acquired = 0;
    const coordinator: Coordinator = { acquireRead: () => (acquired++, Promise.resolve(grant())) };
    const { runner, executor } = rig({ coordinator });
    expect(await run(runner, options as unknown as AskCallOptions)).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(acquired).toBe(0);
    expect(executor.calls).toHaveLength(0);
  });

  it('takes `continue` on a run, and refuses it on a resume or a narrowed search, which have no such option', async () => {
    const { runner } = rig();
    expect(await runner.run(PREVIEW, { continue: true })).toMatchObject({ status: 'ok' });
    const { resume, searchNarrowed } = runner;
    expect(await resume?.({} as never, { continue: true } as AskCallOptions)).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(await searchNarrowed?.({} as never, { deadlineMs: 0 })).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
  });
});

describe('a result that arrives after the call was stopped', () => {
  it('is dropped: the call throws RequestCancelled and nothing of the read reaches the caller', async () => {
    const call = new AbortController();
    const executor = new TestExecutor(
      (given) =>
        new Promise((resolve) => {
          // a source that answers although the read was aborted, in the tick after it
          call.signal.addEventListener('abort', () => setImmediate(() => resolve(rowsOf(given.rowLimit - 1))));
        }),
    );
    const { runner } = rig({ executor });
    const pending = run(runner, { signal: call.signal });
    await tick();
    call.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
  });
});

/** A sink that keeps the events it was given and the options each call came with; `hold` makes a write wait until it is let go. */
function recordingSink(options: { readonly fail?: boolean } = {}) {
  const events: AuditEvent[] = [];
  const optionsSeen: unknown[] = [];
  let hold: Promise<void> | undefined;
  let release: () => void = () => undefined;
  const sink: AuditSink = {
    record: async (event, given) => {
      optionsSeen.push(given);
      if (hold !== undefined) await hold;
      if (options.fail === true) throw new Error('the store is down');
      events.push(event);
    },
  };
  return {
    sink,
    events,
    optionsSeen,
    holdWrites: () => void (hold = new Promise<void>((resolve) => (release = resolve))),
    letGo: () => release(),
  };
}

const stopsOnAbort = () => new TestExecutor((call) => new Promise((resolve) => call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }))));

describe('the audit of a stopped call', () => {
  it.each([
    ['its signal', (call: AbortController) => ({ signal: call.signal }), (call: AbortController) => call.abort()],
    ['its deadline', () => ({ deadlineMs: 50 }), () => undefined],
  ])('is stored once as failed with the reason cancelled when %s stopped the read, and holds no value, ID or query text', async (_name, optionsOf, stop) => {
    const { sink, events } = recordingSink();
    const { runner } = rig({ executor: stopsOnAbort(), readAudit: sink });
    const call = new AbortController();
    const pending = run(runner, optionsOf(call));
    await tick();
    stop(call);
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'failed', detail: { reason: 'cancelled' } });
    expect(JSON.stringify(events)).not.toMatch(/a-1|MATCH|RETURN/);
  });

  it('is stored for a call stopped while it waited for a slot', async () => {
    const { sink, events } = recordingSink();
    const coordinator: Coordinator = { acquireRead: (request) => new Promise((resolve) => request.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }))) };
    const { runner } = rig({ coordinator, readAudit: sink });
    const call = new AbortController();
    const pending = run(runner, { signal: call.signal });
    await tick();
    call.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    expect(events.map((event) => ({ result: event.result, detail: event.detail }))).toEqual([{ result: 'failed', detail: { reason: 'cancelled' } }]);
  });

  it('that cannot be written leaves the call its own failure, RequestCancelled, and returns nothing', async () => {
    const { sink, events } = recordingSink({ fail: true });
    const { runner } = rig({ executor: stopsOnAbort(), readAudit: sink });
    const call = new AbortController();
    const pending = run(runner, { signal: call.signal });
    await tick();
    call.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    expect(events).toHaveLength(0);
  });
});

describe('a source that answered before the call was stopped', () => {
  it('has its success event written, without the caller\'s signal, when the abort lands before the write; the call throws RequestCancelled and returns nothing', async () => {
    const held = recordingSink();
    held.holdWrites();
    const { runner } = rig({ readAudit: held.sink });
    const call = new AbortController();
    const pending = run(runner, { signal: call.signal });
    const outcome = pending.then(() => 'answered', (error: unknown) => (error instanceof RequestCancelled ? 'cancelled' : 'failed'));
    await tick();
    expect(held.optionsSeen).toHaveLength(1);
    call.abort();
    held.letGo();
    expect(await outcome).toBe('cancelled');
    expect(held.events.map((event) => event.result)).toEqual(['success']);
    expect(held.optionsSeen).toEqual([undefined]);
  });

  it('has its success event stored when the abort lands after the write; the call throws RequestCancelled and returns nothing', async () => {
    const { sink, events } = recordingSink();
    const call = new AbortController();
    const { runner } = rig({ readAudit: sink, afterGate: async () => void call.abort() });
    await expect(run(runner, { signal: call.signal })).rejects.toBeInstanceOf(RequestCancelled);
    expect(events.map((event) => event.result)).toEqual(['success']);
  });

  it('whose write fails is still AUDIT_UNAVAILABLE: no data leaves without its event', async () => {
    const { sink } = recordingSink({ fail: true });
    const { runner } = rig({ readAudit: sink });
    expect(await run(runner, { signal: new AbortController().signal })).toMatchObject({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
  });

  it('lets no value of rows that arrive after the abort reach the caller, a log, an error or an audit field', async () => {
    const MARKER = 'LATE-ROW-MARKER';
    const call = new AbortController();
    const executor = new TestExecutor(
      () =>
        new Promise((resolve) => {
          call.signal.addEventListener('abort', () => setImmediate(() => resolve({ status: 'rows', rows: [{ title: MARKER }] })));
        }),
    );
    const { sink, events } = recordingSink();
    const { runner, logs } = rig({ executor, readAudit: sink });
    const pending = run(runner, { signal: call.signal });
    await tick();
    call.abort();
    const error: unknown = await pending.then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequestCancelled);
    expect(JSON.stringify({ error: String(error), logs, events })).not.toContain(MARKER);
  });
});

describe('the options of a call', () => {
  it('have no member for a query, an actor, a source, a mask or a parameter: the type check refuses one', () => {
    // @ts-expect-error a query is not an option
    const query: AskCallOptions = { query: 'MATCH (n) RETURN n' };
    // @ts-expect-error an actor is not an option
    const actor: AskCallOptions = { actor: 'someone' };
    // @ts-expect-error a source is not an option
    const source: AskCallOptions = { sourceId: 'other' };
    expect([query, actor, source]).toHaveLength(3);
  });
});

const waitsForAbort = (request: { readonly signal?: AbortSignal }): Promise<never> =>
  new Promise((_resolve, reject) => {
    request.signal?.addEventListener('abort', () => reject(new RequestCancelled()), { once: true });
  });
const RESUME = { templateId: 'expand' as const, params: { ref: { entityType: 'node_a', stableId: 'a-1' }, neighborTypes: ['node_b'], direction: 'both' as const, limit: 10 }, resume: { cursor: 'cursor-1' } };
const NARROWED = { params: { entityTypes: ['node_a'], text: 'x' }, narrow: { group: 'exact' as const } };

/** The three calls, each over a service that waits for the signal it was given, so that what stops it is the call's own signal or deadline. */
const CALLS = [
  ['run', (runner: ReturnType<typeof rig>['runner'], options?: AskCallOptions) => runner.run(PREVIEW, options), (runner: ReturnType<typeof rig>['runner'], options: AskCallOptions) => runner.run({ templateId: 'degree-preview', params: {} }, options)],
  ['resume', (runner: ReturnType<typeof rig>['runner'], options?: AskCallOptions) => runner.resume?.(RESUME, options), (runner: ReturnType<typeof rig>['runner'], options: AskCallOptions) => runner.resume?.({} as never, options)],
  ['searchNarrowed', (runner: ReturnType<typeof rig>['runner'], options?: AskCallOptions) => runner.searchNarrowed?.(NARROWED, options), (runner: ReturnType<typeof rig>['runner'], options: AskCallOptions) => runner.searchNarrowed?.({} as never, options)],
] as const;

const waitingServices = (): Partial<AskRunnerServices> =>
  ({ degrees: { preview: waitsForAbort }, expansions: { expand: waitsForAbort }, searching: { search: waitsForAbort, more: waitsForAbort } }) as unknown as Partial<AskRunnerServices>;

describe.each(CALLS)('%s', (_name, call, invalidInput) => {
  it('is stopped by its own signal, throws RequestCancelled, and leaves no listener on any signal', async () => {
    const request = new AbortController();
    const own = new AbortController();
    const { runner } = rig({ services: waitingServices(), requestSignal: request.signal });
    const pending = call(runner, { signal: own.signal });
    await tick();
    expect(getEventListeners(own.signal, 'abort').length).toBeGreaterThan(0);
    own.abort();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    expect(getEventListeners(request.signal, 'abort')).toHaveLength(0);
    expect(getEventListeners(own.signal, 'abort')).toHaveLength(0);
  });

  it('is stopped by its own deadline, throws RequestCancelled, and leaves no timer or listener', async () => {
    vi.useFakeTimers();
    try {
      const request = new AbortController();
      const { runner } = rig({ services: waitingServices(), requestSignal: request.signal });
      const pending = call(runner, { deadlineMs: 100 });
      const settled = pending?.then(() => 'answered', (error: unknown) => (error instanceof RequestCancelled ? 'cancelled' : 'failed'));
      await vi.advanceTimersByTimeAsync(101);
      expect(await settled).toBe('cancelled');
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(request.signal, 'abort')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no listener or timer when the options are refused as invalid', async () => {
    vi.useFakeTimers();
    try {
      const request = new AbortController();
      const own = new AbortController();
      const { runner } = rig({ services: waitingServices(), requestSignal: request.signal });
      expect(await call(runner, { signal: own.signal, deadlineMs: 0 })).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(request.signal, 'abort')).toHaveLength(0);
      expect(getEventListeners(own.signal, 'abort')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no listener when the input is refused after the options were taken', async () => {
    const request = new AbortController();
    const own = new AbortController();
    const { runner } = rig({ services: waitingServices(), requestSignal: request.signal });
    const answer = await invalidInput(runner, { signal: own.signal, deadlineMs: 60_000 });
    expect(answer).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(getEventListeners(request.signal, 'abort')).toHaveLength(0);
    expect(getEventListeners(own.signal, 'abort')).toHaveLength(0);
  });
});
