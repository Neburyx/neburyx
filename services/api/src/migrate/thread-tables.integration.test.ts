import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AssistantRunGuardError, createPgAssistantRunStore, createPgAssistantThreadStore, type AssistantThreadStore } from '@neburyx/ee-ask';
import { changeInvestigationStatus, deleteInvestigation } from '../db/investigations-repository.js';
import { createSettingsStore } from '../db/settings-repository.js';
import { createThreadRemovalStore } from '../db/thread-removal-repository.js';
import { chatsAtClose } from '../settings/thread-retention.js';
import type { AssistantThreadTurnWrite } from '@neburyx/contracts';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };

const OWNER = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const FIRST = '0192f000-0000-7000-8000-0000000000a1';
const SECOND = '0192f000-0000-7000-8000-0000000000a2';
const HASH = 'a'.repeat(64);

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

/** A migrated database holding two people, a source and two open investigations of the first person. */
async function seeded(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([result.code, result.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${OWNER}', 'issuer', 'one', 'One'), ('${OTHER}', 'issuer', 'two', 'Two')`);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  for (const id of [FIRST, SECOND]) await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${id}', 'alpha', 'i', '${OWNER}', 'Account')`);
  return database;
}

const contextOf = (database: TestDatabase) => ({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined });

const turn = (over: Partial<AssistantThreadTurnWrite> = {}): AssistantThreadTurnWrite => ({ id: randomUUID(), investigationId: FIRST, userId: OWNER, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: HASH, intent: 'widgetById', entities: [{ role: 'id', ref: { sourceId: 'alpha', entityType: 'widget', stableId: 'W-1' } }], citationRefs: [{ sourceId: 'alpha', entityType: 'widget', stableId: 'W-1' }], steps: 1, modelRef: 'm', promptVersion: '1', tokensIn: 10, tokensOut: 5, ...over });

async function withStore<T>(database: TestDatabase, work: (store: AssistantThreadStore) => Promise<T>): Promise<T> {
  const store = createPgAssistantThreadStore(contextOf(database));
  try {
    return await work(store);
  } finally {
    await store.close();
  }
}

const count = async (database: TestDatabase, table: string, where = 'true'): Promise<number> => Number((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0]?.['n']);
const ALLOWED_TURN_COLUMNS = ['id', 'thread_id', 'seq', 'at', 'route', 'outcome', 'cause', 'question_hash', 'intent', 'template_id', 'entities', 'citation_refs', 'steps', 'model_ref', 'prompt_version', 'tokens_in', 'tokens_out', 'run_id', 'question_text', 'mask_on', 'answer', 'sensitivity_version', 'policy_version'];
const TEXT_TABLES = ['assistant_threads', 'assistant_turns', 'assistant_investigation_epochs', 'assistant_thread_clears', 'assistant_thread_person_epochs'];
const ALLOWED_COLUMNS: Readonly<Record<string, readonly string[]>> = { assistant_threads: ['id', 'investigation_id', 'user_id', 'created_at', 'last_turn_at'], assistant_turns: ALLOWED_TURN_COLUMNS, assistant_investigation_epochs: ['investigation_id', 'epoch'], assistant_thread_clears: ['investigation_id', 'user_id', 'cleared_at'], assistant_thread_person_epochs: ['investigation_id', 'user_id', 'epoch'] };

const waitUntilBlocked = async (database: TestDatabase): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (Number((await rows(database.adminUrl, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = '${database.ownerUrl.split('/').at(-1)?.split('?')[0] ?? ''}'`))[0]?.['n']) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no statement is waiting for a lock');
};

const columnsOf = async (database: TestDatabase, table: string): Promise<string[]> => (await rows(database.ownerUrl, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table])).map((row) => String(row['column_name']));

describe('the column list of the thread tables', () => {
  it('is exactly the list of the decisions, and a column added to any of them fails the check', async () => {
    const database = await seeded();
    const differences = async (): Promise<string[]> => (await Promise.all(TEXT_TABLES.map(async (table) => ((await columnsOf(database, table)).join() === (ALLOWED_COLUMNS[table] ?? []).join() ? '' : table)))).filter((name) => name !== '');
    expect(await differences()).toEqual([]);
    await rows(database.ownerUrl, 'ALTER TABLE assistant_turns ADD COLUMN note_text text');
    expect(await differences()).toEqual(['assistant_turns']);
  });
});

describe('the thread tables of the assistant', () => {
  it('have the columns of the decisions, and the text only in the four columns of 0013', async () => {
    const database = await seeded();
    expect(await columnsOf(database, 'assistant_threads')).toEqual(['id', 'investigation_id', 'user_id', 'created_at', 'last_turn_at']);
    expect(await columnsOf(database, 'assistant_turns')).toEqual(['id', 'thread_id', 'seq', 'at', 'route', 'outcome', 'cause', 'question_hash', 'intent', 'template_id', 'entities', 'citation_refs', 'steps', 'model_ref', 'prompt_version', 'tokens_in', 'tokens_out', 'run_id', 'question_text', 'mask_on', 'answer', 'sensitivity_version', 'policy_version']);
    expect(await columnsOf(database, 'assistant_investigation_epochs')).toEqual(['investigation_id', 'epoch']);
    expect(await columnsOf(database, 'assistant_thread_clears')).toEqual(['investigation_id', 'user_id', 'cleared_at']);
  });

  it('keep the policy version a turn was made under, and none for a turn stored without one, as the previous image stores it', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      expect(await store.append(turn({ question: 'Which accounts?', maskOn: true, policyVersion: 'investigator.g2.s0.m0' }), 0)).toBe('stored');
      expect(await store.append(turn(), 0)).toBe('stored');
      expect((await store.read(FIRST, OWNER, 10)).turns.map((read) => read.stored?.policyVersion)).toEqual(['investigator.g2.s0.m0', undefined]);
    });
    expect(await count(database, 'assistant_turns', 'policy_version IS NULL')).toBe(1);
  });

  it('cascade: turns with their thread, threads with their investigation, and one thread a person in an investigation', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      expect(await store.append(turn(), 0)).toBe('stored');
      expect(await store.append(turn({ userId: OTHER }), 0)).toBe('stored');
    });
    expect(await count(database, 'assistant_threads')).toBe(2);
    expect(await attempt(database.ownerUrl, `INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, '${FIRST}', '${OWNER}', now(), now())`, [randomUUID()])).not.toBe('allowed');
    await rows(database.ownerUrl, `DELETE FROM investigations WHERE id = '${FIRST}'`);
    expect(await count(database, 'assistant_threads')).toBe(0);
    expect(await count(database, 'assistant_turns')).toBe(0);
  });
});

