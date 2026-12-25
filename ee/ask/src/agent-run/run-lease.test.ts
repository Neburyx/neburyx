import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type AgentRunDeps, type RunPlan, type ScopeResolution, type StartRequest } from './lifecycle.js';
import { AUDIT_WRITE_TIMEOUT_MS, DEFAULT_RUN_LIMITS, HEARTBEAT_MS, LEASE_MS, type PlanDescriptor, type RunRow } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { createAgentRunStatusRoute } from './status.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }] };
const requestOf = (principalId = PERSON): StartRequest => ({ principalId, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never });
const call = { callId: 'c1', name: 'invented_tool', args: {} };
const OK: ScopeResolution = { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } };

/** What every copy of the application shares: the store, the audit log, the scope the host reads. */
interface World {
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  readonly queued: AuditEvent[];
  readonly scope: { current: ScopeResolution };
  readonly audit: { failing: boolean };
  readonly dispatched: { count: number };
}

function world(): World {
  return { store: createMemoryAgentRunStore(), durable: [], queued: [], scope: { current: OK }, audit: { failing: false }, dispatched: { count: 0 } };
}

function copy(w: World, ownerId: string, clockOffsetMs = 0) {
  const sink = {
    record: async (event: AuditEvent) => {
      if (w.audit.failing) throw new Error('audit store down');
      w.durable.push(event);
    },
  } as unknown as AuditSink;
  let steps = 0;
  const deps: AgentRunDeps = {
    store: w.store,
    runEvents: rowEvidence(w.store),
    durable: () => sink,
    queue: (event) => w.queued.push(event),
    resolveScope: () => Promise.resolve(w.scope.current),
    createDispatch: () => ({
      run: async () => {
        w.dispatched.count += 1;
        steps += 1;
        return { text: 't', stepId: `s-${ownerId}-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 0, rows: 1, timeMs: 1 }, references: [`r-${ownerId}-${steps}`] } };
      },
      counts: () => ({ steps, rows: steps, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
    }),
    limits: DEFAULT_RUN_LIMITS,
    ownerId,
    now: () => Date.now() + clockOffsetMs,
  };
  return createAgentRuns(deps);
}

const rowOf = (w: World, id: string): RunRow => {
  const found = w.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
const closed = (w: World) => w.durable.filter((event) => event.action === 'agent.run.closed');
const holding: RunPlan = async (run) => {
  await run.step('look', call).catch(() => undefined);
  return new Promise<'finished'>(() => undefined);
};
async function startOn(agent: ReturnType<typeof copy>, plan: RunPlan = holding, who = PERSON): Promise<string> {
  const started = await agent.start({ request: requestOf(who), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await vi.advanceTimersByTimeAsync(0);
  return started.runId;
}
async function pass(w: World, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    w.store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
/** The process dies: its timers stop and nothing of it runs again. */
const die = () => vi.clearAllTimers();

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a stale owner', () => {
  it('makes no gate call and cannot end the run once another copy took it over', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const b = copy(w, 'owner-b');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      return new Promise<'finished'>(() => undefined);
    });
    w.store.advance(LEASE_MS + 1_000);
    expect(await b.reap()).toBe(1);
    const before = w.dispatched.count;
    await handle?.step('look', call).catch(() => 'ended');
    expect(w.dispatched.count).toBe(before);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'restart', ownerId: 'owner-b' });
    expect(closed(w)).toHaveLength(1);
  });
});

describe('the last look before a step reaches the gate', () => {
  it('makes no gate call when another copy took the run over, or its time ran out, while the step\'s own summary was being written', async () => {
    for (const change of ['takeover', 'deadline'] as const) {
      const w = world();
      const a = copy(w, 'owner-a');
      const progress = w.store.progress.bind(w.store);
      let armed = false;
      w.store.progress = async (id, ownerId, usage, summary) => {
        const written = await progress(id, ownerId, usage, summary);
        const row = w.store.rows.get(id);
        if (armed && row !== undefined) {
          armed = false;
          w.store.rows.set(id, change === 'takeover' ? { ...row, ownerId: 'owner-b' } : { ...row, deadlineAtMs: w.store.rows.get(id)?.startedAtMs ?? 0 });
        }
        return written;
      };
      let handle: Parameters<RunPlan>[0] | undefined;
      await startOn(a, async (run) => {
        handle = run;
        return new Promise<'finished'>(() => undefined);
      });
      armed = true;
      const before = w.dispatched.count;
      await handle?.step('look', call).catch(() => 'ended');
      expect(w.dispatched.count, change).toBe(before);
      if (change === 'deadline') expect([...w.store.rows.values()][0]).toMatchObject({ state: 'limit-reached', cause: 'time' });
    }
  });

  it('makes no gate call when a Cancel from another copy lands between the last read of the row and the admission, and ends the run cancelled', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      return new Promise<'finished'>(() => undefined);
    });
    const admit = w.store.admit.bind(w.store);
    w.store.admit = async (runId, ownerId) => {
      await w.store.requestCancel(runId);
      return admit(runId, ownerId);
    };
    const before = w.dispatched.count;
    await handle?.step('look', call).catch(() => 'ended');
    expect(w.dispatched.count).toBe(before);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(closed(w)).toHaveLength(1);
  });

  it('admits a step on one statement: a Cancel that arrives after it is applied by the next heartbeat, and a lapsed lease, a claim and a waiting run are each refused', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    expect(await w.store.admit(id, 'owner-a')).toBe('ok');
    expect(await w.store.admit(id, 'owner-b')).toBe('lost');
    await w.store.requestCancel(id);
    expect(await w.store.admit(id, 'owner-a')).toBe('cancel');
    await w.store.claimEnd(id, 'owner-a', 'cancelled', 'cancelled-by-user');
    expect(await w.store.admit(id, 'owner-a')).toBe('lost');
    w.store.advance(LEASE_MS + 1);
    expect(await w.store.admit(id, 'owner-a')).toBe('lost');
  });
});

describe('a process that dies mid-run', () => {
  it('is ended failed with cause restart by any copy that starts a run for the person, with its closing event, and the slot is freed', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    const b = copy(w, 'owner-b');
    const early = await b.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: holding });
    expect(early).toEqual({ ok: false, code: 'RUN_IN_PROGRESS', runId: id });
    w.store.advance(LEASE_MS + 1_000);
    const next = await b.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: holding });
    expect(next.ok).toBe(true);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'restart' });
    expect(closed(w).map((event) => event.detail)).toMatchObject([{ run: { phase: 'closed', runId: id, state: 'failed', cause: 'restart' } }]);
  });

  it('writes the schema reads of a run it takes over as unknown, never 0: the copy that closes it did not count them', async () => {
    const w = world();
    const counted = { count: () => 3, release: () => undefined };
    const a = copy(w, 'owner-a');
    const started = await a.start({ request: { ...requestOf(), schemaReadsFor: () => counted }, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: holding });
    if (!started.ok) throw new Error('the run starts');
    await vi.advanceTimersByTimeAsync(0);
    die();
    w.store.advance(LEASE_MS + 1_000);
    await copy(w, 'owner-b').reap();
    expect(closed(w).map((event) => event.detail)).toMatchObject([{ run: { phase: 'closed', runId: started.runId, cause: 'restart', cost: { schemaReads: { quality: 'unknown' } } } }]);
  });

  it('is ended by a read of the lapsed run and by an expiry pass', async () => {
    for (const how of ['pass', 'read'] as const) {
      const w = world();
      const id = await startOn(copy(w, 'owner-a'));
      die();
      w.store.advance(LEASE_MS + 1_000);
      const b = copy(w, 'owner-b');
      if (how === 'pass') await b.reap();
      else await b.reap(PERSON);
      expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'restart' });
    }
  });

  it('is ended by a status read of the lapsed run, which then answers failed with cause restart', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    w.store.advance(LEASE_MS + 1_000);
    const b = copy(w, 'owner-b');
    const route = createAgentRunStatusRoute({ store: w.store, reap: (userId) => b.reap(userId), currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) });
    const answer = await route.handler({ principalId: PERSON, policyMasks: async () => false, params: { id: INVESTIGATION, runId: id }, investigation: { id: INVESTIGATION, sourceId: 'src-1' }, sourceGranted: async () => true } as never);
    expect(answer).toMatchObject({ state: 'failed', cause: 'restart' });
    expect(closed(w)).toHaveLength(1);
  });

  it('deletes a row that was never released, with no event', async () => {
    const w = world();
    await w.store.insert({ id: '0192f000-0000-7000-8000-0000000000c1', userId: PERSON, investigationId: INVESTIGATION, sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1', planVersion: 'plan.1', limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-a', summary: [] });
    const b = copy(w, 'owner-b');
    expect(await b.reap()).toBe(0);
    expect(w.store.rows.size).toBe(1);
    w.store.advance(LEASE_MS + 1_000);
    await b.reap();
    expect(w.store.rows.size).toBe(0);
    expect(w.durable).toEqual([]);
  });

  it('finishes a run claimed and not finished, with exactly one closing event and the slot freed', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    await w.store.claimEnd(id, 'owner-a', 'finished', undefined);
    w.store.advance(LEASE_MS + 1_000);
    const b = copy(w, 'owner-b');
    await b.reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'finished', cause: undefined, closing: undefined });
    expect(closed(w)).toHaveLength(1);
    expect((await b.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: holding })).ok).toBe(true);
  });

  it('writes no second closing event for a run whose closing event was committed before its owner died, and finishes it', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    await w.store.claimEnd(id, 'owner-a', 'finished', undefined);
    expect(await w.store.logClose(id, 'owner-a', async () => void w.durable.push({ actorId: PERSON, actorRole: 'system', action: 'agent.run.closed', result: 'success', traceId: 't' }))).toBe('logged');
    w.store.advance(LEASE_MS + 1_000);
    await copy(w, 'owner-b').reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'finished', closing: undefined });
    expect(closed(w)).toHaveLength(1);
  });

  it('stores a marked event once for two writers of the same instant, and none for a stale owner or a write that failed', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    await w.store.claimEnd(id, 'owner-a', 'finished', undefined);
    const writes: string[] = [];
    const write = (who: string) => async () => void writes.push(who);
    expect(await Promise.all([w.store.logClose(id, 'owner-a', write('first')), w.store.logClose(id, 'owner-a', write('second'))])).toEqual(['logged', 'already']);
    expect(await w.store.logClose(id, 'owner-b', write('stale'))).toBe('lost');
    expect(writes).toEqual(['first']);
    expect(await w.store.logExpiry(id, 'owner-a', () => Promise.reject(new Error('audit down'))).catch(() => 'failed')).toBe('failed');
    expect(rowOf(w, id).expiryLogged).toBe(false);
    expect(await Promise.all([w.store.logExpiry(id, 'owner-a', write('expiry-1')), w.store.logExpiry(id, 'owner-a', write('expiry-2'))])).toEqual(['logged', 'already']);
    expect(writes).toEqual(['first', 'expiry-1']);
  });

  it('keeps a decline that won the wait through the death of the owner and a Cancel: the step is not run, declined', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a);
    expect(await a.wait(id, 'look')).toBe(true);
    die();
    expect((await w.store.requestDecision(id, w.store.rows.get(id)?.wait?.id ?? 'none', 'decline')).won).toBe(true);
    expect(await w.store.requestCancel(id)).toBe(true);
    w.store.advance(LEASE_MS + 1_000);
    await copy(w, 'owner-b').reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(rowOf(w, id).summary[0]).toMatchObject({ key: 'look', state: 'not run', reason: 'declined' });
  });

  it('leaves the run for the next pass when the store is down at the end, and ends it once the store is back', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    w.store.advance(LEASE_MS + 1_000);
    const b = copy(w, 'owner-b');
    w.store.failing.add('takeOver');
    expect(await b.reap()).toBe(0);
    expect(rowOf(w, id).state).toBe('running');
    w.store.failing.clear();
    expect(await b.reap()).toBe(1);
    expect(closed(w)).toHaveLength(1);
  });

  it('ends the run failed with cause audit when the closing event cannot be stored, and reports it unconfirmed only once the lease and the audit grace have passed since it ended', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    w.store.advance(LEASE_MS + 1_000);
    w.audit.failing = true;
    const b = copy(w, 'owner-b');
    await b.reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit', recordCleared: false });
    const unconfirmed = () => w.queued.filter((event) => event.action === 'agent.run.unconfirmed').map((event) => event.detail);
    expect(unconfirmed()).toEqual([]);
    w.store.advance(LEASE_MS + AUDIT_WRITE_TIMEOUT_MS - 1_000);
    await b.reap();
    expect(unconfirmed()).toEqual([]);
    w.store.advance(2_000);
    await b.reap();
    expect(unconfirmed()).toEqual([{ run: { phase: 'unconfirmed', runId: id } }]);
    expect(closed(w)).toEqual([]);
  });
});

describe('two copies', () => {
  it('reaping the same dead run at once: one compare-and-set wins and exactly one closing event is written', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    w.store.advance(LEASE_MS + 1_000);
    const results = await Promise.all([copy(w, 'owner-b').reap(), copy(w, 'owner-c').reap()]);
    expect(results.sort()).toEqual([0, 1]);
    expect(closed(w)).toHaveLength(1);
    expect(rowOf(w, id).state).toBe('failed');
  });

  it('leave a live run untouched when another copy starts a run for another person and when it reaps', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a);
    const b = copy(w, 'owner-b');
    const other = await startOn(b, holding, OTHER);
    await pass(w, 30_000);
    expect(await b.reap()).toBe(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', ownerId: 'owner-a' });
    expect(rowOf(w, other)).toMatchObject({ state: 'running', ownerId: 'owner-b' });
    expect(closed(w)).toEqual([]);
  });

  it('agree on what has lapsed when their own clocks are an hour apart, because the store’s clock decides', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'));
    die();
    w.store.advance(LEASE_MS - 1_000);
    expect(await copy(w, 'owner-b', 3_600_000).reap()).toBe(0);
    expect(await copy(w, 'owner-c', -3_600_000).reap()).toBe(0);
    w.store.advance(2_000);
    expect(await copy(w, 'owner-d', -3_600_000).reap()).toBe(1);
    expect(rowOf(w, id).state).toBe('failed');
  });

  it('give one closing event when a limit and the reaper end the run in the same tick', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      return new Promise<'finished'>(() => undefined);
    });
    w.store.advance(LEASE_MS + 1_000);
    const [, ended] = await Promise.all([handle?.step('look', call).catch(() => undefined), copy(w, 'owner-b').reap()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(closed(w)).toHaveLength(1);
    expect(rowOf(w, id).state).toBe('failed');
  });
});

describe('a live run', () => {
  it('renews its lease at every heartbeat, a waiting run included', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a);
    const renew = vi.spyOn(w.store, 'renew');
    await a.wait(id, 'look');
    await pass(w, HEARTBEAT_MS * 4);
    expect(renew.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(rowOf(w, id).state).toBe('waiting');
    expect(rowOf(w, id).leaseUntilMs).toBeGreaterThan(w.store.rows.get(id)?.startedAtMs ?? 0);
    expect(await copy(w, 'owner-b').reap()).toBe(0);
  });

  it('ends cancelled with access-lost at the heartbeat when the policy, mapping or mask version changes, a waiting run included, and runs no later step', async () => {
    for (const waiting of [false, true]) {
      const w = world();
      const a = copy(w, 'owner-a');
      const id = await startOn(a);
      if (waiting) await a.wait(id, 'look');
      const before = w.dispatched.count;
      w.scope.current = { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p2', mappingVersion: 'm1' } };
      await pass(w, HEARTBEAT_MS * 2);
      expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
      expect(w.dispatched.count).toBe(before);
      expect(closed(w)).toHaveLength(1);
    }
  });

  it('is aborted and ended failed with cause restart, its closing event stored, by a graceful shutdown', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let signal: AbortSignal | undefined;
    const id = await startOn(a, async (run) => {
      signal = run.signal;
      return new Promise<'finished'>(() => undefined);
    });
    await a.shutdown(1_000);
    expect(signal?.aborted).toBe(true);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'restart' });
    expect(closed(w)).toHaveLength(1);
  });
});

describe('a run whose end was never confirmed', () => {
  it('is reported once, only after the lease lapse and the audit write timeout have passed', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a);
    w.audit.failing = true;
    await a.shutdown(1_000);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit' });
    const reaper = copy(w, 'owner-b');
    await reaper.reap();
    expect(w.queued.filter((event) => event.action !== 'agent.run.expired')).toEqual([]);
    w.store.advance(LEASE_MS + AUDIT_WRITE_TIMEOUT_MS + 1_000);
    await reaper.reap();
    await reaper.reap();
    expect(w.queued.filter((event) => event.action !== 'agent.run.expired').map((event) => event.detail)).toEqual([{ run: { phase: 'unconfirmed', runId: id } }]);
  });

  it('never reports a live run, a waiting run past its nominal time limit included', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a);
    await a.wait(id, 'look');
    await pass(w, DEFAULT_RUN_LIMITS.timeMs + LEASE_MS + AUDIT_WRITE_TIMEOUT_MS + 10_000);
    await copy(w, 'owner-b').reap();
    expect(w.queued).toEqual([]);
    expect(rowOf(w, id).state).toBe('waiting');
  });
});
