import type { DeniedEvent } from '../seams/refusal-note.js';
import type { AuditTransaction, StoredElements } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from './investigations-repository.js';

type ExportKind = 'view' | 'table-csv' | 'audit-csv';
type ExportRowFormat = 'json' | 'csv' | 'png';
type ExportStatus = 'pending' | 'ready' | 'failed' | 'expired';

export interface ExportRow {
  readonly id: string;
  readonly investigationId: string | null;
  readonly requestedBy: string;
  readonly policyVersion: string;
  /** The identity of the source when the export was made; `null` for an export made before it was recorded. */
  readonly sourceIdentityHash: string | null;
  readonly kind: ExportKind;
  readonly format: ExportRowFormat;
  readonly masked: boolean;
  readonly maskedFieldCount: number;
  readonly status: ExportStatus;
  readonly filename: string | null;
  readonly storageKey: string | null;
  readonly sizeBytes: number | null;
  readonly sha256: string | null;
  readonly errorCode: string | null;
  /** The elements the file names, as references; `null` for a row made before they were recorded, which says nothing of what its file holds. */
  readonly heldReferences: ReadyExport['heldReferences'] | null;
  readonly createdAt: string;
  readonly expiresAt: string;
}

interface NewExport {
  readonly id: string;
  /** `null` only for an export of the audit log, which also has no source. */
  readonly investigationId: string | null;
  readonly requestedBy: string;
  readonly policyVersion: string;
  readonly sourceIdentityHash: string | null;
  readonly kind: ExportKind;
  readonly format: 'json' | 'csv';
  readonly retentionDays: number;
}

interface ReadyExport {
  readonly filename: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly masked: boolean;
  readonly maskedFieldCount: number;
  /** An export of the audit log names no element; it holds the mark of what decided its scope and the investigations its events point to. */
  readonly heldReferences: StoredElements & { readonly auditExport?: { readonly mark: string; readonly investigations: readonly { readonly id: string; readonly sourceId: string }[] } };
}

/** An export of the requester, with what the download's re-check needs of its investigation. `expiredNow` is the database's answer, so the clock of the API process never decides it. */
export interface ExportWithInvestigation {
  readonly row: ExportRow;
  readonly expiredNow: boolean;
  readonly investigation: { readonly ownerId: string; readonly sourceId: string; readonly deleted: boolean } | undefined;
}

interface ExpiredExport {
  readonly id: string;
  readonly storageKey: string | null;
}

export type IdempotencyStart =
  /** `claim` names this claim of the key: only with it is the key finished or forgotten, so a call taken for abandoned changes nothing of the one that replaced it. */
  | { readonly outcome: 'new'; readonly claim: string }
  | { readonly outcome: 'replay'; readonly statusCode: number; readonly response: unknown; readonly policyVersion: string; readonly denied?: DeniedEvent }
  | { readonly outcome: 'conflict' };

interface IdempotencyKeyCall {
  readonly userId: string;
  readonly key: string;
  readonly fingerprint: string;
  readonly policyVersion: string;
}

