import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { grantAccess, revokeAccess } from '@neburyx/ee-policy/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createAppStore } from '../app-store.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { runExtensionCommand } from '../profile/extension-command.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { PUBLIC_ORIGIN } from '../testing/sign-in-browser.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const SIGN_IN = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const ALICE = '0192f000-0000-7000-8000-000000000001';
const folder = mkdtempSync(join(tmpdir(), 'grant-commands-'));
const MAPPING = join(folder, 'neburyx.yaml');
const COMMUNITY_MAPPING = join(folder, 'community.yaml');
let postgres: TestPostgres;

beforeAll(async () => {
  writeFileSync(MAPPING, stringify({ sources: [], auth: { ...USER_BASED, organization: 'Example Organization' }, server: { public_url: PUBLIC_ORIGIN } }));
  writeFileSync(COMMUNITY_MAPPING, 'sources: []\n');
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

async function installed(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: MAPPING }, SHIPPED, SIGN_IN);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize('user_based');
  } finally {
    await store.close();
  }
  await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES ($1, 'local', 'alice', 'alice', 'Alice', 'viewer')", [ALICE]);
  await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, login_name, display_name, role, status) VALUES (gen_random_uuid(), 'local', 'old', 'old', 'Old', 'viewer', 'disabled')");
  await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('0192f000-0000-7000-8000-000000000003', 'https://idp.example.test', 'sso-person', 'Sso Person', NULL)");
  for (const id of ['alpha', 'beta']) {
    await rows(database.ownerUrl, "INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ($1, $1, 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')", [id]);
  }
  await rows(database.ownerUrl, "INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash, removed_at) VALUES ('gone', 'gone', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i', now())");
  return database;
}

async function neburyx(database: TestDatabase, ...args: readonly string[]) {
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: MAPPING, ...TOTP_ENVIRONMENT };
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const code = await runExtensionCommand(args, env, io, SIGN_IN.extensionLoader);
  return { code, stdout, stderr };
}

const grantsOf = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT user_id, source_id, view_sensitive FROM source_grants ORDER BY source_id');
const versionOf = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT grants_version FROM users WHERE id = $1', [ALICE]))[0]?.['grants_version']);
const events = (database: TestDatabase) => rows(database.ownerUrl, "SELECT action, actor_role, resource_type, resource_ref, source_id, result FROM audit_events WHERE action = 'admin.grants.update' ORDER BY at, id");

