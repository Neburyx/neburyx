import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANONYMOUS_ACTOR_ID, SYSTEM_ACTOR_ID } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../identity/uuid.js';
import { rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { createAuditStore } from './store-sink.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const MIGRATION = '0029-audit-role-optional.sql';

let postgres: TestPostgres;
const earlier = mkdtempSync(join(tmpdir(), 'audit-role-'));

beforeAll(async () => {
  postgres = await startPostgres();
  for (const name of readdirSync(SHIPPED).filter((name) => name.endsWith('.sql') && name < MIGRATION)) copyFileSync(join(SHIPPED, name), join(earlier, name));
});

afterAll(async () => {
  await postgres.stop();
  rmSync(earlier, { recursive: true, force: true });
});

describe('the role of an actor that has none', () => {
  it('is stored as null on a database that already holds events, which stay as they were written', async () => {
    const database = await postgres.newDatabase();
    const environment = { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole };
    expect((await runInProcess(environment, earlier)).code).toBe(0);
    await rows(database.ownerUrl, `INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES ($1, $2, 'system', 'access.denied', 'denied', 'before')`, [randomUUID(), ANONYMOUS_ACTOR_ID]);
    const upgraded = await runInProcess(environment, SHIPPED);
    expect([upgraded.code, upgraded.stderr]).toEqual([0, '']);

    const store = createAuditStore({ databaseUrl: database.appUrl, poolSize: 1, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
    try {
      const refused = { actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'access.denied', result: 'denied' } as const;
      await store.sink.record({ ...refused, traceId: 'alone' });
      await store.ordinary.record({ ...refused, traceId: 'queued' });
      await store.sink.record({ actorId: 'system', actorRole: 'system', action: 'investigation.purge', result: 'success', traceId: 'system' });
      // a read the product makes for itself: its principal has no role, and it is the system
      await store.sink.record({ actorId: SYSTEM_ACTOR_ID, actorRole: null, action: 'source.connectivity', result: 'success', traceId: 'own-read' });
      expect(await rows(database.ownerUrl, `SELECT trace_id, actor_role FROM audit_events WHERE trace_id IN ('before', 'alone', 'own-read', 'queued', 'system') ORDER BY trace_id`)).toEqual([
        { trace_id: 'alone', actor_role: null },
        { trace_id: 'before', actor_role: 'system' },
        { trace_id: 'own-read', actor_role: 'system' },
        { trace_id: 'queued', actor_role: null },
        { trace_id: 'system', actor_role: 'system' },
      ]);
    } finally {
      await store.close();
    }
  });
});
