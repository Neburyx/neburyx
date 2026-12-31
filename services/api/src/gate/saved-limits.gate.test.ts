import type { AdminLimitKey, SavedLimits, SourceLimitsStore } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createSavedLimitsReader, keepingLimits } from '../mapping/limits-in-force.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Coordinator, ReadAccessRequest } from '../seams/seams.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { gateRequest, testCatalog, testTemplate, TestExecutor } from '../testing/gate.js';
import { assembleGate } from './assemble.js';
import type { ReadExecutor } from './executor.js';

const mapping = mappingOf(sourceWith('alpha', { budgets: { max_page: 40, heavy_op_threshold: 900 } }));

const saved = (values: Partial<Record<AdminLimitKey, number>> = {}): SavedLimits => ({
  version: 1,
  values: { maxPage: 20, maxHops: 2, timeoutMs: 8000, pathResultsCap: 10, userConcurrency: 1, sourceConcurrency: 3, queueWaitMs: 100, heavyOpThreshold: 50, ...values },
});

function store(row: { current?: SavedLimits | 'fails' } = {}): { readonly store: SourceLimitsStore; readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    store: {
      current: async (sourceIds) => {
        asked.push(...sourceIds);
        if (row.current === 'fails') throw new Error('database down');
        return new Map(row.current === undefined ? [] : [['alpha', row.current]]);
      },
      versions: async () => [],
      save: async () => ({ outcome: 'stale' as const }),
    },
  };
}

function over(member: (() => SourceLimitsStore | undefined) | undefined, executor: ReadExecutor = new TestExecutor()) {
  const requests: ReadAccessRequest[] = [];
  const events: AuditEvent[] = [];
  const failures: string[] = [];
  const defaults = communitySeams();
  const coordinator: Coordinator = { acquireRead: (request) => (requests.push(request), defaults.coordinator.acquireRead(request)) };
  const record = { record: (event: AuditEvent) => Promise.resolve(void events.push(event)) };
  const template = testTemplate({ indexNeeds: () => [] });
  const scheduled = testTemplate({ id: 'test-system', scope: 'system', indexNeeds: () => [] });
  const savedLimits = createSavedLimitsReader(member, (traceId) => failures.push(traceId));
  const { gate, system } = assembleGate({
    mapping,
    seams: { policy: defaults.policy, coordinator, audit: record, readAudit: record },
    executor,
    logger: { warn: () => undefined },
    catalog: testCatalog([template, scheduled]),
    savedLimits,
  });
  const read = (limit = 10) => gate.run(gateRequest({ sourceId: 'alpha', limit }));
  const systemRead = () => system.run({ traceId: 'tr-system', sourceId: 'alpha', templateId: 'test-system', params: { key: 'k1' }, limit: 10 });
  return { gate, read, systemRead, savedLimits, requests, events, failures, executor };
}

const limitsOfRequest = (request: ReadAccessRequest | undefined) => request?.limits;

