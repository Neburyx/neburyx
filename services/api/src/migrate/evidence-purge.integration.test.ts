import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createEvidenceExtension, createLocalEvidencePackStore, PurgeRefusedError, purgeExpiredPacks, readPack, warnIfLoginCannotPurge } from '@neburyx/ee-evidence';
import { createSamplePack } from '@neburyx/ee-evidence/testing';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../logger.js';
import { composeProfileExtensions } from '../profile/compose.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loaderOf = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: directory }) });
const NOW = new Date('2026-12-10T12:00:00.000Z');
const OLD = '2026-01-01T00:00:00.000Z';
const RECENT = '2026-12-09T00:00:00.000Z';
const ACTOR = randomUUID();
const INSERT_EVENT = `SELECT public.audit_append($1, $2, 'system', $3, $4, $5, NULL, $6, $7, 'purge', NULL)`;

let postgres: TestPostgres;
const folders: string[] = [];
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

const migrateOn = (database: TestDatabase, directory = PREVIEW_MIGRATIONS, appRole = database.appRole) => runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loaderOf(directory) });

async function fresh(): Promise<{ database: TestDatabase; directory: string }> {
  const database = await postgres.newDatabase();
  const result = await migrateOn(database);
  expect([result.code, result.stderr]).toEqual([0, '']);
  const directory = await mkdtemp(join(tmpdir(), 'evidence-purge-'));
  folders.push(directory);
  return { database, directory };
}

async function store(database: TestDatabase, directory: string, packId: string, createdAtUtc: string, sourceId = 'alpha', investigationId = 'inv-1') {
  const sample = await createSamplePack();
  const pool = testPool(database.appUrl);
  try {
    await createLocalEvidencePackStore({ directory, db: pool }).append({ packId, investigationId, sourceId, createdBy: 'person-1', createdAtUtc, sha256: sample.sha256, sourceIdentityHash: 'c'.repeat(64), policyVersion: '7' }, [sample.bytes]);
  } finally {
    await pool.end();
  }
  return sample;
}

const sinkOf = (events: AuditEvent[], overrides: Partial<{ result: string; resourceRef: string; sourceId: string; fail: boolean }> = {}): AuditSink => ({
  record: async (event, options) => {
    events.push(event);
    if (overrides.fail === true) throw new Error('audit store down');
    await options?.transaction?.query(INSERT_EVENT, [randomUUID(), ACTOR, event.action, overrides.result ?? event.result, overrides.sourceId ?? event.sourceId, event.resourceType, overrides.resourceRef ?? event.resourceRef]);
  },
});

