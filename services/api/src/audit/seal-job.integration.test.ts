import { createAuditSealExtension } from '@neburyx/ee-audit';
import type { ExtensionLogger } from '@neburyx/contracts';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startJobRunner } from '../jobs/runner.js';
import type { Task } from '../jobs/tasks.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { appendOn, connect, insertEvents, sealerDatabase, sealsOf, seconds, uuidOf } from '../testing/seal-fixtures.js';

const WAIT = { timeout: 60_000, interval: 200 };

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

interface Line {
  readonly level: 'info' | 'error';
  readonly fields: Record<string, unknown>;
  readonly message: string;
}

async function runningSealer(database: TestDatabase) {
  const lines: Line[] = [];
  const logger: ExtensionLogger = {
    warn: () => undefined,
    info: (fields, message) => void lines.push({ level: 'info', fields: { ...fields }, message }),
    error: (fields, message) => void lines.push({ level: 'error', fields: { ...fields }, message }),
  };
  const extension = createAuditSealExtension();
  await extension.configure?.({} as never, {}, {} as never);
  const stores = extension.openStores?.({ databaseUrl: database.appUrl, poolSize: 4, connectionTimeoutMs: 5000, statementTimeoutMs: 20_000, queryTimeoutMs: 20_000, newId: () => 'id', onConnectionError: () => undefined });
  const tasks = extension.maintenanceTasks?.({ audit: {} as never, logger, auditRetention: () => Promise.resolve({ days: 365, origin: 'default' as const }) }) ?? [];
  const runner = await startJobRunner(database.appUrl, tasks.map((task): Task => ({ ...task, run: () => task.run() })), pino({ level: 'silent' }), () => undefined);
  return {
    lines,
    stop: async () => {
      await runner?.stop();
      await stores?.close();
    },
  };
}

describe('the sealing job under the real job runner', () => {
  it('seals the events already in the table at start, and logs one line for each seal with its number, hash and window end and no value of an event', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(1, 3) }]);
    const sealer = await runningSealer(database);
    try {
      await vi.waitFor(async () => expect((await sealsOf(database)).length).toBeGreaterThanOrEqual(288), WAIT);
      await vi.waitFor(() => expect(sealer.lines.filter((line) => line.fields['event'] === 'audit.seal')).toHaveLength(288), WAIT);
      const stored = await sealsOf(database);
      const sealLines = sealer.lines.filter((line) => line.fields['event'] === 'audit.seal');
      for (const [index, line] of sealLines.entries()) {
        expect(line.level).toBe('info');
        expect(Object.keys(line.fields).sort()).toEqual(['event', 'sealHash', 'seq', 'windowEnd']);
        expect(line.fields['seq']).toBe(index + 1);
        expect(line.fields['sealHash']).toBe(stored[index]?.seal_hash);
        expect(String(line.fields['windowEnd'])).toMatch(/^2026-03-\d\dT\d\d:\d\d:\d\d\.000000Z$/);
      }
      expect(JSON.stringify(sealer.lines)).not.toMatch(/graph\.expand|trace-|0192f000/);
      expect(sealer.lines.filter((line) => line.level === 'error')).toEqual([]);
      const empties = stored.filter((row) => row.event_count === 0).length;
      expect(empties).toBeGreaterThan(0);
      expect(sealLines.length).toBeGreaterThan(empties);
    } finally {
      await sealer.stop();
    }
  }, 120_000);

  it('logs one error line with a fixed code when the run fails, still lets events be written, and fails nothing else', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }]);
    await rows(database.ownerUrl, `REVOKE INSERT ON audit_seals FROM ${database.appRole}`);
    const sealer = await runningSealer(database);
    try {
      await vi.waitFor(() => expect(sealer.lines.filter((line) => line.fields['event'] === 'audit.seal_failed')).toHaveLength(1), WAIT);
      const failure = sealer.lines.find((line) => line.fields['event'] === 'audit.seal_failed');
      expect(failure).toMatchObject({ level: 'error', fields: { event: 'audit.seal_failed', code: 'SEAL_FAILED' } });
      expect(await sealsOf(database)).toEqual([]);
      const writer = await connect(database);
      try {
        expect((await appendOn(writer, uuidOf(77))).code).toBeUndefined();
      } finally {
        await writer.end();
      }
      expect(sealer.lines.filter((line) => line.level === 'info')).toEqual([]);
    } finally {
      await sealer.stop();
    }
  }, 120_000);
});