describe('a gate read under saved limits', () => {
  it('is held to the saved page, concurrency, wait and timeout, within the ceilings of the file', async () => {
    const held = store({ current: saved({ maxPage: 45 }) });
    const executor = new TestExecutor();
    const { read, requests } = over(() => held.store, executor);
    await expect(read(41)).rejects.toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 40 } });
    await read(40);
    expect(limitsOfRequest(requests.at(-1))).toEqual({ userConcurrency: 1, sourceConcurrency: 3, queueWaitMs: 100 });
    expect(executor.calls.at(-1)?.timeoutMs).toBe(8000);
    expect(executor.calls.at(-1)?.slots).toEqual({ queueWaitMs: 100, sourceConcurrency: 3 });
  });

  it('takes up a save at the next read, with no restart', async () => {
    const row: { current?: SavedLimits } = {};
    const held = store(row);
    const { read } = over(() => held.store);
    await read(30);
    row.current = saved();
    await expect(read(30)).rejects.toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 20 } });
  });

  it('keeps the values it started with when a save lands while it runs', async () => {
    const row: { current?: SavedLimits } = { current: saved({ timeoutMs: 9000, userConcurrency: 2 }) };
    const held = store(row);
    let finish: () => void = () => undefined;
    const executor = new TestExecutor(() => new Promise((resolve) => (finish = () => resolve({ status: 'timeout' }))));
    const { read } = over(() => held.store, executor);
    const answer = read(20).catch((error: unknown) => error);
    await vi.waitFor(() => expect(executor.calls).toHaveLength(1));
    row.current = saved({ timeoutMs: 1000 });
    finish();
    await expect(answer).resolves.toMatchObject({ code: 'QUERY_TIMEOUT', details: { timeoutMs: 9000 } });
  });

  it('keeps one answer for the reads of one piece of work, and asks again for the next', async () => {
    const row: { current?: SavedLimits } = { current: saved() };
    const held = store(row);
    const { read, savedLimits } = over(() => held.store);
    await keepingLimits(async () => {
      expect((await savedLimits.of('alpha', 'tr-service'))).toBeInstanceOf(Map);
      row.current = saved({ maxPage: 5 });
      await read(20);
      await read(20);
    });
    expect(held.asked).toEqual(['alpha']);
    await expect(read(20)).rejects.toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED' });
  });

  it('leaves the count bound at the file’s threshold', async () => {
    const held = store({ current: saved() });
    const bounds: number[] = [];
    const defaults = communitySeams();
    const template = testTemplate({ indexNeeds: () => [], normalize: (_rows, _plan, context) => (bounds.push(context?.countCap ?? 0), []) });
    const { gate } = assembleGate({ mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.audit }, executor: new TestExecutor(), logger: { warn: () => undefined }, catalog: testCatalog([template]), savedLimits: createSavedLimitsReader(() => held.store, () => undefined) });
    await gate.run(gateRequest({ sourceId: 'alpha' }));
    expect(bounds).toEqual([900]);
  });

  it('asks nothing and changes nothing where no extension keeps limits', async () => {
    const { read, requests, executor } = over(undefined);
    await read(40);
    expect(limitsOfRequest(requests[0])).toEqual({ userConcurrency: 2, sourceConcurrency: 32, queueWaitMs: 2000 });
    expect((executor as TestExecutor).calls[0]?.timeoutMs).toBe(5000);
  });
});

describe('a gate read when the saved limits cannot be read', () => {
  it.each<[string, () => SourceLimitsStore | undefined]>([
    ['the read of them fails', () => store({ current: 'fails' }).store],
    ['the extension has no store', () => undefined],
  ])('is refused and recorded as failed, and takes no slot: %s', async (_name, member) => {
    const executor = new TestExecutor();
    const { read, requests, events, failures } = over(member, executor);
    await expect(read()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(requests).toEqual([]);
    expect(executor.calls).toEqual([]);
    expect(events.map((event) => event.result)).toEqual(['failed']);
    expect(failures).toEqual(['tr-test']);
  });

  it('leaves a read of the system on the file’s values', async () => {
    const executor = new TestExecutor();
    const { systemRead, failures } = over(() => store({ current: 'fails' }).store, executor);
    await systemRead();
    expect(executor.calls[0]?.timeoutMs).toBe(5000);
    expect(failures).toEqual([]);
  });
});

describe('a read of the system', () => {
  it('uses the file’s values on its own, and the answer of the work it is part of', async () => {
    const held = store({ current: saved() });
    const executor = new TestExecutor();
    const { systemRead, read } = over(() => held.store, executor);
    await systemRead();
    expect(held.asked).toEqual([]);
    await keepingLimits(async () => {
      await read(10);
      await systemRead();
    });
    expect(executor.calls.map((call) => call.timeoutMs)).toEqual([5000, 8000, 8000]);
    // on its own it says nothing of the settings people's reads ask for, so it retires none of their drivers
    const slots = { queueWaitMs: 100, sourceConcurrency: 3 };
    expect(executor.calls.map((call) => call.slots)).toEqual([undefined, slots, slots]);
  });

  it('keeps the file’s page under a lower saved one: its listings are read whole', async () => {
    const held = store({ current: saved({ maxPage: 5 }) });
    const executor = new TestExecutor();
    const { systemRead, read } = over(() => held.store, executor);
    await keepingLimits(async () => {
      await expect(read(10)).rejects.toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 5 } });
      await systemRead();
    });
    expect(executor.calls.map((call) => call.rowLimit)).toEqual([11]);
  });
});