describe('neburyx grant', () => {
  it('stores the grant, raises the version and records one event, for a person named by sign-in name or by id', async () => {
    const database = await installed();
    const first = await neburyx(database, 'grant', 'alice', 'alpha');
    expect([first.code, first.stderr]).toEqual([0, '']);
    const second = await neburyx(database, 'grant', ALICE, 'beta', '--sensitive');
    expect([second.code, second.stderr]).toEqual([0, '']);
    expect(await grantsOf(database)).toEqual([
      { user_id: ALICE, source_id: 'alpha', view_sensitive: false },
      { user_id: ALICE, source_id: 'beta', view_sensitive: true },
    ]);
    expect(await versionOf(database)).toBe(2);
    expect(await events(database)).toEqual([
      { action: 'admin.grants.update', actor_role: 'system', resource_type: 'user', resource_ref: ALICE, source_id: 'alpha', result: 'success' },
      { action: 'admin.grants.update', actor_role: 'system', resource_type: 'user', resource_ref: ALICE, source_id: 'beta', result: 'success' },
    ]);
  });

  it('writes nothing for a grant that is held as asked, and changes the flag of one that is held otherwise', async () => {
    const database = await installed();
    await neburyx(database, 'grant', 'alice', 'alpha');
    const again = await neburyx(database, 'grant', 'alice', 'alpha');
    expect([again.code, again.stdout]).toEqual([0, expect.stringContaining('Already granted')]);
    expect([await versionOf(database), (await events(database)).length]).toEqual([1, 1]);
    const changed = await neburyx(database, 'grant', 'alice', 'alpha', '--sensitive');
    expect(changed.code).toBe(0);
    expect(await grantsOf(database)).toEqual([{ user_id: ALICE, source_id: 'alpha', view_sensitive: true }]);
    expect([await versionOf(database), (await events(database)).length]).toEqual([2, 2]);
  });

  it('says in the event what changed and the version of the person\'s grants after it, so the history can be rebuilt', async () => {
    const database = await installed();
    await neburyx(database, 'grant', 'alice', 'alpha');
    await neburyx(database, 'grant', 'alice', 'alpha', '--sensitive');
    await neburyx(database, 'grant', 'alice', 'alpha');
    await neburyx(database, 'revoke', 'alice', 'alpha');
    const found = await rows(database.ownerUrl, "SELECT detail FROM audit_events WHERE action = 'admin.grants.update' ORDER BY at, id");
    expect(found.map((row) => row['detail'])).toEqual([
      { grantChange: { change: 'granted', grantsVersion: 1, viewSensitive: false } },
      { grantChange: { change: 'sensitive-on', grantsVersion: 2, viewSensitive: true } },
      { grantChange: { change: 'sensitive-off', grantsVersion: 3, viewSensitive: false } },
      { grantChange: { change: 'revoked', grantsVersion: 4, viewSensitive: false } },
    ]);
  });

  it('records the flag of a first grant too', async () => {
    const database = await installed();
    await neburyx(database, 'grant', 'alice', 'beta', '--sensitive');
    const found = await rows(database.ownerUrl, "SELECT detail FROM audit_events WHERE action = 'admin.grants.update'");
    expect(found.map((row) => row['detail'])).toEqual([{ grantChange: { change: 'granted', grantsVersion: 1, viewSensitive: true } }]);
  });

  it('sets the sensitive-properties grant to what is given, so leaving out the flag takes a held one away, and says so', async () => {
    const database = await installed();
    await neburyx(database, 'grant', 'alice', 'alpha', '--sensitive');
    const plain = await neburyx(database, 'grant', 'alice', 'alpha');
    expect(plain.stdout).toContain('without the sensitive-properties grant');
    expect(await grantsOf(database)).toEqual([{ user_id: ALICE, source_id: 'alpha', view_sensitive: false }]);
  });

  it('grants a person with no role, and names a single sign-on person by id', async () => {
    const database = await installed();
    const result = await neburyx(database, 'grant', '0192f000-0000-7000-8000-000000000003', 'alpha');
    expect([result.code, result.stderr]).toEqual([0, '']);
  });

  it('refuses an unknown person, a disabled person, an unknown source and a removed source in one sentence, and records nothing', async () => {
    const database = await installed();
    const [disabled] = await rows(database.ownerUrl, "SELECT id FROM users WHERE status = 'disabled'");
    const refusals = [
      await neburyx(database, 'grant', 'nobody', 'alpha'),
      await neburyx(database, 'grant', String(disabled?.['id']), 'alpha'),
      await neburyx(database, 'grant', 'old', 'alpha'),
      await neburyx(database, 'grant', 'alice', 'nowhere'),
      await neburyx(database, 'grant', 'alice', 'gone'),
    ];
    for (const result of refusals) {
      expect(result.code).toBe(1);
      expect(result.stderr.trim().split('\n')).toHaveLength(1);
    }
    expect(await grantsOf(database)).toEqual([]);
    expect(await events(database)).toEqual([]);
    expect(await versionOf(database)).toBe(0);
  });

  it('answers a wrong argument with the usage line and exit code 2', async () => {
    const database = await installed();
    for (const args of [['grant'], ['grant', 'alice'], ['grant', 'alice', 'alpha', 'beta'], ['grant', '--nope', 'alice', 'alpha']]) {
      const result = await neburyx(database, ...args);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('usage: neburyx grant');
    }
  });

  it('prints neither a password, a key nor a token', async () => {
    const database = await installed();
    const result = await neburyx(database, 'grant', 'alice', 'alpha');
    expect(result.stdout + result.stderr).not.toMatch(/token|password|secret|key/i);
  });
});

describe('neburyx revoke', () => {
  it('deletes the grant, raises the version and records one event; a grant that is not held writes nothing and exits 1', async () => {
    const database = await installed();
    await neburyx(database, 'grant', 'alice', 'alpha');
    const revoked = await neburyx(database, 'revoke', 'alice', 'alpha');
    expect([revoked.code, revoked.stderr]).toEqual([0, '']);
    expect(await grantsOf(database)).toEqual([]);
    expect([await versionOf(database), (await events(database)).length]).toEqual([2, 2]);
    const missing = await neburyx(database, 'revoke', 'alice', 'alpha');
    expect(missing.code).toBe(1);
    expect([await versionOf(database), (await events(database)).length]).toEqual([2, 2]);
  });

  it('takes access away from a disabled person, named by sign-in name or by id, and lists them as disabled', async () => {
    const database = await installed();
    const [disabled] = await rows(database.ownerUrl, "SELECT id FROM users WHERE status = 'disabled'");
    const id = String(disabled?.['id']);
    await rows(database.ownerUrl, "INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'alpha', $1), ($1, 'beta', $1)", [id]);
    const listed = await neburyx(database, 'grants', 'old');
    expect([listed.code, listed.stdout]).toEqual([0, expect.stringContaining('disabled')]);
    expect((await neburyx(database, 'revoke', 'old', 'alpha')).code).toBe(0);
    expect((await neburyx(database, 'revoke', id, 'beta')).code).toBe(0);
    expect(await grantsOf(database)).toEqual([]);
    expect((await events(database)).length).toBe(2);
    expect((await neburyx(database, 'grants')).stdout).not.toContain('disabled');
  });

  it('refuses an unknown person with one sentence and a wrong argument with exit code 2', async () => {
    const database = await installed();
    expect((await neburyx(database, 'revoke', 'nobody', 'alpha')).code).toBe(1);
    expect((await neburyx(database, 'revoke', 'alice')).code).toBe(2);
  });
});