describe('the clearing when an investigation is closed, archived or deleted', () => {
  it.each([
    ['closed', `status = 'closed', closed_at = now()`],
    ['archived', `status = 'archived', archived_at = now()`],
    ['soft-deleted', `deleted_at = now()`],
  ])('deletes every person’s threads of the investigation when it is %s, records who and how often, and leaves the other investigation alone', async (_name, change) => {
    const database = await seeded();
    await withStore(database, async (store) => {
      await store.append(turn(), 0);
      await store.append(turn({ userId: OTHER }), 0);
      await store.append(turn({ investigationId: SECOND }), 0);
    });
    await rows(database.ownerUrl, `UPDATE investigations SET ${change} WHERE id = '${FIRST}'`);
    expect(await count(database, 'assistant_threads', `investigation_id = '${FIRST}'`)).toBe(0);
    expect(await count(database, 'assistant_threads', `investigation_id = '${SECOND}'`)).toBe(1);
    expect(await count(database, 'assistant_turns')).toBe(1);
    expect((await rows(database.ownerUrl, `SELECT user_id FROM assistant_thread_clears WHERE investigation_id = '${FIRST}' ORDER BY user_id`)).map((row) => row['user_id'])).toEqual([OWNER, OTHER]);
    expect(await rows(database.ownerUrl, `SELECT epoch::int AS epoch FROM assistant_investigation_epochs WHERE investigation_id = '${FIRST}'`)).toEqual([{ epoch: 1 }]);
    expect(await count(database, 'assistant_investigation_epochs', `investigation_id = '${SECOND}'`)).toBe(0);
  });

  it('records a person who had a thread and none for a person who had not, moves the epoch again for a later archive, and leaves everything when the change fails', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn(), 0));
    const client = new pg.Client({ connectionString: database.ownerUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
    expect(await count(database, 'assistant_threads')).toBe(1);
    expect(await count(database, 'assistant_thread_clears')).toBe(0);
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'archived', archived_at = now() WHERE id = '${FIRST}'`);
    expect(await count(database, 'assistant_thread_clears', `user_id = '${OTHER}'`)).toBe(0);
    expect(await rows(database.ownerUrl, `SELECT epoch::int AS epoch FROM assistant_investigation_epochs WHERE investigation_id = '${FIRST}'`)).toEqual([{ epoch: 2 }]);
  });

  it('starts a reopened investigation with an empty thread, and says when the previous one was cleared', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      await store.append(turn(), 0);
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
      const read = await store.read(FIRST, OWNER, 100);
      expect(read.turns).toEqual([]);
      expect(read.previousThreadClearedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
      expect((await store.read(FIRST, OTHER, 100)).previousThreadClearedAt).toBeNull();
      expect(await store.append(turn(), 1)).toBe('stored');
      expect((await store.read(FIRST, OWNER, 100)).previousThreadClearedAt).toBeNull();
    });
  });
});

describe('the clearing in the product’s own status change, as the application role', () => {
  const change = (status: 'closed' | 'open', beforeCommit: (row: unknown, transaction: { query(text: string, values?: readonly unknown[]): Promise<unknown> }) => Promise<void>) => ({ investigationId: FIRST, ownerId: OWNER, expectedVersion: status === 'closed' ? 1 : 2, status, beforeCommit });

  it('deletes the thread in the transaction of the change that also writes its audit event, and leaves it when that event cannot be written', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn(), 0));
    const pool = new pg.Pool({ connectionString: database.appUrl });
    try {
      await expect(changeInvestigationStatus(pool, change('closed', () => Promise.reject(new Error('the audit store is down'))))).rejects.toThrow('the audit store is down');
      expect(await count(database, 'assistant_threads')).toBe(1);
      expect(await count(database, 'assistant_investigation_epochs')).toBe(0);
      expect(await rows(database.ownerUrl, `SELECT status FROM investigations WHERE id = '${FIRST}'`)).toEqual([{ status: 'open' }]);
      const result = await changeInvestigationStatus(pool, change('closed', async (_row, transaction) => void (await transaction.query('SELECT public.audit_append($1, $2, $3, $4, $5, NULL, NULL, NULL, NULL, $6, NULL)', [randomUUID(), OWNER, 'investigator', 'investigation.close', 'success', 'tr-1']))));
      expect(result).toMatchObject({ outcome: 'changed' });
      expect(await count(database, 'assistant_threads')).toBe(0);
      expect(await count(database, 'assistant_thread_clears')).toBe(1);
      expect(await count(database, 'audit_events', "action = 'investigation.close'")).toBe(1);
    } finally {
      await pool.end();
    }
  });
});

describe('what a close does with the chats under the deployment’s rule', () => {
  const logger = { error: vi.fn() };
  const nothing = () => Promise.resolve();

  /** One chat of the first person and one model call of theirs, both holding text. */
  async function withChat(): Promise<TestDatabase> {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn({ question: 'SENTINEL-QUESTION', maskOn: false }), 0));
    const run = randomUUID();
    await rows(database.ownerUrl, `INSERT INTO assistant_runs (id, actor_id, investigation_id, source_id, trace_id, started_at, settings) VALUES ('${run}', '${OWNER}', '${FIRST}', 'alpha', 'trace', now(), '{}')`);
    await rows(database.ownerUrl, `INSERT INTO assistant_run_calls (run_id, call_number, started_at, instructions_sha256, instructions_text, values_text, reply_text, status, tokens_in, tokens_out) VALUES ('${run}', 1, now(), 'sha', 'fixed instructions', 'SENTINEL-VALUES', 'SENTINEL-REPLY', 'answered', 7, 9)`);
    return database;
  }

  const save = (database: TestDatabase, rule: unknown) => rows(database.ownerUrl, `INSERT INTO settings (key, version, value, updated_by) VALUES ('retention.assistant_threads', 2, '${JSON.stringify(rule)}', '${OWNER}')`);

  async function asApplication<T>(database: TestDatabase, work: (pool: pg.Pool) => Promise<T>): Promise<T> {
    const pool = new pg.Pool({ connectionString: database.appUrl });
    try {
      return await work(pool);
    } finally {
      await pool.end();
    }
  }

  const close = (database: TestDatabase, pinned?: 'clear' | 'keep') =>
    asApplication(database, (pool) => {
      const chats = chatsAtClose({ pinned, store: createSettingsStore(pool), logger });
      return changeInvestigationStatus(pool, { investigationId: FIRST, ownerId: OWNER, expectedVersion: 1, status: 'closed', beforeClose: (on) => chats.apply(FIRST, on), beforeCommit: nothing });
    });

  const callText = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT values_text, reply_text, instructions_text, tokens_in FROM assistant_run_calls');

  it.each([
    ['nothing saved and nothing pinned', undefined, undefined, false],
    ['keep saved', 'keep', undefined, true],
    ['clear saved', 'clear', undefined, false],
    ['keep pinned over a saved clear', 'clear', 'keep', true],
    ['clear pinned over a saved keep', 'keep', 'clear', false],
  ] as const)('with %s', async (_name, saved, pinned, kept) => {
    const database = await withChat();
    if (saved !== undefined) await save(database, saved);
    expect(await close(database, pinned)).toMatchObject({ outcome: 'changed' });
    expect(await count(database, 'assistant_turns')).toBe(kept ? 1 : 0);
    expect(await count(database, 'assistant_thread_clears')).toBe(kept ? 0 : 1);
    expect(await count(database, 'assistant_investigation_epochs', 'epoch = 1')).toBe(1);
    expect(await callText(database)).toEqual([{ values_text: kept ? 'SENTINEL-VALUES' : '', reply_text: kept ? 'SENTINEL-REPLY' : null, instructions_text: 'fixed instructions', tokens_in: 7 }]);
  });

  it('closes nothing when the saved value cannot be read, and logs the fixed code alone', async () => {
    const database = await withChat();
    await save(database, 'sometimes');
    await expect(close(database)).rejects.toMatchObject({ code: 'RETENTION_UNAVAILABLE' });
    expect(logger.error).toHaveBeenLastCalledWith({ event: 'settings.retention_unreadable', code: 'RETENTION_SETTING_UNREADABLE', setting: 'retention.assistant_threads' }, expect.any(String));
    expect(await rows(database.ownerUrl, `SELECT status FROM investigations WHERE id = '${FIRST}'`)).toEqual([{ status: 'open' }]);
    expect(await count(database, 'assistant_turns')).toBe(1);
  });

  it('keeps for the one investigation of that transaction only: the next statement on the connection clears', async () => {
    const database = await withChat();
    await withStore(database, (store) => store.append(turn({ investigationId: SECOND }), 0));
    await save(database, 'keep');
    const client = new pg.Client({ connectionString: database.appUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('neburyx.keep_assistant_threads', $1, true)", [FIRST]);
      await client.query(`UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = ANY($1)`, [[FIRST, SECOND]]);
      await client.query('COMMIT');
      expect(await count(database, 'assistant_threads', `investigation_id = '${FIRST}'`)).toBe(1);
      expect(await count(database, 'assistant_threads', `investigation_id = '${SECOND}'`)).toBe(0);
      await client.query(`UPDATE investigations SET status = 'archived', archived_at = now() WHERE id = '${FIRST}'`);
      expect(await count(database, 'assistant_threads')).toBe(0);
    } finally {
      await client.end();
    }
  });

  it('waits for a change of the rule that is being saved, and follows the new one', async () => {
    const database = await withChat();
    const writer = new pg.Client({ connectionString: database.ownerUrl });
    await writer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("SELECT pg_advisory_xact_lock(hashtextextended('retention.assistant_threads', 0))");
      await writer.query(`INSERT INTO settings (key, version, value, updated_by) VALUES ('retention.assistant_threads', 2, '"keep"', '${OWNER}')`);
      const closing = close(database);
      await waitUntilBlocked(database);
      await writer.query('COMMIT');
      expect(await closing).toMatchObject({ outcome: 'changed' });
      expect(await count(database, 'assistant_turns')).toBe(1);
    } finally {
      await writer.end();
    }
  });

  it('holds a removal of kept chats until a close that is reading the rule has committed', async () => {
    const database = await withChat();
    const closing = new pg.Client({ connectionString: database.ownerUrl });
    await closing.connect();
    try {
      await closing.query("BEGIN; SELECT pg_advisory_xact_lock_shared(hashtextextended('retention.assistant_threads', 0))");
      const removing = asApplication(database, (pool) => createThreadRemovalStore(pool).removeKeptChats({ pinned: undefined, batch: 50, beforeCommit: () => Promise.resolve() }));
      await waitUntilBlocked(database);
      await closing.query('COMMIT');
      expect(await removing).toBe(0);
    } finally {
      await closing.end();
    }
  });

  it('refuses a turn that began before a close that kept the chat, also after the reopening', async () => {
    const database = await withChat();
    await save(database, 'keep');
    await close(database);
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
    await withStore(database, async (store) => {
      expect(await store.append(turn(), 0)).toBe('refused');
      expect(await store.append(turn(), 1)).toBe('stored');
      expect((await store.read(FIRST, OWNER, 100)).turns).toHaveLength(2);
    });
  });

  it('clears a kept chat at an archive made under the clearing rule', async () => {
    const database = await withChat();
    await save(database, 'keep');
    await close(database);
    await asApplication(database, (pool) => {
      const chats = chatsAtClose({ pinned: 'clear', store: createSettingsStore(pool), logger });
      return changeInvestigationStatus(pool, { investigationId: FIRST, ownerId: OWNER, expectedVersion: 2, status: 'archived', beforeClose: (on) => chats.apply(FIRST, on), beforeCommit: nothing });
    });
    expect(await count(database, 'assistant_turns')).toBe(0);
  });

  it('gives a kept chat back after the reopening with what the read checks it by, unchanged', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn({ question: 'SENTINEL-QUESTION', maskOn: true, sensitivityVersion: 's1', policyVersion: 'investigator.g1.s0.m1' }), 0));
    await save(database, 'keep');
    const readBoth = () => withStore(database, async (store) => ({ turns: (await store.read(FIRST, OWNER, 100)).turns, context: await store.readContext(FIRST, OWNER, 100) }));
    const before = await readBoth();
    await close(database);
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
    expect(await readBoth()).toEqual(before);
    expect((await withStore(database, (store) => store.read(FIRST, OWNER, 100))).previousThreadClearedAt).toBeNull();
  });

  it('lets the owner clear a kept chat while the investigation is closed', async () => {
    const database = await withChat();
    await save(database, 'keep');
    await close(database);
    expect(await withStore(database, (store) => store.clearOwn(FIRST, OWNER))).toBe(true);
    expect(await count(database, 'assistant_turns')).toBe(0);
    expect((await callText(database))[0]).toMatchObject({ values_text: '', reply_text: null });
  });

  it('clears on a delete whatever the rule says', async () => {
    const database = await withChat();
    await save(database, 'keep');
    await asApplication(database, (pool) => deleteInvestigation(pool, { investigationId: FIRST, ownerId: OWNER, expectedVersion: 1, retentionDays: () => Promise.resolve(30), beforeCommit: nothing }));
    expect(await count(database, 'assistant_threads')).toBe(0);
    expect((await callText(database))[0]).toMatchObject({ values_text: '', reply_text: null });
  });

  const remove = (database: TestDatabase, pinned?: 'clear' | 'keep', beforeCommit: Parameters<ReturnType<typeof createThreadRemovalStore>['removeKeptChats']>[0]['beforeCommit'] = nothing, batch = 50) =>
    asApplication(database, (pool) => createThreadRemovalStore(pool).removeKeptChats({ pinned, batch, beforeCommit }));

  const waiting = (database: TestDatabase) => asApplication(database, (pool) => createThreadRemovalStore(pool).keptChatsExist());

  const untouched = async (database: TestDatabase) => {
    expect(await count(database, 'assistant_turns')).toBe(1);
    expect((await callText(database))[0]).toMatchObject({ values_text: 'SENTINEL-VALUES', reply_text: 'SENTINEL-REPLY' });
    expect(await count(database, 'assistant_thread_clears')).toBe(0);
  };

  /** A chat kept at a close. */
  async function kept(): Promise<TestDatabase> {
    const database = await withChat();
    await close(database, 'keep');
    return database;
  }

  it.each([
    ['the variable no longer set and nothing saved', undefined, undefined, 'default'],
    ['the variable changed to clear', 'keep', 'clear', 'variable'],
    ['the variable unset over a saved clear', 'clear', undefined, 'console'],
  ] as const)('removes a kept chat as a close under the clearing rule does, with %s', async (_name, saved, pinned, origin) => {
    const database = await kept();
    if (saved !== undefined) await save(database, saved === 'keep' ? 'keep' : 'clear');
    expect(await waiting(database)).toBe(true);
    const beforeCommit = vi.fn(nothing);
    expect(await remove(database, pinned, beforeCommit)).toBe(1);
    expect(beforeCommit).toHaveBeenCalledTimes(1);
    expect(beforeCommit).toHaveBeenCalledWith(origin, expect.anything());
    expect(await count(database, 'assistant_threads')).toBe(0);
    expect(await callText(database)).toEqual([{ values_text: '', reply_text: null, instructions_text: 'fixed instructions', tokens_in: 7 }]);
    expect(await count(database, 'assistant_runs')).toBe(1);
    expect(await count(database, 'assistant_thread_clears')).toBe(1);
    expect(await count(database, 'assistant_investigation_epochs', 'epoch = 2')).toBe(1);
    expect(await waiting(database)).toBe(false);
    expect(await remove(database, pinned, beforeCommit)).toBe(0);
    expect(beforeCommit).toHaveBeenCalledTimes(1);
  });

  it('touches neither the case notes nor an exported file', async () => {
    const database = await kept();
    const view = randomUUID();
    await rows(database.ownerUrl, `INSERT INTO saved_views (id, investigation_id, kind, name, notes, ai_notes, layout, query_context, mapping_hash, content_hash, counts_policy_version, created_by) VALUES ('${view}', '${FIRST}', 'named', 'View', 'what the analyst wrote', '[]', '{}', '{}', 'm', 'c', 'p', '${OWNER}')`);
    await rows(database.ownerUrl, `INSERT INTO exports (id, investigation_id, view_id, requested_by, policy_version, kind, format, status, storage_key, expires_at) VALUES ('${randomUUID()}', '${FIRST}', '${view}', '${OWNER}', 'p', 'view', 'json', 'ready', 'key', now() + interval '1 day')`);
    const held = async () => Promise.all(['saved_views', 'exports'].map((table) => rows(database.ownerUrl, `SELECT * FROM ${table}`)));
    const before = await held();
    expect(await remove(database, 'clear')).toBe(1);
    expect(await held()).toEqual(before);
  });

  it.each([
    ['a pin of keep over a saved clear', 'clear', 'keep'],
    ['a saved keep', 'keep', undefined],
  ] as const)('removes nothing under %s', async (_name, saved, pinned) => {
    const database = await kept();
    await save(database, saved);
    expect(await remove(database, pinned)).toBe(0);
    await untouched(database);
  });

  it('removes nothing while the saved value cannot be read', async () => {
    const database = await kept();
    await save(database, 'sometimes');
    await expect(remove(database)).rejects.toThrow();
    await untouched(database);
  });

  it('removes nothing when the event of the removal cannot be stored', async () => {
    const database = await kept();
    await expect(remove(database, 'clear', () => Promise.reject(new Error('the audit store is down')))).rejects.toThrow('the audit store is down');
    await untouched(database);
    expect(await waiting(database)).toBe(true);
  });

  it('takes a bounded number of investigations at a time, and leaves open ones alone', async () => {
    const database = await kept();
    await withStore(database, (store) => store.append(turn({ investigationId: SECOND }), 0));
    expect(await remove(database, 'clear', nothing, 1)).toBe(1);
    expect(await count(database, 'assistant_threads', `investigation_id = '${SECOND}'`)).toBe(1);
    expect(await remove(database, 'clear', nothing, 1)).toBe(0);
  });

  it('leaves a chat that a reopening at the same moment got to first', async () => {
    const database = await kept();
    const reopening = new pg.Client({ connectionString: database.ownerUrl });
    await reopening.connect();
    try {
      await reopening.query('BEGIN');
      await reopening.query(`UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
      const removal = remove(database, 'clear');
      await waitUntilBlocked(database);
      await reopening.query('COMMIT');
      expect(await removal).toBe(0);
      await untouched(database);
    } finally {
      await reopening.end();
    }
  });

  it('finds nothing to do on a database without the function', async () => {
    const database = await kept();
    await rows(database.ownerUrl, 'DROP FUNCTION assistant_remove_kept_chats(integer)');
    expect(await waiting(database)).toBe(false);
    expect(await remove(database, 'clear')).toBe(0);
    await untouched(database);
  });
});

