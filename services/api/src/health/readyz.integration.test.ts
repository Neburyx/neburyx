import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { stringify } from 'yaml';
import type { ExtensionLoader } from '../profile/extension.js';
import type { StartIo } from '../start.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../testing/cli.js';
import { removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { forwardTo, type Forwarder } from '../testing/forwarder.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { signedInDatabase, type SignedIn } from '../testing/signed-in.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';

const WITHIN_MS = 3000;
// no sign-in mode is set here, so no month is ever removed
const OFF = { status: 'off', blockedMonths: null };
const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const scratch: string[] = [];

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
  for (const folder of scratch) rmSync(folder, { recursive: true, force: true });
  removeFixtureFolders();
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
  expect(result.code).toBe(0);
  return database;
}

interface Running {
  readonly database: TestDatabase;
  readonly forwarder: Forwarder;
  readonly secrets: readonly string[];
  readonly call: (url: string) => Promise<{ readonly status: number; readonly body: string; readonly tookMs: number }>;
  readonly stop: () => Promise<void>;
}

// no job runner: these tests cut and mute the connection to Postgres, which the probe is the subject of, and a runner stopping on a connection that is cut has its own tests
async function running(options: { readonly database?: TestDatabase; readonly migrations?: string; readonly env?: Readonly<Record<string, string>>; readonly extra?: Partial<StartIo> } = {}): Promise<Running> {
  const database = options.database ?? (await migrated());
  const forwarder = await forwardTo(database.appUrl);
  const { result } = await startApi({ DATABASE_URL: forwarder.url, ...options.env }, options.migrations, { tasks: [], ...options.extra });
  if (result.exitCode !== 0) throw new Error('the API did not start');
  const upstream = new URL(database.appUrl);
  const via = new URL(forwarder.url);
  return {
    database,
    forwarder,
    secrets: [database.appRole, 'app-password', upstream.port, via.port, upstream.hostname, via.hostname, 'postgres://'],
    async call(url) {
      const started = Date.now();
      const response = await result.app.inject({ method: 'GET', url });
      return { status: response.statusCode, body: response.body, tookMs: Date.now() - started };
    },
    async stop() {
      await stopApi(result);
      await forwarder.stop();
    },
  };
}

function expectNoSecrets(secrets: readonly string[], ...bodies: readonly string[]): void {
  for (const body of bodies) {
    for (const secret of secrets) expect(body).not.toContain(secret);
  }
}

describe('GET /readyz when replies stop on a connection that is already open', () => {
  it('answers 503 within three seconds each time, keeps the migrations unknown after a good ping, closes promptly, and recovers', async () => {
    const api = await running();
    try {
      expect((await api.call('/readyz')).status).toBe(200);
      api.forwarder.muteReplies();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const muted = await api.call('/readyz');
        expect(muted.status).toBe(503);
        expect(muted.tookMs).toBeLessThan(WITHIN_MS);
        expect(JSON.parse(muted.body).status).toBe('not_ready');
      }
      await api.forwarder.resume();
      const back = await api.call('/readyz');
      expect(back.status).toBe(200);
      expect(JSON.parse(back.body).checks).toEqual({ database: 'ok', migrations: 'ok', auditAppend: 'ok' });
    } finally {
      const closing = Date.now();
      await api.stop();
      expect(Date.now() - closing).toBeLessThan(WITHIN_MS);
    }
  });
});

describe('closing the API while a probe is stuck on an open connection', () => {
  it('finishes within three seconds because the stuck query is given up', async () => {
    const api = await running();
    try {
      expect((await api.call('/readyz')).status).toBe(200);
      api.forwarder.muteReplies();
      expect((await api.call('/readyz')).status).toBe(503);
    } finally {
      const closing = Date.now();
      await api.stop();
      expect(Date.now() - closing).toBeLessThan(WITHIN_MS);
    }
  });
});