describe('a grant or a revoke whose audit event cannot be written', () => {
  const failing: AuditSink = { record: () => Promise.reject(new Error('the audit store is down')) };
  const writing = (written: AuditEvent[]): AuditSink => ({ record: (event) => (written.push(event), Promise.resolve()) });

  it('leaves the table and the version as they were', async () => {
    const database = await installed();
    const pool = testPool(database.appUrl);
    try {
      await expect(grantAccess(pool, { person: 'alice', sourceId: 'alpha', viewSensitive: false }, { writer: failing, newId: () => 'trace' })).rejects.toThrow('the audit store is down');
      expect(await grantsOf(database)).toEqual([]);
      expect(await versionOf(database)).toBe(0);
      await grantAccess(pool, { person: 'alice', sourceId: 'alpha', viewSensitive: false }, { writer: writing([]), newId: () => 'trace' });
      await expect(revokeAccess(pool, { person: 'alice', sourceId: 'alpha' }, { writer: failing, newId: () => 'trace' })).rejects.toThrow('the audit store is down');
      expect(await grantsOf(database)).toHaveLength(1);
      expect(await versionOf(database)).toBe(1);
    } finally {
      await pool.end();
    }
  });

  it('names the person and the source in the event, and no flag or value of the environment', async () => {
    const database = await installed();
    const pool = testPool(database.appUrl);
    const written: AuditEvent[] = [];
    try {
      await grantAccess(pool, { person: 'alice', sourceId: 'alpha', viewSensitive: true }, { writer: writing(written), newId: () => 'trace' });
      expect(written).toEqual([{ actorId: '00000000-0000-4000-8000-000000000000', actorRole: 'system', action: 'admin.grants.update', result: 'success', resourceType: 'user', resourceRef: ALICE, sourceId: 'alpha', traceId: 'trace', detail: { grantChange: { change: 'granted', grantsVersion: 1, viewSensitive: true } } }]);
    } finally {
      await pool.end();
    }
  });
});

describe('a grant and a revoke of the same person at the same time', () => {
  it('end with a version that moved once for each change that was made, and one event for each', async () => {
    const database = await installed();
    const pool = testPool(database.appUrl);
    const written: AuditEvent[] = [];
    const writer: AuditSink = { record: (event) => (written.push(event), Promise.resolve()) };
    try {
      const outcomes = await Promise.all([
        grantAccess(pool, { person: 'alice', sourceId: 'alpha', viewSensitive: false }, { writer, newId: () => 'a' }),
        grantAccess(pool, { person: 'alice', sourceId: 'beta', viewSensitive: false }, { writer, newId: () => 'b' }),
        revokeAccess(pool, { person: 'alice', sourceId: 'alpha' }, { writer, newId: () => 'c' }),
      ]);
      const changes = outcomes.filter((outcome) => outcome.outcome === 'granted' || outcome.outcome === 'revoked').length;
      expect(await versionOf(database)).toBe(changes);
      expect(written).toHaveLength(changes);
    } finally {
      await pool.end();
    }
  });
});

describe('with no identity mode', () => {
  it('each of the three commands refuses', async () => {
    const database = await postgres.newDatabase();
    const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: COMMUNITY_MAPPING }, SHIPPED, SIGN_IN);
    expect(migrated.code).toBe(0);
    for (const args of [['grant', 'alice', 'alpha'], ['revoke', 'alice', 'alpha'], ['grants']]) {
      const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: COMMUNITY_MAPPING };
      let stderr = '';
      const code = await runExtensionCommand(args, env, { stdout: { write: () => undefined }, stderr: { write: (text: string) => (stderr += text) } }, SIGN_IN.extensionLoader);
      expect(code).not.toBe(0);
      expect(stderr).not.toBe('');
    }
  });
});
