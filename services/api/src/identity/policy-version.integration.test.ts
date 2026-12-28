import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityExtension } from '../testing/identity-build.js';
import { createSessionStore, parseSessionSettings } from '@neburyx/ee-auth/testing';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { referenceKeyOf } from '../db/reference-key-repository.js';
import { createCursorCodec } from '../gate/cursor/codec.js';
import { parseMapping } from '../mapping/load.js';
import { typeRestrictionsIn } from '../mapping/type-rules.js';
import { deriveReferenceKeys } from '../reference/keys.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { USER_BASED } from '../testing/totp-key.js';
import { declaredTypesIn, sourceVersionOf } from './source-decision.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const ALICE = '0192f000-0000-7000-8000-000000000001';

const folder = mkdtempSync(join(tmpdir(), 'nbx-policy-version-'));
const MAPPING = join(folder, 'mapping.yaml');
let postgres: TestPostgres;

beforeAll(async () => {
  writeFileSync(MAPPING, stringify({ sources: [], auth: USER_BASED, server: { public_url: 'http://localhost:8080' } }));
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: MAPPING }, SHIPPED, SIGN_IN_BUILD);
  expect([result.code, result.stderr]).toEqual([0, '']);
  return database;
}

const setRole = (database: TestDatabase, role: string | null) => rows(database.ownerUrl, 'UPDATE users SET role = $2 WHERE id = $1', [ALICE, role]);