const logger = { warn: () => undefined, info: () => undefined };
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
const count = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM evidence_packs'))[0]?.['n']);
const eventCount = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM audit_events WHERE action = 'evidence.pack.purge'`))[0]?.['n']);

async function inTransaction(url: string, body: (client: pg.Client) => Promise<void>): Promise<string> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    await body(client);
    await client.query('COMMIT');
    return 'committed';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return error instanceof Error ? error.message : 'refused';
  } finally {
    await client.end();
  }
}

describe('the audited purge of an evidence pack', () => {
  it('refuses to the application login and the owner every direct update, delete and truncate, with any setting set, and every unaudited call of the function', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    for (const url of [database.appUrl, database.ownerUrl]) {
      expect(await attempt(url, `UPDATE evidence_packs SET size_bytes = 1`)).toMatch(/permission denied|never changed or removed/);
      expect(await attempt(url, `DELETE FROM evidence_packs`)).toMatch(/permission denied|never changed or removed/);
      expect(await attempt(url, `TRUNCATE evidence_packs`)).toMatch(/permission denied|never changed or removed/);
    }
    expect(await inTransaction(database.ownerUrl, async (client) => void (await client.query(`SELECT set_config('neburyx.evidence_purge', 'pack-1', true)`), await client.query(`DELETE FROM evidence_packs`)))).toMatch(/never changed or removed/);
    expect(await attempt(database.ownerUrl, `TRUNCATE evidence_packs`)).toMatch(/never changed or removed/);
    expect(await attempt(database.appUrl, `SELECT * FROM evidence_packs_purge('pack-1', now())`)).toMatch(/never changed or removed/);
    expect(await count(database)).toBe(1);
  });

  it('refuses a call whose event is missing, written earlier, for another pack or source, or not a success', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    await store(database, directory, 'pack-2', OLD);
    const write = (client: pg.Client, pack: string, source: string, result = 'success') => client.query(INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', result, source, 'evidence_pack', pack]);
    await rows(database.appUrl, INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', 'success', 'alpha', 'evidence_pack', 'pack-1']);
    for (const body of [
      async (client: pg.Client) => void (await write(client, 'pack-2', 'alpha')),
      async (client: pg.Client) => void (await write(client, 'pack-1', 'beta')),
      async (client: pg.Client) => void (await write(client, 'pack-1', 'alpha', 'failed')),
    ]) {
      expect(await inTransaction(database.appUrl, async (client) => (await body(client), void (await client.query(`SELECT * FROM evidence_packs_purge('pack-1', now())`))))).toMatch(/never changed or removed/);
    }
    expect(await count(database)).toBe(2);
  });

  it('lets the application login claim an expired pack, write the event and delete it in one transaction, and then refuses a plain delete', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    await store(database, directory, 'pack-2', OLD);
    expect(await inTransaction(database.appUrl, async (client) => {
      expect((await client.query(`SELECT * FROM evidence_packs_claim('pack-1', now())`)).rowCount).toBe(1);
      expect((await client.query(`SELECT * FROM evidence_packs_claim('pack-1', '2025-01-01')`)).rowCount).toBe(0);
      expect((await client.query(`SELECT * FROM evidence_packs_claim('missing', now())`)).rowCount).toBe(0);
      expect(await count(database)).toBe(2);
      await client.query(INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', 'success', 'alpha', 'evidence_pack', 'pack-1']);
      expect((await client.query(`SELECT * FROM evidence_packs_purge('pack-1', now())`)).rowCount).toBe(1);
      await client.query(`SAVEPOINT plain`);
      await expect(client.query(`DELETE FROM evidence_packs WHERE pack_id = 'pack-2'`)).rejects.toThrow(/permission denied/);
      await client.query(`ROLLBACK TO SAVEPOINT plain`);
    })).toBe('committed');
    expect(await count(database)).toBe(1);
    expect(await attempt(database.appUrl, `DELETE FROM evidence_packs`)).toMatch(/permission denied/);
    expect(await attempt(database.ownerUrl, `DELETE FROM evidence_packs`)).toMatch(/never changed or removed/);
  });

  it('does not let a second claim take a row that a first holds', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    const first = new pg.Client({ connectionString: database.appUrl });
    await first.connect();
    try {
      await first.query('BEGIN');
      expect((await first.query(`SELECT * FROM evidence_packs_claim('pack-1', now())`)).rowCount).toBe(1);
      expect(await inTransaction(database.appUrl, async (client) => expect((await client.query(`SELECT * FROM evidence_packs_claim('pack-1', now())`)).rowCount).toBe(0))).toBe('committed');
    } finally {
      await first.query('ROLLBACK');
      await first.end();
    }
  });

  it('refuses a lookalike function owned by another role that holds DELETE, and one owned by the owner that writes no event, and a member that sets the owner role', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    const other = `other_${randomUUID().slice(0, 8)}`;
    const member = `member_${randomUUID().slice(0, 8)}`;
    const owner = String((await rows(database.ownerUrl, 'SELECT current_user AS name'))[0]?.['name']);
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE ${other}; CREATE ROLE ${member} LOGIN PASSWORD 'member'; GRANT ${owner} TO ${member}; GRANT USAGE, CREATE ON SCHEMA public TO ${other}; GRANT SELECT, DELETE ON evidence_packs TO ${other}; GRANT ${other} TO ${database.appRole}`);
      await admin.query(`SET ROLE ${other}; CREATE FUNCTION public.lookalike() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ DELETE FROM public.evidence_packs $$; GRANT EXECUTE ON FUNCTION public.lookalike() TO ${database.appRole}; RESET ROLE`);
      await admin.query(`SET ROLE ${owner}; CREATE FUNCTION public.owned_lookalike() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ DELETE FROM public.evidence_packs $$; GRANT EXECUTE ON FUNCTION public.owned_lookalike() TO ${database.appRole}; RESET ROLE`);
    } finally {
      await admin.end();
    }
    expect(await attempt(database.appUrl, 'SELECT public.lookalike()')).toMatch(/never changed or removed/);
    expect(await attempt(database.appUrl, 'SELECT public.owned_lookalike()')).toMatch(/never changed or removed/);
    const memberUrl = database.ownerUrl.replace(/\/\/[^:]+:[^@]+@/, `//${member}:member@`);
    expect(await inTransaction(memberUrl, async (client) => void (await client.query(`SET ROLE ${owner}`), await client.query('DELETE FROM evidence_packs')))).toMatch(/never changed or removed/);
    expect(await count(database)).toBe(1);
  });

  it('refuses the purge before any audit call, and keeps every pack, for a login that is the owner or belongs to the owner role', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    const events: AuditEvent[] = [];
    const pool = testPool(database.ownerUrl);
    try {
      await expect(purgeExpiredPacks({ pool, audit: sinkOf(events), directory, logger, now: () => NOW }, 30)).rejects.toBeInstanceOf(PurgeRefusedError);
    } finally {
      await pool.end();
    }
    expect(events).toEqual([]);
    expect(await count(database)).toBe(1);
    expect(await exists(join(directory, 'pack-1.zip'))).toBe(true);
  });

  it('warns once for a login that owns the table and not for the application login', async () => {
    const { database } = await fresh();
    const warnings: string[] = [];
    const logger = { warn: (fields: Readonly<Record<string, unknown>>) => warnings.push(String(fields['event'])) };
    const owner = testPool(database.ownerUrl);
    const app = testPool(database.appUrl);
    try {
      await warnIfLoginCannotPurge(app, logger);
      expect(warnings).toEqual([]);
      await warnIfLoginCannotPurge(owner, logger);
      expect(warnings).toEqual(['evidence_pack.purge_unavailable']);
    } finally {
      await owner.end();
      await app.end();
    }
  });

  it('has the functions with a pinned search path, executable by the application role and no unrelated role, with or without INSERT on the table', async () => {
    const { database } = await fresh();
    const unrelated = `unrelated_${randomUUID().slice(0, 8)}`;
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE ${unrelated}; GRANT INSERT, SELECT ON evidence_packs TO ${unrelated}`);
      for (const signature of ['evidence_packs_claim(text, timestamptz)', 'evidence_packs_purge(text, timestamptz)']) {
        const found = (await admin.query(`SELECT proconfig, prosecdef, has_function_privilege($2, oid, 'EXECUTE') AS app, has_function_privilege($3, oid, 'EXECUTE') AS other, has_function_privilege('public', oid, 'EXECUTE') AS everyone FROM pg_proc WHERE oid = to_regprocedure($1)`, [`public.${signature}`, database.appRole, unrelated])).rows[0];
        expect(found).toMatchObject({ proconfig: ['search_path=pg_catalog, pg_temp'], prosecdef: true, app: true, other: false, everyone: false });
      }
    } finally {
      await admin.end();
    }
  });

  it('removes an expired pack with its event committed first, keeps one inside the period byte for byte, and keeps the manifest values', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', OLD);
    const kept = await store(database, directory, 'pack-new', RECENT);
    const events: AuditEvent[] = [];
    const pool = testPool(database.appUrl);
    try {
      expect(await purgeExpiredPacks({ pool, audit: sinkOf(events), directory, logger, now: () => NOW }, 30)).toEqual({ purged: 1, unmatched: 0 });
    } finally {
      await pool.end();
    }
    expect(events).toHaveLength(1);
    expect(await rows(database.ownerUrl, 'SELECT pack_id FROM evidence_packs')).toEqual([{ pack_id: 'pack-new' }]);
    expect(await rows(database.ownerUrl, `SELECT actor_role, result, source_id, resource_type, resource_ref FROM audit_events WHERE action = 'evidence.pack.purge'`)).toEqual([{ actor_role: 'system', result: 'success', source_id: 'alpha', resource_type: 'evidence_pack', resource_ref: 'pack-old' }]);
    expect(await exists(join(directory, 'pack-old.zip'))).toBe(false);
    const bytes = await readFile(join(directory, 'pack-new.zip'));
    expect(bytes.equals(Buffer.from(kept.bytes))).toBe(true);
    const manifest = JSON.parse(Buffer.from(readPack(bytes).files.find((file) => file.name === 'manifest.json')?.bytes ?? '').toString()) as { retention: unknown };
    expect(manifest.retention).toEqual({ class: 'customer-default', legalHold: false });
  });

  it('keeps the record and the file when the audit write fails, and the event when nothing was removed', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', OLD);
    const pool = testPool(database.appUrl);
    try {
      await expect(purgeExpiredPacks({ pool, audit: sinkOf([], { fail: true }), directory, logger, now: () => NOW }, 30)).rejects.toThrow('audit store down');
      expect(await count(database)).toBe(1);
      expect(await eventCount(database)).toBe(0);
      await expect(purgeExpiredPacks({ pool, audit: sinkOf([], { sourceId: 'beta' }), directory, logger, now: () => NOW }, 30)).rejects.toThrow(/never changed or removed/);
    } finally {
      await pool.end();
    }
    expect(await count(database)).toBe(1);
    expect(await eventCount(database)).toBe(0);
    expect(await exists(join(directory, 'pack-old.zip'))).toBe(true);
  });

  it('leaves a record whose file does not match and writes no event for it', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    await rows(database.appUrl, `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key) VALUES ('pack-2', 'inv-1', 'alpha', 'person-1', '${OLD}', 10, '${'a'.repeat(64)}', 'pack-1.zip')`);
    const pool = testPool(database.appUrl);
    try {
      expect(await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30)).toEqual({ purged: 1, unmatched: 1 });
    } finally {
      await pool.end();
    }
    expect(await rows(database.ownerUrl, 'SELECT pack_id FROM evidence_packs')).toEqual([{ pack_id: 'pack-2' }]);
    expect(await eventCount(database)).toBe(1);
  });

  it('applies over a database that holds 0022 and rows, leaves the rows, and a second run changes nothing', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'evidence-purge-migrations-'));
    for (const name of readdirSync(PREVIEW_MIGRATIONS).filter((file) => file.endsWith('.sql') && file < '0023')) copyFileSync(join(PREVIEW_MIGRATIONS, name), join(folder, name));
    const database = await postgres.newDatabase();
    expect((await migrateOn(database, folder)).code).toBe(0);
    await rows(database.appUrl, `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key) VALUES ('pack-1', 'inv-1', 'alpha', 'person-1', '${OLD}', 10, '${'a'.repeat(64)}', 'pack-1.zip')`);
    expect((await migrateOn(database)).code).toBe(0);
    expect((await migrateOn(database)).code).toBe(0);
    expect(await rows(database.ownerUrl, 'SELECT pack_id, size_bytes FROM evidence_packs')).toEqual([{ pack_id: 'pack-1', size_bytes: '10' }]);
    expect(await attempt(database.appUrl, `SELECT * FROM evidence_packs_claim('pack-1', now())`)).toBe('allowed');
    await rm(folder, { recursive: true, force: true });
  });

  it('leaves no event and keeps the record and the file when a step fails after the event was inserted and before the commit', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', OLD);
    const failing: AuditSink = { record: async (event, options) => (await sinkOf([]).record(event, options), Promise.reject(new Error('stopped before the commit'))) };
    const pool = testPool(database.appUrl);
    try {
      await expect(purgeExpiredPacks({ pool, audit: failing, directory, logger, now: () => NOW }, 30)).rejects.toThrow('stopped before the commit');
    } finally {
      await pool.end();
    }
    expect(await eventCount(database)).toBe(0);
    expect(await count(database)).toBe(1);
    expect(await exists(join(directory, 'pack-old.zip'))).toBe(true);
  });

  it('writes one event and removes the record once when two purges run at the same moment over the same expired pack', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', OLD);
    const first = testPool(database.appUrl);
    const second = testPool(database.appUrl);
    try {
      const events: AuditEvent[] = [];
      const results = await Promise.all([first, second].map((pool) => purgeExpiredPacks({ pool, audit: sinkOf(events), directory, logger, now: () => NOW }, 30)));
      expect(results.reduce((total, result) => total + result.purged, 0)).toBe(1);
      expect(events).toHaveLength(1);
    } finally {
      await first.end();
      await second.end();
    }
    expect(await eventCount(database)).toBe(1);
    expect(await count(database)).toBe(0);
    expect(await exists(join(directory, 'pack-old.zip'))).toBe(false);
  });

  it('after a failure removing the file post-commit, a later run writes no second event, leaves the file, and the pack reads as absent', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', OLD);
    const pool = testPool(database.appUrl);
    try {
      await chmod(directory, 0o500);
      try {
        const failure = await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30).catch((error: unknown) => error);
        expect(String((failure as Error).message)).not.toMatch(/pack-old/);
      } finally {
        await chmod(directory, 0o700);
      }
      expect(await count(database)).toBe(0);
      expect(await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30)).toEqual({ purged: 0, unmatched: 0 });
      expect(await createLocalEvidencePackStore({ directory, db: pool }).read('pack-old')).toBeUndefined();
    } finally {
      await pool.end();
    }
    expect(await eventCount(database)).toBe(1);
    expect(await exists(join(directory, 'pack-old.zip'))).toBe(true);
  });

  it('keeps a symlink at the canonical name and its target, the record and the event count', async () => {
    const { database, directory } = await fresh();
    const sample = await store(database, directory, 'pack-1', OLD);
    await rm(join(directory, 'pack-1.zip'));
    await writeFile(join(directory, 'target.bin'), sample.bytes);
    await symlink(join(directory, 'target.bin'), join(directory, 'pack-1.zip'));
    const pool = testPool(database.appUrl);
    try {
      expect(await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30)).toEqual({ purged: 0, unmatched: 1 });
    } finally {
      await pool.end();
    }
    expect(await count(database)).toBe(1);
    expect(await eventCount(database)).toBe(0);
    expect(await exists(join(directory, 'target.bin'))).toBe(true);
    expect((await stat(join(directory, 'pack-1.zip'))).isFile()).toBe(true);
  });

  it('keeps a pack created exactly at the cutoff and removes one created a millisecond before it', async () => {
    const { database, directory } = await fresh();
    const cutoff = NOW.getTime() - 30 * 86_400_000;
    await store(database, directory, 'pack-at', new Date(cutoff).toISOString());
    await store(database, directory, 'pack-before', new Date(cutoff - 1).toISOString());
    const pool = testPool(database.appUrl);
    try {
      expect(await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30)).toEqual({ purged: 1, unmatched: 0 });
    } finally {
      await pool.end();
    }
    expect(await rows(database.ownerUrl, 'SELECT pack_id FROM evidence_packs')).toEqual([{ pack_id: 'pack-at' }]);
  });

  it('makes progress past a full page of unmatched records with microsecond timestamps, and purges the eligible pack after them', async () => {
    const { database, directory } = await fresh();
    for (let index = 0; index < 101; index += 1) {
      await rows(database.appUrl, `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key) VALUES ($1, 'inv-1', 'alpha', 'person-1', $2::timestamptz, 10, $3, $4)`, [`pack-${String(index).padStart(3, '0')}`, `2026-01-01 00:00:00.${String(index + 1).padStart(6, '0')}+00`, 'a'.repeat(64), `pack-${String(index).padStart(3, '0')}.zip`]);
    }
    await store(database, directory, 'pack-zzz', '2026-02-01T00:00:00.000Z');
    const pool = testPool(database.appUrl);
    try {
      expect(await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30)).toEqual({ purged: 1, unmatched: 101 });
    } finally {
      await pool.end();
    }
    expect(await count(database)).toBe(101);
  });

  it('reads a retained pack through the store after a purge of another', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', OLD);
    const kept = await store(database, directory, 'pack-new', RECENT);
    const pool = testPool(database.appUrl);
    try {
      await purgeExpiredPacks({ pool, audit: sinkOf([]), directory, logger, now: () => NOW }, 30);
      const read = await createLocalEvidencePackStore({ directory, db: pool }).read('pack-new');
      expect(read?.record.sha256).toBe(kept.sha256);
      expect(await createLocalEvidencePackStore({ directory, db: pool }).read('pack-old')).toBeUndefined();
    } finally {
      await pool.end();
    }
  });

  it('refuses a plain delete after a no-op claim and a purge of another pack, and after a refused purge on the same connection', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    await store(database, directory, 'pack-2', OLD);
    const client = new pg.Client({ connectionString: database.appUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(`SELECT * FROM evidence_packs_purge('pack-1', now())`)).rejects.toThrow(/never changed or removed/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SELECT * FROM evidence_packs_claim('missing', now())`);
      await client.query(INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', 'success', 'alpha', 'evidence_pack', 'pack-1']);
      await client.query(`SELECT * FROM evidence_packs_purge('pack-1', now())`);
      await client.query('SAVEPOINT plain');
      await expect(client.query(`DELETE FROM evidence_packs WHERE pack_id = 'pack-2'`)).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK TO SAVEPOINT plain');
      await client.query('COMMIT');
    } finally {
      await client.end();
    }
    expect(await rows(database.ownerUrl, 'SELECT pack_id FROM evidence_packs')).toEqual([{ pack_id: 'pack-2' }]);
  });

  it('refuses the owner a direct delete even with a matching event in the same transaction, and refuses an event of another resource type', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    expect(await inTransaction(database.ownerUrl, async (client) => {
      await client.query(INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', 'success', 'alpha', 'evidence_pack', 'pack-1']);
      await client.query('DELETE FROM evidence_packs');
    })).toMatch(/never changed or removed/);
    expect(await inTransaction(database.appUrl, async (client) => {
      await client.query(INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', 'success', 'alpha', 'investigation', 'pack-1']);
      await client.query(`SELECT * FROM evidence_packs_purge('pack-1', now())`);
    })).toMatch(/never changed or removed/);
    expect(await count(database)).toBe(1);
  });

  it('refuses a lookalike owned by another role even when a matching event is written in the same transaction', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    const other = `other_${randomUUID().slice(0, 8)}`;
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE ${other}; GRANT USAGE, CREATE ON SCHEMA public TO ${other}; GRANT SELECT, DELETE ON evidence_packs TO ${other}; GRANT ${other} TO ${database.appRole}`);
      await admin.query(`SET ROLE ${other}; CREATE FUNCTION public.lookalike() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ DELETE FROM public.evidence_packs $$; GRANT EXECUTE ON FUNCTION public.lookalike() TO ${database.appRole}; RESET ROLE`);
    } finally {
      await admin.end();
    }
    expect(await inTransaction(database.appUrl, async (client) => {
      await client.query(INSERT_EVENT, [randomUUID(), ACTOR, 'evidence.pack.purge', 'success', 'alpha', 'evidence_pack', 'pack-1']);
      await client.query('SELECT public.lookalike()');
    })).toMatch(/never changed or removed/);
    expect(await count(database)).toBe(1);
  });

  it('refuses the purge for a login that is a member of the owner role, before any audit call', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    const member = `member_${randomUUID().slice(0, 8)}`;
    const owner = String((await rows(database.ownerUrl, 'SELECT current_user AS name'))[0]?.['name']);
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE ${member} LOGIN PASSWORD 'member'; GRANT ${owner} TO ${member}`);
    } finally {
      await admin.end();
    }
    const memberUrl = database.ownerUrl.replace(/\/\/[^:]+:[^@]+@/, `//${member}:member@`);
    const events: AuditEvent[] = [];
    const warnings: string[] = [];
    const pool = testPool(memberUrl);
    try {
      await expect(purgeExpiredPacks({ pool, audit: sinkOf(events), directory, logger, now: () => NOW }, 30)).rejects.toBeInstanceOf(PurgeRefusedError);
      await warnIfLoginCannotPurge(pool, { warn: (fields) => warnings.push(String(fields['event'])) });
    } finally {
      await pool.end();
    }
    expect(events).toEqual([]);
    expect(warnings).toEqual(['evidence_pack.purge_unavailable']);
    expect(await count(database)).toBe(1);
  });

  it('looks the event up by pack through an index when the audit history is large', async () => {
    const { database } = await fresh();
    await rows(database.ownerUrl, `INSERT INTO audit_events (id, actor_id, actor_role, action, result, source_id, resource_type, resource_ref, trace_id) SELECT gen_random_uuid(), $1, 'system', 'evidence.pack.purge', 'success', 'alpha', 'evidence_pack', 'old-' || n, 'purge' FROM generate_series(1, 20000) AS n`, [ACTOR]);
    await rows(database.ownerUrl, 'ANALYZE audit_events');
    const plan = (await rows(database.ownerUrl, `EXPLAIN SELECT 1 FROM public.audit_events AS events WHERE events.action = 'evidence.pack.purge' AND events.result = 'success' AND events.resource_type = 'evidence_pack' AND events.resource_ref = 'old-777' AND events.source_id = 'alpha'`)).map((line) => String(Object.values(line)[0])).join('\n');
    // the audit table is partitioned by month: the partition that holds the history is read through the index the parent's index made on it (an empty partition is scanned)
    expect(plan).toMatch(/Index (Only )?Scan using audit_events_y\d{4}m\d{2}_resource_ref_idx/);
  });

  it('leaves the function grants to the current application role only when the role changes', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-1', OLD);
    const next = `App "quoted'; ${randomUUID().slice(0, 8)}`;
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE ${admin.escapeIdentifier(next)} LOGIN PASSWORD 'next'`);
      expect((await migrateOn(database, PREVIEW_MIGRATIONS, next)).code).toBe(0);
      for (const signature of ['evidence_packs_claim(text, timestamptz)', 'evidence_packs_purge(text, timestamptz)']) {
        const found = (await admin.query(`SELECT has_function_privilege($2, oid, 'EXECUTE') AS next, has_function_privilege($3, oid, 'EXECUTE') AS previous FROM pg_proc WHERE oid = to_regprocedure($1)`, [`public.${signature}`, next, database.appRole])).rows[0];
        expect(found).toMatchObject({ next: true, previous: false });
      }
    } finally {
      await admin.end();
    }
    expect(await count(database)).toBe(1);
  });
});

describe('the purge task through the job runner', () => {
  const WAIT = { timeout: 30_000, interval: 100 };
  const DAY_MS = 86_400_000;

  async function launch(database: TestDatabase, directory: string, options: { url?: string; retention?: number; env?: Record<string, string> } = {}) {
    const keyFolder = await mkdtemp(join(tmpdir(), 'evidence-key-'));
    folders.push(keyFolder);
    const keyFile = join(keyFolder, 'signing.pem');
    writeFileSync(keyFile, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), { mode: 0o600 });
    const config = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ...(options.retention === undefined ? {} : { retention: { evidence_packs_days: options.retention } }) }) }), 'neburyx.yaml');
    const lines: string[] = [];
    const logger = createLogger({ write: (chunk: string) => lines.push(chunk) });
    const evidenceEnv = { NEBURYX_EVIDENCE_SIGNING_KEY_FILE: keyFile, NEBURYX_EVIDENCE_STORE_DIR: directory };
    const { result, stderr } = await startApi(
      { DATABASE_URL: options.url ?? database.appUrl, NEBURYX_CONFIG: config, NEBURYX_AGENT_ENABLED: 'off', ...evidenceEnv, ...options.env },
      undefined,
      { logger, extensionLoader: { load: () => Promise.resolve(composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()])) } },
    );
    if (result.exitCode !== 0) throw new Error(`the API did not start: ${stderr} ${lines.join('').slice(-500)}`);
    return { result, lines };
  }

  it('loads the period from the mapping file, runs the real task once without an override, recovers the same job after the audit store comes back, and keeps the newer pack', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', new Date(Date.now() - 400 * DAY_MS).toISOString());
    await store(database, directory, 'pack-new', new Date(Date.now() - DAY_MS).toISOString());
    const { result, lines } = await launch(database, directory, { retention: 30 });
    try {
      await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);
      await rows(database.ownerUrl, 'SELECT graphile_worker.add_job($1, $2::json)', ['purge-expired-evidence-packs', '{}']);
      await vi.waitFor(() => expect(lines.join('')).toContain('"event":"job.failed"'), WAIT);
      expect(lines.join('')).not.toMatch(/pack-old|pack-new/);
      expect(await count(database)).toBe(2);
      await rows(database.ownerUrl, `GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO ${database.appRole}`);
      await vi.waitFor(async () => expect(await exists(join(directory, 'pack-old.zip'))).toBe(false), WAIT);
      await vi.waitFor(async () => expect(await rows(database.ownerUrl, 'SELECT id FROM graphile_worker.jobs')).toEqual([]), WAIT);
      expect(await count(database)).toBe(1);
      expect(await eventCount(database)).toBe(1);
      expect(await rows(database.ownerUrl, 'SELECT pack_id FROM evidence_packs')).toEqual([{ pack_id: 'pack-new' }]);
      expect(await exists(join(directory, 'pack-new.zip'))).toBe(true);
    } finally {
      await stopApi(result);
    }
  });

  it('names the investigation on the event where its ID is a UUID, and removes the pack whose ID is not', async () => {
    const { database, directory } = await fresh();
    const investigation = randomUUID();
    const old = new Date(Date.now() - 400 * DAY_MS).toISOString();
    await store(database, directory, 'pack-uuid', old, 'alpha', investigation);
    await store(database, directory, 'pack-text', old);
    const { result } = await launch(database, directory, { retention: 30 });
    try {
      await rows(database.ownerUrl, 'SELECT graphile_worker.add_job($1, $2::json)', ['purge-expired-evidence-packs', '{}']);
      await vi.waitFor(async () => expect(await count(database)).toBe(0), WAIT);
      expect(await rows(database.ownerUrl, `SELECT resource_ref, investigation_id FROM audit_events WHERE action = 'evidence.pack.purge' ORDER BY resource_ref`)).toEqual([
        { resource_ref: 'pack-text', investigation_id: null },
        { resource_ref: 'pack-uuid', investigation_id: investigation },
      ]);
    } finally {
      await stopApi(result);
    }
  });

  it('writes no stdout copy of the purge event for a purge that rolls back after its event was inserted', async () => {
    const { database, directory } = await fresh();
    await store(database, directory, 'pack-old', new Date(Date.now() - 400 * DAY_MS).toISOString());
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, ...rest: unknown[]) => {
      written.push(String(chunk));
      const callback = rest.find((value) => typeof value === 'function') as ((error?: Error | null) => void) | undefined;
      callback?.();
      return true;
    }) as typeof process.stdout.write);
    try {
      const { result, lines } = await launch(database, directory, { retention: 30, env: { NEBURYX_AUDIT_SINKS: 'postgres,stdout' } });
      try {
        await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.evidence_packs_purge(text, timestamptz) FROM ${database.appRole}`);
        await rows(database.ownerUrl, 'SELECT graphile_worker.add_job($1, $2::json)', ['purge-expired-evidence-packs', '{}']);
        await vi.waitFor(() => expect(lines.join('')).toContain('"event":"job.failed"'), WAIT);
      } finally {
        // closing drains the audit queues, so a late copy would be captured before the assertion
        await stopApi(result);
      }
      expect(await eventCount(database)).toBe(0);
      expect(written.join('')).not.toContain('evidence.pack.purge');
      expect(await count(database)).toBe(1);
      expect(await exists(join(directory, 'pack-old.zip'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  describe('the start-up warning', () => {
    const owner = (database: TestDatabase): string => database.ownerUrl;

    it.each([
      ['the table owner', owner, 1],
      ['the application login', (database: TestDatabase) => database.appUrl, 0],
    ])('is logged when the login is %s: %i time(s)', async (_name, urlOf, expected) => {
      const { database, directory } = await fresh();
      const { result, lines } = await launch(database, directory, { url: urlOf(database), retention: 30 });
      try {
        expect(lines.join('').split('evidence_pack.purge_unavailable').length - 1).toBe(expected);
      } finally {
        await stopApi(result);
      }
    });

    it('is logged for a member of the owner role', async () => {
      const { database, directory } = await fresh();
      const member = `member_${randomUUID().slice(0, 8)}`;
      const name = String((await rows(database.ownerUrl, 'SELECT current_user AS name'))[0]?.['name']);
      const admin = new pg.Client({ connectionString: database.adminUrl });
      await admin.connect();
      try {
        await admin.query(`CREATE ROLE ${member} LOGIN PASSWORD 'member'; GRANT ${name} TO ${member}; GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO ${member}`);
      } finally {
        await admin.end();
      }
      const memberUrl = database.ownerUrl.replace(/\/\/[^:]+:[^@]+@/, `//${member}:member@`);
      const { result, lines } = await launch(database, directory, { url: memberUrl, retention: 30 });
      try {
        expect(lines.join('').split('evidence_pack.purge_unavailable').length - 1).toBe(1);
      } finally {
        await stopApi(result);
      }
    });

    it('is not logged when no period is set, even under the owner login', async () => {
      const { database, directory } = await fresh();
      const { result, lines } = await launch(database, directory, { url: database.ownerUrl });
      try {
        expect(lines.join('')).not.toContain('evidence_pack.purge_unavailable');
      } finally {
        await stopApi(result);
      }
    });
  });
});