describe('the store as the application role', () => {
  it('creates the thread, follows seq, moves last_turn_at, and reads the caller’s own thread only', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      expect(await store.epoch(FIRST, OWNER)).toBe(0);
      await store.append(turn({ at: new Date('2026-11-18T10:00:00Z') }), 0);
      await store.append(turn({ at: new Date('2026-11-18T10:05:00Z'), route: 'refuse', outcome: 'refused', cause: 'verdict', intent: undefined, entities: [], citationRefs: [], steps: 0, modelRef: undefined, promptVersion: undefined, tokensIn: undefined, tokensOut: undefined }), 0);
      await store.append(turn({ userId: OTHER }), 0);
      const own = await store.read(FIRST, OWNER, 100);
      expect(own.turns.map((held) => [held.seq, held.route, held.outcome, held.cause, held.citedElements])).toEqual([[1, 'ask', 'answered', undefined, 1], [2, 'refuse', 'refused', 'verdict', 0]]);
      expect((await store.read(FIRST, OTHER, 100)).turns).toHaveLength(1);
    });
    expect(await rows(database.ownerUrl, `SELECT last_turn_at FROM assistant_threads WHERE user_id = '${OWNER}'`)).toEqual([{ last_turn_at: new Date('2026-11-18T10:05:00Z') }]);
    expect(await rows(database.ownerUrl, `SELECT model_ref, tokens_in FROM assistant_turns WHERE cause = 'verdict'`)).toEqual([{ model_ref: null, tokens_in: null }]);
  });

  it('reads the caller’s last turns for the router with the references they ran and cited, oldest first, and nothing of another person, another investigation or older turns than the bound', async () => {
    const database = await seeded();
    const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
    await withStore(database, async (store) => {
      await store.append(turn({ at: new Date('2026-11-18T10:00:00Z'), intent: 'one' }), 0);
      await store.append(turn({ at: new Date('2026-11-18T10:05:00Z'), intent: 'two', entities: [{ role: 'id', ref: ref('A-1') }], citationRefs: [ref('A-2')] }), 0);
      await store.append(turn({ at: new Date('2026-11-18T10:10:00Z'), route: 'refuse', outcome: 'refused', cause: 'verdict', intent: undefined, steps: 0 }), 0);
      await store.append(turn({ userId: OTHER, intent: 'theirs', entities: [{ role: 'id', ref: ref('A-9') }] }), 0);
      await store.append(turn({ investigationId: SECOND, intent: 'elsewhere' }), 0);
      const context = await store.readContext(FIRST, OWNER, 2);
      expect(context.map((held) => [held.route, held.outcome, held.cause, held.intent])).toEqual([['ask', 'answered', undefined, 'two'], ['refuse', 'refused', 'verdict', undefined]]);
      expect(context[0]?.entities).toEqual([{ role: 'id', ref: ref('A-1') }]);
      expect(context[0]?.citationRefs).toEqual([ref('A-2')]);
      expect(JSON.stringify(await store.readContext(FIRST, OWNER, 100))).not.toMatch(/theirs|elsewhere|A-9/);
      expect(await store.readContext(FIRST, '0192f000-0000-7000-8000-0000000000ff', 100)).toEqual([]);
    });
  });

  it('refuses a turn for a closed or deleted investigation and for another epoch, writing nothing', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      expect(await store.append(turn(), 7)).toBe('refused');
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      expect(await store.append(turn(), 1)).toBe('refused');
      expect(await store.append(turn({ investigationId: randomUUID() }), 0)).toBe('refused');
    });
    expect(await count(database, 'assistant_threads')).toBe(0);
  });

  it('answers the fixed error for a failing statement, with no driver text', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      await expect(store.append({ ...turn(), questionHash: 'not-a-hash' }, 0)).rejects.toMatchObject({ code: 'ASSISTANT_THREAD_STORE_FAILED' });
      await expect(store.read('not-a-uuid', OWNER, 100)).rejects.toMatchObject({ code: 'ASSISTANT_THREAD_STORE_FAILED', message: 'the thread of an assistant turn could not be stored or read' });
    });
  });
});

