import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditEvent, AuditSink, AuditTransaction } from '@neburyx/contracts';
import { AgentRunStoreError, createPgAgentRunStore, createPgSavedListStore, type AgentRunStore, type SavedListStore } from '@neburyx/ee-ask';
import { createLocalEvidencePackStore } from '@neburyx/ee-evidence';
import { createSamplePack } from '@neburyx/ee-evidence/testing';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { uuidv7 } from '../identity/uuid.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { createAuditStore, type AuditStore } from './store-sink.js';
import { wireAudit, type AuditWiring } from './wiring.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };

const OWNER = '00000000-0000-4000-9000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';

let postgres: TestPostgres;
const folders: string[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

interface Held {
  readonly database: TestDatabase;
  readonly wiring: AuditWiring;
  readonly lines: string[];
  readonly store: AuditStore;
}

/** A migrated database and the application's audit wiring with a stdout that records the trace of every line. */
async function held(): Promise<Held> {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'local', 'local', 'Local user')`, [OWNER]);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ($1, 'alpha', 'i', $2, 'Saved work')`, [INVESTIGATION, OWNER]);
  const store = createAuditStore({ databaseUrl: database.appUrl, poolSize: 1, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  const lines: string[] = [];
  const stdout: AuditSink = { record: (event) => Promise.resolve(void lines.push(event.traceId)) };
  const wiring = wireAudit({ sinkNames: ['postgres', 'stdout'], store, settings: { queueSize: 100, retryLimit: 0, retryWaitMs: 10, writeTimeoutMs: 5000 }, logger: { warn: () => undefined }, stdout });
  return { database, wiring, lines, store };
}

const contextOf = (database: TestDatabase) => ({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined });

/** Makes every COMMIT that wrote a row of the table fail in the database. */
async function failingCommit(database: TestDatabase, table: string, on: 'INSERT' | 'UPDATE'): Promise<void> {
  await rows(database.ownerUrl, `CREATE FUNCTION refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused at commit'; END $$`);
  await rows(database.ownerUrl, `CREATE CONSTRAINT TRIGGER refuse_commit AFTER ${on} ON ${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_commit()`);
}

const allowCommit = (database: TestDatabase, table: string) => rows(database.ownerUrl, `DROP TRIGGER refuse_commit ON ${table}`);

const eventOf = (traceId: string): AuditEvent => ({ actorId: OWNER, actorRole: 'investigator', action: 'investigation.update', result: 'success', traceId });

/** The lines and the stored rows of one trace, after the copy queue has run. */
async function seen({ database, wiring, lines }: Held, traceId: string) {
  await vi.waitFor(() => expect(wiring.copyQueue?.counts().queued).toBe(0));
  const stored = await rows(database.ownerUrl, 'SELECT 1 FROM audit_events WHERE trace_id = $1', [traceId]);
  return { lines: lines.filter((line) => line === traceId).length, stored: stored.length };
}

type ErrorMatch = string | (new (...args: never[]) => Error);

const NOT_COMMITTED = 'the evidence pack record was not committed';

interface Owner {
  readonly name: string;
  readonly table: string;
  readonly on: 'INSERT' | 'UPDATE';
  /** What the write ends in when its COMMIT fails, and when the COMMIT answers ROLLBACK. */
  readonly failure: { readonly refused: ErrorMatch; readonly aborted: ErrorMatch };
  /** Opens the owner and answers the one write that records an event in its transaction, and how much of that write the database holds. */
  readonly open: (under: Held) => Promise<{ write: (record: (transaction: AuditTransaction | undefined) => Promise<void>) => Promise<unknown>; kept: () => Promise<number>; close: () => Promise<unknown> }>;
}

const rowsOf = async (database: TestDatabase, from: string): Promise<number> => (await rows(database.ownerUrl, `SELECT 1 FROM ${from}`)).length;

const LIMITS = { reads: 40, timeMs: 60_000, steps: 20, rows: 2_000, references: 2_000 };

async function runStore(database: TestDatabase): Promise<{ store: AgentRunStore & { close(): Promise<void> }; id: string }> {
  const store = createPgAgentRunStore(contextOf(database));
  const id = randomUUID();
  await store.insert({ id, userId: OWNER, investigationId: INVESTIGATION, sourceId: 'alpha', mask: false, policyVersion: 'p1', mappingVersion: 'm1', planVersion: 'plan.1', limits: LIMITS, ownerId: 'owner-a', summary: [{ key: 'look', producesLeads: false, state: 'not run' }] });
  await store.release(id, 'owner-a');
  return { store, id };
}

const OWNERS: readonly Owner[] = [
  {
    name: 'a decision on a waiting run',
    table: 'agent_runs',
    on: 'UPDATE',
    failure: { refused: AgentRunStoreError, aborted: AgentRunStoreError },
    open: async ({ database }) => {
      const { store, id } = await runStore(database);
      const wait = { id: randomUUID(), stepKey: 'look', tool: 'pack_pattern_0', position: 0, maxReads: 4, readsLeft: 30 };
      await store.enterWait(id, 'owner-a', 600_000, wait);
      return { write: (record) => store.requestDecision(id, wait.id, 'confirm', record), kept: () => rowsOf(database, 'agent_runs WHERE wait_decision IS NOT NULL'), close: () => store.close() };
    },
  },
  {
    name: 'the closing event of a run',
    table: 'agent_runs',
    on: 'UPDATE',
    failure: { refused: AgentRunStoreError, aborted: AgentRunStoreError },
    open: async ({ database }) => {
      const { store, id } = await runStore(database);
      await store.claimEnd(id, 'owner-a', 'failed', undefined);
      return { write: (record) => store.logClose(id, 'owner-a', record), kept: () => rowsOf(database, 'agent_runs WHERE close_logged'), close: () => store.close() };
    },
  },
  {
    name: 'a saved checked list',
    table: 'checked_lists',
    on: 'INSERT',
    failure: { refused: 'the saved list store failed', aborted: 'the saved list store failed' },
    open: ({ database }) => {
      const store: SavedListStore = createPgSavedListStore(contextOf(database));
      const runId = randomUUID();
      const document = {
        listId: randomUUID(),
        savedBy: OWNER,
        savedAt: '2026-12-03T22:14:00.000Z',
        runId,
        runShortId: runId.slice(0, 8),
        sourceId: 'alpha',
        bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: 'plan.1', sourceIdentity: 'i' },
        runState: 'finished' as const,
        references: [],
        items: [],
      };
      return Promise.resolve({
        write: (record) =>
          store.transaction(async (work) => {
            await work.replaceOwn(INVESTIGATION, document);
            await record(work.audit);
          }),
        kept: () => rowsOf(database, 'checked_lists'),
        close: () => store.close(),
      });
    },
  },
  {
    name: 'an evidence pack',
    table: 'evidence_packs',
    on: 'INSERT',
    failure: { refused: 'refused at commit', aborted: NOT_COMMITTED },
    open: async ({ database }) => {
      const directory = await mkdtemp(join(tmpdir(), 'commit-copy-'));
      folders.push(directory);
      const pool = testPool(database.appUrl);
      const store = createLocalEvidencePackStore({ directory, db: pool });
      const sample = await createSamplePack();
      let made = 0;
      return {
        write: (record) =>
          store.append({ packId: `pack-${(made += 1)}`, investigationId: INVESTIGATION, sourceId: 'alpha', createdBy: OWNER, createdAtUtc: '2026-12-10T10:00:00.000Z', sourceIdentityHash: 'c'.repeat(64), policyVersion: '7', sha256: sample.sha256 }, [sample.bytes], (_stored, transaction) =>
            record(transaction),
          ),
        kept: async () => (await rowsOf(database, 'evidence_packs')) + (await readdir(directory)).length,
        close: () => pool.end(),
      };
    },
  },
];

