import { lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafePackId, type AuditSink, type ExtensionLogger } from '@neburyx/contracts';

const MS_PER_DAY = 86_400_000;
const CANDIDATE_BATCH = 100;
const INSUFFICIENT_PRIVILEGE = '42501';
const PURGE_ACTION = 'evidence.pack.purge';
/** The text of the database's refusal of an owner login, as against a missing EXECUTE grant. */
const OWNER_REFUSAL = 'owns the evidence table or belongs to its owner role';

/** One connection of the pool, inside a transaction the purge opens and ends. */
export interface PurgeClient {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[]; readonly command?: string }>;
  /** An error argument discards the connection instead of returning it to the pool. */
  release(error?: Error | boolean): void;
}

export interface PurgePool {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  connect(): Promise<PurgeClient>;
}

export interface PurgeDeps {
  readonly pool: PurgePool;
  /** The application's privileged writer: it inserts the event through the transaction it is given. */
  readonly audit: AuditSink;
  readonly directory: string;
  readonly logger: Pick<ExtensionLogger, 'warn' | 'info'>;
  readonly now?: () => Date;
}

export interface PurgeResult {
  readonly purged: number;
  readonly unmatched: number;
}

/** The login the purge runs as owns the evidence table or belongs to the owner role, so the database refuses it; every pack is kept. */
export class PurgeRefusedError extends Error {
  constructor() {
    super('the evidence pack purge cannot run: the application login owns the evidence table or belongs to its owner role');
    this.name = 'PurgeRefusedError';
  }
}

const codeOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined);

type Outcome = 'purged' | 'unmatched' | 'skipped';

async function fileMatches(directory: string, row: Record<string, unknown>): Promise<boolean> {
  const packId = String(row['pack_id']);
  if (!isSafePackId(packId) || row['storage_key'] !== `${packId}.zip`) return false;
  try {
    const found = await lstat(join(directory, `${packId}.zip`));
    return found.isFile() && found.size === Number(row['size_bytes']);
  } catch {
    return false;
  }
}

/** The record keeps the investigation's ID as text, the audit trail as a UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The event names the investigation only where the trail takes the value: the removal never depends on it. */
const investigationOf = (value: unknown): { readonly investigationId?: string } => (typeof value === 'string' && UUID.test(value) ? { investigationId: value } : {});

async function purgeOne(deps: PurgeDeps, packId: string, cutoff: Date): Promise<Outcome> {
  const client = await deps.pool.connect();
  let committed = false;
  let discard: Error | undefined;
  try {
    await client.query('BEGIN');
    let claimed;
    try {
      claimed = await client.query('SELECT * FROM public.evidence_packs_claim($1, $2)', [packId, cutoff]);
    } catch (error) {
      if (codeOf(error) === INSUFFICIENT_PRIVILEGE && error instanceof Error && error.message.includes(OWNER_REFUSAL)) throw new PurgeRefusedError();
      throw error;
    }
    const row = claimed.rows[0];
    if (row === undefined) {
      await client.query('ROLLBACK');
      return 'skipped';
    }
    if (!(await fileMatches(deps.directory, row))) {
      await client.query('ROLLBACK');
      return 'unmatched';
    }
    const writer = deps.audit;
    const transaction = client;
    await writer.record({ actorId: 'system', actorRole: 'system', action: PURGE_ACTION, traceId: 'purge', result: 'success', sourceId: String(row['source_id']), ...investigationOf(row['investigation_id']), resourceType: 'evidence_pack', resourceRef: packId }, { transaction });
    const removed = await client.query('SELECT * FROM public.evidence_packs_purge($1, $2)', [packId, cutoff]);
    if (removed.rows.length !== 1) throw new Error('the evidence pack record was not removed');
    const ended = await client.query('COMMIT');
    // a COMMIT of an aborted transaction resolves with the tag ROLLBACK
    if (ended.command !== 'COMMIT') throw new Error('the evidence pack purge was not committed');
    committed = true;
  } catch (error) {
    if (!committed) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = new Error('the connection could not be rolled back');
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
  await unlink(join(deps.directory, `${packId}.zip`)).catch((error: unknown) => {
    // a file already gone counts as removed; any other failure fails the run, and the committed record is not retried
    if (codeOf(error) !== 'ENOENT') throw new Error('an evidence pack file could not be removed');
  });
  return 'purged';
}

/** Logs one warning when the login the pool uses owns the evidence table or belongs to its owner role, so the operator learns before a purge is due that it cannot run. */
export async function warnIfLoginCannotPurge(pool: Pick<PurgePool, 'query'>, logger: Pick<ExtensionLogger, 'warn'>): Promise<void> {
  try {
    const found = await pool.query(`SELECT pg_catalog.pg_has_role(session_user, pg_catalog.pg_get_userbyid(tables.relowner), 'MEMBER') AS blocked FROM pg_catalog.pg_class AS tables WHERE tables.oid = pg_catalog.to_regclass('public.evidence_packs')`);
    if (found.rows[0]?.['blocked'] === true) logger.warn({ event: 'evidence_pack.purge_unavailable' }, 'the evidence pack purge cannot run: the application login owns the evidence table or belongs to its owner role');
  } catch {
    // the table is not migrated yet or the database is down: the start has its own checks for both, and there is nothing to warn about
  }
}

/**
 * Removes the packs created more than `retentionDays` before this run began, each with its audit event committed in the same transaction as the removal of its record; the file goes after the commit. With no period nothing is read or removed. A pack whose row and file do not match is left and counted; a failed audit write fails the run before any later pack is touched.
 */
export async function purgeExpiredPacks(deps: PurgeDeps, retentionDays: number | undefined): Promise<PurgeResult> {
  if (retentionDays === undefined) return { purged: 0, unmatched: 0 };
  const cutoff = new Date((deps.now?.() ?? new Date()).getTime() - retentionDays * MS_PER_DAY);
  let purged = 0;
  let unmatched = 0;
  let after: { readonly createdAt: string; readonly packId: string } | undefined;
  for (;;) {
    const values: unknown[] = [cutoff];
    if (after !== undefined) values.push(after.createdAt, after.packId);
    const found = await deps.pool.query(
      `SELECT pack_id, created_at::text AS created_text FROM public.evidence_packs WHERE created_at < $1${after === undefined ? '' : ' AND (created_at, pack_id) > ($2::timestamptz, $3)'} ORDER BY created_at, pack_id LIMIT ${CANDIDATE_BATCH}`,
      values,
    );
    for (const candidate of found.rows) {
      const outcome = await purgeOne(deps, String(candidate['pack_id']), cutoff);
      if (outcome === 'purged') purged += 1;
      if (outcome === 'unmatched') unmatched += 1;
    }
    const last = found.rows.at(-1);
    if (found.rows.length < CANDIDATE_BATCH || last === undefined) break;
    after = { createdAt: String(last['created_text']), packId: String(last['pack_id']) };
  }
  deps.logger.info?.({ event: 'evidence_pack.purged', count: purged, unmatched }, 'expired evidence packs purged');
  if (unmatched > 0) deps.logger.warn({ event: 'evidence_pack.purge_unmatched', count: unmatched }, 'evidence packs left because their record and file do not match');
  return { purged, unmatched };
}
