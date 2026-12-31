import { generateKeyPairSync } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_RETENTION_SETTING, DEFAULT_AUDIT_RETENTION_DAYS, EVIDENCE_SETTING_NAMES } from '@neburyx/contracts';
import { RETENTION_TASK_NAME, createAuditSealExtension, createRetentionStore, removeExpiredMonths, verifyAuditRange, type RetentionOptions, type RetentionRun } from '@neburyx/ee-audit';
import pg from 'pg';
import { uuidv7 } from '../identity/uuid.js';
import { createLogger } from '../logger.js';
import { rowsInUtc } from './audit-fixtures.js';
import { fixtureFolder, rows } from './database.js';
import type { TestDatabase } from './postgres.js';
import { sealerPool, sealsOf, type StoredSeal } from './seal-fixtures.js';

export const dropStatement = `SELECT public.audit_drop_partition($1::date, $2, $3::bigint, $4, $5, gen_random_uuid(), 'test')::text AS events`;

export async function partitionsOf(database: TestDatabase): Promise<readonly string[]> {
  const found = await rows(database.ownerUrl, `SELECT child.relname AS name FROM pg_inherits AS link JOIN pg_class AS child ON child.oid = link.inhrelid WHERE link.inhparent = 'public.audit_events'::regclass ORDER BY 1`);
  return found.map((row) => String(row['name']));
}

export interface TrailState {
  readonly seals: readonly StoredSeal[];
  readonly partitions: readonly string[];
  readonly events: readonly Record<string, unknown>[];
}

/** Everything a removal could touch: the seals, the partitions and every event. */
export async function stateOfTrail(database: TestDatabase): Promise<TrailState> {
  const events = await rowsInUtc(
    database.ownerUrl,
    `SELECT id::text AS id, at::text AS at, actor_id::text AS actor_id, actor_role, action, result, resource_type, resource_ref, trace_id, detail::text AS detail FROM audit_events ORDER BY at, id`,
  );
  return { seals: await sealsOf(database), partitions: await partitionsOf(database), events };
}

/** The whole days of 24 hours since an instant, on the database's clock. */
export async function wholeDaysSince(database: TestDatabase, instant: string): Promise<number> {
  const [row] = await rows(database.ownerUrl, `SELECT floor(extract(epoch FROM clock_timestamp() - $1::timestamptz) / 86400)::int AS days`, [instant]);
  return Number(row?.['days']);
}

/** Runs the removal as the task does, with the application's own login. */
export async function runRetention(database: TestDatabase, options: { readonly retentionDays: number; readonly pool?: Pick<pg.Pool, 'connect'>; readonly verify?: RetentionOptions['verify'] }): Promise<RetentionRun> {
  const own = sealerPool(database);
  const pool = options.pool ?? own;
  try {
    return await removeExpiredMonths(createRetentionStore(pool), {
      retention: () => Promise.resolve({ days: options.retentionDays, origin: 'console' as const }),
      onLeft: () => undefined,
      publicKeys: [],
      verify: options.verify ?? ((range) => verifyAuditRange(pool, range)),
      newId: uuidv7,
      onRemoving: () => undefined,
    });
  } finally {
    await own.end();
  }
}

function signingKeyFile(): string {
  const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const path = join(fixtureFolder({ 'signing.pem': key }), 'signing.pem');
  chmodSync(path, 0o600);
  return path;
}

/** Runs the seal extension's retention task against a database and returns what the application's logger wrote while it did. */
export async function retained(database: TestDatabase, options: { readonly signing?: boolean; readonly env?: Readonly<Record<string, string>> } = {}): Promise<readonly Record<string, unknown>[]> {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({ write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) });
  const extension = createAuditSealExtension();
  // the settings of the seals are all this configuration reads, and the task writes no event through the application's writer
  await extension.configure?.({} as never, { ...options.env, ...(options.signing === true ? { [EVIDENCE_SETTING_NAMES.signingKeyFile]: signingKeyFile() } : {}) }, {} as never);
  const stores = extension.openStores?.({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  try {
    const tasks = extension.maintenanceTasks?.({ audit: {} as never, logger, auditRetention: () => Promise.resolve({ days: Number(options.env?.[AUDIT_RETENTION_SETTING] ?? DEFAULT_AUDIT_RETENTION_DAYS), origin: 'default' }) }) ?? [];
    for (const task of tasks.filter((entry) => entry.name === RETENTION_TASK_NAME)) await task.run();
  } finally {
    await stores?.close();
  }
  return lines;
}