describe('GET /readyz against a real Postgres', () => {
  it('answers 200 ready while Postgres is reachable', async () => {
    const api = await running();
    try {
      const ready = await api.call('/readyz');
      expect(ready.status).toBe(200);
      expect(JSON.parse(ready.body)).toEqual({ status: 'ready', checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 }, auditPartitions: { usable: 3, status: 'ok' }, auditRetention: OFF });
      expectNoSecrets(api.secrets, ready.body, (await api.call('/healthz')).body);
    } finally {
      await api.stop();
    }
  });

  it('answers 503 unreachable within three seconds once Postgres stops accepting connections, keeps /healthz at 200, and recovers', async () => {
    const api = await running();
    try {
      await api.forwarder.stop();
      const down = await api.call('/readyz');
      expect(down.status).toBe(503);
      expect(down.tookMs).toBeLessThan(WITHIN_MS);
      expect(JSON.parse(down.body)).toEqual({ status: 'not_ready', checks: { database: 'unreachable', migrations: 'unknown', auditAppend: 'unknown' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 }, auditPartitions: { usable: null, status: 'unknown' }, auditRetention: OFF });
      const alive = await api.call('/healthz');
      expect(alive.status).toBe(200);
      expectNoSecrets(api.secrets, down.body, alive.body);

      await api.forwarder.resume();
      const back = await api.call('/readyz');
      expect(back.status).toBe(200);
      expect(JSON.parse(back.body)).toEqual({ status: 'ready', checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 }, auditPartitions: { usable: 3, status: 'ok' }, auditRetention: OFF });
    } finally {
      await api.stop();
    }
  });

  it('answers 503 unreachable within three seconds, three times in a row, while Postgres accepts connections and never answers, then recovers', async () => {
    const api = await running();
    try {
      await api.forwarder.stall();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const stalled = await api.call('/readyz');
        expect(stalled.status).toBe(503);
        expect(stalled.tookMs).toBeLessThan(WITHIN_MS);
        expect(JSON.parse(stalled.body)).toEqual({ status: 'not_ready', checks: { database: 'unreachable', migrations: 'unknown', auditAppend: 'unknown' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 }, auditPartitions: { usable: null, status: 'unknown' }, auditRetention: OFF });
        expectNoSecrets(api.secrets, stalled.body);
      }
      await api.forwarder.resume();
      expect((await api.call('/readyz')).status).toBe(200);
    } finally {
      await api.stop();
    }
  });
});

const SEAL_AHEAD = `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, signature, sealed_at) VALUES (1, now(), now() + interval '1 hour', 0, '\\x00', '\\x00', '\\x01', NULL, now())`;

