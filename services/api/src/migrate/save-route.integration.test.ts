import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { entityViewKey, ExtensionRefusal, type AgentRunEntry, type SavedCheckedListDocument, type AuditEvent, type AuditSink, type ElementRefs, type ExtensionRequest, type SummaryReading } from '@neburyx/contracts';
import { createPgAgentRunStore, createPgSavedListStore, createRunRecordReader, createSaveCheckedListRoute } from '@neburyx/ee-ask';
import { changeInvestigationStatus, deleteInvestigation, restoreInvestigation } from '../db/investigations-repository.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };

const OWNER = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const SOURCE = 'alpha';
const PLAN = 'plan.1';
const key = (id: string): string => entityViewKey({ sourceId: SOURCE, entityType: 'TypeA', stableId: id });

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const entry = (stepId: string, stepKey: string): AgentRunEntry => ({ stepId, stepKey, tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 }, references: [key(stepId)] });

/** A finished run of the person on the investigation, with two read steps; its ID. */
async function insertRun(database: TestDatabase): Promise<string> {
  const runId = randomUUID();
  await rows(
    database.ownerUrl,
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, steps, usage_steps, completed_calls, released)
     VALUES ($1, $2, $3, $4, false, 'p1', 'm1', $5, 'none', 'finished', 100, 60000, 10, 1000, 1000, now(), now() + interval '1 minute', now(), now() + interval '1 hour', $6, now(), $7::jsonb, $8::jsonb, 2, 2, true)`,
    [runId, OWNER, INVESTIGATION, SOURCE, PLAN, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: 'done' }, { key: 'widen', producesLeads: false, state: 'done' }]), JSON.stringify([entry('step-1', 'read-selection'), entry('step-2', 'widen')])],
  );
  return runId;
}

/** A migrated database holding one person, a source, one open investigation and one finished run of that person with two read steps. */
async function seeded(): Promise<{ readonly database: TestDatabase; readonly runId: string }> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([result.code, result.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${OWNER}', 'issuer', 'one', 'One'), ('${OTHER}', 'issuer', 'two', 'Two')`);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('${SOURCE}', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${INVESTIGATION}', '${SOURCE}', 'i', '${OWNER}', 'A title')`);
  const runId = await insertRun(database);
  await rows(database.ownerUrl, `CREATE TABLE audit_probe (action text NOT NULL, investigation_id uuid, detail jsonb)`);
  await rows(database.ownerUrl, `GRANT INSERT, SELECT ON audit_probe TO ${database.appRole}`);
  return { database, runId };
}

const contextOf = (database: TestDatabase) => ({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined });

interface Probe {
  /** `before`: fails before writing; `after`: writes the event through the transaction, then fails. */
  failing: 'before' | 'after' | undefined;
  /** Runs while the event is written, inside the save's transaction. */
  during?: () => Promise<void>;
}

/** A durable writer that stores its event in a table of the test, through the transaction it is handed, as the application's audit store does. */
const probeSink = (probe: Probe): AuditSink => ({
  async record(event: AuditEvent, options) {
    if (probe.failing === 'before') throw new Error('the audit store is down');
    if (options?.transaction === undefined) throw new Error('a privileged event is written through the transaction of its change');
    await options.transaction.query('INSERT INTO audit_probe (action, investigation_id, detail) VALUES ($1, $2, $3::jsonb)', [event.action, event.investigationId ?? null, JSON.stringify(event.detail)]);
    await probe.during?.();
    if (probe.failing === 'after') throw new Error('the insert failed after the event was written');
  },
});