export interface ExportStore {
  /** Inserts a `pending` row whose expiry is the database's now plus the retention days. */
  insertExport(input: NewExport): Promise<ExportRow>;
  /** Marks a `pending` export ready, and rejects for a row that is gone or no longer `pending`; `beforeCommit` runs inside the same transaction, so a throw leaves the export as it was. */
  completeExport(id: string, ready: ReadyExport, beforeCommit?: (transaction: AuditTransaction) => Promise<void>): Promise<void>;
  /** Sets a row in the `from` state `failed`, clears its storage key and records its file for cleanup, in one transaction; a row that is gone or in another state is left alone (answers `false`). The caller removes the file after. */
  failExport(id: string, errorCode: string, from: 'pending' | 'ready'): Promise<boolean>;
  /** The requester's own export; another person's is `undefined`, as an unknown ID is. */
  readExport(id: string, requestedBy: string): Promise<ExportWithInvestigation | undefined>;
  /** Sets a `ready` or `pending` row `expired`, clears its storage key and records its file for cleanup, in one transaction; a row that is gone or in another state is left alone (answers `false`). The caller removes the file after. */
  expireExport(id: string): Promise<boolean>;
  /** The `ready` exports whose expiry has passed by the database's clock. */
  listExpiredExports(): Promise<readonly ExpiredExport[]>;
  /** Removes the rows of audit exports 30 days past their expiry, once their files are gone. */
  deleteOldAuditExports(): Promise<number>;
  /** The `pending` rows older than `olderThanMs`. */
  listStalePendingExports(olderThanMs: number): Promise<readonly string[]>;
  /** Which of these file names a row keeps: a `ready` row's storage key, or the ID of a `pending` row, whose file may not be named yet. Only a `pending` row can become `ready`, so no other file is ever named again. */
  exportFilesKept(names: readonly string[]): Promise<readonly string[]>;
  /** Records, through the transaction of a purge, the file key of each export of the investigation (the ID of each: a file can exist before its row names it), so the files are removed after the purge commits. */
  recordFileCleanup(investigationId: string, transaction: AuditTransaction): Promise<void>;
  /** Records one file to be removed, for a file whose row another path already took or deleted. */
  queueFileCleanup(storageKey: string): Promise<void>;
  /** The next `limit` keys of files left to remove, in key order, after the key given. */
  fileCleanupKeys(after: string | undefined, limit: number): Promise<readonly string[]>;
  /** Which of these file names wait for their cleanup. */
  fileCleanupAmong(keys: readonly string[]): Promise<readonly string[]>;
  /** Forgets a key whose file is gone. */
  forgetFileCleanup(storageKey: string): Promise<void>;
  startIdempotent(call: IdempotencyKeyCall): Promise<IdempotencyStart>;
  /**
   * `denied` is the `denied` event the answer was made with; absent when it had none. `beforeWrite` is asked once the write has its connection and its row, before it is committed; one that rejects keeps nothing.
   */
  finishIdempotent(userId: string, key: string, claim: string, statusCode: number, response: unknown, denied?: DeniedEvent, beforeWrite?: () => Promise<void>): Promise<void>;
  /** Forgets a key whose first call ended in a server error, so a retry runs again. */
  forgetIdempotent(userId: string, key: string, claim: string): Promise<void>;
  /** Removes the keys older than 24 hours; answers how many. */
  deleteStaleIdempotent(): Promise<number>;
}

interface ExportRecord {
  readonly id: string;
  readonly investigation_id: string | null;
  readonly requested_by: string;
  readonly policy_version: string;
  readonly source_identity_hash: string | null;
  readonly kind: ExportKind;
  readonly format: ExportRowFormat;
  readonly masked: boolean;
  readonly masked_field_count: number;
  readonly status: ExportStatus;
  readonly filename: string | null;
  readonly storage_key: string | null;
  readonly size_bytes: string | null;
  readonly sha256: string | null;
  readonly error_code: string | null;
  readonly held_references: StoredElements | null;
  readonly created_at: Date;
  readonly expires_at: Date;
}

const COLUMNS = `id, investigation_id, requested_by, policy_version, source_identity_hash, kind, format, masked, masked_field_count, status, filename, storage_key, size_bytes, sha256, error_code, held_references, created_at, expires_at`;

function rowOf(record: ExportRecord): ExportRow {
  return {
    id: record.id,
    investigationId: record.investigation_id,
    requestedBy: record.requested_by,
    policyVersion: record.policy_version,
    sourceIdentityHash: record.source_identity_hash,
    kind: record.kind,
    format: record.format,
    masked: record.masked,
    maskedFieldCount: record.masked_field_count,
    status: record.status,
    filename: record.filename,
    storageKey: record.storage_key,
    sizeBytes: record.size_bytes === null ? null : Number(record.size_bytes),
    sha256: record.sha256,
    errorCode: record.error_code,
    heldReferences: record.held_references,
    createdAt: record.created_at.toISOString(),
    expiresAt: record.expires_at.toISOString(),
  };
}

const IDEMPOTENCY_WINDOW = `interval '24 hours'`;
/** A call that has not answered by now was killed with its process, so its key is free again. */
const ABANDONED_CALL_MS = 15 * 60_000;

/** Takes one export that is in a state the caller names out of use and, in the same transaction, records its file for cleanup: the file is removed only once the change that dropped it has committed. It waits for whoever holds the row and then judges its state again, so a change that rolls back does not let this one be passed over. */
async function releaseExport(pool: pg.Pool, id: string, states: readonly string[], change: string, parameters: readonly unknown[]): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    const held = await client.query(`SELECT 1 FROM exports WHERE id = $1 AND status = ANY($2::text[]) FOR UPDATE`, [id, states]);
    if ((held.rowCount ?? 0) === 0) return false;
    await client.query(change, [...parameters]);
    await client.query(`INSERT INTO file_cleanup (storage_key) VALUES ($1) ON CONFLICT DO NOTHING`, [id]);
    return true;
  });
}

