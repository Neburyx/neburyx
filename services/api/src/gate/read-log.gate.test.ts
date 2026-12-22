import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { DEFAULT_BUDGETS } from './budgets.js';
import { createReadLog, READ_LOG_CAP, ReadLogFull, REDACTED_PARAMETER, redactedParams, templateSha256Of } from './read-log.js';
import { fakeClock, gateRequest, harness, rowsOf, testCatalog, testTemplate, TestExecutor } from '../testing/gate.js';
import type { ExecuteOutcome } from './executor.js';
import { versionedPolicy } from '../testing/versioned-policy.js';

const CONTEXT = { database: 'graph-db', serverVersion: 'Neo4j/5.26.0', bookmarks: ['bm-1'] };
const withContext = (outcome: ExecuteOutcome): ExecuteOutcome => (outcome.status === 'rows' ? { ...outcome, readContext: CONTEXT } : outcome);

describe('a read made with a read log', () => {
  it('adds one entry with the template, its hash, the parameters, the time, whether it was partial and the context', async () => {
    const clock = fakeClock(Date.parse('2026-12-10T10:00:00.250Z'));
    const executor = new TestExecutor((call) => Promise.resolve(withContext(rowsOf(call.rowLimit - 1))));
    const { gate } = harness({ executor, clock: clock.now });
    const readLog = createReadLog();
    await gate.run(gateRequest({ readLog }));
    expect(executor.calls[0]?.withContext).toBe(true);
    expect(readLog.entries()).toEqual([
      {
        templateId: 'test-read',
        templateVersion: '1',
        templateSha256: createHash('sha256').update(testTemplate().cypher, 'utf8').digest('hex'),
        params: { key: 'k1' },
        completedAt: '2026-12-10T10:00:00.250Z',
        partial: false,
        readContext: CONTEXT,
        policyVersion: 'none',
      },
    ]);
  });

  it('records the policy version and the source identity each read ran under, as they were when it ran, and the identity only when the gate was given a way to tell', async () => {
    let live = 7;
    const executor = new TestExecutor((call) => Promise.resolve(rowsOf(call.rowLimit - 1)));
    const { gate } = harness({ executor, seams: { policy: versionedPolicy(() => live) }, sourceIdentityHash: () => 'i'.repeat(64) });
    const readLog = createReadLog();
    await gate.run(gateRequest({ readLog }));
    live = 9;
    await gate.run(gateRequest({ readLog }));
    live = 7;
    await gate.run(gateRequest({ readLog }));
    expect(readLog.entries().map((entry) => [entry.policyVersion, entry.sourceIdentityHash])).toEqual([['investigator.g7.s0.m0', 'i'.repeat(64)], ['investigator.g9.s0.m0', 'i'.repeat(64)], ['investigator.g7.s0.m0', 'i'.repeat(64)]]);
    const without = harness({ executor });
    const bare = createReadLog();
    await without.gate.run(gateRequest({ readLog: bare }));
    expect(bare.entries()[0]).not.toHaveProperty('sourceIdentityHash');
  });

  describe('whether a read that succeeded was cut short', () => {
    const catalogOf = (cutMeans: 'lowerBound' | 'duplicate') => testCatalog([testTemplate({ cutMeans })]);
    const run = async (cutMeans: 'lowerBound' | 'duplicate', rows: number, withLog: boolean) => {
      const executor = new TestExecutor((call) => Promise.resolve(rowsOf(Math.min(rows, call.rowLimit))));
      const { gate } = harness({ executor, catalog: catalogOf(cutMeans) });
      const readLog = createReadLog();
      const page = await gate.run(gateRequest({ limit: 10, ...(withLog ? { readLog } : {}) }));
      return { page, entries: readLog.entries() };
    };

    it('logs a read that returned more rows than its limit on a template whose cut is a lower bound as partial, and one within its limit as whole', async () => {
      const cut = await run('lowerBound', 11, true);
      expect(cut.page.hasMore).toBe(true);
      expect(cut.entries.map((entry) => entry.partial)).toEqual([true]);
      const whole = await run('lowerBound', 10, true);
      expect(whole.page.hasMore).toBe(false);
      expect(whole.entries.map((entry) => entry.partial)).toEqual([false]);
    });

    it('does not log a cut that only means a duplicate as partial', async () => {
      const cut = await run('duplicate', 11, true);
      expect(cut.page.hasMore).toBe(true);
      expect(cut.entries.map((entry) => entry.partial)).toEqual([false]);
    });

    it('answers a read the same with and without a read log, so a read that is not a capture\'s is unchanged', async () => {
      const logged = await run('lowerBound', 11, true);
      const plain = await run('lowerBound', 11, false);
      expect(plain.page).toEqual(logged.page);
      expect(plain.entries).toEqual([]);
    });
  });

  it('gives the same hash for the same template each time, and not the statement text', () => {
    expect(templateSha256Of(testTemplate())).toBe(templateSha256Of(testTemplate()));
    expect(templateSha256Of(testTemplate())).toMatch(/^[0-9a-f]{64}$/);
    expect(templateSha256Of(testTemplate({ cypher: 'MATCH (m) RETURN m' }))).not.toBe(templateSha256Of(testTemplate()));
    expect(JSON.stringify(createReadLog().entries())).not.toContain('MATCH');
  });

  it('has no entry for a read that is refused, fails or is cancelled', async () => {
    const readLog = createReadLog();
    const failing = harness({ executor: new TestExecutor(() => Promise.resolve({ status: 'unavailable', reason: 'unreachable' })) });
    await expect(failing.gate.run(gateRequest({ readLog }))).rejects.toBeDefined();
    const refused = harness();
    await expect(refused.gate.run(gateRequest({ readLog, params: { wrong: true } }))).rejects.toBeDefined();
    const controller = new AbortController();
    controller.abort();
    await expect(refused.gate.run(gateRequest({ readLog, signal: controller.signal }))).rejects.toBeDefined();
    expect(readLog.entries()).toEqual([]);
  });

  it('adds an entry for each read of a run of several, in order', async () => {
    const { gate } = harness();
    const readLog = createReadLog();
    await gate.runMany([gateRequest({ readLog, params: { key: 'a' } }), gateRequest({ readLog, params: { key: 'b' } })]);
    expect(readLog.entries().map((entry) => entry.params)).toEqual([{ key: 'a' }, { key: 'b' }]);
  });

  it('refuses the read that would pass its cap and holds the cap', async () => {
    const { gate, executor } = harness();
    const readLog = createReadLog(2);
    await gate.run(gateRequest({ readLog }));
    await gate.run(gateRequest({ readLog }));
    const before = executor.calls.length;
    await expect(gate.run(gateRequest({ readLog }))).rejects.toBeInstanceOf(ReadLogFull);
    // the read that would not be kept is not made
    expect(executor.calls.length).toBe(before);
    expect(readLog.entries()).toHaveLength(2);
    expect(readLog.full()).toBe(true);
    expect(READ_LOG_CAP).toBe(1000);
  });

  it('keeps the entry of a partial read marked partial', async () => {
    const catalog = testCatalog([testTemplate({ partialOnTimeout: true })]);
    const executor = new TestExecutor(() => Promise.resolve({ status: 'timeout', rows: [{ title: 'one' }] }));
    const { gate } = harness({ catalog, executor });
    const readLog = createReadLog();
    await gate.run(gateRequest({ readLog }));
    expect(readLog.entries()[0]).toMatchObject({ partial: true });
  });
});

