import { createHash } from 'node:crypto';
import { IDLE_IN_TRANSACTION_TIMEOUT_MS, auditTransaction, savedCheckedListDocumentSchema, type AuditTransaction, type SavedCheckedListDocument, type StoreContext } from '@neburyx/contracts';
import pg from 'pg';
import { z } from 'zod';
import type { ThreadClient, ThreadPool } from '../assistant/thread-store.js';

/** The size of the pool the store keeps of its own: a save is one short transaction and a read one statement. */
const SAVED_LIST_POOL_SIZE = 2;

/** Postgres's code for a row that breaks a unique index. */
const UNIQUE_VIOLATION = '23505';

/** Any failure of the store but a second list of the same person: the caller fails closed. */
export class SavedListStoreError extends Error {
  constructor() {
    super('the saved list store failed');
    this.name = 'SavedListStoreError';
  }
}

/** A second row for the same person and investigation, which the unique index refused. */
export class SavedListTakenError extends Error {
  constructor() {
    super('the person already holds a saved list of this investigation');
    this.name = 'SavedListTakenError';
  }
}

/** The investigation a save holds: its status and the source identity it was opened on. */
export interface HeldInvestigation {
  readonly status: 'open' | 'closed' | 'archived';
  readonly sourceIdentity: string;
}

/** The person's saved list of an investigation as a save finds it: its identifier, its run and when it was saved. */
export interface OwnSavedList {
  readonly listId: string;
  readonly runId: string;
  readonly savedAt: string;
}

/** The versions a run's row is bound to. */
export interface RunVersions {
  readonly policyVersion: string;
  readonly mask: boolean;
  readonly mappingVersion: string;
  readonly planVersion: string;
}

/** The person's saved list as the read gives it: the document and the saver's display name now. */
export interface StoredSavedList {
  readonly id: string;
  readonly document: SavedCheckedListDocument;
  readonly saverName: string;
}

/** What a save may do inside its one transaction; the audit event is written through `audit`, so it commits with the row or not at all. */
export interface SavedListTransaction {
  /**
   * Locks the investigation's row `FOR NO KEY UPDATE` for the rest of the transaction when it is the person's and not deleted: a status change (`FOR UPDATE`) and a delete or restore (an `UPDATE`) wait for the save, and the save's
   * own foreign key checks do not. Undefined otherwise.
   */
  holdInvestigation(investigationId: string, ownerId: string): Promise<HeldInvestigation | undefined>;
  findOwn(investigationId: string, savedBy: string): Promise<OwnSavedList | undefined>;
  /** The four versions the run's row is bound to now, read in the transaction; undefined when the row is gone. */
  runBindings(runId: string): Promise<RunVersions | undefined>;
  /** Deletes the person's earlier list of the investigation and inserts the new one; the identifier of the list it replaced, if any. */
  replaceOwn(investigationId: string, document: SavedCheckedListDocument): Promise<{ readonly replaced?: string }>;
  readonly audit: AuditTransaction;
}

export interface SavedListStore {
  /** Runs `work` in one transaction and commits when it returns; anything it throws rolls the transaction back and is thrown again as it was. */
  transaction<T>(work: (transaction: SavedListTransaction) => Promise<T>): Promise<T>;
  /** The person's investigation as it is now, with no lock: its status and source identity, or undefined when it is not theirs or is deleted. */
  readInvestigation(investigationId: string, ownerId: string): Promise<HeldInvestigation | undefined>;
  /**
   * The saved list a reader of an investigation that is not deleted is shown: their own, else the investigation's newest; undefined when it has none or is deleted. Whether the reader may open the investigation is not asked here: the
   * host's binding of the investigation decides it, the one rule for every route of an investigation.
   */
  readShown(investigationId: string, readerId: string): Promise<StoredSavedList | undefined>;
  /** Whether `readShown` would find a list for any reader, with no read of the list itself. */
  hasShown(investigationId: string): Promise<boolean>;
  close(): Promise<void>;
}

/** The canonical form of a value: object keys in code-point order, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The SHA-256 of a document's canonical form, in hex: equal lists have equal hashes. */
export const contentHashOf = (document: SavedCheckedListDocument): string => createHash('sha256').update(canonicalJson(document)).digest('hex');

const INVESTIGATION = 'SELECT status, source_identity_hash FROM investigations WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL';
const HOLD = `${INVESTIGATION} FOR NO KEY UPDATE`;
const RUN_BINDINGS = 'SELECT policy_version, mask, mapping_version, plan_version FROM agent_runs WHERE id = $1';
const FIND_OWN = `SELECT id, run_id, document->>'savedAt' AS saved_at FROM checked_lists WHERE investigation_id = $1 AND saved_by = $2`;
const DELETE_OWN = 'DELETE FROM checked_lists WHERE investigation_id = $1 AND saved_by = $2 RETURNING id';
const INSERT = `INSERT INTO checked_lists (id, investigation_id, source_id, saved_by, run_id, policy_version, mask, mapping_version, plan_version, source_identity_hash, document, content_hash)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`;
const READ_SHOWN = `SELECT c.id, c.document, u.display_name FROM checked_lists c JOIN investigations i ON i.id = c.investigation_id JOIN users u ON u.id = c.saved_by
  WHERE c.investigation_id = $1 AND i.deleted_at IS NULL ORDER BY (c.saved_by = $2) DESC, c.created_at DESC, c.id DESC LIMIT 1`;
