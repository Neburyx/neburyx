import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from 'node:fs';
import type { AuditSink } from '@neburyx/contracts';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuditStore, type AuditStore } from '../audit/store-sink.js';
import { wireAudit } from '../audit/wiring.js';
import { uuidv7 } from '../identity/uuid.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { PATHS } from '../testing/ai-delivery-paths.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { clearRegisteredExtension, type ExtensionLoader } from './extension.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const stores: AuditStore[] = [];
const TIMEOUT_MS = 60_000;

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
  removeFixtureFolders();
  removeAskFolders();
  rmSync(exportWebRoot, { recursive: true, force: true });
  clearRegisteredExtension();
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(result.code, result.stderr).toBe(0);
  return database;
}

/** The real durable writer, with the acknowledgement of the events a test names held after their row is committed. */
function holdingWriter(real: AuditSink) {
  let watched: ReadonlySet<string> = new Set();
  let arrive: (action: string) => void = () => undefined;
  let open: () => void = () => undefined;
  let released = Promise.resolve();
  const sink: AuditSink = {
    record: async (event, options) => {
      await real.record(event, options);
      if (!watched.has(event.action)) return;
      arrive(event.action);
      await released;
    },
  };
  return {
    sink,
    hold: (actions: readonly string[]) => {
      watched = new Set(actions);
      released = new Promise<void>((resolve) => (open = resolve));
      const arrived = new Promise<string>((resolve) => (arrive = resolve));
      return {
        arrived,
        release: () => {
          watched = new Set();
          open();
        },
      };
    },
  };
}

describe('a delivery path on the real durable writer, with its acknowledgement held', () => {
  it.each(PATHS)(
    'releases $name only after its row is committed, as a separate connection reads it',
    async ({ name, prepare, actions, healthy }) => {
      const database = await migrated();
      const store = createAuditStore({ databaseUrl: database.appUrl, poolSize: 4, connectionTimeoutMs: 2000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
      stores.push(store);
      const audit = wireAudit({ sinkNames: ['postgres'], store, settings: { queueSize: 100, retryLimit: 0, retryWaitMs: 10, writeTimeoutMs: 5000 }, logger: { warn: () => undefined } });
      const writer = holdingWriter(audit.readAudit);
      const rig = await startDeliveryRig({ sink: writer.sink });
      const countOf = async (): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM audit_events WHERE action = ANY($1)', [actions]))[0]?.['n']);
      try {
        const call = await prepare({ rig, writer: selectiveWriter() });
        const before = await countOf();
        const held = writer.hold(actions);
        let settled = false;
        const pending = call().then((answer) => ((settled = true), answer));
        await held.arrived;
        expect(settled).toBe(false);
        expect(await countOf()).toBe(before + 1);
        if (name.startsWith('10')) expect((await rig.get(rig.notesUrl)).json()).toMatchObject({ entries: [] });
        held.release();
        healthy(await pending);
      } finally {
        await rig.stop();
      }
    },
    TIMEOUT_MS,
  );
});
