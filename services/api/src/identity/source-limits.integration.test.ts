import { adminLimitsResponseSchema, adminSourcesResponseSchema, type AdminLimitsResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { rows } from '../testing/database.js';
import { MODES, useInstallations } from '../testing/installation.js';
import { baseSource } from '../testing/mapping.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const limitsOf = (sourceId: string, cursor?: string) => ({ method: 'GET', url: `/v1/admin/policies/limits?sourceId=${sourceId}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}` }) as const;
const SOURCES = { method: 'GET', url: '/v1/admin/sources' } as const;
const INSERT = 'INSERT INTO source_limits (source_id, version, max_page, max_hops, timeout_ms, path_results_cap, user_concurrency, source_concurrency, queue_wait_ms, heavy_op_threshold, updated_by, change_note) VALUES ($1, $2, 20, 4, $3, 5, 4, 32, 2000, 500, $4, $5)';
const OTHER = 'synthetic-other';
const HELD_BACK = 'synthetic-held-back';

async function signedInAdministrator(mode: (typeof MODES)[number]) {
  const site = await install(mode, { moreSources: [baseSource({ id: OTHER }), baseSource({ id: HELD_BACK })] });
  const person = await site.signIn(site.people.first);
  await site.sql("UPDATE users SET role = 'administrator', display_name = 'Synthetic Saver' WHERE id = $1", [person.userId]);
  await site.sql('DELETE FROM source_grants WHERE source_id = $1', [HELD_BACK]);
  const save = (sourceId: string, version: number, timeout: number) => site.sql(INSERT, [sourceId, version, timeout, person.userId, 'synthetic-note']);
  const read = async (sourceId: string, cursor?: string): Promise<AdminLimitsResponse> => {
    const answer = await site.call(person, limitsOf(sourceId, cursor));
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.body).not.toContain('synthetic-note');
    return adminLimitsResponseSchema.parse(answer.json());
  };
  return { site, person, save, read };
}

describe('the saved limits of a source', () => {
  it.each(MODES)('are in force and listed newest first, ten at a time, in %s', async (mode) => {
    const { site, person, save, read } = await signedInAdministrator(mode);
    expect((await read('demo')).history).toEqual({ items: [], nextCursor: null });
    for (let version = 1; version <= 12; version += 1) await save('demo', version, 1000 * version > 9000 ? 9000 + version : 1000 * version);
    await save(OTHER, 1, 6000);
    await save(HELD_BACK, 1, 7000);

    const first = await read('demo');
    expect(first.version).toBe(12);
    expect(first.limits.find(({ key }) => key === 'timeoutMs')).toMatchObject({ value: 9012, origin: 'saved' });
    expect(first.history.items.map(({ version }) => version)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(first.history.items[0]).toMatchObject({ updatedBy: 'Synthetic Saver', changes: [{ key: 'timeoutMs', from: 9011, to: 9012 }] });
    expect(first.history.items.at(-1)?.changes).toEqual([{ key: 'timeoutMs', from: 2000, to: 3000 }]);
    const cursor = first.history.nextCursor ?? '';
    const older = await read('demo', cursor);
    expect(older.version).toBe(12);
    expect(older.history.items.map(({ version }) => version)).toEqual([2, 1]);
    expect(older.history.items[0]?.changes).toEqual([{ key: 'timeoutMs', from: 1000, to: 2000 }]);
    expect(older.history.items[1]?.changes).toHaveLength(8);
    expect(older.history.items[1]?.changes.every(({ from }) => from === null)).toBe(true);
    expect(older.history.nextCursor).toBeNull();
    expect((await read(OTHER)).history.items.map(({ version }) => version)).toEqual([1]);

    const altered = await site.call(person, limitsOf('demo', `${cursor}x`));
    const foreign = await site.call(person, limitsOf(OTHER, cursor));
    for (const refused of [altered, foreign]) {
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().error.code).toBe('CURSOR_INVALIDATED');
    }
    await site.sql('DELETE FROM source_grants WHERE source_id = $1 AND user_id = $2', [OTHER, person.userId]);
    expect((await site.call(person, limitsOf('demo', cursor))).json().error.code).toBe('CURSOR_INVALIDATED');

    const table = await site.call(person, SOURCES);
    expect(table.body).not.toContain(HELD_BACK);
    const demo = adminSourcesResponseSchema.parse(table.json()).items.find(({ id }) => id === 'demo');
    expect(demo?.limits).toMatchObject({ timeoutMs: 9012, maxPage: 20, defaultPage: 20, userConcurrency: 4 });
  });

  it('cannot be changed or removed by the application role', async () => {
    const { site, save } = await signedInAdministrator('user_based');
    await save('demo', 1, 6000);
    for (const statement of ['UPDATE source_limits SET timeout_ms = 1', 'DELETE FROM source_limits', 'TRUNCATE source_limits']) {
      await expect(rows(site.database.appUrl, statement)).rejects.toThrow(/permission denied/);
    }
    await expect(save('demo', 1, 6000)).rejects.toThrow(/duplicate key/);
  });

  it('are said to be unavailable, never read from the mapping file, when the store cannot be read', async () => {
    const { site, person, save } = await signedInAdministrator('user_based');
    await save('demo', 1, 6000);
    await site.sql('ALTER TABLE source_limits RENAME TO source_limits_gone');
    const page = await site.call(person, limitsOf('demo'));
    expect(page.statusCode, page.body).toBe(500);
    expect(page.body).not.toMatch(/limits|timeoutMs|history/);
    const table = await site.call(person, SOURCES);
    expect(table.statusCode).toBe(200);
    expect(adminSourcesResponseSchema.parse(table.json()).items.map(({ limits }) => limits)).toEqual([null, null]);
  });
});