describe('a read made without a read log', () => {
  it('does not ask for a context, and answers as before', async () => {
    const executor = new TestExecutor();
    const { gate } = harness({ executor });
    const page = await gate.run(gateRequest());
    expect(page.items.length).toBeGreaterThan(0);
    expect(executor.calls[0]?.withContext).toBeUndefined();
  });
});

describe('the parameters of an entry', () => {
  const limit = DEFAULT_BUDGETS.maxValueBytes;
  it('keeps names and short values, and redacts a value over the source limit', () => {
    expect(redactedParams({ key: 'k', refs: [{ entityType: 'person', stableId: 't-1' }] }, limit, false)).toEqual({ key: 'k', refs: [{ entityType: 'person', stableId: 't-1' }] });
    expect(redactedParams({ key: 'x'.repeat(limit + 1) }, limit, false)).toEqual({ key: REDACTED_PARAMETER });
  });

  it('keeps the names of the mapping when the template declares the properties it uses, and redacts every other string', () => {
    expect(redactedParams({ ends: [{ sourceId: 's', entityType: 'person', stableId: 'p-1' }], type: 'LINKS', ruleId: 'shared' }, limit, true)).toEqual({ ends: [{ sourceId: 's', entityType: 'person', stableId: REDACTED_PARAMETER }], type: 'LINKS', ruleId: 'shared' });
  });

  it('redacts every string when the template searches or filters by property values', () => {
    expect(redactedParams({ text: 'a name', limit: 5, nested: ['a', { b: 'c' }] }, limit, true)).toEqual({ text: REDACTED_PARAMETER, limit: 5, nested: [REDACTED_PARAMETER, { b: REDACTED_PARAMETER }] });
  });
});