describe('the audit store in /readyz', () => {
  const readyz = async (api: Running) => {
    const answer = await api.call('/readyz');
    return { status: answer.status, body: answer.body, json: JSON.parse(answer.body) as { status: string; checks: Record<string, string>; auditPartitions: { usable: number | null; status: string } } };
  };
  const partitionsOf = async (database: TestDatabase) =>
    (await rows(database.ownerUrl, `SELECT inhrelid::regclass::text AS name FROM pg_inherits WHERE inhparent = 'audit_events'::regclass ORDER BY 1`)).map((row) => String(row['name']));

  it('says the audit store takes events and keeps three usable partitions on a normal installation', async () => {
    const api = await running();
    try {
      const answer = await readyz(api);
      expect(answer.status).toBe(200);
      expect(answer.json.checks['auditAppend']).toBe('ok');
      expect(answer.json.auditPartitions).toEqual({ usable: 3, status: 'ok' });
      expectNoSecrets([...api.secrets, 'audit_seals', 'audit_events', 'audit_append'], answer.body);
    } finally {
      await api.stop();
    }
  });

  it('is not ready while a seal is ahead of the clock, and ready again once it is gone', async () => {
    const api = await running();
    try {
      await rows(api.database.ownerUrl, SEAL_AHEAD);
      const stuck = await readyz(api);
      expect([stuck.status, stuck.json.status, stuck.json.checks['auditAppend']]).toEqual([503, 'not_ready', 'rejecting']);
      expect(stuck.json.auditPartitions).toEqual({ usable: 3, status: 'ok' });
      await rows(api.database.ownerUrl, 'DELETE FROM audit_seals');
      expect((await readyz(api)).status).toBe(200);
    } finally {
      await api.stop();
    }
  });

  it('stays ready and says low when one usable partition is left, and is not ready when the current month has none', async () => {
    const api = await running();
    try {
      const [current, ...ahead] = (await partitionsOf(api.database)).filter((name) => name >= `audit_events_y${new Date().getUTCFullYear()}m${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`);
      expect(ahead).toHaveLength(2);
      await rows(api.database.ownerUrl, `DROP TABLE ${ahead[1]}`);
      const low = await readyz(api);
      expect([low.status, low.json.checks['auditAppend'], low.json.auditPartitions]).toEqual([200, 'ok', { usable: 2, status: 'ok' }]);
      await rows(api.database.ownerUrl, `DROP TABLE ${ahead[0]}`);
      const one = await readyz(api);
      expect([one.status, one.json.checks['auditAppend'], one.json.auditPartitions]).toEqual([200, 'ok', { usable: 1, status: 'low' }]);
      await rows(api.database.ownerUrl, `DROP TABLE ${current}`);
      const none = await readyz(api);
      expect([none.status, none.json.checks['auditAppend'], none.json.auditPartitions]).toEqual([503, 'rejecting', { usable: 0, status: 'low' }]);
    } finally {
      await api.stop();
    }
  });

  it('answers within the limit with the audit store unknown while the seals table cannot be read, and ready once it can', async () => {
    const api = await running();
    const holder = new pg.Client({ connectionString: api.database.ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE audit_seals IN ACCESS EXCLUSIVE MODE');
      const blocked = await readyz(api);
      expect(blocked.status).toBe(503);
      expect(blocked.json.checks['auditAppend']).toBe('unknown');
      expect(blocked.json.auditPartitions).toEqual({ usable: null, status: 'unknown' });
      await holder.query('COMMIT');
      await vi.waitFor(async () => expect((await api.call('/readyz')).status).toBe(200), { timeout: 10_000, interval: 200 });
    } finally {
      await holder.end();
      await api.stop();
    }
  });
});

describe('the audit retention in /readyz where a sign-in mode is set', () => {
  const record = (database: TestDatabase, blocked: number) =>
    rows(database.appUrl, `INSERT INTO audit_retention_state (run_id, started_at, completed_at, blocked_months) VALUES (gen_random_uuid(), now(), now(), $1) ON CONFLICT (single) DO UPDATE SET completed_at = now(), blocked_months = excluded.blocked_months`, [blocked]);
  const answerOf = async (api: Running) => {
    const answer = await api.call('/readyz');
    return { status: answer.status, retention: (JSON.parse(answer.body) as { auditRetention: unknown }).auditRetention, tookMs: answer.tookMs };
  };

  /** The application with a sign-in mode, on a new database or on the one given. */
  async function signedIn(on?: SignedIn): Promise<{ readonly api: Running; readonly signed: SignedIn }> {
    const signed = on ?? (await signedInDatabase(postgres));
    return { signed, api: await running({ database: signed.database, env: signed.env, extra: signed.io }) };
  }

  it('says blocked and then ok, the same after a restart, without ever changing the status', async () => {
    const { api: first, signed } = await signedIn();
    try {
      await record(first.database, 2);
      expect(await answerOf(first)).toMatchObject({ status: 200, retention: { status: 'blocked', blockedMonths: 2 } });
    } finally {
      await first.stop();
    }
    const { api: second } = await signedIn(signed);
    try {
      expect(await answerOf(second)).toMatchObject({ status: 200, retention: { status: 'blocked', blockedMonths: 2 } });
      await record(second.database, 0);
      expect(await answerOf(second)).toMatchObject({ status: 200, retention: { status: 'ok', blockedMonths: 0 } });
    } finally {
      await second.stop();
    }
  });

  it('stays ready, within the limit, while the state cannot be read because another transaction holds it, and says unknown', async () => {
    const { api } = await signedIn();
    const holder = new pg.Client({ connectionString: api.database.ownerUrl });
    await holder.connect();
    try {
      await record(api.database, 0);
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE audit_retention_state IN ACCESS EXCLUSIVE MODE');
      for (const answer of [await answerOf(api), ...(await Promise.all([answerOf(api), answerOf(api), answerOf(api)]))]) {
        expect(answer).toMatchObject({ status: 200, retention: { status: 'unknown', blockedMonths: null } });
        expect(answer.tookMs).toBeLessThan(WITHIN_MS);
      }
      await holder.query('COMMIT');
      await vi.waitFor(async () => expect((await answerOf(api)).retention).toEqual({ status: 'ok', blockedMonths: 0 }), { timeout: 10_000, interval: 200 });
    } finally {
      await holder.end();
      await api.stop();
    }
  });
});

function folderWith(files: readonly string[], extra: Readonly<Record<string, string>> = {}): string {
  const folder = mkdtempSync(join(tmpdir(), 'readyz-migrations-'));
  scratch.push(folder);
  for (const file of files) cpSync(join(SHIPPED, file), join(folder, file));
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(folder, name), text);
  return folder;
}