describe('the writes of the store under retries, concurrency and the closing of the investigation', () => {
  it('is safe to write twice: a retry changes nothing, whatever the outcome of the first write', async () => {
    const database = await seeded();
    const first = turn();
    await withStore(database, async (store) => {
      expect(await store.append(first, 0)).toBe('stored');
      const before = await rows(database.ownerUrl, 'SELECT t.seq, h.last_turn_at FROM assistant_turns t JOIN assistant_threads h ON h.id = t.thread_id');
      expect(await store.append(first, 0)).toBe('duplicate');
      expect(await store.append({ ...first, at: new Date('2027-01-01T00:00:00Z') }, 0)).toBe('duplicate');
      expect(await rows(database.ownerUrl, 'SELECT t.seq, h.last_turn_at FROM assistant_turns t JOIN assistant_threads h ON h.id = t.thread_id')).toEqual(before);
    });
    expect(await count(database, 'assistant_turns')).toBe(1);
  });

  it('stores a turn once when the connection fails after the commit and the write is tried again', async () => {
    const database = await seeded();
    const state = { dropAfterCommit: true };
    const store = createPgAssistantThreadStore(contextOf(database), {
      createPool: (config) => {
        const real = new pg.Pool(config);
        return {
          connect: async () => {
            const client = await real.connect();
            return {
              query: async (text, values) => {
                const result = await client.query(text, values === undefined ? undefined : [...values]);
                if (text === 'COMMIT' && state.dropAfterCommit) {
                  state.dropAfterCommit = false;
                  throw new Error('the connection was lost after the commit');
                }
                return result;
              },
              release: () => client.release(),
            };
          },
          end: () => real.end(),
          on: (event, listener) => real.on(event, listener),
        };
      },
    });
    try {
      const first = turn();
      await expect(store.append(first, 0)).rejects.toMatchObject({ code: 'ASSISTANT_THREAD_STORE_FAILED' });
      expect(await count(database, 'assistant_turns')).toBe(1);
      expect(await store.append(first, 0)).toBe('duplicate');
      expect(await count(database, 'assistant_turns')).toBe(1);
      expect(await count(database, 'assistant_threads')).toBe(1);
    } finally {
      await store.close();
    }
  });

  it('keeps distinct, ordered seq for writers that append to one thread at once, and one thread for writers that create it at once', async () => {
    const database = await seeded();
    const one = createPgAssistantThreadStore(contextOf(database));
    const two = createPgAssistantThreadStore(contextOf(database));
    try {
      const first = await Promise.all([one.append(turn(), 0), two.append(turn(), 0), one.append(turn(), 0), two.append(turn(), 0)]);
      expect(first.filter((result) => result === 'stored')).toHaveLength(4);
      expect(await count(database, 'assistant_threads')).toBe(1);
      const more = await Promise.all(Array.from({ length: 8 }, (_unused, index) => (index % 2 === 0 ? one : two).append(turn(), 0)));
      expect(more.filter((result) => result === 'stored')).toHaveLength(8);
      expect((await rows(database.ownerUrl, 'SELECT seq FROM assistant_turns ORDER BY seq')).map((row) => row['seq'])).toEqual(Array.from({ length: 12 }, (_unused, index) => index + 1));
    } finally {
      await one.close();
      await two.close();
    }
  });

  it('never leaves a thread behind a close that races an append: the turn is stored and then cleared, or refused', async () => {
    const database = await seeded();
    for (let round = 0; round < 6; round += 1) {
      const id = randomUUID();
      await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${id}', 'alpha', 'i', '${OWNER}', 'Raced')`);
      await withStore(database, async (store) => {
        const [result] = await Promise.all([store.append(turn({ investigationId: id }), 0), rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${id}'`)]);
        expect(['stored', 'refused']).toContain(result);
      });
      expect(await count(database, 'assistant_threads', `investigation_id = '${id}'`), `round ${round}`).toBe(0);
    }
  });

  it('serializes an append against a closing transaction that holds the investigation: the append waits, then is refused, and nothing is left', async () => {
    const database = await seeded();
    const closer = new pg.Client({ connectionString: database.ownerUrl });
    await closer.connect();
    try {
      await closer.query('BEGIN');
      await closer.query(`UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      await withStore(database, async (store) => {
        const waiting = store.append(turn(), 0);
        waiting.catch(() => undefined);
        await waitUntilBlocked(database);
        await closer.query('COMMIT');
        expect(await waiting).toBe('refused');
      });
      expect(await count(database, 'assistant_threads')).toBe(0);
    } finally {
      await closer.end();
    }
  });

  it('serializes a close against an append of the real store that holds the investigation: the close waits, then clears the thread that append stored', async () => {
    const database = await seeded();
    const gate = { release: (): void => undefined };
    const held = new Promise<void>((resolve) => (gate.release = resolve));
    const state = { locked: false };
    const store = createPgAssistantThreadStore(contextOf(database), {
      createPool: (config) => {
        const real = new pg.Pool(config);
        return {
          connect: async () => {
            const client = await real.connect();
            return {
              query: async (text, values) => {
                const result = await client.query(text, values === undefined ? undefined : [...values]);
                if (text.includes('FOR SHARE')) {
                  state.locked = true;
                  await held;
                }
                return result;
              },
              release: () => client.release(),
            };
          },
          end: () => real.end(),
          on: (event, listener) => real.on(event, listener),
        };
      },
    });
    const closer = new pg.Client({ connectionString: database.ownerUrl });
    await closer.connect();
    try {
      const appending = store.append(turn(), 0);
      for (let attempt = 0; attempt < 200 && !state.locked; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      expect(state.locked).toBe(true);
      const closing = closer.query(`UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      await waitUntilBlocked(database);
      gate.release();
      expect(await appending).toBe('stored');
      await closing;
      expect(await count(database, 'assistant_threads')).toBe(0);
      expect(await rows(database.ownerUrl, `SELECT user_id FROM assistant_thread_clears WHERE investigation_id = '${FIRST}'`)).toEqual([{ user_id: OWNER }]);
      expect(await rows(database.ownerUrl, `SELECT epoch::int AS epoch FROM assistant_investigation_epochs WHERE investigation_id = '${FIRST}'`)).toEqual([{ epoch: 1 }]);
    } finally {
      await closer.end();
      await store.close();
    }
  });

  it('reads the turns and the clearing from one snapshot: a close that races the read never gives turns with the time they were cleared', async () => {
    const database = await seeded();
    for (let round = 0; round < 12; round += 1) {
      const id = randomUUID();
      await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${id}', 'alpha', 'i', '${OWNER}', 'Read race')`);
      await withStore(database, async (store) => {
        await store.append(turn({ investigationId: id }), 0);
        const [answer] = await Promise.all([store.read(id, OWNER, 100), rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${id}'`)]);
        expect(answer.turns.length > 0 && answer.previousThreadClearedAt !== null, `round ${round}`).toBe(false);
      });
    }
  });

  it('refuses a write that waited across a close and a reopen, whatever clock the turn carries', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      const started = await store.epoch(FIRST, OWNER);
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
      for (const at of [new Date('2000-01-01T00:00:00Z'), new Date(), new Date('2999-01-01T00:00:00Z')]) expect(await store.append(turn({ at }), started)).toBe('refused');
      expect(await count(database, 'assistant_threads')).toBe(0);
      expect(await store.append(turn(), await store.epoch(FIRST, OWNER))).toBe('stored');
    });
  });
});

describe('the text of a turn (0013)', () => {
  it('keeps the question, the mask state, the answer and the version in their columns, bounds the question in the database, and clears them with the thread when the investigation is closed', async () => {
    const database = await seeded();
    const answer = { blocks: [{ kind: 'sentences', items: [{ form: 'unbound', text: 'Account A-1 is listed.', cites: [] }] }] };
    await withStore(database, async (store) => {
      expect(await store.append(turn({ question: 'Which accounts?', maskOn: false, answer: answer as never }), 0)).toBe('stored');
    });
    const [held] = await rows(database.ownerUrl, 'SELECT question_text, mask_on, answer, sensitivity_version FROM assistant_turns');
    expect(held).toMatchObject({ question_text: 'Which accounts?', mask_on: false, answer, sensitivity_version: null });
    await expect(rows(database.ownerUrl, `UPDATE assistant_turns SET question_text = '${'q'.repeat(4001)}'`)).rejects.toThrow();
    await expect(rows(database.ownerUrl, `UPDATE assistant_turns SET answer = '[]'::jsonb`)).rejects.toThrow();
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed' WHERE id = '${FIRST}'`);
    expect(await rows(database.ownerUrl, 'SELECT 1 FROM assistant_turns')).toEqual([]);
  });

  it('tells the id of each turn in the read, and knows an id that the thread of another person or another investigation holds, and not one of the same thread', async () => {
    const database = await seeded();
    const id = randomUUID();
    await withStore(database, async (store) => {
      expect(await store.append(turn({ id, question: 'Which accounts?', maskOn: false }), 0)).toBe('stored');
      expect((await store.read(FIRST, OWNER, 10)).turns.map((entry) => entry.id)).toEqual([id]);
      expect(await store.turnIdTaken(id, FIRST, OWNER)).toBe(false);
      expect(await store.turnIdTaken(id, FIRST, randomUUID())).toBe(true);
      expect(await store.turnIdTaken(id, SECOND, OWNER)).toBe(true);
      expect(await store.turnIdTaken(randomUUID(), FIRST, OWNER)).toBe(false);
      expect(await store.turnIdTaken(id.toUpperCase(), FIRST.toUpperCase(), OWNER.toUpperCase())).toBe(false);
    });
  });

  it('turns the newest turn of a thread into an old row with the statement of the hand test tool, and changes nothing else of it', async () => {
    const database = await seeded();
    const statement = readFileSync(new URL('../../../../tools/dev/old-row-turn.sql', import.meta.url), 'utf8').replace(":'investigation'", `'${FIRST}'`);
    await withStore(database, async (store) => {
      expect(await store.append(turn({ question: 'Older?', maskOn: false }), 0)).toBe('stored');
      expect(await store.append(turn({ question: 'Newest?', maskOn: false, answer: { blocks: [{ kind: 'refusal', sentence: { form: 'frozen', text: 'No.' } }] } as never }), 0)).toBe('stored');
    });
    await rows(database.ownerUrl, statement);
    const held = await rows(database.ownerUrl, 'SELECT seq, question_text, mask_on, answer, sensitivity_version, outcome FROM assistant_turns ORDER BY seq');
    expect(held[0]).toMatchObject({ question_text: 'Older?', mask_on: false });
    expect(held[1]).toMatchObject({ question_text: null, mask_on: null, answer: null, sensitivity_version: null, outcome: 'answered' });
    await withStore(database, async (store) => {
      const read = await store.read(FIRST, OWNER, 10);
      expect(read.turns[1]).not.toHaveProperty('stored');
    });
  });

  it('leaves a turn written without the four columns (as before the file) with null in them, and the rollback note drops them without touching another table', async () => {
    const database = await seeded();
    const thread = randomUUID();
    await rows(database.ownerUrl, `INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ('${thread}', '${FIRST}', '${OWNER}', now(), now())`);
    await rows(database.ownerUrl, `INSERT INTO assistant_turns (id, thread_id, seq, at, route, outcome, question_hash) VALUES ('${randomUUID()}', '${thread}', 1, now(), 'ask', 'answered', '${HASH}')`);
    expect(await rows(database.ownerUrl, 'SELECT question_text, mask_on, answer, sensitivity_version FROM assistant_turns')).toEqual([{ question_text: null, mask_on: null, answer: null, sensitivity_version: null }]);
    // the rollback note of the file: the four columns go and nothing else changes
    await rows(database.ownerUrl, 'ALTER TABLE assistant_turns DROP COLUMN question_text, DROP COLUMN mask_on, DROP COLUMN answer, DROP COLUMN sensitivity_version');
    expect(await rows(database.ownerUrl, 'SELECT route, outcome, question_hash FROM assistant_turns')).toEqual([{ route: 'ask', outcome: 'answered', question_hash: HASH }]);
    expect(await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM assistant_threads')).toEqual([{ n: 1 }]);
  });
});

describe('the enterprise migrations 0010 to 0015 in order', () => {
  it('applies 0010, 0011, 0012, 0013, 0014 and 0015 one after another on a fresh database, records them in that order, and a second run has nothing to apply', async () => {
    const database = await postgres.newDatabase();
    const env = { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' };
    const files = readdirSync(PREVIEW_MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
    expect(files.map((name) => name.slice(0, 4)).filter((number) => number >= '0010' && number <= '0015')).toEqual(['0010', '0011', '0012', '0013', '0014', '0015']);
    const first = await runInProcess(env, SHIPPED, { extensionLoader: loader });
    expect([first.code, first.stderr]).toEqual([0, '']);
    const history = await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name');
    expect(history.map((row) => row.name)).toEqual(files.map((name) => name.replace(/\.sql$/, '')));
    expect(await rows(database.ownerUrl, "SELECT column_name FROM information_schema.columns WHERE table_name = 'assistant_thread_person_epochs' ORDER BY ordinal_position")).toEqual([{ column_name: 'investigation_id' }, { column_name: 'user_id' }, { column_name: 'epoch' }]);
    expect(await rows(database.ownerUrl, "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'assistant_runs' AND column_name = 'thread_epoch'")).toEqual([{ n: 1 }]);
    expect(await rows(database.ownerUrl, "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'assistant_turns' AND column_name IN ('question_text', 'mask_on', 'answer', 'sensitivity_version')")).toEqual([{ n: 4 }]);
    const second = await runInProcess(env, SHIPPED, { extensionLoader: loader });
    expect([second.code, second.stdout]).toEqual([0, 'nothing to apply\n']);
  });
});

describe('the clearing of one person’s own thread by the real store', () => {
  async function plantRuns(database: TestDatabase, actor: string, investigation: string): Promise<string> {
    const id = randomUUID();
    await rows(database.ownerUrl, `INSERT INTO assistant_runs (id, actor_id, investigation_id, source_id, trace_id, started_at, settings) VALUES ($1, $2, $3, 'alpha', 'trace', now(), '{}')`, [id, actor, investigation]);
    await rows(database.ownerUrl, `INSERT INTO assistant_run_calls (run_id, call_number, started_at, instructions_sha256, instructions_text, values_text, reply_text, status, tokens_in, tokens_out) VALUES ($1, 1, now(), 'sha', 'fixed instructions', 'SENTINEL-VALUES', 'SENTINEL-REPLY', 'answered', 7, 9)`, [id]);
    return id;
  }
  const fingerprint = async (database: TestDatabase): Promise<string> => JSON.stringify(await Promise.all(['investigations', 'saved_views', 'exports', 'sources'].map(async (table) => (await rows(database.ownerUrl, `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '' ORDER BY t::text), '')) AS h FROM ${table} t`))[0])));

  it('deletes the thread and its turns, blanks the call text of the person’s runs of the investigation, and leaves the rows, the counts, the other person, the other investigation and everything of the graph, notes and views', async () => {
    const database = await seeded();
    for (const [user, investigation] of [[OWNER, FIRST], [OTHER, FIRST], [OWNER, SECOND]] as const) await withStore(database, (store) => store.append(turn({ userId: user, investigationId: investigation, question: 'SENTINEL-QUESTION', maskOn: false }), 0));
    const mine = await plantRuns(database, OWNER, FIRST);
    const theirs = await plantRuns(database, OTHER, FIRST);
    const elsewhere = await plantRuns(database, OWNER, SECOND);
    const before = await fingerprint(database);
    expect(await withStore(database, (store) => store.clearOwn(FIRST, OWNER))).toBe(true);
    expect(await count(database, 'assistant_threads', `investigation_id = '${FIRST}' AND user_id = '${OWNER}'`)).toBe(0);
    expect(await count(database, 'assistant_turns', `question_text = 'SENTINEL-QUESTION'`)).toBe(2);
    expect(await count(database, 'assistant_threads', `user_id = '${OTHER}'`)).toBe(1);
    expect(await count(database, 'assistant_threads', `investigation_id = '${SECOND}'`)).toBe(1);
    const calls = async (id: string) => (await rows(database.ownerUrl, 'SELECT run_id, call_number, instructions_text, values_text, reply_text, status, tokens_in, tokens_out FROM assistant_run_calls WHERE run_id = $1', [id]))[0];
    expect(await calls(mine)).toEqual({ run_id: mine, call_number: 1, instructions_text: 'fixed instructions', values_text: '', reply_text: null, status: 'answered', tokens_in: 7, tokens_out: 9 });
    for (const id of [theirs, elsewhere]) expect(await calls(id)).toMatchObject({ values_text: 'SENTINEL-VALUES', reply_text: 'SENTINEL-REPLY' });
    expect(await count(database, 'assistant_runs')).toBe(3);
    expect(await fingerprint(database)).toBe(before);
  });

  it('says false and still blanks the text of a run that has no stored thread, and says false again on a repeat', async () => {
    const database = await seeded();
    const id = await plantRuns(database, OWNER, FIRST);
    expect(await withStore(database, (store) => store.clearOwn(FIRST, OWNER))).toBe(false);
    expect((await rows(database.ownerUrl, 'SELECT values_text, reply_text FROM assistant_run_calls WHERE run_id = $1', [id]))[0]).toEqual({ values_text: '', reply_text: null });
    expect(await withStore(database, (store) => store.clearOwn(FIRST, OWNER))).toBe(false);
  });

  it('forgets the person’s notice of an earlier closing, so a new thread that is cleared shows none', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn(), 0));
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed' WHERE id = '${FIRST}'`);
    expect(await count(database, 'assistant_thread_clears', `investigation_id = '${FIRST}'`)).toBe(1);
    expect(await withStore(database, (store) => store.clearOwn(FIRST, OWNER))).toBe(false);
    expect(await count(database, 'assistant_thread_clears', `investigation_id = '${FIRST}' AND user_id = '${OWNER}'`)).toBe(0);
    expect((await withStore(database, (store) => store.read(FIRST, OWNER, 10))).previousThreadClearedAt).toBeNull();
  });

  it('is one transaction: a statement that fails leaves the thread and the call text as they were, with the fixed error', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn(), 0));
    const id = await plantRuns(database, OWNER, FIRST);
    await rows(database.ownerUrl, `CREATE OR REPLACE FUNCTION fail_forget() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'DRIVER-TEXT canary'; END; $$`);
    await rows(database.ownerUrl, `CREATE TRIGGER fail_forget BEFORE DELETE ON assistant_thread_clears FOR EACH ROW EXECUTE FUNCTION fail_forget()`);
    await rows(database.ownerUrl, `INSERT INTO assistant_thread_clears (investigation_id, user_id, cleared_at) VALUES ('${FIRST}', '${OWNER}', now())`);
    const error = await withStore(database, (store) => store.clearOwn(FIRST, OWNER)).then(() => undefined, (failure: unknown) => failure);
    expect((error as Error).message).not.toMatch(/DRIVER-TEXT|canary/);
    expect(await count(database, 'assistant_threads', `user_id = '${OWNER}' AND investigation_id = '${FIRST}'`)).toBe(1);
    expect((await rows(database.ownerUrl, 'SELECT values_text, reply_text FROM assistant_run_calls WHERE run_id = $1', [id]))[0]).toEqual({ values_text: 'SENTINEL-VALUES', reply_text: 'SENTINEL-REPLY' });
  });

  it('is rolled back whole when a statement exceeds the store’s timeout', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn(), 0));
    const id = await plantRuns(database, OWNER, FIRST);
    const blocker = new pg.Client({ connectionString: database.ownerUrl });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query(`UPDATE assistant_run_calls SET status = 'answered' WHERE run_id = $1`, [id]);
    const quick = createPgAssistantThreadStore({ ...contextOf(database), statementTimeoutMs: 300, queryTimeoutMs: 600 });
    try {
      await expect(quick.clearOwn(FIRST, OWNER)).rejects.toThrow();
    } finally {
      await blocker.query('ROLLBACK');
      await blocker.end();
      await quick.close();
    }
    expect(await count(database, 'assistant_threads', `user_id = '${OWNER}' AND investigation_id = '${FIRST}'`)).toBe(1);
    expect((await rows(database.ownerUrl, 'SELECT values_text FROM assistant_run_calls WHERE run_id = $1', [id]))[0]).toEqual({ values_text: 'SENTINEL-VALUES' });
  });
});

