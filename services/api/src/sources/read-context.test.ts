import { describe, expect, it, vi } from 'vitest';
import { neo4jError } from '../testing/fake-source-driver.js';
import { callFor, rig, useClock } from '../testing/source-rig.js';

const ROWS = [{ n: 1 }, { n: 2 }];

describe('the context of a read that asks for it', () => {
  it('commits a completed read and answers its database, server version and bookmarks', async () => {
    useClock();
    const { executor, fake } = rig({ rows: ROWS, bookmarks: ['bm-1'], serverVersion: 'Neo4j/5.26.0' });
    const outcome = await executor.execute(callFor({ withContext: true }));
    expect(outcome).toEqual({ status: 'rows', rows: ROWS, readContext: { database: expect.any(String), serverVersion: 'Neo4j/5.26.0', bookmarks: ['bm-1'] } });
    const session = fake.drivers[0]?.sessions[0];
    expect(session?.config.defaultAccessMode).toBe('READ');
    expect(session?.commitCalls).toBe(1);
    expect(session?.rollbackCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(session?.closeCalls).toBe(1);
  });

  it('says unknown when the server gave no version, and answers no bookmark when the commit gave none', async () => {
    useClock();
    const { executor } = rig({ rows: ROWS });
    const outcome = await executor.execute(callFor({ withContext: true }));
    expect(outcome).toMatchObject({ status: 'rows', readContext: { serverVersion: 'unknown', bookmarks: [] } });
  });

  it('answers the rows with no bookmark when the commit fails, and says so', async () => {
    useClock();
    const { executor } = rig({ rows: ROWS, bookmarks: ['bm-1'], commit: 'reject', serverVersion: 'Neo4j/5.26.0' });
    const outcome = await executor.execute(callFor({ withContext: true }));
    expect(outcome).toEqual({ status: 'rows', rows: ROWS, readContext: { database: expect.any(String), serverVersion: 'Neo4j/5.26.0', bookmarks: [], commitFailed: true } });
  });

  it('rolls back a read cut at its row limit and gives the database with an unknown version and no bookmark', async () => {
    useClock();
    const { executor, fake } = rig({ rows: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }], endless: true, bookmarks: ['bm-1'] });
    const outcome = await executor.execute(callFor({ withContext: true }));
    expect(outcome).toMatchObject({ status: 'rows', readContext: { serverVersion: 'unknown', bookmarks: [] } });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.drivers[0]?.sessions[0]?.commitCalls).toBe(0);
    expect(fake.drivers[0]?.sessions[0]?.rollbackCalls).toBe(1);
  });

  it('gives a timed-out read the database and an unknown version, and no bookmark', async () => {
    useClock();
    const { executor } = rig({ manual: true });
    const answer = executor.execute(callFor({ withContext: true, timeoutMs: 1000, deadlineAt: Date.now() + 1000 }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(await answer).toMatchObject({ status: 'timeout', readContext: { serverVersion: 'unknown', bookmarks: [] } });
  });

  it('gives a failed read and a cancelled one no context, and commits neither', async () => {
    useClock();
    const failing = rig({ streamError: neo4jError('Neo.ClientError.Statement.SyntaxError') });
    await expect(failing.executor.execute(callFor({ withContext: true }))).rejects.toBeDefined();
    expect(failing.fake.drivers[0]?.sessions[0]?.commitCalls).toBe(0);
    const controller = new AbortController();
    const cancelled = rig({ manual: true });
    const answer = cancelled.executor.execute(callFor({ withContext: true, signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await answer).toEqual({ status: 'cancelled' });
    expect(cancelled.fake.drivers[0]?.sessions[0]?.commitCalls).toBe(0);
  });
});

describe('a read that does not ask for the context', () => {
  it('is rolled back as before, is not committed and carries no context', async () => {
    useClock();
    const { executor, fake } = rig({ rows: ROWS, bookmarks: ['bm-1'] });
    expect(await executor.execute(callFor())).toEqual({ status: 'rows', rows: ROWS });
    await vi.advanceTimersByTimeAsync(0);
    const session = fake.drivers[0]?.sessions[0];
    expect(session?.commitCalls).toBe(0);
    expect(session?.rollbackCalls).toBe(1);
  });

  it('still refuses a call that is not a read', async () => {
    useClock();
    const { executor } = rig({ rows: ROWS });
    await expect(executor.execute({ ...callFor({ withContext: true }), accessMode: 'WRITE' as never })).rejects.toMatchObject({ code: 'NOT_READ_ONLY' });
  });
});