const HAS_SHOWN = `SELECT 1 FROM checked_lists c JOIN investigations i ON i.id = c.investigation_id JOIN users u ON u.id = c.saved_by
  WHERE c.investigation_id = $1 AND i.deleted_at IS NULL LIMIT 1`;

const statusOf = z.enum(['open', 'closed', 'archived']);
const isUniqueViolation = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: unknown }).code === UNIQUE_VIOLATION;

interface Deps {
  readonly createPool: (config: pg.PoolConfig) => ThreadPool;
}

const defaultDeps: Deps = { createPool: (config) => new pg.Pool(config) };

/** Wraps one statement so that its failure is the store's fixed error, or the taken error for a second row of the same person. */
async function statement(client: ThreadClient, text: string, values: readonly unknown[]): Promise<readonly Record<string, unknown>[]> {
  try {
    return (await client.query(text, values)).rows;
  } catch (error) {
    throw isUniqueViolation(error) ? new SavedListTakenError() : new SavedListStoreError();
  }
}

async function investigationOf(client: ThreadClient, sql: string, investigationId: string, ownerId: string): Promise<HeldInvestigation | undefined> {
  const found = (await statement(client, sql, [investigationId, ownerId]))[0];
  if (found === undefined) return undefined;
  const status = statusOf.safeParse(found['status']);
  if (!status.success) throw new SavedListStoreError();
  return { status: status.data, sourceIdentity: String(found['source_identity_hash']) };
}

function transactionOf(client: ThreadClient, audit: AuditTransaction): SavedListTransaction {
  return {
    holdInvestigation: (investigationId, ownerId) => investigationOf(client, HOLD, investigationId, ownerId),
    async runBindings(runId) {
      const found = (await statement(client, RUN_BINDINGS, [runId]))[0];
      return found === undefined ? undefined : { policyVersion: String(found['policy_version']), mask: found['mask'] === true, mappingVersion: String(found['mapping_version']), planVersion: String(found['plan_version']) };
    },
    async findOwn(investigationId, savedBy) {
      const found = (await statement(client, FIND_OWN, [investigationId, savedBy]))[0];
      return found === undefined ? undefined : { listId: String(found['id']), runId: String(found['run_id']), savedAt: String(found['saved_at']) };
    },
    async replaceOwn(investigationId, document) {
      const parsed = savedCheckedListDocumentSchema.parse(document);
      const removed = (await statement(client, DELETE_OWN, [investigationId, parsed.savedBy]))[0];
      const { bindings } = parsed;
      await statement(client, INSERT, [parsed.listId, investigationId, parsed.sourceId, parsed.savedBy, parsed.runId, bindings.policyVersion, bindings.mask, bindings.mappingVersion, bindings.planVersion, bindings.sourceIdentity, JSON.stringify(parsed), contentHashOf(parsed)]);
      return removed === undefined ? {} : { replaced: String(removed['id']) };
    },
    audit,
  };
}

/** Keeps the saved checked lists through the application's own database login, on a pool of its own. It has no read by a list's identifier and no update: a list is reached by its investigation, and by its saver to replace it. */
export function createPgSavedListStore(context: StoreContext, deps: Deps = defaultDeps): SavedListStore {
  const pool = deps.createPool({
    connectionString: context.databaseUrl,
    max: SAVED_LIST_POOL_SIZE,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
  });
  pool.on('error', context.onConnectionError);
  let closing: Promise<void> | undefined;

  async function connect(): Promise<ThreadClient> {
    try {
      return await pool.connect();
    } catch {
      throw new SavedListStoreError();
    }
  }

  return {
    async transaction(work) {
      const client = await connect();
      let broken = false;
      const rollBack = (): Promise<unknown> => client.query('ROLLBACK').catch(() => (broken = true));
      try {
        await statement(client, 'BEGIN', []);
        const held = auditTransaction((text, values) => client.query(text, values));
        let result: Awaited<ReturnType<typeof work>>;
        try {
          result = await work(transactionOf(client, held.transaction));
        } catch (error) {
          await rollBack();
          throw error;
        }
        try {
          if (!held.committed((await client.query('COMMIT', [])).command)) throw new SavedListStoreError();
        } catch (error) {
          await rollBack();
          throw isUniqueViolation(error) ? new SavedListTakenError() : new SavedListStoreError();
        }
        return result;
      } finally {
        // a connection whose transaction could not be rolled back is destroyed, never returned to the pool with a transaction open
        (client as { release(destroy?: boolean): void }).release(broken);
      }
    },
    async readInvestigation(investigationId, ownerId) {
      const client = await connect();
      try {
        return await investigationOf(client, INVESTIGATION, investigationId, ownerId);
      } finally {
        client.release();
      }
    },
    async readShown(investigationId, readerId) {
      const client = await connect();
      try {
        const found = (await statement(client, READ_SHOWN, [investigationId, readerId]))[0];
        if (found === undefined) return undefined;
        const document = savedCheckedListDocumentSchema.safeParse(found['document']);
        if (!document.success) throw new SavedListStoreError();
        return { id: String(found['id']), document: document.data, saverName: String(found['display_name']) };
      } finally {
        client.release();
      }
    },
    async hasShown(investigationId) {
      const client = await connect();
      try {
        return (await statement(client, HAS_SHOWN, [investigationId])).length > 0;
      } finally {
        client.release();
      }
    },
    close: () => (closing ??= pool.end()),
  };
}