describe('the count of a person’s own clearings and the writes of a turn that began before one', () => {
  const runStoreOf = (database: TestDatabase, over: Partial<ReturnType<typeof contextOf>> = {}) => createPgAssistantRunStore({ ...contextOf(database), ...over });
  const startOf = (id: string, actor: string, epoch: number | undefined) => ({ id, actorId: actor, investigationId: FIRST, sourceId: 'alpha', traceId: 't', startedAt: new Date('2026-11-18T10:00:00Z'), settings: {}, ...(epoch === undefined ? {} : { threadEpoch: epoch }) });
  const callStart = (runId: string, number: number) => ({ runId, number, startedAt: new Date('2026-11-18T10:00:01Z'), instructionsSha256: 'sha', instructionsText: 'fixed', valuesText: 'SENTINEL-VALUES' });
  const callEnd = (runId: string, number: number) => ({ runId, number, status: 'answered' as const, replyText: 'SENTINEL-REPLY', tokensIn: 3, tokensOut: 5, durationMs: 9 });
  const callText = async (database: TestDatabase, runId: string) => (await rows(database.ownerUrl, 'SELECT call_number, values_text, reply_text FROM assistant_run_calls WHERE run_id = $1 ORDER BY call_number', [runId])).map((row) => [row['call_number'], row['values_text'], row['reply_text']]);

  it('adds the person’s count to the investigation’s, moves it with each clearing and refuses a turn that read an older sum', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      expect(await store.epoch(FIRST, OWNER)).toBe(0);
      await store.clearOwn(FIRST, OWNER);
      expect([await store.epoch(FIRST, OWNER), await store.epoch(FIRST, OTHER), await store.epoch(SECOND, OWNER)]).toEqual([1, 0, 0]);
      expect(await store.append(turn(), 0)).toBe('refused');
      expect(await store.append(turn({ userId: OTHER }), 0)).toBe('stored');
      expect(await store.append(turn(), 1)).toBe('stored');
      expect((await store.read(FIRST, OWNER, 10)).epoch).toBe(1);
    });
    expect(await rows(database.ownerUrl, `SELECT epoch::int AS epoch FROM assistant_thread_person_epochs WHERE investigation_id = '${FIRST}' AND user_id = '${OWNER}'`)).toEqual([{ epoch: 1 }]);
  });

  it.each([
    ['closed', `status = 'closed', closed_at = now()`],
    ['archived', `status = 'archived', archived_at = now()`],
    ['soft-deleted', `deleted_at = now()`],
  ])('keeps the person’s count when the investigation is %s, so the sum only grows', async (_name, change) => {
    const database = await seeded();
    await withStore(database, async (store) => {
      await store.clearOwn(FIRST, OWNER);
      await store.append(turn({ userId: OTHER }), 0);
    });
    await rows(database.ownerUrl, `UPDATE investigations SET ${change} WHERE id = '${FIRST}'`);
    expect(await rows(database.ownerUrl, `SELECT epoch::int AS epoch FROM assistant_thread_person_epochs WHERE investigation_id = '${FIRST}'`)).toEqual([{ epoch: 1 }]);
    expect(await withStore(database, (store) => store.epoch(FIRST, OWNER))).toBe(2);
    expect(await withStore(database, (store) => store.epoch(FIRST, OTHER))).toBe(1);
  });

  it('never repeats a sum a turn holds across a clearing, a close, a reopen and another clearing, and refuses the turn that read before', async () => {
    const database = await seeded();
    const seen: number[] = [];
    await withStore(database, async (store) => {
      seen.push(await store.epoch(FIRST, OWNER));
      await store.clearOwn(FIRST, OWNER);
      seen.push(await store.epoch(FIRST, OWNER));
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
      seen.push(await store.epoch(FIRST, OWNER));
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
      await store.clearOwn(FIRST, OWNER);
      seen.push(await store.epoch(FIRST, OWNER));
      for (const old of seen.slice(0, -1)) expect(await store.append(turn(), old)).toBe('refused');
      expect(await store.append(turn(), seen.at(-1) ?? -1)).toBe('stored');
    });
    expect(seen).toEqual([0, 1, 2, 3]);
  });

  it('removes the person’s count only when the investigation row itself is deleted', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.clearOwn(FIRST, OWNER));
    expect(await count(database, 'assistant_thread_person_epochs')).toBe(1);
    await rows(database.ownerUrl, `DELETE FROM investigations WHERE id = '${FIRST}'`);
    expect(await count(database, 'assistant_thread_person_epochs')).toBe(0);
  });

  it('bounds the count: a negative one is refused by the database', async () => {
    const database = await seeded();
    await expect(rows(database.ownerUrl, `INSERT INTO assistant_thread_person_epochs (investigation_id, user_id, epoch) VALUES ('${FIRST}', '${OWNER}', -1)`)).rejects.toThrow();
    await expect(rows(database.ownerUrl, `UPDATE assistant_runs SET thread_epoch = -1`)).resolves.toEqual([]);
  });

  it('writes the text of a call while the count holds, and none of it once the person has cleared, whether the write is first, late or repeated', async () => {
    const database = await seeded();
    const runs = runStoreOf(database);
    const store = createPgAssistantThreadStore(contextOf(database));
    try {
      const runId = randomUUID();
      const epoch = await store.epoch(FIRST, OWNER);
      await runs.begin(startOf(runId, OWNER, epoch));
      await runs.beginCall(callStart(runId, 1));
      await runs.endCall(callEnd(runId, 1));
      expect(await callText(database, runId)).toEqual([[1, 'SENTINEL-VALUES', 'SENTINEL-REPLY']]);
      await store.clearOwn(FIRST, OWNER);
      expect(await callText(database, runId)).toEqual([[1, '', null]]);
      await runs.beginCall(callStart(runId, 2));
      await runs.endCall(callEnd(runId, 2));
      await runs.endCall(callEnd(runId, 1));
      await runs.beginCall(callStart(runId, 2));
      expect(await callText(database, runId)).toEqual([[1, '', null], [2, '', null]]);
      expect((await rows(database.ownerUrl, 'SELECT tokens_in, tokens_out, status FROM assistant_run_calls WHERE run_id = $1 AND call_number = 2', [runId]))[0]).toEqual({ tokens_in: 3, tokens_out: 5, status: 'answered' });
      const stale = randomUUID();
      await runs.begin(startOf(stale, OWNER, epoch));
      await runs.beginCall(callStart(stale, 1));
      const none = randomUUID();
      await runs.begin(startOf(none, OWNER, undefined));
      await runs.beginCall(callStart(none, 1));
      expect([await callText(database, stale), await callText(database, none)]).toEqual([[[1, '', null]], [[1, '', null]]]);
      const fresh = randomUUID();
      await runs.begin(startOf(fresh, OWNER, await store.epoch(FIRST, OWNER)));
      await runs.beginCall(callStart(fresh, 1));
      const theirs = randomUUID();
      await runs.begin(startOf(theirs, OTHER, 0));
      await runs.beginCall(callStart(theirs, 1));
      expect([await callText(database, fresh), await callText(database, theirs)]).toEqual([[[1, 'SENTINEL-VALUES', null]], [[1, 'SENTINEL-VALUES', null]]]);
    } finally {
      await runs.close();
      await store.close();
    }
  });

  it.each(['clear', 'keep'] as const)('stores no text of a call that ends after a close under %s, also after the reopening', async (rule) => {
    const database = await seeded();
    const runs = runStoreOf(database);
    const store = createPgAssistantThreadStore(contextOf(database));
    try {
      const runId = randomUUID();
      await runs.begin(startOf(runId, OWNER, await store.epoch(FIRST, OWNER)));
      await runs.beginCall(callStart(runId, 1));
      const client = new pg.Client({ connectionString: database.appUrl });
      await client.connect();
      try {
        await client.query('BEGIN');
        if (rule === 'keep') await client.query("SELECT set_config('neburyx.keep_assistant_threads', $1, true)", [FIRST]);
        await client.query(`UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
        await client.query('COMMIT');
      } finally {
        await client.end();
      }
      await runs.endCall(callEnd(runId, 1));
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
      await runs.beginCall(callStart(runId, 2));
      const stored = await callText(database, runId);
      expect(stored.map((row) => row[2])).toEqual([null, null]);
      expect(stored[1]?.[1]).toBe('');
      expect(stored[0]?.[1]).toBe(rule === 'keep' ? 'SENTINEL-VALUES' : '');
    } finally {
      await runs.close();
      await store.close();
    }
  });

  it.each(['beginCall', 'endCall'] as const)('waits for a clearing that holds the investigation row and then writes no text, for a %s on its own connection', async (step) => {
    const database = await seeded();
    const runs = runStoreOf(database);
    const runId = randomUUID();
    try {
      await runs.begin(startOf(runId, OWNER, 0));
      if (step === 'endCall') await runs.beginCall(callStart(runId, 1));
      const clearing = new pg.Client({ connectionString: database.ownerUrl });
      await clearing.connect();
      await clearing.query('BEGIN');
      await clearing.query(`SELECT 1 FROM investigations WHERE id = '${FIRST}' FOR NO KEY UPDATE`);
      const late = step === 'beginCall' ? runs.beginCall(callStart(runId, 1)) : runs.endCall(callEnd(runId, 1));
      await waitUntilBlocked(database);
      await clearing.query(`INSERT INTO assistant_thread_person_epochs (investigation_id, user_id, epoch) VALUES ('${FIRST}', '${OWNER}', 1)`);
      await clearing.query('COMMIT');
      await clearing.end();
      await late;
      // the start of the call that was written before the clearing is the clearing's to blank (the statements above stand in for its count only); the late write adds no text
      expect(await callText(database, runId)).toEqual(step === 'beginCall' ? [[1, '', null]] : [[1, 'SENTINEL-VALUES', null]]);
    } finally {
      await runs.close();
    }
  });

  it('writes the call without its text, in a statement of its own, and says the guard could not be read', async () => {
    const database = await seeded();
    const runs = runStoreOf(database);
    const runId = randomUUID();
    try {
      await runs.begin(startOf(runId, OWNER, 0));
      await rows(database.ownerUrl, 'ALTER TABLE assistant_thread_person_epochs RENAME TO assistant_thread_person_epochs_away');
      await expect(runs.beginCall(callStart(runId, 1))).rejects.toBeInstanceOf(AssistantRunGuardError);
      await expect(runs.endCall(callEnd(runId, 1))).rejects.toBeInstanceOf(AssistantRunGuardError);
      expect(await callText(database, runId)).toEqual([[1, '', null]]);
    } finally {
      await runs.close();
    }
  });
});

describe('the notice of an earlier closing and the rollback of the person’s count', () => {
  it('shows no notice after a closing, a reopening, a new chat and a clearing of it, for a read and for a read again on a new connection', async () => {
    const database = await seeded();
    await withStore(database, (store) => store.append(turn(), 0));
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed', closed_at = now() WHERE id = '${FIRST}'`);
    expect((await withStore(database, (store) => store.read(FIRST, OWNER, 10))).previousThreadClearedAt).not.toBeNull();
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', closed_at = NULL WHERE id = '${FIRST}'`);
    await withStore(database, async (store) => {
      expect(await store.append(turn(), await store.epoch(FIRST, OWNER))).toBe('stored');
      expect(await store.clearOwn(FIRST, OWNER)).toBe(true);
      expect(await store.read(FIRST, OWNER, 10)).toMatchObject({ turns: [], previousThreadClearedAt: null });
    });
    expect(await withStore(database, (store) => store.read(FIRST, OWNER, 10))).toMatchObject({ turns: [], previousThreadClearedAt: null });
  });

  it('is undone by the rollback instructions of the file, which drop the table and the column and touch nothing else', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      await store.append(turn(), 0);
      await store.clearOwn(FIRST, OWNER);
      await store.append(turn({ userId: OTHER }), 0);
    });
    await rows(database.ownerUrl, `INSERT INTO assistant_runs (id, actor_id, investigation_id, source_id, trace_id, started_at, settings, thread_epoch) VALUES ('${randomUUID()}', '${OWNER}', '${FIRST}', 'alpha', 't', now(), '{}', 1)`);
    const tables = ['assistant_threads', 'assistant_turns', 'assistant_runs', 'assistant_investigation_epochs', 'assistant_thread_clears', 'investigations'];
    const before = await Promise.all(tables.map((table) => count(database, table)));
    const file = readFileSync(join(PREVIEW_MIGRATIONS, '0014-assistant-thread-person-epochs.sql'), 'utf8');
    const rollback = /^-- Rollback \(by hand[^)]*\): (.*)$/mu.exec(file)?.[1] ?? '';
    expect(rollback).toBe('ALTER TABLE assistant_runs DROP COLUMN thread_epoch; DROP TABLE assistant_thread_person_epochs; no other table is touched.');
    await rows(database.ownerUrl, rollback.replace(/; no other table is touched\.$/u, ''));
    expect(await rows(database.ownerUrl, "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'assistant_thread_person_epochs'")).toEqual([{ n: 0 }]);
    expect(await rows(database.ownerUrl, "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'assistant_runs' AND column_name = 'thread_epoch'")).toEqual([{ n: 0 }]);
    expect(await Promise.all(tables.map((table) => count(database, table)))).toEqual(before);
    expect((await columnsOf(database, 'assistant_runs')).join()).toBe('id,actor_id,investigation_id,source_id,trace_id,started_at,finished_at,outcome,calls,settings');
  });
});

