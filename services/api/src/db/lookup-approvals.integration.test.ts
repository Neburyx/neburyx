import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppStore } from '../app-store.js';
import { runCli } from '../testing/cli.js';
import { attempt, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
});

const ACTOR = '00000000-0000-7000-8000-000000000001';
const INVESTIGATION = '00000000-0000-7000-8000-0000000000c1';
const binding = { actorId: ACTOR, investigationId: INVESTIGATION, sourceId: 'alpha' };
const approval = (n: number, expiresAtMs = 10_000_000) => ({ id: `00000000-0000-7000-8000-00000000a0${String(n).padStart(2, '0')}`, ...binding, expiresAtMs });

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
  expect(result.code).toBe(0);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${ACTOR}', 'issuer', 'one', 'Name')`);
  await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${INVESTIGATION}', 'alpha', 'i', '${ACTOR}', 'T')`);
  return database;
}

const storeOf = (database: TestDatabase) => createAppStore(database.appUrl, () => undefined, { migrationsDirectory: new URL('../../migrations', import.meta.url).pathname });

describe('the lookup_approvals table and its store', () => {
  it('holds identifiers and times only, and a row goes with its investigation', async () => {
    const database = await migrated();
    const store = storeOf(database);
    try {
      await store.addLookupApproval(approval(1), 100, 5);
      const [stored] = await rows(database.ownerUrl, 'SELECT * FROM lookup_approvals');
      expect(Object.keys(stored ?? {}).sort()).toEqual(['actor_id', 'created_at', 'expires_at', 'id', 'investigation_id', 'source_id', 'status']);
      expect(await attempt(database.ownerUrl, `DELETE FROM investigations WHERE id = '${INVESTIGATION}'`)).toBe('allowed');
      expect(await rows(database.ownerUrl, 'SELECT * FROM lookup_approvals')).toEqual([]);
    } finally {
      await store.close();
    }
  });

  it('lets one of two concurrent claims win, uses up the oldest of six, and clears used and expired rows', async () => {
    const database = await migrated();
    const store = storeOf(database);
    try {
      for (let n = 1; n <= 5; n += 1) expect((await store.addLookupApproval(approval(n), 100 + n, 5)).usedUp).toEqual([]);
      expect((await store.addLookupApproval(approval(6), 200, 5)).usedUp).toEqual([approval(1).id]);
      expect(await store.claimLookupApproval(approval(1).id, binding, 201)).toBe('used');
      const claims = await Promise.all([store.claimLookupApproval(approval(2).id, binding, 202), store.claimLookupApproval(approval(2).id, binding, 202)]);
      expect(claims.filter((claim) => claim === 'claimed')).toHaveLength(1);
      expect(await store.claimLookupApproval(approval(3).id, { ...binding, sourceId: 'beta' }, 203)).toBe('other');
      expect(await store.claimLookupApproval(approval(3).id, binding, 20_000_000)).toBe('expired');
      await store.addLookupApproval(approval(7), 300, 5);
      const left = await rows(database.ownerUrl, 'SELECT id FROM lookup_approvals');
      expect(left.map((row) => row['id'])).not.toContain(approval(1).id);
      expect(left.map((row) => row['id'])).not.toContain(approval(2).id);
    } finally {
      await store.close();
    }
  });

  it('is applied by a second migrate as nothing to apply', async () => {
    const database = await migrated();
    const again = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
    expect(again.code).toBe(0);
  });
});
