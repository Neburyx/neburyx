import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adminLimitsResponseSchema, adminSourcesResponseSchema, entityViewKey, openInvestigationResponseSchema, searchResultSchema, searchMoreResultSchema, type AdminLimitsResponse } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { rows } from '../testing/database.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { MODES, useInstallations, type Installation } from '../testing/installation.js';
import { baseSource } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { searchModelOf } from '../testing/search-fixtures.js';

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

  it('refuses a save above the ceiling a lowered file declares, once the application is started on it', async () => {
    const site = await install('user_based', { declares: { budgets: { timeout_ms: 8000 } } });
    const person = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    const save = (timeoutMs: number, expectedVersion: number) => site.call(person, { method: 'PUT', url: '/v1/admin/policies/limits', payload: { sourceId: 'demo', limits: { timeoutMs }, expectedVersion } });
    const stored = () => site.sql('SELECT version, timeout_ms FROM source_limits ORDER BY version');
    expect((await save(7000, 0)).statusCode).toBe(200);

    await site.restartDeclaring({ budgets: { timeout_ms: 5000 } });

    const refused = await save(6000, 1);
    expect([refused.statusCode, refused.json().error.code], refused.body).toEqual([400, 'INVALID_REQUEST']);
    expect(await stored()).toEqual([{ version: 1, timeout_ms: 7000 }]);
    const kept = await save(5000, 1);
    expect(kept.statusCode, kept.body).toBe(200);
    expect(await stored()).toEqual([{ version: 1, timeout_ms: 7000 }, { version: 2, timeout_ms: 5000 }]);
  });

  it('answers a save for a source without a grant as it answers one for a source that does not exist', async () => {
    const { site, person } = await signedInAdministrator('user_based');
    const save = async (sourceId: string) => {
      const { statusCode, headers, body } = await site.call(person, { method: 'PUT', url: '/v1/admin/policies/limits', payload: { sourceId, limits: { maxPage: 20 }, expectedVersion: 0 } });
      const { date: _date, 'x-trace-id': _trace, ...compared } = headers;
      const { error } = JSON.parse(body) as { error: Record<string, unknown> };
      const { traceId: _traceId, ...said } = error;
      return { statusCode, headers: compared, said, length: body.length };
    };

    const held = await save(HELD_BACK);

    expect(held.statusCode).toBe(404);
    expect(held).toEqual(await save('synthetic-never-was'));
    expect(await site.sql('SELECT 1 FROM source_limits')).toEqual([]);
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

const saving = (sourceId: string, limits: object, expectedVersion: number) => ({ method: 'PUT', url: '/v1/admin/policies/limits', payload: { sourceId, limits, expectedVersion } }) as const;

describe('a save of the limits of a source', () => {
  const stored = (site: Awaited<ReturnType<typeof install>>) => site.sql('SELECT source_id, version, max_hops, max_page, updated_by FROM source_limits ORDER BY source_id, version');
  const changeEvents = (site: Awaited<ReturnType<typeof install>>) => site.sql("SELECT actor_id, source_id, detail FROM audit_events WHERE action = 'admin.limits.update' AND result = 'success' ORDER BY source_id, detail->'limitsChange'->>'version'");

  it.each(MODES)('commits one version and one event for its source alone, in %s', async (mode) => {
    const { site, person, read } = await signedInAdministrator(mode);
    const saved = await site.call(person, saving('demo', { maxHops: 2 }, 0));
    expect([saved.statusCode, saved.json()], saved.body).toEqual([200, { sourceId: 'demo', version: 1 }]);
    expect(await stored(site)).toEqual([{ source_id: 'demo', version: 1, max_hops: 2, max_page: 50, updated_by: person.userId }]);
    expect(await changeEvents(site)).toEqual([{ actor_id: person.userId, source_id: 'demo', detail: { limitsChange: { version: 1, changes: [{ key: 'maxHops', from: 4, to: 2 }] } } }]);
    expect((await read('demo')).limits.find(({ key }) => key === 'maxHops')).toMatchObject({ value: 2, origin: 'saved' });
    expect((await read(OTHER)).history.items).toEqual([]);

    const again = await site.call(person, saving('demo', { maxHops: 2 }, 1));
    expect([again.statusCode, again.json()], again.body).toEqual([200, { sourceId: 'demo', version: 1 }]);
    expect((await site.call(person, saving(HELD_BACK, { maxHops: 2 }, 0))).statusCode).toBe(404);
    expect(await stored(site)).toHaveLength(1);
    expect(await changeEvents(site)).toHaveLength(1);
  });

  it('stores one of two saves made at once from the same version, the first ones too', async () => {
    const { site, person } = await signedInAdministrator('user_based');
    for (const version of [0, 1]) {
      const answers = await Promise.all([site.call(person, saving('demo', { maxHops: 2 + version }, version)), site.call(person, saving('demo', { maxPage: 20 + version }, version))]);
      expect(answers.map(({ statusCode }) => statusCode).sort(), answers.map(({ body }) => body).join()).toEqual([200, 409]);
      expect(answers.find(({ statusCode }) => statusCode === 409)?.json().error.code).toBe('CONFLICT');
    }
    expect(await stored(site)).toHaveLength(2);
    expect(await changeEvents(site)).toHaveLength(2);
  });

  it('is not made when its event cannot be written, and a second try adds one version', async () => {
    const { site, person } = await signedInAdministrator('user_based');
    await site.sql("CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'admin.limits.update' THEN RAISE EXCEPTION 'refused by the test'; END IF; RETURN NEW; END $$");
    await site.sql('CREATE TRIGGER test_refuse BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION test_refuse()');
    const unrecorded = await site.call(person, saving('demo', { maxHops: 2 }, 0));
    expect([unrecorded.statusCode, unrecorded.json().error.code], unrecorded.body).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await stored(site)).toEqual([]);
    await site.sql('DROP TRIGGER test_refuse ON audit_events');
    expect((await site.call(person, saving('demo', { maxHops: 2 }, 0))).statusCode).toBe(200);
    expect(await stored(site)).toHaveLength(1);
    expect(await changeEvents(site)).toHaveLength(1);
  });
});

/** An Administrator who holds the source, other than the person who works, saves limits of it. */
async function savedByAnother(site: Installation, limits: object): Promise<void> {
  const saver = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [saver.userId]);
  await site.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $1) ON CONFLICT DO NOTHING", [saver.userId]);
  const answer = await site.call(saver, saving('demo', limits, 0));
  expect(answer.statusCode, answer.body).toBe(200);
}