const ALL = ['0001-baseline.sql', '0002-deployment-and-users.sql', '0003-applied-migrations-function.sql'];

describe('the migrations check of /readyz', () => {
  it('is ok when every shipped migration is applied, and no body names a migration or leaks a secret', async () => {
    const api = await running();
    try {
      const ready = await api.call('/readyz');
      expect(ready.status).toBe(200);
      expect(JSON.parse(ready.body).checks).toEqual({ database: 'ok', migrations: 'ok', auditAppend: 'ok' });
      expectNoSecrets([...api.secrets, '0001-baseline', 'kysely'], ready.body);
    } finally {
      await api.stop();
    }
  });

  it('is pending while a shipped file is not applied, with /healthz still 200', async () => {
    const api = await running({ migrations: folderWith(ALL, { '0004-not-applied.sql': 'SELECT 1;' }) });
    try {
      const pending = await api.call('/readyz');
      expect(pending.status).toBe(503);
      expect(JSON.parse(pending.body)).toEqual({ status: 'not_ready', checks: { database: 'ok', migrations: 'pending', auditAppend: 'ok' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 }, auditPartitions: { usable: 3, status: 'ok' }, auditRetention: OFF });
      expect((await api.call('/healthz')).status).toBe(200);
      expectNoSecrets([...api.secrets, '0004-not-applied'], pending.body);
    } finally {
      await api.stop();
    }
  });

  it('is pending while the function behind the check does not exist yet, and ok after migrate has run, without a restart', async () => {
    const database = await postgres.newDatabase();
    const first = folderWith(ALL.slice(0, 2));
    const env = { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole };
    expect((await runInProcess(env, first)).code).toBe(0);
    await rows(database.ownerUrl, readFileSync(join(SHIPPED, '0004-sources.sql'), 'utf8'));
    // the start reads the deployment's reference key, so the column it lives in is there too; migrate makes both again below
    await rows(database.ownerUrl, readFileSync(join(SHIPPED, '0009-reference-key.sql'), 'utf8'));
    // the start refuses a database that cannot take an audit event, so the table the audit writer needs is there too; the migrations that are pending are the others
    // and the start reads the recorded type rules, so their table is there too
    for (const file of ['0023-audit-events.sql', '0035-audit-partitions.sql', '0036-audit-append.sql', '0045-recorded-type-rules.sql']) await rows(database.ownerUrl, readFileSync(join(SHIPPED, file), 'utf8'));
    await rows(database.ownerUrl, `GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO ${database.appRole}`);
    const api = await running({ database });
    try {
      const before = await api.call('/readyz');
      expect(before.status).toBe(503);
      expect(JSON.parse(before.body).checks).toEqual({ database: 'ok', migrations: 'pending', auditAppend: 'ok' });
      await rows(database.ownerUrl, 'DROP TABLE sources');
      await rows(database.ownerUrl, 'DROP TABLE audit_events; DROP TABLE audit_seals; DROP FUNCTION audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb); DROP FUNCTION audit_lock_key(); DROP FUNCTION audit_partition_ensure(date)');
      await rows(database.ownerUrl, 'DROP TRIGGER deployment_reference_key_once ON deployment; DROP FUNCTION deployment_reference_key_is_set_once(); ALTER TABLE deployment DROP COLUMN reference_key');
      const without = await api.call('/readyz');
      expect(without.status).toBe(503);
      expect(JSON.parse(without.body).checks.auditAppend).toBe('unknown');
      expect(JSON.parse(without.body).auditPartitions).toEqual({ usable: null, status: 'unknown' });
      expectNoSecrets(['audit_seals', 'audit_append', 'audit_partition', 'does not exist', 'relation', 'function'], without.body);
      expect((await runCli(['migrate'], env).done).code).toBe(0);
      const after = await api.call('/readyz');
      expect(after.status).toBe(200);
      expect(JSON.parse(after.body).checks).toEqual({ database: 'ok', migrations: 'ok', auditAppend: 'ok' });
    } finally {
      await api.stop();
    }
  });

  it('is ok when the database has applied a migration this image does not ship', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `INSERT INTO kysely_migration (name, timestamp) VALUES ('0099-from-a-newer-image', '2030-01-01T00:00:00.000Z')`);
    const api = await running({ database });
    try {
      expect((await api.call('/readyz')).status).toBe(200);
    } finally {
      await api.stop();
    }
  });

  it('is unknown, within three seconds, while the migration query cannot finish, and ok once it can', async () => {
    const api = await running();
    const holder = new pg.Client({ connectionString: api.database.ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE kysely_migration IN ACCESS EXCLUSIVE MODE');
      const blocked = await api.call('/readyz');
      expect(blocked.status).toBe(503);
      expect(blocked.tookMs).toBeLessThan(WITHIN_MS);
      expect(JSON.parse(blocked.body).checks.migrations).toBe('unknown');
      await holder.query('COMMIT');
      await vi.waitFor(async () => expect((await api.call('/readyz')).status).toBe(200), { timeout: 10_000, interval: 200 });
    } finally {
      await holder.end();
      await api.stop();
    }
  });

  it('is unknown, with the database unreachable, when Postgres has stopped accepting connections', async () => {
    const api = await running();
    try {
      await api.forwarder.stop();
      const down = await api.call('/readyz');
      expect(down.status).toBe(503);
      expect(JSON.parse(down.body).checks).toEqual({ database: 'unreachable', migrations: 'unknown', auditAppend: 'unknown' });
    } finally {
      await api.stop();
    }
  });
});