async function withPerson(role: string | null): Promise<TestDatabase> {
  const database = await migrated();
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('${ALICE}', 'local', 'alice', 'Alice', $1)`, [role]);
  return database;
}

const BINDING = { source: null, principal: ALICE, filterHash: '', sort: 'edited', target: 'list', targetVersion: '1' };

describe('the policy version of a person who changes role', () => {
  async function lookups(database: TestDatabase) {
    const parsed = parseSessionSettings({});
    if (!parsed.ok) throw new Error('the default limits are invalid');
    const pool = testPool(database.appUrl);
    const store = createSessionStore({ pool, limits: parsed.limits });
    const token = await store.issue(ALICE);
    if (token === undefined) throw new Error('no session was issued');
    const policy = createRolePolicy();
    return {
      person: () => store.lookup(token),
      /** The version the policy gives the person of the next request. */
      version: async () => {
        const principal = await store.lookup(token);
        const decision = principal === undefined ? undefined : await policy.decidePerson?.({ principal });
        return decision?.allowed === true ? decision.policyVersion : undefined;
      },
      close: () => pool.end(),
    };
  }

  it('is read with the role, and a change shows at the next request', async () => {
    const database = await withPerson('investigator');
    const request = await lookups(database);
    expect(await request.person()).toEqual({ id: ALICE, displayName: 'Alice', role: 'investigator', grantsVersion: 0, grants: [] });
    await setRole(database, 'viewer');
    expect(await request.person()).toMatchObject({ role: 'viewer' });
    await setRole(database, null);
    expect(await request.person()).toMatchObject({ role: null });
    expect(await request.version()).toBeUndefined();
    await request.close();
  });

  it('refuses a cursor that was issued before the role changed, and a role that goes back admits it again only for the decision it had', async () => {
    const database = await withPerson('investigator');
    const request = await lookups(database);
    const codec = createCursorCodec({ key: new Uint8Array(32).fill(7), clock: () => Date.parse('2026-12-15T12:00:00Z') });
    const bindingNow = async () => ({ ...BINDING, policyVersion: String(await request.version()) });
    const cursor = codec.mint(await bindingNow(), { editedKey: 'k', id: 'i' });
    expect(codec.verify(cursor, await bindingNow())).toEqual({ editedKey: 'k', id: 'i' });

    await setRole(database, 'viewer');
    const viewerBinding = await bindingNow();
    expect(() => codec.verify(cursor, viewerBinding)).toThrow(expect.objectContaining({ code: 'CURSOR_INVALIDATED' }));
    expect(await request.version()).toBe('viewer.g0');

    await setRole(database, 'investigator');
    // the same inputs decide the same: what the cursor was issued under is what the person is decided under now
    expect(await request.version()).toBe('investigator.g0');
    expect(codec.verify(cursor, await bindingNow())).toEqual({ editedKey: 'k', id: 'i' });
    await request.close();
  });

  it('refuses a cursor that was issued before a grant was made or taken away, and never admits it again after either', async () => {
    const database = await withPerson('investigator');
    await rows(database.ownerUrl, "INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('s1', 's1', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')");
    const request = await lookups(database);
    const codec = createCursorCodec({ key: new Uint8Array(32).fill(7), clock: () => Date.parse('2026-12-15T12:00:00Z') });
    const bindingNow = async () => ({ ...BINDING, policyVersion: String(await request.version()) });
    const cursors = [codec.mint(await bindingNow(), { id: 'a' })];

    await rows(database.ownerUrl, 'INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, $2, $1)', [ALICE, 's1']);
    expect(await request.version()).toBe('investigator.g1');
    cursors.push(codec.mint(await bindingNow(), { id: 'b' }));
    await rows(database.ownerUrl, 'DELETE FROM source_grants WHERE user_id = $1', [ALICE]);
    expect(await request.version()).toBe('investigator.g2');

    // the grant is gone and the version is not the one of before the grant: no cursor of an earlier state is admitted
    for (const cursor of cursors) expect(() => codec.verify(cursor, { ...BINDING, policyVersion: 'investigator.g2' })).toThrow(expect.objectContaining({ code: 'CURSOR_INVALIDATED' }));
    await request.close();
  });

  it('keeps the version of a person whose other fields change, and of one whose role is written as it is', async () => {
    const database = await withPerson('investigator');
    const request = await lookups(database);
    const before = await request.version();
    await setRole(database, 'investigator');
    await rows(database.ownerUrl, "UPDATE users SET display_name = 'Alice B', updated_at = now() WHERE id = $1", [ALICE]);
    expect(await request.version()).toBe(before);
    await request.close();
  });
});

describe('the part of a version that names a rule', () => {
  const file = stringify({ auth: USER_BASED, sources: [hiddenSource({ hidden_types: { viewer: { entities: ['vault'] } } })] }, { aliasDuplicateObjects: false });

  /** What a process makes of the file and the database at its start: the mapping, the key the database holds and the role policy; then the version it gives the person on the source. */
  async function versionFromProcess(database: TestDatabase): Promise<string> {
    const limits = parseSessionSettings({});
    if (!limits.ok) throw new Error('the default limits are invalid');
    const pool = testPool(database.appUrl);
    try {
      const mapping = parseMapping(file, 'neburyx.yaml');
      const { ruleVersion } = deriveReferenceKeys(await referenceKeyOf(pool));
      const sessions = createSessionStore({ pool, limits: limits.limits });
      const token = await sessions.issue(ALICE);
      const principal = token === undefined ? undefined : await sessions.lookup(token);
      if (principal === undefined) throw new Error('no session was issued');
      const policy = createRolePolicy({ typeRestrictionsOf: typeRestrictionsIn(mapping) });
      return await sourceVersionOf(policy, { principal, sourceId: 'demo' }, declaredTypesIn(mapping, ruleVersion));
    } finally {
      await pool.end();
    }
  }

  it('is the same from two processes that start on one database at once, and from one that starts after them', async () => {
    const database = await withPerson('viewer');
    await rows(database.ownerUrl, "INSERT INTO deployment (edition, identity_mode) VALUES ('community', 'user_based')");
    await rows(database.ownerUrl, "INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('demo', 'demo', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')");
    await rows(database.ownerUrl, 'INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, $2, $1)', [ALICE, 'demo']);
    const [first, second] = await Promise.all([versionFromProcess(database), versionFromProcess(database)]);
    expect(first).toMatch(/^viewer\.g1\.s0\.m1\.r[0-9a-f]{16}$/);
    expect(second).toBe(first);
    expect(await versionFromProcess(database)).toBe(first);
  });
});
