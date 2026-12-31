import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../testing/cli.js';
import { attempt, rows } from '../testing/database.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
});

const AUTHOR = '00000000-0000-7000-8000-000000000001';
const insert = (version: number, value: string): string => `INSERT INTO settings (key, version, value, updated_by) VALUES ('features.ask', ${String(version)}, '${value}', '${AUTHOR}')`;

describe('the settings table', () => {
  it('lets the application role add and read rows and never change or remove one', async () => {
    const database = await postgres.newDatabase();
    const migrate = () => runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
    expect((await migrate()).code).toBe(0);
    expect((await migrate()).code).toBe(0);
    expect(await attempt(database.appUrl, insert(2, 'false'))).toBe('allowed');
    expect(await attempt(database.appUrl, insert(2, 'true'))).toMatch(/settings_pkey/);
    expect(await attempt(database.appUrl, insert(1, 'true'))).toMatch(/settings_version_check/);
    for (const statement of ["UPDATE settings SET value = 'true'", 'DELETE FROM settings', 'TRUNCATE settings']) expect(await attempt(database.appUrl, statement)).toMatch(/permission denied/);
    expect(await rows(database.appUrl, 'SELECT version, value FROM settings')).toEqual([{ version: 2, value: false }]);
  });
});