describe('work that goes on across a save of the limits', () => {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-source-limits-'));
  const closers: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const close of closers.reverse()) await close();
    removeAskFolders();
    rmSync(folder, { recursive: true, force: true });
  });

  it('continues a search from its cursor under the new page and timeout', async () => {
    const parts = Array.from({ length: 61 }, (_, at) => ({ elementId: `4:n:${String(at).padStart(3, '0')}`, label: 'Part', properties: { partId: `P-${at}`, batch: 'needle' } }));
    const model = searchModelOf(parts);
    const site = await install('user_based', {
      moreEntities: [{ type: 'part', label: 'Part', stable_id: 'partId', search: ['partId', 'batch'] }],
      respond: (call) => (call.templateId === 'entity-search' || call.templateId === 'search-facets' ? model(call) : undefined),
    });
    const person = await site.signIn(site.people.first);
    const exactReads = () => site.executor.calls.filter((call) => call.templateId === 'entity-search');

    const first = await site.call(person, { method: 'POST', url: '/v1/search/entities', payload: { sourceId: 'demo', text: 'needle' } });
    expect(first.statusCode, first.body).toBe(200);
    const found = searchResultSchema.parse(first.json());
    expect(found.exact).toHaveLength(25);
    const before = exactReads().at(-1);

    await savedByAnother(site, { maxPage: 20, timeoutMs: 3012 });

    const seen = found.exact.map((node) => node.ref.stableId);
    const pages: number[] = [];
    let cursor = found.exactNextCursor;
    while (cursor !== undefined && pages.length < 3) {
      const next = await site.call(person, { method: 'POST', url: '/v1/search/entities/more', payload: { sourceId: 'demo', text: 'needle', group: 'exact', cursor } });
      expect(next.statusCode, next.body).toBe(200);
      const page = searchMoreResultSchema.parse(next.json());
      if (page.group !== 'exact') throw new Error('not the exact group');
      seen.push(...page.nodes.map((node) => node.ref.stableId));
      pages.push(page.nodes.length);
      cursor = page.nextCursor;
    }
    // the rest of the matches, each page within the new limit, none repeated or lost
    expect(pages).toEqual([20, 16]);
    expect(new Set(seen).size).toBe(61);
    expect(before?.timeoutMs).not.toBe(3012);
    expect(exactReads().slice(-2).map((call) => call.timeoutMs)).toEqual([3012, 3012]);
  });

  it('holds the reads an agent run makes after a save to the new limits', async () => {
    const widget = (stableId: string) => plainNode(['Widget'], { widgetId: stableId });
    const respond = (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => {
      if (call.templateId === 'entity-load') return Promise.resolve(entityRows(widget('W-1')));
      if (call.templateId !== 'entity-load-many') return undefined;
      const refs = call.parameters['refs'] as readonly { readonly stableId: string }[];
      return Promise.resolve({ status: 'rows', rows: refs.map(({ stableId }, i) => ({ i, dup: false, n: widget(stableId) })) });
    };
    const stub = await startModelStub();
    closers.push(() => stub.close());
    const keyFile = join(folder, `token-${randomUUID()}.key`);
    writeFileSync(keyFile, `${'7'.repeat(64)}\n`);
    chmodSync(keyFile, 0o600);
    const site = await install('user_based', {
      respond,
      enterprise: { modelBaseUrl: stub.url },
      env: { NEBURYX_SUMMARY_TOKEN_KEY_FILE: keyFile, NEBURYX_ASK_MAX_RETRIES: '0', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) },
    });
    const person = await site.signIn(site.people.first);
    const post = (url: string, payload: object) => site.call(person, { method: 'POST', url, payload, headers: { 'idempotency-key': randomUUID() } });
    const opened = await post('/v1/investigations', { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } });
    const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation.id;

    // the save lands as the run's first read is written on record: the run has then read the limits once, and has reads still to make
    const saver = await site.signIn(site.people.second);
    await site.sql(`CREATE FUNCTION public.test_save() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF NEW.action = 'graph.read_refs' AND NEW.trace_id LIKE 'run-%' THEN
          INSERT INTO public.source_limits (source_id, version, max_page, max_hops, timeout_ms, path_results_cap, user_concurrency, source_concurrency, queue_wait_ms, heavy_op_threshold, updated_by, change_note)
          VALUES ('demo', 1, 50, 4, 3012, 5, 2, 32, 2000, 500, '${saver.userId}', '') ON CONFLICT DO NOTHING;
        END IF;
        RETURN NULL;
      END $$`);
    await site.sql('CREATE TRIGGER test_save AFTER INSERT ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.test_save()');
    const made = site.executor.calls.length;
    const started = await post(`/v1/agent/investigations/${investigation}/runs`, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] });
    expect(started.statusCode, started.body).toBeLessThan(300);
    const { runId } = started.json<{ readonly runId: string }>();
    await vi.waitFor(async () => expect((await site.sql('SELECT ended_at FROM agent_runs WHERE id = $1', [runId]))[0]?.['ended_at']).not.toBeNull(), { timeout: 20_000 });

    const calls = site.executor.calls.slice(made);
    const first = calls.findIndex((call) => call.templateId === 'entity-load-many');
    const later = calls.slice(first + 1);
    expect(calls[first]?.timeoutMs).not.toBe(3012);
    expect(later.length).toBeGreaterThan(0);
    expect(new Set(later.map((call) => call.timeoutMs))).toEqual(new Set([3012]));
  });
});