export function createExportStore(pool: pg.Pool): ExportStore {
  return {
    async insertExport(input) {
      const result = await pool.query<ExportRecord>(
        `INSERT INTO exports (id, investigation_id, requested_by, policy_version, source_identity_hash, kind, format, status, expires_at)
         VALUES ($1, $2, $3, $4, $7, $8, $5, 'pending', now() + make_interval(days => $6))
         RETURNING ${COLUMNS}`,
        [input.id, input.investigationId, input.requestedBy, input.policyVersion, input.format, input.retentionDays, input.sourceIdentityHash, input.kind],
      );
      const [record] = result.rows;
      if (record === undefined) throw new Error('the export row was not written');
      return rowOf(record);
    },

    async completeExport(id, ready, beforeCommit) {
      await inTransaction(pool, async (client) => {
        const completed = await client.query(
          `UPDATE exports SET status = 'ready', filename = $2, storage_key = $3, size_bytes = $4, sha256 = $5, masked = $6, masked_field_count = $7, held_references = $8, error_code = NULL WHERE id = $1 AND status = 'pending'`,
          [id, ready.filename, ready.storageKey, ready.sizeBytes, ready.sha256, ready.masked, ready.maskedFieldCount, JSON.stringify(ready.heldReferences)],
        );
        // the expiry job or a purge took the row while the file was written, and its file is theirs to remove
        if (completed.rowCount !== 1) throw new Error('the export is no longer pending');
        await beforeCommit?.(client);
      });
    },

    failExport: (id, errorCode, from) => releaseExport(pool, id, [from], `UPDATE exports SET status = 'failed', storage_key = NULL, error_code = $2 WHERE id = $1`, [id, errorCode]),

    async readExport(id, requestedBy) {
      const result = await pool.query<ExportRecord & { owner_id: string | null; source_id: string | null; deleted: boolean | null; expired_now: boolean }>(
        `SELECT ${COLUMNS.split(', ').map((column) => `e.${column}`).join(', ')}, i.owner_id, i.source_id, (i.deleted_at IS NOT NULL) AS deleted, (e.expires_at <= now()) AS expired_now
         FROM exports e LEFT JOIN investigations i ON i.id = e.investigation_id
         WHERE e.id = $1 AND e.requested_by = $2`,
        [id, requestedBy],
      );
      const [record] = result.rows;
      if (record === undefined) return undefined;
      return {
        row: rowOf(record),
        expiredNow: record.expired_now,
        investigation: record.owner_id === null || record.source_id === null ? undefined : { ownerId: record.owner_id, sourceId: record.source_id, deleted: record.deleted === true },
      };
    },

    expireExport: (id) => releaseExport(pool, id, ['ready', 'pending'], `UPDATE exports SET status = 'expired', storage_key = NULL WHERE id = $1`, [id]),

    async deleteOldAuditExports() {
      const result = await pool.query(`DELETE FROM exports WHERE kind = 'audit-csv' AND status IN ('expired', 'failed') AND expires_at <= now() - interval '30 days'`);
      return result.rowCount ?? 0;
    },

    async listExpiredExports() {
      const result = await pool.query<{ id: string; storage_key: string | null }>(`SELECT id, storage_key FROM exports WHERE status = 'ready' AND expires_at <= now() ORDER BY expires_at, id`);
      return result.rows.map((row) => ({ id: row.id, storageKey: row.storage_key }));
    },

    async listStalePendingExports(olderThanMs) {
      const result = await pool.query<{ id: string }>(`SELECT id FROM exports WHERE status = 'pending' AND created_at <= now() - make_interval(secs => $1) ORDER BY created_at, id`, [olderThanMs / 1000]);
      return result.rows.map((row) => row.id);
    },

    async exportFilesKept(names) {
      if (names.length === 0) return [];
      const result = await pool.query<{ name: string }>(
        `SELECT storage_key AS name FROM exports WHERE status = 'ready' AND storage_key = ANY($1::text[])
         UNION SELECT id::text FROM exports WHERE status = 'pending' AND id::text = ANY($1::text[])`,
        [names],
      );
      return result.rows.map((row) => row.name);
    },

    async recordFileCleanup(investigationId, transaction) {
      // every row, whatever its state: a removal that failed and was passed over leaves a file behind an expired or failed row, and removing a file that is gone is nothing. The lock makes a running expiry finish first.
      await transaction.query(`INSERT INTO file_cleanup (storage_key) SELECT held.id FROM (SELECT id::text AS id FROM exports WHERE investigation_id = $1 FOR UPDATE) AS held ON CONFLICT DO NOTHING`, [investigationId]);
    },

    async queueFileCleanup(storageKey) {
      await pool.query(`INSERT INTO file_cleanup (storage_key) VALUES ($1) ON CONFLICT DO NOTHING`, [storageKey]);
    },

    async fileCleanupKeys(after, limit) {
      const result = await pool.query<{ storage_key: string }>(`SELECT storage_key FROM file_cleanup WHERE ($1::text IS NULL OR storage_key > $1) ORDER BY storage_key LIMIT $2`, [after ?? null, limit]);
      return result.rows.map((row) => row.storage_key);
    },

    async fileCleanupAmong(keys) {
      if (keys.length === 0) return [];
      const result = await pool.query<{ storage_key: string }>(`SELECT storage_key FROM file_cleanup WHERE storage_key = ANY($1::text[])`, [keys]);
      return result.rows.map((row) => row.storage_key);
    },

    async forgetFileCleanup(storageKey) {
      await pool.query(`DELETE FROM file_cleanup WHERE storage_key = $1`, [storageKey]);
    },

    async startIdempotent(call) {
      return inTransaction(pool, async (client) => {
        await client.query(
          `DELETE FROM export_idempotency WHERE user_id = $1 AND key = $2 AND (created_at <= now() - ${IDEMPOTENCY_WINDOW} OR (state = 'running' AND created_at <= now() - make_interval(secs => $3)))`,
          [call.userId, call.key, ABANDONED_CALL_MS / 1000],
        );
        const inserted = await client.query<{ claim: string }>(
          `INSERT INTO export_idempotency (user_id, key, fingerprint, policy_version) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, key) DO NOTHING RETURNING created_at::text AS claim`,
          [call.userId, call.key, call.fingerprint, call.policyVersion],
        );
        const [claimed] = inserted.rows;
        if (claimed !== undefined) return { outcome: 'new', claim: claimed.claim } as const;
        const found = await client.query<{ fingerprint: string; policy_version: string; state: 'running' | 'done'; status_code: number | null; response: unknown; refusal_access: boolean | null; refusal_event: DeniedEvent | null }>(
          `SELECT fingerprint, policy_version, state, status_code, response, refusal_access, refusal_event FROM export_idempotency WHERE user_id = $1 AND key = $2`,
          [call.userId, call.key],
        );
        const [held] = found.rows;
        if (held === undefined || held.fingerprint !== call.fingerprint || held.state === 'running' || held.status_code === null) return { outcome: 'conflict' } as const;
        const denied = held.refusal_access === true && held.refusal_event !== null ? { denied: held.refusal_event } : {};
        return { outcome: 'replay', statusCode: held.status_code, response: held.response, policyVersion: held.policy_version, ...denied } as const;
      });
    },

    async finishIdempotent(userId, key, claim, statusCode, response, denied, beforeWrite) {
      // both columns are written with every answer, so a row never keeps what described another answer; an answer that is no refusal has neither
      const access = denied !== undefined ? true : statusCode >= 400 ? false : null;
      const write = (on: Pick<pg.PoolClient, 'query'>) =>
        on.query(`UPDATE export_idempotency SET state = 'done', status_code = $3, response = $4::jsonb, refusal_access = $5, refusal_event = $6::jsonb WHERE user_id = $1 AND key = $2 AND created_at = $7::timestamptz`, [userId, key, statusCode, JSON.stringify(response), access, denied === undefined ? null : JSON.stringify(denied), claim]);
      if (beforeWrite === undefined) return void (await write(pool));
      await inTransaction(pool, async (client) => {
        await write(client);
        await beforeWrite();
      });
    },

    async forgetIdempotent(userId, key, claim) {
      await pool.query(`DELETE FROM export_idempotency WHERE user_id = $1 AND key = $2 AND created_at = $3::timestamptz`, [userId, key, claim]);
    },

    async deleteStaleIdempotent() {
      const result = await pool.query(`DELETE FROM export_idempotency WHERE created_at <= now() - ${IDEMPOTENCY_WINDOW}`);
      return result.rowCount ?? 0;
    },
  };
}
