import { rmSync } from 'node:fs';
import { sealDueWindows, verifyAuditRange } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { uuidv7 } from '../identity/uuid.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { partitionsOf, runRetention, stateOfTrail } from '../testing/retention-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { sealerPool } from '../testing/seal-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { verifyAudit } from '../testing/verify-command.js';
import { asOwner, sealedTrail, type SealedTrail } from '../testing/verify-fixtures.js';
import { makeWebRoot } from '../testing/web-root.js';
import { createAuditStore, type AuditStore } from './store-sink.js';

let postgres: TestPostgres;
const stores: AuditStore[] = [];
const webRoot = makeWebRoot();

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
  removeFixtureFolders();
  rmSync(webRoot, { recursive: true, force: true });
});

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [], budgets: { requests_per_minute: 60 } })), 'neburyx.yaml');
/** February 2026 is past the retention and sealed to its end; March holds the events after it. */
const acrossTheMonth = (): Promise<SealedTrail> => sealedTrail(postgres, [-2, 1], 5, { months: ['2026-02-01'] });

/** An application whose source reads are recorded through the real audit store, with time limits of its own far longer than the database's. */
async function appOver(database: TestDatabase) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const store = createAuditStore({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 10_000, statementTimeoutMs: 10_000, queryTimeoutMs: 10_000, newId: uuidv7, onConnectionError: () => undefined });
  stores.push(store);
  const seams = { ...communitySeams(), readAudit: store.sink };
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), async () => ({ status: 'rows' as const, rows: [{ n: plainNode(['Widget'], { widgetId: 'W-1' }, '4:s:W-1') }] })));
  const parts = testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS });
  return buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, referenceKeys: TEST_REFERENCE_KEYS });
}

/** Makes every `DROP TABLE` run the statement first, inside the transaction that drops. */
const atEveryDrop = (database: TestDatabase, statement: string) =>
  rows(database.adminUrl, `CREATE FUNCTION public.at_drop() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN ${statement}; END $$; CREATE EVENT TRIGGER at_drop ON ddl_command_start WHEN TAG IN ('DROP TABLE') EXECUTE FUNCTION public.at_drop()`);

/** Whether the removal is asleep inside its `DROP`, that is while it holds the trail's exclusive lock. */
async function insideTheDrop(database: TestDatabase): Promise<boolean> {
  const found = await rows(database.adminUrl, `SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'PgSleep' AND query LIKE 'SELECT public.audit_drop_partition%'`, [new URL(database.appUrl).pathname.slice(1)]);
  return found.length === 1;
}

const actions = async (database: TestDatabase, action: string): Promise<number> => (await stateOfTrail(database)).events.filter((event) => event['action'] === action).length;

describe('the last step of a removal, when it takes longer than a writer waits', () => {
  it('fails the append, so the read is refused with no data and the sealing run gives up, while the month is removed whole and the chain verifies', async () => {
    const { database } = await acrossTheMonth();
    await atEveryDrop(database, 'PERFORM pg_sleep(5)');
    const app = await appOver(database);
    const read = () => app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' });
    const sealing = sealerPool(database);
    try {
      const removal = runRetention(database, { retentionDays: 90 });
      await vi.waitFor(async () => expect(await insideTheDrop(database)).toBe(true), { timeout: 30_000, interval: 20 });

      const refused = await read();
      expect(await insideTheDrop(database), 'the read was answered while the lock was still held').toBe(true);
      expect(refused.statusCode).toBe(503);
      expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
      expect(refused.body).not.toContain('W-1');
      await expect(sealDueWindows(sealing)).rejects.toMatchObject({ code: 'SEAL_LOCK_BUSY' });

      expect((await removal).dropped).toEqual([{ month: '2026-02', events: 1 }]);
      expect(await partitionsOf(database)).not.toContain('audit_events_y2026m02');
      expect(await actions(database, 'audit.partition.drop')).toBe(1);
      expect(await actions(database, 'entity.load')).toBe(0);
      expect((await verifyAudit(database.appUrl)).code).toBe(0);
      // the trail takes writes and seals again as soon as the removal has committed
      expect((await read()).statusCode).toBe(200);
      await sealDueWindows(sealing);
      expect((await verifyAuditRange(sealing, {})).outcome).toBe('ok');
    } finally {
      await sealing.end();
      await app.close();
    }
  });

  it('removes nothing and records no removal when the step fails after its event is written', async () => {
    const { database } = await acrossTheMonth();
    await atEveryDrop(database, `RAISE EXCEPTION 'the drop fails'`);
    const before = await stateOfTrail(database);
    const run = await runRetention(database, { retentionDays: 90 });
    expect(run.dropped).toEqual([]);
    // February for the failed drop, March because it is not sealed to its end
    expect(run.kept).toEqual([{ month: '2026-02', reason: 'refused' }, { month: '2026-03', reason: 'not-sealed' }]);
    expect(await stateOfTrail(database)).toEqual(before);
  });

  // why the removal drops the partition and does not detach it first without holding appends back
  it('cannot detach a partition concurrently from a function, on this PostgreSQL', async () => {
    const { database } = await acrossTheMonth();
    await expect(asOwner(database, `DO $$ BEGIN ALTER TABLE public.audit_events DETACH PARTITION public.audit_events_y2026m02 CONCURRENTLY; END $$`)).rejects.toMatchObject({ code: '25001' });
  });
});
