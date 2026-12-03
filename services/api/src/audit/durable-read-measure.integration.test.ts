import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { buildApp } from '../app.js';
import { POOL_SIZE } from '../db/pool.js';
import { uuidv7 } from '../identity/uuid.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import { percentile, writeMeasureRecord } from '../testing/burst-measure.js';
import { rows, runInProcess } from '../testing/database.js';
import { memoryAppStore } from '../testing/app-store.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { createAuditQueue } from './queue.js';
import { createAuditStore, type AuditStore } from './store-sink.js';

/**
 * Measures what the rule "a read waits for the stored row of its event" costs: the same reads, at the same concurrency, once with the event queued behind the answer (the design before the rule) and once awaited.
 * The decision criteria were set before the first run, and are only reported here: group commit of the events is considered when the awaited design's p95 is more than 2 times the queued design's p95, or its
 * throughput is more than 20% lower. The source is synthetic and answers at once (the least a read costs, so the largest share the audit can take) and again after a delay of a few milliseconds.
 */
const CONCURRENCY = 32;
const REQUESTS = 2000;
const WARM_UP = 200;
const SOURCE_DELAYS_MS = [0, 5];
const P95_RATIO_LIMIT = 2;
const THROUGHPUT_LOSS_LIMIT = 0.2;

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const webRoot = makeWebRoot();
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [], budgets: { requests_per_minute: 1_000_000, user_concurrency: 8, source_concurrency: 32, queue_wait_ms: 5000 } })), 'neburyx.yaml');

let postgres: TestPostgres;
const stores: AuditStore[] = [];
const figures: Record<string, unknown> = {};

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
  const folder = process.env['NEBURYX_MEASURE_RECORD_DIR'];
  if (folder !== undefined && folder !== '') writeMeasureRecord(folder, 'audit-durable-read-measure.json', figures);
});

type Mode = 'queued' | 'alone' | 'grouped';

async function appOver(mode: Mode, delayMs: number) {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }, SHIPPED);
  expect(migrated.code).toBe(0);
  const store = createAuditStore({ databaseUrl: database.appUrl, poolSize: POOL_SIZE, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined, ...(mode === 'grouped' ? {} : { batchWaitMs: 0, batchMaxRows: 1 }) });
  stores.push(store);
  await store.probe();
  const queue = createAuditQueue({ sinks: [{ name: 'postgres', sink: store.ordinary }], settings: { queueSize: 100_000, retryLimit: 0, retryWaitMs: 10, writeTimeoutMs: 5000 }, logger: { warn: () => undefined } });
  const readAudit: AuditSink = mode === 'queued' ? queue.sink : store.sink;
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), async () => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { status: 'rows' as const, rows: [{ n: plainNode(['Widget'], { widgetId: 'W-1' }, '4:s:W-1') }] };
  }));
  const seams = { ...communitySeams(), audit: queue.sink, readAudit };
  const parts = testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, referenceKeys: TEST_REFERENCE_KEYS });
  return { app, queue, database };
}

async function run(app: Awaited<ReturnType<typeof appOver>>['app'], total: number): Promise<{ readonly latencies: number[]; readonly seconds: number; readonly statuses: Set<number> }> {
  const latencies: number[] = [];
  const statuses = new Set<number>();
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < total) {
        next += 1;
        const at = performance.now();
        const response = await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' });
        latencies.push(performance.now() - at);
        statuses.add(response.statusCode);
      }
    }),
  );
  return { latencies, seconds: (performance.now() - started) / 1000, statuses };
}

const summary = (latencies: readonly number[], seconds: number) => ({ p50Ms: round(percentile(latencies, 0.5)), p95Ms: round(percentile(latencies, 0.95)), p99Ms: round(percentile(latencies, 0.99)), requestsPerSecond: Math.round(latencies.length / seconds) });
const round = (value: number): number => Math.round(value * 100) / 100;

describe('what it costs a read to wait for the stored row of its event', () => {
  it.each(SOURCE_DELAYS_MS)('reports the latency and the throughput of %s ms reads at %s concurrent reads, queued against awaited, and the verdict on the criteria set beforehand', async (delayMs) => {
    const result: Record<string, unknown> = {};
    for (const mode of ['queued', 'alone', 'grouped'] as const) {
      const { app, queue, database } = await appOver(mode, delayMs);
      await run(app, WARM_UP);
      const measured = await run(app, REQUESTS);
      expect([...measured.statuses]).toEqual([200]);
      // the queue writes one event at a time: the reads are answered long before the last event is stored, so the run waits for it before it counts the rows
      await vi.waitFor(() => expect(queue.counts().queued).toBe(0), { timeout: 120_000, interval: 100 });
      await queue.stop(10_000);
      // every event of every read is a row, whichever way it was written
      const [stored] = await rows(database.ownerUrl, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'entity.load'");
      expect(Number(stored?.['n'])).toBe(WARM_UP + REQUESTS);
      // and the event of the index read each of them made for itself
      const [indexRows] = await rows(database.ownerUrl, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'source.schema_indexes'");
      expect(Number(indexRows?.['n'])).toBe(WARM_UP + REQUESTS);
      figures[`${mode}Queue${String(delayMs)}ms`] = queue.counts();
      result[mode] = summary(measured.latencies, measured.seconds);
      await app.close();
    }
    const queued = result['queued'] as ReturnType<typeof summary>;
    const alone = result['alone'] as ReturnType<typeof summary>;
    const durable = result['grouped'] as ReturnType<typeof summary>;
    const p95Ratio = round(durable.p95Ms / queued.p95Ms);
    const throughputLoss = round(1 - durable.requestsPerSecond / queued.requestsPerSecond);
    const pairedMedianIncreaseMs = round(durable.p50Ms - queued.p50Ms);
    figures[`sourceDelay${String(delayMs)}ms`] = { concurrency: CONCURRENCY, requests: REQUESTS, poolSize: POOL_SIZE, ...result, p95Ratio, throughputLoss, pairedMedianIncreaseMs, groupingGain: { requestsPerSecond: round(durable.requestsPerSecond / alone.requestsPerSecond), p95: round(alone.p95Ms / durable.p95Ms) }, criteria: { p95RatioLimit: P95_RATIO_LIMIT, throughputLossLimit: THROUGHPUT_LOSS_LIMIT }, groupCommitConsidered: p95Ratio > P95_RATIO_LIMIT || throughputLoss > THROUGHPUT_LOSS_LIMIT };
  }, 300_000);
});