describe('the migrations check of /readyz with the preview migrations', () => {
  const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
  const previewFile = join(mkdtempSync(join(tmpdir(), 'readyz-preview-')), 'neburyx.yaml');
  writeFileSync(previewFile, stringify({ sources: [], ai: { preview: true } }));
  scratch.push(join(previewFile, '..'));
  const loaderFor = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: directory }) });
  const previewOn = { NEBURYX_CONFIG: previewFile, NEBURYX_PROFILE: 'enterprise' };

  async function migratedWithPreview(directory: string): Promise<TestDatabase> {
    const database = await postgres.newDatabase();
    const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, ...previewOn }, SHIPPED, { extensionLoader: loaderFor(directory) });
    expect(result.code, result.stderr).toBe(0);
    return database;
  }

  const checksOf = async (api: Running) => {
    const answer = await api.call('/readyz');
    return { status: answer.status, body: answer.body, migrations: JSON.parse(answer.body).checks.migrations as string };
  };

  it('is ok when the preview is on and every shipped preview migration is applied', async () => {
    const api = await running({ database: await migratedWithPreview(PREVIEW_MIGRATIONS), env: previewOn, extra: { extensionLoader: loaderFor(PREVIEW_MIGRATIONS) } });
    try {
      const ready = await checksOf(api);
      expect([ready.status, ready.migrations]).toEqual([200, 'ok']);
    } finally {
      await api.stop();
    }
  });

  it('is pending when the preview is on and the preview migrations never ran, with no migration name in the body', async () => {
    const api = await running({ env: previewOn, extra: { extensionLoader: loaderFor(PREVIEW_MIGRATIONS) } });
    try {
      const ready = await checksOf(api);
      expect([ready.status, ready.migrations]).toEqual([503, 'pending']);
      expectNoSecrets(['0001-audit-events', '0002-ask-runs', 'kysely'], ready.body);
    } finally {
      await api.stop();
    }
  });

  it('is pending when one of the shipped preview migrations is not applied', async () => {
    const applied = await migratedWithPreview(PREVIEW_MIGRATIONS);
    const shipped = mkdtempSync(join(tmpdir(), 'readyz-preview-shipped-'));
    scratch.push(shipped);
    cpSync(PREVIEW_MIGRATIONS, shipped, { recursive: true });
    writeFileSync(join(shipped, '0003-not-applied.sql'), 'SELECT 1;');
    const api = await running({ database: applied, env: previewOn, extra: { extensionLoader: loaderFor(shipped) } });
    try {
      expect((await checksOf(api)).migrations).toBe('pending');
    } finally {
      await api.stop();
    }
  });

  it('ignores the preview migrations when the preview is off, whether the database holds them or not', async () => {
    for (const database of [await migratedWithPreview(PREVIEW_MIGRATIONS), undefined]) {
      const api = await running(database === undefined ? {} : { database });
      try {
        const ready = await checksOf(api);
        expect([ready.status, ready.migrations]).toEqual([200, 'ok']);
      } finally {
        await api.stop();
      }
    }
  });
});
