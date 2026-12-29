import { agentRunAuditDetailSchema, ExtensionRefusal, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, EXPIRY_HOLD_MS, HEARTBEAT_MS, RETENTION_MS, STATUS_WINDOW_MS, type PlanDescriptor } from './model.js';
import { createRunListBindings, createRunRecordReader } from './record.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { createAgentRunStatusRoute } from './status.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] };
const requestOf = (): StartRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never } as unknown as StartRequest);
const call = { callId: 'c1', name: 'invented_tool', args: {} };
const hold = new Promise<'finished'>(() => undefined);

interface World {
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  readonly queued: AuditEvent[];
  down: boolean;
  failing?: string;
  closed: boolean;
}
const world = (): World => ({ store: createMemoryAgentRunStore(), durable: [], queued: [], down: false, closed: false });

function agentOf(w: World, over: { hook?: Parameters<typeof createAgentRuns>[0]['removalHook']; ownerId?: string; resolveScope?: Parameters<typeof createAgentRuns>[0]['resolveScope'] } = {}) {
  const sink = { record: async (event: AuditEvent) => { if (w.down || w.failing === event.action) throw new Error('down'); w.durable.push(event); } } as unknown as AuditSink;
  let steps = 0;
  return createAgentRuns({
    store: w.store,
    runEvents: rowEvidence(w.store),
    durable: () => sink,
    queue: (event) => void w.queued.push(event),
    resolveScope: over.resolveScope ?? (() => Promise.resolve(w.closed ? { status: 'closed' as const } : { status: 'ok' as const, scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } })),
    createDispatch: () => ({
      run: async () => {
        steps += 1;
        return { text: 't', stepId: `s-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 0, rows: 1, timeMs: 1 }, references: [`r-${steps}`] } };
      },
      counts: () => ({ steps, rows: steps, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
    }),
    limits: DEFAULT_RUN_LIMITS,
    ownerId: over.ownerId ?? 'owner-a',
    ...(over.hook === undefined ? {} : { removalHook: over.hook }),
  });
}
type Agent = ReturnType<typeof agentOf>;

const finishing: RunPlan = async (run) => {
  await run.step('look', call);
  return 'finished';
};
const cancelled: RunPlan = async (run) => {
  await run.step('look', call).catch(() => undefined);
  return hold;
};
async function startOn(agent: Agent, plan: RunPlan): Promise<string> {
  const started = await agent.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await vi.advanceTimersByTimeAsync(0);
  return started.runId;
}
const expired = (w: World) => w.durable.filter((event) => event.action === 'agent.run.expired');
const removalFailed = (w: World) => w.queued.filter((event) => event.action === 'agent.run.removal-failed');
const closed = (w: World) => w.durable.filter((event) => event.action === 'agent.run.closed');
const rowOf = (w: World, id: string) => {
  const found = w.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
async function refusalOf(promise: Promise<unknown>): Promise<ExtensionRefusal> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return error;
    throw error;
  }
  throw new Error('the route did not refuse');
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a run that ends without a result leaves a shell and one expiry event', () => {
  it('clears steps, references and leads, sets the status window, queues one expired event with its reason, and the record accessor answers not-found', async () => {
    for (const [how, reason] of [['cancel', 'cancelled'], ['restart', 'restart']] as const) {
      const w = world();
      const a = agentOf(w);
      const id = await startOn(a, cancelled);
      expect(rowOf(w, id).entries.length).toBe(1);
      if (how === 'cancel') await a.cancel(id);
      else await a.shutdown();
      await vi.advanceTimersByTimeAsync(0);
      const row = rowOf(w, id);
      expect([row.entries, row.leads ?? [], row.recordCleared, row.expiresAtMs]).toEqual([[], [], true, expect.any(Number)]);
      expect(row.expiresAtMs).toBe(row.endedAtMs !== undefined ? row.endedAtMs + STATUS_WINDOW_MS : -1);
      expect(row.summary.map((entry) => entry.key)).toEqual(['look']);
      const events = expired(w);
      expect(events).toHaveLength(1);
      expect(agentRunAuditDetailSchema.parse((events[0]?.detail as { run: unknown }).run)).toEqual({ phase: 'expired', runId: id, reason });
      const reader = createRunRecordReader({ store: w.store, planVersion: 'plan.1', resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }) });
      expect(await reader(requestOf(), INVESTIGATION, id)).toEqual({ ok: false, code: 'NOT_FOUND' });
    }
  });

  it('names no value, title or text in the event and queues no event for a run that kept a result', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id).state).toBe('finished');
    expect(rowOf(w, id).expiresAtMs).toBe((rowOf(w, id).endedAtMs ?? -1) + RETENTION_MS);
    expect(rowOf(w, id).entries).toHaveLength(1);
    expect(expired(w)).toEqual([]);
    expect(JSON.stringify(agentRunAuditDetailSchema.options.map((option) => Object.keys(option.shape)))).not.toMatch(/title|text|value/);
  });

  it('removes the shell after the status window with no further event, and the status answers its ended state until then', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, cancelled);
    await a.cancel(id);
    await vi.advanceTimersByTimeAsync(0);
    const route = createAgentRunStatusRoute({ store: w.store, currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }), expire: () => a.expire() });
    const ask = () => ({ principalId: PERSON, policyMasks: async () => false, params: { id: INVESTIGATION, runId: id }, investigation: { id: INVESTIGATION, sourceId: 'src-1' }, sourceGranted: async () => true }) as never;
    w.store.advance(STATUS_WINDOW_MS - 1);
    expect(await route.handler(ask())).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(w.store.rows.has(id)).toBe(true);
    w.store.advance(1);
    expect((await refusalOf(route.handler(ask()))).code).toBe('NOT_FOUND');
    expect(w.store.rows.has(id)).toBe(false);
    expect(expired(w)).toHaveLength(1);
  });
});

describe('a row past its expiry is never returned, even before it is removed', () => {
  it('answers not-found from the status and from the record accessor while the row is still stored', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS + 1);
    const route = createAgentRunStatusRoute({ store: w.store, currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) });
    expect((await refusalOf(route.handler({ principalId: PERSON, policyMasks: async () => false, params: { id: INVESTIGATION, runId: id }, investigation: { id: INVESTIGATION, sourceId: 'src-1' }, sourceGranted: async () => true } as never))).code).toBe('NOT_FOUND');
    const reader = createRunRecordReader({ store: w.store, planVersion: 'plan.1', resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }) });
    expect(await reader(requestOf(), INVESTIGATION, id)).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(w.store.rows.has(id)).toBe(true);
  });
});

describe('a record of a source that cannot be served now', () => {
  it('is refused as unavailable by the accessor, unresolved for a list, and stays stored', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    const resolveScope = () => Promise.resolve({ status: 'unavailable' as const });
    await expect(createRunRecordReader({ store: w.store, resolveScope, planVersion: 'plan.1' })(requestOf(), INVESTIGATION, id)).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });
    const row = w.store.rows.get(id);
    if (row === undefined) throw new Error('no such run');
    // the list first asks whether the source changed since the run, and takes a host that cannot say as one where it did
    const unchanged = { ...requestOf(), checkStored: () => Promise.resolve({ restricted: false, sourceChanged: false, copies: [] }) };
    expect(await createRunListBindings({ resolveScope, planVersion: 'plan.1' })(unchanged, row)).toEqual({ ok: false, code: 'UNRESOLVED' });
    expect(w.store.rows.get(id)).toMatchObject({ recordCleared: false });
  });
});

describe('the record accessor and the plan version', () => {
  it('answers the record only for the plan version it was stored under', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    const scope = () => Promise.resolve({ status: 'ok' as const, scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } });
        expect((await createRunRecordReader({ store: w.store, resolveScope: scope, planVersion: 'plan.1' })(requestOf(), INVESTIGATION, id)).ok).toBe(true);
    expect(await createRunRecordReader({ store: w.store, resolveScope: scope, planVersion: 'plan.other' })(requestOf(), INVESTIGATION, id)).toEqual({ ok: false, code: 'RECORD_NO_LONGER_VALID', madeMasked: false });
  });
});

describe('a record kept for a result is removed after the retention with one retention event', () => {
  it('removes the row once, queues one event with the reason retention, and a second pass removes nothing', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS - 1);
    expect(await a.expire()).toBe(0);
    w.store.advance(1);
    expect(await a.expire()).toBe(1);
    expect(await a.expire()).toBe(0);
    expect(w.store.rows.has(id)).toBe(false);
    const events = expired(w);
    expect(events).toHaveLength(1);
    expect(agentRunAuditDetailSchema.parse((events[0]?.detail as { run: unknown }).run)).toEqual({ phase: 'expired', runId: id, reason: 'retention' });
  });
});

describe('the removal and its hook are one transaction', () => {
  it('removes the rows the hook names with the run, and a hook that fails removes nothing, queues one failure event, and the next pass retries', async () => {
    const w = world();
    let fail = true;
    const seen: string[][] = [];
    const a = agentOf(w, { hook: async (ids) => { seen.push([...ids]); if (fail) throw new Error('hook'); } });
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS + 1);
    expect(await a.expire()).toBe(0);
    expect(w.store.rows.has(id)).toBe(true);
    const failure = removalFailed(w);
    expect(failure).toHaveLength(1);
    expect([failure[0]?.result, agentRunAuditDetailSchema.parse((failure[0]?.detail as { run: unknown }).run)]).toEqual(['failed', { phase: 'removal-failed' }]);
    expect(JSON.stringify(failure[0])).not.toContain(id);
    expect(expired(w)).toHaveLength(1);
    fail = false;
    w.store.advance(EXPIRY_HOLD_MS);
    expect(await a.expire()).toBe(1);
    expect(seen).toEqual([[id], [id]]);
    expect(w.store.rows.has(id)).toBe(false);
    expect(expired(w)).toHaveLength(1);
  });

  it('retries at the next start of a person', async () => {
    const w = world();
    let fail = true;
    const a = agentOf(w, { hook: async () => { if (fail) throw new Error('hook'); } });
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS + 1);
    await a.expire();
    expect(w.store.rows.has(id)).toBe(true);
    fail = false;
    w.store.advance(EXPIRY_HOLD_MS);
    await startOn(a, finishing);
    expect(w.store.rows.has(id)).toBe(false);
  });

  it('is not readable while the removal is failing', async () => {
    const w = world();
    const a = agentOf(w, { hook: async () => { throw new Error('hook'); } });
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS + 1);
    const route = createAgentRunStatusRoute({ store: w.store, currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }), expire: () => a.expire() });
    expect((await refusalOf(route.handler({ principalId: PERSON, policyMasks: async () => false, params: { id: INVESTIGATION, runId: id }, investigation: { id: INVESTIGATION, sourceId: 'src-1' }, sourceGranted: async () => true } as never))).code).toBe('NOT_FOUND');
  });
});

describe('a run whose investigation is closed, archived or deleted', () => {
  it('finds its row gone at its next step, stops, reads no more, and closes the run itself with the cause access-lost', async () => {
    const w = world();
    const a = agentOf(w);
    let reads = 0;
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const plan: RunPlan = async (run) => {
      await run.step('look', call);
      reads += 1;
      await gate;
      const second = await run.step('look', call).catch(() => undefined);
      reads += second?.ok === true ? 1 : 0;
      return 'finished';
    };
    const id = await startOn(a, plan);
    w.closed = true;
    w.store.rows.delete(id);
    open();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(reads).toBe(1);
    const events = closed(w);
    expect(events).toHaveLength(1);
    expect(agentRunAuditDetailSchema.parse((events[0]?.detail as { run: unknown }).run)).toMatchObject({ phase: 'closed', runId: id, state: 'cancelled', cause: 'access-lost' });
    expect(expired(w)).toEqual([]);
  });

  it('finds its row gone at its heartbeat while no step is running, and closes it once', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, cancelled);
    w.closed = true;
    w.store.rows.delete(id);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    const events = closed(w);
    expect(events).toHaveLength(1);
    expect(agentRunAuditDetailSchema.parse((events[0]?.detail as { run: unknown }).run)).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
  });

  it('records no lost access for a row that went while the check cannot be made', async () => {
    const w = world();
    let faulted = false;
    const a = agentOf(w, { resolveScope: async () => (faulted ? { status: 'not-available', fault: true } : { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }) });
    const id = await startOn(a, cancelled);
    faulted = true;
    w.store.rows.delete(id);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(closed(w)).toEqual([]);
  });

  it('writes no closing event when the row still exists and another copy won the end', async () => {
    const w = world();
    const a = agentOf(w);
    const b = agentOf(w, { ownerId: 'owner-b' });
    const id = await startOn(a, cancelled);
    w.store.advance(60_000);
    await b.reap();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(closed(w)).toHaveLength(1);
    expect(rowOf(w, id).state).toBe('failed');
  });

  it('closes a start whose row went between its first and third step, with no step taken', async () => {
    const w = world();
    const a = agentOf(w);
    const original = w.store.release.bind(w.store);
    w.store.release = async (runId, owner) => {
      w.store.rows.delete(runId);
      return original(runId, owner);
    };
    const started = await a.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: finishing });
    expect(started.ok).toBe(false);
    const events = closed(w);
    expect(events).toHaveLength(1);
    expect(agentRunAuditDetailSchema.parse((events[0]?.detail as { run: unknown }).run)).toMatchObject({ state: 'cancelled', cause: 'access-lost', steps: 0 });
  });

  it('queues no expiry event for a removal by the trigger or the cascade', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.rows.delete(id);
    expect(await a.expire()).toBe(0);
    expect(expired(w)).toEqual([]);
  });
});

describe('the agent itself holds no timer and no sweep process for the expiry', () => {
  it('leaves no timer pending after the agent is made, after a pass and after a run ended', async () => {
    const w = world();
    const a = agentOf(w);
    expect(vi.getTimerCount()).toBe(0);
    await a.expire();
    expect(vi.getTimerCount()).toBe(0);
    await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs at the end of a run: an expired row of another run goes when a run ends', async () => {
    const w = world();
    const a = agentOf(w);
    const first = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS + 1);
    await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.store.rows.has(first)).toBe(false);
  });
});

describe('the expiry event is stored before anything is removed', () => {
  it('keeps the record of a run that ended without a result when the event cannot be stored, and the pass that removes the row stores it and then removes', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, cancelled);
    w.failing = 'agent.run.expired';
    await a.cancel(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', recordCleared: false, expiryLogged: false });
    expect(rowOf(w, id).entries).toHaveLength(1);
    w.store.advance(STATUS_WINDOW_MS + 1);
    expect(await a.expire()).toBe(0);
    expect(w.store.rows.has(id)).toBe(true);
    expect(removalFailed(w)).toHaveLength(1);
    w.failing = undefined;
    w.store.advance(EXPIRY_HOLD_MS);
    expect(await a.expire()).toBe(1);
    expect(w.store.rows.has(id)).toBe(false);
    expect(agentRunAuditDetailSchema.parse((expired(w)[0]?.detail as { run: unknown }).run)).toEqual({ phase: 'expired', runId: id, reason: 'cancelled' });
    expect(expired(w)).toHaveLength(1);
  });

  it('keeps a row past its retention while the durable writer is down, removes nothing, and stores exactly one event when it is back', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, finishing);
    await vi.advanceTimersByTimeAsync(0);
    w.store.advance(RETENTION_MS + 1);
    w.down = true;
    expect(await a.expire()).toBe(0);
    w.store.advance(EXPIRY_HOLD_MS);
    expect(await a.expire()).toBe(0);
    expect(w.store.rows.has(id)).toBe(true);
    expect(expired(w)).toEqual([]);
    w.down = false;
    w.store.advance(EXPIRY_HOLD_MS);
    expect(await a.expire()).toBe(1);
    expect(expired(w)).toHaveLength(1);
  });

  it('stores the unconfirmed event of a failed audit run before its row goes, and holds the row while it cannot', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, cancelled);
    w.down = true;
    await a.shutdown(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit', recordCleared: false, expiryLogged: false });
    w.store.advance(STATUS_WINDOW_MS + 1);
    expect(await a.expire()).toBe(0);
    expect(w.store.rows.has(id)).toBe(true);
    w.down = false;
    w.store.advance(EXPIRY_HOLD_MS);
    expect(await a.expire()).toBe(1);
    expect(w.durable.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.unconfirmed', 'agent.run.expired']);
  });
});

describe('a record withheld from a run with no result', () => {
  it('answers not-found at once while its record waits for the expiry event, which is stored before the record is cleared', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, cancelled);
    w.down = true;
    await a.shutdown(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit', recordCleared: false });
    const reader = createRunRecordReader({ store: w.store, planVersion: 'plan.1', resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }) });
    expect(await reader(requestOf(), INVESTIGATION, id)).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(expired(w)).toHaveLength(0);
  });
});


describe('the record of a run without a result, cleared on the next pass rather than at the expiry of its shell', () => {
  it('stays in the row while the expiry event cannot be stored, and the next start or read stores the event first and clears it, with the shell and its status kept', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, cancelled);
    w.failing = 'agent.run.expired';
    await a.cancel(id);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', recordCleared: false, expiryLogged: false });
    expect(rowOf(w, id).entries).toHaveLength(1);
    // still down: a pass changes nothing and stores nothing
    await a.expire();
    expect(rowOf(w, id).entries).toHaveLength(1);
    expect(expired(w)).toHaveLength(0);
    // the writer is back, well before the shell expires: any pass clears the record, after its event
    w.failing = undefined;
    w.store.advance(60_000);
    await a.expire();
    expect(expired(w)).toHaveLength(1);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user', recordCleared: true, expiryLogged: true, planVersion: '' });
    expect(rowOf(w, id).entries).toHaveLength(0);
    expect(rowOf(w, id).summary.length).toBeGreaterThan(0);
    // a second pass stores nothing more
    await a.expire();
    expect(expired(w)).toHaveLength(1);
  });

  it('never clears a record before its expiry event, whichever write fails, and leaves the record of a run with a result alone', async () => {
    const w = world();
    const a = agentOf(w);
    const done = await startOn(a, finishing);
    const id = await startOn(a, cancelled);
    w.failing = 'agent.run.expired';
    await a.cancel(id);
    await a.expire();
    expect(rowOf(w, id).entries).toHaveLength(1);
    // the expiry write rolls back with its mark: the next pass tries again
    w.store.failing.add('clearRecord');
    w.failing = undefined;
    await a.expire();
    expect(expired(w)).toHaveLength(1);
    expect(rowOf(w, id)).toMatchObject({ expiryLogged: true, recordCleared: false });
    w.store.failing.clear();
    await a.expire();
    expect(rowOf(w, id)).toMatchObject({ recordCleared: true });
    expect(expired(w)).toHaveLength(1);
    expect(rowOf(w, done).entries).toHaveLength(1);
    expect(rowOf(w, done).recordCleared).toBe(false);
  });
});
