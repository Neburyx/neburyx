import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, rows, runInProcess } from './database.js';
import type { TestDatabase } from './postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
export const EE_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
/** The last migration before the audit table was partitioned: what the previous release's database holds. */
export const LATEST_BEFORE_PARTITIONS = '0029';
const NON_UTC_ZONE = 'Pacific/Auckland';

const loaderOf = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'image', routeGroups: [], migrationsDirectory: directory }) });
/** The image's loader: the one extension, with the enterprise migration folder it ships. */
const IMAGE_LOADER = loaderOf(EE_MIGRATIONS);

const envOf = (database: TestDatabase, extra: Record<string, string> = {}): Record<string, string> => ({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, ...extra });

function migrationFiles(directory: string): readonly string[] {
  return readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
}

/** A folder holding the shipped migrations up to and including the given number: the schema an earlier release leaves. */
export function foldersUpTo(last: string, extra: Readonly<Record<string, string>> = {}): string {
  const files = migrationFiles(SHIPPED).filter((name) => name.slice(0, 4) <= last);
  return fixtureFolder({ ...Object.fromEntries(files.map((name) => [name, readFileSync(join(SHIPPED, name), 'utf8')])), ...extra });
}

/** The shipped migrations and more files, in a folder of their own. */
export function foldersWith(extra: Readonly<Record<string, string>>): string {
  return fixtureFolder({ ...Object.fromEntries(migrationFiles(SHIPPED).map((name) => [name, readFileSync(join(SHIPPED, name), 'utf8')])), ...extra });
}

/** Migrates without the enterprise code (the agent switched off, so the extension is never loaded). */
export const migratePlain = (database: TestDatabase, directory: string = SHIPPED) => runInProcess(envOf(database, { NEBURYX_AGENT_ENABLED: 'off' }), directory);
/** Migrates with the enterprise migrations of the image. */
export const migrateWithEe = (database: TestDatabase, directory: string = SHIPPED) => runInProcess(envOf(database), directory, { extensionLoader: IMAGE_LOADER });

function databaseNameOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

/** Makes every session of the database run in a time zone that is not UTC, so a month computed from the session's zone is wrong. */
export async function useZoneOtherThanUtc(database: TestDatabase, zone: string = NON_UTC_ZONE): Promise<void> {
  const client = new pg.Client({ connectionString: database.adminUrl });
  await client.connect();
  try {
    await client.query(`ALTER DATABASE "${databaseNameOf(database.ownerUrl)}" SET timezone TO '${zone}'`);
  } finally {
    await client.end();
  }
}

export interface SeedEvent {
  readonly at: string;
  readonly action?: string;
  readonly actorRole?: string | null;
}

/** Inserts events as the owner with the given times, the columns varied so a copy that loses one shows. */
export async function seedEvents(database: TestDatabase, events: readonly SeedEvent[]): Promise<void> {
  let index = 0;
  for (const event of events) {
    index += 1;
    const id = `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`;
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
       VALUES ($1, $2::timestamptz, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
      [
        id,
        event.at,
        '0192f000-0000-7000-8000-00000000ffff',
        event.actorRole === undefined ? 'investigator' : event.actorRole,
        event.action ?? 'graph.expand',
        index % 2 === 0 ? 'success' : 'denied',
        index % 3 === 0 ? null : 'alpha',
        index % 4 === 0 ? '0192f000-0000-7000-8000-0000000000a1' : null,
        index % 5 === 0 ? null : 'entity',
        index % 5 === 0 ? null : `ref-${index}`,
        `trace-${index}`,
        index % 2 === 0 ? JSON.stringify({ count: index }) : null,
      ],
    );
  }
}

/** A digest of every event in time order, read in UTC so it does not depend on the session's zone. */
export async function eventDigest(database: TestDatabase): Promise<string> {
  const client = new pg.Client({ connectionString: database.ownerUrl });
  await client.connect();
  try {
    await client.query(`SET TimeZone = 'UTC'`);
    const found = await client.query(`SELECT count(*)::int AS total, coalesce(md5(string_agg(to_jsonb(e)::text, '|' ORDER BY e.at, e.id)), '') AS digest FROM audit_events e`);
    return JSON.stringify(found.rows[0]);
  } finally {
    await client.end();
  }
}

/** Reads in UTC, which a partition's printed bounds depend on. */
export async function rowsInUtc(url: string, query: string): Promise<readonly Record<string, unknown>[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`SET TimeZone = 'UTC'`);
    return (await client.query(query)).rows;
  } finally {
    await client.end();
  }
}

export function utcMonthName(date: Date, ahead = 0): string {
  const shifted = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + ahead, 1));
  return `audit_events_y${shifted.getUTCFullYear()}m${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}
