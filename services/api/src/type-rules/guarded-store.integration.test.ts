import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { createAppStore, type AppStore } from '../app-store.js';
import type { SourceCheck } from '../db/source-checks-repository.js';
import { UnrecordedRules } from '../errors.js';
import { parseMapping } from '../mapping/load.js';
import { effectiveRulesOf, type EffectiveRules } from '../mapping/type-rules.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { checkSource } from '../source-test/check.js';
import { migratePlain } from '../testing/audit-fixtures.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { testSourceGate } from '../testing/source-gate.js';
import { serverExecutor } from '../testing/source-tester.js';
import { NotServedError, servedBesideRecord } from './against-record.js';
import { guardedStoreOf } from './guarded-store.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const ruled = { auth: { mode: 'user_based' }, sources: [hiddenSource({ hidden_types: { viewer: { entities: ['member'] } } })] };
const mapping = parseMapping(stringify(ruled, { aliasDuplicateObjects: false }), 'neburyx.yaml');
const [first] = mapping.sources;
if (first === undefined) throw new Error('the fixture has no source');
const source = first;
const OTHER: EffectiveRules[string] = { viewer: { entities: ['item'], labels: ['Item'], relationships: [] } };

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function aCheck(): Promise<SourceCheck> {
  const made: SourceCheck[] = [];
  const gate = testSourceGate(mapping, { executor: serverExecutor() });
  await checkSource({ store: { hasActiveSource: async () => true, recordSourceCheck: async (check) => void made.push(check) }, mapping, clock: Date.now }, source, (request) => gate.system.run(request), 'tr-write', null);
  const [check] = made;
  if (check === undefined) throw new Error('the check stored nothing');
  return check;
}

async function record(database: TestDatabase, rules: EffectiveRules[string]) {
  const client = new pg.Client({ connectionString: database.appUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query('LOCK TABLE public.recorded_type_rules IN EXCLUSIVE MODE');
  await client.query('INSERT INTO public.recorded_type_rules (source_id, rules) VALUES ($1, $2::jsonb) ON CONFLICT (source_id) DO UPDATE SET rules = excluded.rules', ['demo', JSON.stringify(rules)]);
  return {
    async commit() {
      await client.query('COMMIT');
      await client.end();
    },
  };
}

const waitingOnTheRecord = (database: TestDatabase) =>
  rows(database.ownerUrl, `SELECT l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE c.relname = 'recorded_type_rules' AND NOT l.granted`);

const shared = async (database: TestDatabase) => ({
  deployment: await rows(database.ownerUrl, 'SELECT identity_mode FROM deployment'),
  sources: await rows(database.ownerUrl, 'SELECT id, state, state_reason, removed_at, xmin::text AS written_by FROM sources ORDER BY id'),
  checks: await rows(database.ownerUrl, 'SELECT id FROM source_checks'),
});

interface Write {
  /** Whether the write needs a database that a start has written to already. */
  readonly after: 'nothing' | 'a start';
  readonly refusal: new (...given: never[]) => Error;
  make(store: AppStore): Promise<unknown>;
}

const hashes = { identityHash: identityHashOf(source), configHash: source.configHash };
const guarded = (store: AppStore) => guardedStoreOf(store, mapping);
const WRITES: readonly (readonly [string, Write])[] = [
  ['the first rows of a start', { after: 'nothing', refusal: NotServedError, make: (store) => store.initialize('none', servedBesideRecord(mapping)) }],
  ['the sources of the file', { after: 'nothing', refusal: NotServedError, make: (store) => store.syncSources(mapping.sources, servedBesideRecord(mapping)) }],
  ['a check of a source', { after: 'a start', refusal: UnrecordedRules, make: async (store) => guarded(store).recordSourceCheck(await aCheck()) }],
  ['the mark of a source that was not checked', { after: 'a start', refusal: UnrecordedRules, make: (store) => guarded(store).markSourceUnchecked('demo', 'The source has not been checked since the start.', hashes) }],
  ['the state a ping implies', { after: 'a start', refusal: UnrecordedRules, make: (store) => guarded(store).applyPingState({ sourceId: 'demo', reachable: false, reason: 'The source is not reachable.', observedAt: new Date().toISOString(), ...hashes }) }],
];

async function prepared(after: Write['after']) {
  const database = await postgres.newDatabase();
  expect((await migratePlain(database)).code).toBe(0);
  const store = createAppStore(database.appUrl, () => {}, { migrationsDirectory: SHIPPED });
  if (after === 'a start') {
    await store.initialize('none');
    await store.syncSources(mapping.sources);
  }
  return { database, store };
}

describe.each(WRITES)('the write of %s', (_what, write) => {
  it('waits for a record that is being made, and then writes nothing', async () => {
    const { database, store } = await prepared(write.after);
    const before = await shared(database);
    const recording = await record(database, OTHER);
    const outcome = write.make(store).then(
      () => 'written',
      (error: unknown) => error,
    );
    await vi.waitFor(async () => expect(await waitingOnTheRecord(database)).toEqual([{ mode: 'RowShareLock' }]), { timeout: 5_000 });

    await recording.commit();

    expect(await outcome).toBeInstanceOf(write.refusal);
    expect(await shared(database)).toEqual(before);
    await store.close();
  });

  it('is made where the record stays that of the process', async () => {
    const { database, store } = await prepared(write.after);
    const before = await shared(database);
    const recording = await record(database, effectiveRulesOf(mapping)['demo'] ?? {});
    const made = write.make(store);
    await vi.waitFor(async () => expect(await waitingOnTheRecord(database)).toHaveLength(1), { timeout: 5_000 });

    await recording.commit();
    await made;

    expect(await shared(database)).not.toEqual(before);
    await store.close();
  });
});

describe('a record made while a write is under way', () => {
  it('waits until the write is over', async () => {
    const { database, store } = await prepared('a start');
    await (await record(database, effectiveRulesOf(mapping)['demo'] ?? {})).commit();
    // the write is held at the row of its source, after it has asked the record
    const row = new pg.Client({ connectionString: database.appUrl });
    await row.connect();
    await row.query('BEGIN');
    await row.query(`SELECT 1 FROM sources WHERE id = 'demo' FOR UPDATE`);
    const order: string[] = [];
    const made = guarded(store)
      .recordSourceCheck(await aCheck())
      .then(() => order.push('written'));
    await vi.waitFor(async () => expect(await rows(database.ownerUrl, `SELECT 1 FROM pg_locks WHERE mode = 'RowShareLock' AND granted AND relation = 'public.recorded_type_rules'::regclass`)).toHaveLength(1), { timeout: 5_000 });
    const recorded = record(database, OTHER).then(async (recording) => {
      order.push('record locked');
      await recording.commit();
    });
    await vi.waitFor(async () => expect(await waitingOnTheRecord(database)).toEqual([{ mode: 'ExclusiveLock' }]), { timeout: 5_000 });

    await row.query('COMMIT');
    await row.end();
    await Promise.all([made, recorded]);

    expect(order).toEqual(['written', 'record locked']);
    expect((await shared(database)).checks).toHaveLength(1);
    await store.close();
  });
});
