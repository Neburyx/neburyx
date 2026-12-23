import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionStore, parseSessionSettings } from '@neburyx/ee-auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createAppStore } from '../app-store.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { runExtensionCommand } from '../profile/extension-command.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { EMAIL, PERSON_PATH, removeRevealRig, revealRig, revealsIn } from '../testing/reveal-rig.js';
import { PUBLIC_ORIGIN } from '../testing/sign-in-browser.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const SIGN_IN = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const ALICE = '0192f000-0000-7000-8000-000000000001';
const folder = mkdtempSync(join(tmpdir(), 'reveal-grants-'));
const MAPPING = join(folder, 'neburyx.yaml');
let postgres: TestPostgres;

beforeAll(async () => {
  writeFileSync(MAPPING, stringify({ sources: [], auth: { ...USER_BASED, organization: 'Example Organization' }, server: { public_url: PUBLIC_ORIGIN } }));
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  removeRevealRig();
  clearRegisteredExtension();
});

/** An installation with one person and the two sources of the mapping, and the person as each next request finds them. */
async function installed() {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: MAPPING }, SHIPPED, SIGN_IN);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  const app = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await app.initialize('user_based');
  } finally {
    await app.close();
  }
  await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES ($1, 'local', 'alice', 'alice', 'Alice', 'investigator')", [ALICE]);
  for (const id of ['demo', 'second']) {
    await rows(database.ownerUrl, "INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ($1, $1, 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')", [id]);
  }
  const limits = parseSessionSettings({});
  if (!limits.ok) throw new Error('the default limits are invalid');
  const pool = testPool(database.appUrl);
  const sessions = createSessionStore({ pool, limits: limits.limits });
  const token = await sessions.issue(ALICE);
  if (token === undefined) throw new Error('no session was issued');
  const person = async () => {
    const found = await sessions.lookup(token);
    if (found === undefined) throw new Error('the session is gone');
    return found;
  };
  return { database, person, close: () => pool.end() };
}

async function neburyx(database: TestDatabase, ...args: readonly string[]): Promise<void> {
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
  const code = await runExtensionCommand(args, { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: MAPPING, ...TOTP_ENVIRONMENT }, io, SIGN_IN.extensionLoader);
  expect([code, stderr]).toEqual([0, '']);
}

describe('the reveal of a person whose grants the host commands change', () => {
  it('follows the grant at the next request, for an Investigator, an Administrator and a Viewer', async () => {
    const { database, person, close } = await installed();
    const { get, events, queued } = revealRig({ principal: person });
    const read = async (path = PERSON_PATH) => {
      const before = [revealsIn(events).length, revealsIn(queued).length] as const;
      const response = await get(`${path}?mask=false`);
      const [permitted, denied] = [revealsIn(events).length - before[0], revealsIn(queued).length - before[1]];
      return { values: response.body.includes(EMAIL), refused: response.statusCode >= 400, permitted, denied };
    };
    const VALUES = { values: true, refused: false, permitted: 1, denied: 0 };
    const MASKED = { values: false, refused: false, permitted: 0, denied: 1 };
    const REFUSED = { values: false, refused: true, permitted: 0, denied: 0 };
    const as = (role: string) => rows(database.ownerUrl, 'UPDATE users SET role = $2 WHERE id = $1', [ALICE, role]);

    expect(await read()).toEqual(REFUSED);
    await neburyx(database, 'grant', 'alice', 'demo', '--sensitive');
    expect(await read()).toEqual(VALUES);
    expect(await read(PERSON_PATH.replace('/demo/', '/second/'))).toEqual(REFUSED);
    await neburyx(database, 'grant', 'alice', 'demo');
    expect(await read()).toEqual(MASKED);
    await as('administrator');
    expect(await read()).toEqual(VALUES);
    await as('viewer');
    expect(await read()).toEqual(MASKED);
    await neburyx(database, 'grant', 'alice', 'demo', '--sensitive');
    expect(await read()).toEqual(MASKED);
    await as('investigator');
    expect(await read()).toEqual(VALUES);
    await neburyx(database, 'revoke', 'alice', 'demo');
    expect(await read()).toEqual(REFUSED);
    await close();
  });
});