/** Whether another connection can take the investigation's row now: false while a save holds it. */
async function rowIsFree(database: TestDatabase): Promise<boolean> {
  const client = new pg.Client({ connectionString: database.ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM investigations WHERE id = $1 FOR UPDATE NOWAIT', [INVESTIGATION]);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') return false;
    throw error;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

interface Changes {
  /** The scope now, over the run's own. */
  readonly scope?: Partial<{ policyVersion: string; mask: boolean; mappingVersion: string }>;
  /** The plan version the server runs now. */
  readonly planVersion?: string;
  /** The keys the gate no longer returns. */
  readonly hidden?: ReadonlySet<string>;
}

async function withRoute<T>(database: TestDatabase, probe: Probe, work: (save: (runId: string, onRead?: () => Promise<void>) => Promise<unknown>) => Promise<T>, changes: Changes = {}): Promise<T> {
  const context = contextOf(database);
  const runs = createPgAgentRunStore(context);
  const lists = createPgSavedListStore(context);
  const readRecord = createRunRecordReader({ store: runs, planVersion: changes.planVersion ?? PLAN, resolveScope: async () => ({ status: 'ok', scope: { policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'none', sourceId: SOURCE, mask: false, ...changes.scope } }) });
  const route = createSaveCheckedListRoute({ runs, readRecord, lists, durable: () => probeSink(probe), newId: () => randomUUID() });
  const save = (runId: string, onRead?: () => Promise<void>) =>
    route
      .handler({
        principalId: OWNER,
        principalRole: 'investigator',
        traceId: 'trace-1',
        params: { id: INVESTIGATION },
        body: { runId },
        investigation: { id: INVESTIGATION, sourceId: SOURCE },
        audit: { record: async () => undefined },
        investigationReadable: async () => undefined,
        sourceGranted: async () => true,
        checkStored: async (_scope: unknown, copies: readonly unknown[]) => ({ restricted: false, sourceChanged: false, copies: copies.map(() => 'checked') }),
        readElements: async (_scope: unknown, refs: ElementRefs) => {
          await onRead?.();
          const shown = refs.entities.filter((ref) => !(changes.hidden ?? new Set()).has(key(ref.stableId)));
          return { nodes: shown.map((ref) => ({ ref })), edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0 }, uncounted: 0 } as unknown as SummaryReading;
        },
        packPatterns: () => ({ version: 'none', patterns: [] }),
      } as unknown as ExtensionRequest)
      .catch((error: unknown) => error);
  try {
    return await work(save);
  } finally {
    await Promise.all([runs.close(), lists.close()]);
  }
}

const listCount = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT count(*) AS n FROM checked_lists'))[0]?.['n']);
const eventCount = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT count(*) AS n FROM audit_probe'))[0]?.['n']);

describe('saving a checked list against Postgres', () => {
  it('AuditFailureStoresNothing: a failed writer stores no list and answers AUDIT_UNAVAILABLE, and a retry once it is back stores exactly one', async () => {
    const { database, runId } = await seeded();
    const probe: Probe = { failing: 'before' };
    await withRoute(database, probe, async (save) => {
      const refused = await save(runId);
      expect(refused).toBeInstanceOf(ExtensionRefusal);
      expect((refused as ExtensionRefusal).code).toBe('AUDIT_UNAVAILABLE');
      expect([await listCount(database), await eventCount(database)]).toEqual([0, 0]);
      probe.failing = undefined;
      const saved = await save(runId);
      expect(saved).toMatchObject({ runShortId: runId.slice(0, 8) });
      expect([await listCount(database), await eventCount(database)]).toEqual([1, 1]);
    });
  });

  it('OneTransactionRowAndEvent: a failure after the event was written commits neither the event nor the row', async () => {
    const { database, runId } = await seeded();
    await withRoute(database, { failing: 'after' }, async (save) => {
      const refused = await save(runId);
      expect((refused as ExtensionRefusal).code).toBe('AUDIT_UNAVAILABLE');
      expect([await listCount(database), await eventCount(database)]).toEqual([0, 0]);
    });
    await withRoute(database, { failing: undefined }, async (save) => {
      await save(runId);
      const stored = await rows(database.ownerUrl, 'SELECT run_id, policy_version, mask, mapping_version, plan_version, source_identity_hash FROM checked_lists');
      expect(stored).toEqual([{ run_id: runId, policy_version: 'p1', mask: false, mapping_version: 'm1', plan_version: PLAN, source_identity_hash: 'i' }]);
      expect(await rows(database.ownerUrl, 'SELECT action, investigation_id FROM audit_probe')).toEqual([{ action: 'checked-list.save', investigation_id: INVESTIGATION }]);
    });
  });

  it('OrderAndNoReadUnderLock: the gate reads while the investigation is free, and the event is written while the save holds it', async () => {
    const { database, runId } = await seeded();
    const freeAtRead: boolean[] = [];
    const freeAtWrite: boolean[] = [];
    const probe: Probe = { failing: undefined, during: async () => void freeAtWrite.push(await rowIsFree(database)) };
    await withRoute(database, probe, async (save) => {
      const saved = await save(runId, async () => void freeAtRead.push(await rowIsFree(database)));
      expect(saved).toMatchObject({ runShortId: runId.slice(0, 8) });
    });
    expect(freeAtRead.length).toBeGreaterThan(0);
    expect(freeAtRead.every(Boolean)).toBe(true);
    expect(freeAtWrite).toEqual([false]);
  });
});

describe('a stale save against Postgres', () => {
  it('EachBindingGivesTheSameStale: a change of the policy, the mask, the mapping or the plan each refuses with the one same answer and stores nothing', async () => {
    const { database, runId } = await seeded();
    const answers: unknown[] = [];
    for (const changes of [{ scope: { policyVersion: 'p2' } }, { scope: { mask: true } }, { scope: { mappingVersion: 'm2' } }, { planVersion: 'plan.2' }] satisfies Changes[]) {
      await withRoute(database, { failing: undefined }, async (save) => void answers.push(await save(runId)), changes);
    }
    for (const answer of answers) {
      expect(answer).toBeInstanceOf(ExtensionRefusal);
      expect({ ...(answer as ExtensionRefusal) }).toEqual({ ...(answers[0] as ExtensionRefusal) });
    }
    expect([(answers[0] as ExtensionRefusal).code, (answers[0] as ExtensionRefusal).reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
    expect([await listCount(database), await eventCount(database)]).toEqual([0, 0]);
  });

  it('UnreadableReferenceIsStale: one reference the saver can no longer read refuses the save with the same answer, and a list is never stored with it dropped', async () => {
    const { database, runId } = await seeded();
    await withRoute(
      database,
      { failing: undefined },
      async (save) => {
        const refused = await save(runId);
        expect([(refused as ExtensionRefusal).code, (refused as ExtensionRefusal).reason]).toEqual(['CONFLICT', 'record-no-longer-valid']);
      },
      { hidden: new Set([key('step-2')]) },
    );
    expect([await listCount(database), await eventCount(database)]).toEqual([0, 0]);
  });
});

/** Waits long enough for a statement on another connection to reach a lock it must wait for. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 300));

/** A saved list of another person in the same investigation, written through the store as the route writes its own. */
const othersList = (runId: string): SavedCheckedListDocument => ({
  listId: randomUUID(),
  savedBy: OTHER,
  savedAt: '2026-12-07T10:00:00.000Z',
  runId,
  runShortId: runId.slice(0, 8),
  sourceId: SOURCE,
  bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: PLAN, sourceIdentity: 'i' },
  runState: 'finished',
  references: [key('o-1')],
  items: [{ check: { checkId: 'read-selection', version: { plan: PLAN }, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] }, refs: [0] }],
});

const storedRuns = async (database: TestDatabase): Promise<readonly unknown[]> => (await rows(database.ownerUrl, 'SELECT run_id, saved_by FROM checked_lists ORDER BY saved_by')).map((row) => [row['run_id'], row['saved_by']]);

describe('saves at once, a close or a delete at once, and the replacing of a list', () => {
  it('SecondSaveOfTheSameRunAndRaceGiveOne: a second save of the same run names the saved list and its time, and two at once give one 201 and one already-saved', async () => {
    const { database, runId } = await seeded();
    await withRoute(database, { failing: undefined }, async (save) => {
      const first = (await save(runId)) as { listId: string; savedAt: string };
      const second = (await save(runId)) as ExtensionRefusal;
      expect([second.code, second.reason, second.savedListId, second.savedAt]).toEqual(['CONFLICT', 'already-saved', first.listId, first.savedAt]);
    });
    const { database: racing, runId: raced } = await seeded();
    await withRoute(racing, { failing: undefined }, async (save) => {
      const answers = await Promise.all([save(raced), save(raced)]);
      const refused = answers.filter((answer) => answer instanceof ExtensionRefusal);
      expect(refused.map((answer) => [answer.code, answer.reason])).toEqual([['CONFLICT', 'already-saved']]);
      expect(answers.filter((answer) => !(answer instanceof ExtensionRefusal))).toHaveLength(1);
    });
    expect([await listCount(racing), await eventCount(racing)]).toEqual([1, 1]);
  });

  it('CloseAndDeleteRaceNeverSavesAfter: a close or a delete that holds the row first refuses the save, and one that comes while the save holds it waits for the save', async () => {
    const pools: pg.Pool[] = [];
    const poolOf = (database: TestDatabase): pg.Pool => {
      const pool = new pg.Pool({ connectionString: database.appUrl, max: 2 });
      pools.push(pool);
      return pool;
    };
    try {
      const changes = [
        (pool: pg.Pool, hold: () => Promise<void>) => changeInvestigationStatus(pool, { investigationId: INVESTIGATION, ownerId: OWNER, expectedVersion: 1, status: 'closed', beforeCommit: hold }).then((result) => result.outcome),
        (pool: pg.Pool, hold: () => Promise<void>) => deleteInvestigation(pool, { investigationId: INVESTIGATION, ownerId: OWNER, expectedVersion: 1, retentionDays: async () => 30, beforeCommit: hold }).then((result) => result.outcome),
      ];
      for (const [index, change] of changes.entries()) {
        // the change first: it holds the row until the save is waiting for it, then commits
        const first = await seeded();
        let release = (): void => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        let started = (): void => undefined;
        const holding = new Promise<void>((resolve) => (started = resolve));
        const changing = change(poolOf(first.database), async () => {
          started();
          await held;
        });
        await holding;
        await withRoute(first.database, { failing: undefined }, async (save) => {
          const saving = save(first.runId);
          await settle();
          release();
          expect(await changing).toBe(index === 0 ? 'changed' : 'deleted');
          const refused = (await saving) as ExtensionRefusal;
          expect(refused).toBeInstanceOf(ExtensionRefusal);
          expect(index === 0 ? [refused.code, refused.reason] : [refused.code]).toEqual(index === 0 ? ['CONFLICT', 'investigation-read-only'] : ['NOT_FOUND']);
        });
        expect(await listCount(first.database)).toBe(0);

        // the save first: the change waits for it, then commits over a list saved before it
        const second = await seeded();
        let pending: Promise<string> | undefined;
        let settledEarly = false;
        const probe: Probe = {
          failing: undefined,
          during: async () => {
            pending = change(poolOf(second.database), async () => undefined);
            void pending.then(() => (settledEarly = true));
            await settle();
          },
        };
        await withRoute(second.database, probe, async (save) => {
          expect(await save(second.runId)).toMatchObject({ runShortId: second.runId.slice(0, 8) });
        });
        expect(settledEarly).toBe(false);
        expect(await pending).toBe(index === 0 ? 'changed' : 'deleted');
        expect(await listCount(second.database)).toBe(1);
      }
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
  });

  it('ReplaceIsAtomicAndAuditedUnderRace: a save of another run replaces the earlier list and names it, a failed audit keeps it, two at once leave one, and another person\'s list is never touched', async () => {
    const { database, runId } = await seeded();
    const later = await insertRun(database);
    const otherRun = await insertRun(database);
    const lists = createPgSavedListStore(contextOf(database));
    try {
      await lists.transaction((work) => work.replaceOwn(INVESTIGATION, othersList(otherRun)));
    } finally {
      await lists.close();
    }
    const probe: Probe = { failing: undefined };
    await withRoute(database, probe, async (save) => {
      const first = (await save(runId)) as { listId: string };
      probe.failing = 'before';
      expect(((await save(later)) as ExtensionRefusal).code).toBe('AUDIT_UNAVAILABLE');
      expect(await storedRuns(database)).toEqual([[runId, OWNER], [otherRun, OTHER]]);
      probe.failing = undefined;
      const replacing = (await save(later)) as { listId: string };
      expect(await storedRuns(database)).toEqual([[later, OWNER], [otherRun, OTHER]]);
      const details = (await rows(database.ownerUrl, 'SELECT detail FROM audit_probe ORDER BY detail->\'savedList\'->>\'listId\'')).map((row) => row['detail'] as { savedList: { listId: string; replaced?: string } });
      expect(details.find((detail) => detail.savedList.listId === replacing.listId)?.savedList.replaced).toBe(first.listId);
      expect(details.find((detail) => detail.savedList.listId === first.listId)?.savedList.replaced).toBeUndefined();
    });

    const { database: racing, runId: one } = await seeded();
    const two = await insertRun(racing);
    await withRoute(racing, { failing: undefined }, async (save) => {
      const answers = (await Promise.all([save(one), save(two)])) as { listId: string }[];
      for (const answer of answers) expect(answer).not.toBeInstanceOf(ExtensionRefusal);
      const kept = await rows(racing.ownerUrl, 'SELECT id, run_id FROM checked_lists');
      expect(kept).toHaveLength(1);
      const details = (await rows(racing.ownerUrl, 'SELECT detail FROM audit_probe')).map((row) => row['detail'] as { savedList: { listId: string; replaced?: string } });
      const last = details.find((detail) => detail.savedList.listId === kept[0]?.['id']);
      const earlier = details.find((detail) => detail.savedList.listId !== kept[0]?.['id']);
      expect(last?.savedList.replaced).toBe(earlier?.savedList.listId);
    });
  });
});

const versionOf = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT version FROM investigations WHERE id = $1', [INVESTIGATION]))[0]?.['version']);
const hashOf = async (database: TestDatabase): Promise<unknown> => (await rows(database.ownerUrl, 'SELECT content_hash FROM checked_lists'))[0]?.['content_hash'];
const noop = async (): Promise<void> => undefined;

/** The person's list as the read route's store reads it. */
async function ownList(database: TestDatabase): Promise<unknown> {
  const lists = createPgSavedListStore(contextOf(database));
  try {
    return await lists.readShown(INVESTIGATION, OWNER);
  } finally {
    await lists.close();
  }
}

async function withPool<T>(database: TestDatabase, work: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: database.appUrl, max: 2 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

const statusTo = (pool: pg.Pool, database: TestDatabase, status: 'open' | 'closed' | 'archived') => versionOf(database).then((expectedVersion) => changeInvestigationStatus(pool, { investigationId: INVESTIGATION, ownerId: OWNER, expectedVersion, status, beforeCommit: noop }));

describe('a saved list through the investigation\'s life', () => {
  it('CloseNeverNeedsTheList: a close goes through while the saved lists\' table is locked by another transaction', async () => {
    const { database, runId } = await seeded();
    await withRoute(database, { failing: undefined }, async (save) => void (await save(runId)));
    const locker = new pg.Client({ connectionString: database.ownerUrl });
    await locker.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('LOCK TABLE checked_lists IN ACCESS EXCLUSIVE MODE');
      const closed = await withPool(database, (pool) => Promise.race([statusTo(pool, database, 'closed').then((result) => result.outcome), new Promise<string>((resolve) => setTimeout(() => resolve('waited'), 3000))]));
      expect(closed).toBe('changed');
    } finally {
      await locker.query('ROLLBACK');
      await locker.end();
    }
  });

  it('CloseWithAndWithoutAList: both close, and the saved list is unchanged', async () => {
    const bare = await seeded();
    expect(await withPool(bare.database, (pool) => statusTo(pool, bare.database, 'closed').then((result) => result.outcome))).toBe('changed');
    const { database, runId } = await seeded();
    await withRoute(database, { failing: undefined }, async (save) => void (await save(runId)));
    const before = await hashOf(database);
    expect(await withPool(database, (pool) => statusTo(pool, database, 'closed').then((result) => result.outcome))).toBe('changed');
    expect(await hashOf(database)).toBe(before);
  });

  it('ArchiveAndReopen: the list reads in every state, a save is refused until the reopen, and then only a new run\'s list can be saved', async () => {
    const { database, runId } = await seeded();
    await withRoute(database, { failing: undefined }, async (save) => void (await save(runId)));
    const saved = await ownList(database);
    const before = await hashOf(database);
    await withPool(database, async (pool) => {
      for (const status of ['closed', 'archived'] as const) {
        expect((await statusTo(pool, database, status)).outcome).toBe('changed');
        expect(await ownList(database)).toEqual(saved);
        await withRoute(database, { failing: undefined }, async (save) => {
          const refused = (await save(runId)) as ExtensionRefusal;
          expect([refused.code, refused.reason]).toEqual(['CONFLICT', 'investigation-read-only']);
        });
      }
      expect((await statusTo(pool, database, 'open')).outcome).toBe('changed');
    });
    expect(await ownList(database)).toEqual(saved);
    expect(await hashOf(database)).toBe(before);
    const fresh = await insertRun(database);
    await withRoute(database, { failing: undefined }, async (save) => {
      expect(((await save(runId)) as ExtensionRefusal).code).toBe('NOT_FOUND');
      expect(await save(fresh)).toMatchObject({ runShortId: fresh.slice(0, 8) });
    });
    expect(await storedRuns(database)).toEqual([[fresh, OWNER]]);
  });

  it('DeleteHidesRestoreShows: a deleted investigation\'s list is hidden and comes back unchanged with the restore', async () => {
    const { database, runId } = await seeded();
    await withRoute(database, { failing: undefined }, async (save) => void (await save(runId)));
    const saved = await ownList(database);
    const before = await hashOf(database);
    await withPool(database, async (pool) => {
      const deleted = await deleteInvestigation(pool, { investigationId: INVESTIGATION, ownerId: OWNER, expectedVersion: await versionOf(database), retentionDays: async () => 30, beforeCommit: noop });
      expect(deleted.outcome).toBe('deleted');
      expect(await ownList(database)).toBeUndefined();
      const restored = await restoreInvestigation(pool, { investigationId: INVESTIGATION, ownerId: OWNER, expectedVersion: await versionOf(database), beforeCommit: noop });
      expect(restored.outcome).toBe('restored');
    });
    expect(await ownList(database)).toEqual(saved);
    expect(await hashOf(database)).toBe(before);
  });

  it('PurgeRemovesNoJobOutlivesTheRun: the list outlives its run\'s record, and goes with its investigation', async () => {
    const { database, runId } = await seeded();
    await withRoute(database, { failing: undefined }, async (save) => void (await save(runId)));
    const saved = await ownList(database);
    await rows(database.ownerUrl, 'DELETE FROM agent_runs WHERE id = $1', [runId]);
    expect(await ownList(database)).toEqual(saved);
    await rows(database.ownerUrl, 'DELETE FROM investigations WHERE id = $1', [INVESTIGATION]);
    expect(await listCount(database)).toBe(0);
  });
});