describe.each(OWNERS)('the transaction of $name', ({ table, on, failure, open }) => {
  it('sends no stdout copy when its COMMIT fails, and one when it succeeds', async () => {
    const under = await held();
    const owner = await open(under);
    const { readAudit } = under.wiring;
    const writing = (traceId: string) => owner.write((transaction) => readAudit.record(eventOf(traceId), transaction === undefined ? undefined : { transaction }));
    try {
      await failingCommit(under.database, table, on);
      await expect(writing('refused')).rejects.toThrow(failure.refused);
      expect(await seen(under, 'refused')).toEqual({ lines: 0, stored: 0 });
      await allowCommit(under.database, table);
      await writing('committed');
      expect(await seen(under, 'committed')).toEqual({ lines: 1, stored: 1 });
    } finally {
      await owner.close();
      await under.store.close();
    }
  });

  it('reports a failure when the COMMIT answers ROLLBACK: nothing is stored and nothing is sent', async () => {
    const under = await held();
    const owner = await open(under);
    const { readAudit } = under.wiring;
    try {
      const write = owner.write(async (transaction) => {
        await readAudit.record(eventOf('aborted'), transaction === undefined ? undefined : { transaction });
        // a statement that fails and is not passed on leaves the transaction aborted: PostgreSQL then answers COMMIT with ROLLBACK and no error
        await transaction?.query('SELECT 1 / 0').catch(() => undefined);
      });
      await expect(write).rejects.toThrow(failure.aborted);
      expect(await seen(under, 'aborted')).toEqual({ lines: 0, stored: 0 });
      expect(await owner.kept()).toBe(0);
    } finally {
      await owner.close();
      await under.store.close();
    }
  });
});