describe('the list of a person’s threads and its index', () => {
  const MORE = Array.from({ length: 5 }, (_, index) => `0192f000-0000-7000-8000-0000000000${String(30 + index)}`);

  it('creates the index on the person, the last turn and the thread id in that order, and its rollback instruction drops it and nothing else', async () => {
    const database = await seeded();
    const index = await rows(database.ownerUrl, "SELECT indexdef FROM pg_indexes WHERE indexname = 'assistant_threads_by_person_recent'");
    expect(String(index[0]?.['indexdef'])).toMatch(/\(user_id, last_turn_at DESC, id DESC\)/u);
    const file = readFileSync(join(PREVIEW_MIGRATIONS, '0015-assistant-thread-list-index.sql'), 'utf8');
    expect(/^-- Rollback \(by hand[^)]*\): (.*)$/mu.exec(file)?.[1]).toBe('DROP INDEX assistant_threads_by_person_recent; no other object is touched.');
    const before = await count(database, 'pg_indexes', "tablename = 'assistant_threads'");
    await rows(database.ownerUrl, 'DROP INDEX assistant_threads_by_person_recent');
    expect(await count(database, 'pg_indexes', "tablename = 'assistant_threads'")).toBe(before - 1);
  });

  it('lists the person’s own threads newest last turn first with the count of turns and the newest stored question, and pages through threads of one timestamp', async () => {
    const database = await seeded();
    for (const id of MORE) await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${id}', 'alpha', 'i', '${OWNER}', 'Account')`);
    await withStore(database, async (store) => {
      await store.append(turn({ investigationId: FIRST, question: 'older question', maskOn: false, at: new Date('2026-11-18T09:00:00Z') }), 0);
      await store.append(turn({ investigationId: FIRST, question: 'newest question', maskOn: false, at: new Date('2026-11-18T11:00:00Z') }), 0);
      await store.append(turn({ investigationId: FIRST, question: undefined, answer: undefined, maskOn: undefined, outcome: 'waiting', at: new Date('2026-11-18T12:00:00Z') }), 0);
      await store.append(turn({ investigationId: SECOND, userId: OWNER, question: undefined, answer: undefined, maskOn: undefined, at: new Date('2026-11-18T08:00:00Z') }), 0);
      for (const id of MORE) await store.append(turn({ investigationId: id, at: new Date('2026-11-17T10:00:00Z') }), 0);
      await store.append(turn({ investigationId: FIRST, userId: OTHER, question: 'not mine', maskOn: false, at: new Date('2026-11-18T13:00:00Z') }), 0);
      const first = await store.listOwn(OWNER, undefined, 3);
      expect(first.map((row) => row.investigationId)).toEqual([FIRST, SECOND, expect.any(String)]);
      expect(first[0]).toMatchObject({ turns: 3, lastQuestion: 'newest question', lastTurnAt: '2026-11-18T12:00:00.000Z' });
      expect(first[1]).toMatchObject({ turns: 1, lastQuestion: null });
      const seen: string[] = [];
      let after: { key: string; id: string } | undefined;
      for (;;) {
        const page = await store.listOwn(OWNER, after, 2);
        seen.push(...page.map((row) => row.investigationId));
        const last = page.at(-1);
        if (page.length < 2 || last === undefined) break;
        after = { key: last.key, id: last.threadId };
      }
      expect(seen).toHaveLength(2 + MORE.length);
      expect(new Set(seen).size).toBe(2 + MORE.length);
      expect(seen).not.toContain(undefined);
      // the lookup of which investigations have a thread of the caller: the caller's own only, ids only, and none for an id with no thread
      const asked = [FIRST, SECOND, ...MORE, '0192f000-0000-7000-8000-00000000ffff'];
      expect([...(await store.withThreads(OWNER, asked))].sort()).toEqual([FIRST, SECOND, ...MORE].sort());
      expect(await store.withThreads(OTHER, [FIRST, SECOND])).toEqual([FIRST]);
      expect(await store.withThreads(OWNER, [])).toEqual([]);
    });
  });
});
