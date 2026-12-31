import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const EE_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const CONFIG = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'identity', routeGroups: [], migrationsDirectory: EE_MIGRATIONS }) };

let postgres: TestPostgres;
let database: TestDatabase;

beforeAll(async () => {
  postgres = await startPostgres();
  database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: CONFIG, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const columnsOf = async (table: string) => (await rows(database.ownerUrl, 'SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position', [table])).map((column) => [column['column_name'], column['data_type']]);
const team = (id: string, origin: string, group: string | null) => rows(database.appUrl, 'INSERT INTO teams (id, origin, external_group_id, name) VALUES ($1, $2, $3, $4)', [id, origin, group, group ?? 'a team']);

describe('the tables of teams', () => {
  it('have the columns of the design', async () => {
    expect(await columnsOf('teams')).toEqual([
      ['id', 'uuid'],
      ['origin', 'text'],
      ['external_group_id', 'text'],
      ['name', 'text'],
      ['synced_at', 'timestamp with time zone'],
      ['version', 'integer'],
      ['created_at', 'timestamp with time zone'],
      ['name_key', 'text'],
    ]);
    expect(await columnsOf('team_members')).toEqual([
      ['team_id', 'uuid'],
      ['user_id', 'uuid'],
      ['synced_at', 'timestamp with time zone'],
    ]);
  });

  it('keep one team for one group, matched exactly, and a group for a team of the provider alone', async () => {
    await team('0192f000-0000-7000-8000-0000000000a1', 'sso', 'Case Team');
    await team('0192f000-0000-7000-8000-0000000000a2', 'sso', 'case team ');
    await team('0192f000-0000-7000-8000-0000000000a3', 'local', null);
    await team('0192f000-0000-7000-8000-0000000000a4', 'local', null);

    await expect(team('0192f000-0000-7000-8000-0000000000a5', 'sso', 'Case Team')).rejects.toThrow(/teams_external_group_unique/);
    await expect(team('0192f000-0000-7000-8000-0000000000a6', 'sso', null)).rejects.toThrow(/teams_group_of_sso_only/);
    await expect(team('0192f000-0000-7000-8000-0000000000a7', 'local', 'named')).rejects.toThrow(/teams_group_of_sso_only/);
    await expect(team('0192f000-0000-7000-8000-0000000000a8', 'other', null)).rejects.toThrow(/teams_origin_known/);
  });

  it('keeps two teams made in the application from sharing a name’s form, and lets teams with none and teams of the provider be', async () => {
    const keyed = (id: string, origin: string, group: string | null, key: string | null) => rows(database.appUrl, 'INSERT INTO teams (id, origin, external_group_id, name, name_key) VALUES ($1, $2, $3, $4, $5)', [id, origin, group, group ?? 'a team', key]);
    await keyed('0192f000-0000-7000-8000-0000000000b1', 'local', null, 'fraud ops');
    await keyed('0192f000-0000-7000-8000-0000000000b2', 'sso', 'fraud ops', 'fraud ops');

    await expect(keyed('0192f000-0000-7000-8000-0000000000b3', 'local', null, 'fraud ops')).rejects.toThrow(/teams_local_name_key/);
  });

  it('can be applied again over its own columns, and changes no stored value', async () => {
    const before = await rows(database.ownerUrl, 'SELECT * FROM teams ORDER BY id');
    await rows(database.ownerUrl, readFileSync(join(EE_MIGRATIONS, '0055-team-names.sql'), 'utf8'));
    expect(await rows(database.ownerUrl, 'SELECT * FROM teams ORDER BY id')).toEqual(before);
  });
});
