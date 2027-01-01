import { layoutDocumentSchema, MAX_TITLE_LENGTH, queryContextDocumentSchema, storedAiNotesSchema, type AiNotesEntryInput, type AuditTransaction, type InvestigationSave, type LayoutDocument, type QueryContextDocument, commitTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { AppError } from '../errors.js';
import type { SavedAccess } from '../identity/saved-access.js';
import { readOnlyStatusOf, type ReadOnlyStatus } from '../investigations/read-only.js';
import { answeredSave, type ShownAlike } from '../investigations/shown-save.js';
import { WITHHELD_TITLE } from '../investigations/restricted-view.js';
import { lockLiveInvestigation } from './locks.js';
import { planStatusChange, type StatusChangePlan } from '../investigations/status-change.js';

/** Whether the application made the title from the starting entity or a person typed it. */
export type TitleSource = 'generated' | 'typed';

export interface InvestigationRow {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceIdentityHash: string;
  readonly ownerId: string;
  readonly title: string;
  /** Absent or null for a row written before this was recorded; such a title is taken as generated wherever a generated title is withheld. */
  readonly titleSource?: TitleSource | null;
  readonly caseRef: string | null;
  readonly startingEntityType: string | null;
  readonly startingStableId: string | null;
  readonly status: 'open' | 'closed' | 'archived';
  readonly createdAt: string;
  readonly lastEditedAt: string;
  readonly closedAt: string | null;
  readonly archivedAt: string | null;
  readonly version: number;
}

export interface DraftRow {
  readonly id: string;
  readonly version: number;
  readonly layout: unknown;
  readonly queryContext: unknown;
  readonly notes: string | null;
  readonly mappingHash: string;
  readonly basedOnViewId: string | null;
  /** The access the draft was last saved under, as stored: nothing for a person no sign-in resolved, and for a row from before it was kept. */
  readonly access?: unknown;
}

export interface NewDraft {
  readonly id: string;
  readonly layout: LayoutDocument;
  readonly queryContext: QueryContextDocument;
  readonly mappingHash: string;
  readonly contentHash: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly countsPolicyVersion: string;
  readonly access?: SavedAccess | undefined;
}

export interface NewInvestigation {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceIdentityHash: string;
  readonly ownerId: string;
  readonly title: string;
  readonly caseRef: string | null;
  readonly startingEntityType: string;
  readonly startingStableId: string;
  readonly draft: NewDraft;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

/** What a draft write replaces. `contentHashOf` is given the `ai_notes` the draft holds, which a write leaves as they are, and returns the hash of everything the Save dialog would snapshot. */
export interface DraftWrite {
  readonly investigationId: string;
  readonly ownerId: string;
  readonly expectedVersion: number;
  readonly layout: LayoutDocument;
  readonly queryContext: QueryContextDocument;
  readonly notes: string | null;
  readonly mappingHash: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** The writer's version of the source, stored with the counts when the content changes. */
  readonly countsPolicyVersion: string;
  /** The writer's access, kept by every accepted write, one that changes no content too. */
  readonly access?: SavedAccess | undefined;
  readonly contentHashOf: (held: { readonly aiNotes: unknown }) => string;
  /** For a person something is hidden from: the answered save state is judged as they are shown the work, and a write that changes nothing they are shown is not an edit. */
  readonly shownAlike?: ShownAlike | undefined;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

/** `unchanged` is a write whose content equals the stored one: nothing was written and `version` is the one that was sent. */
export type DraftWriteResult = { readonly outcome: 'saved' | 'unchanged'; readonly version: number; readonly save: InvestigationSave } | { readonly outcome: 'conflict' } | { readonly outcome: 'not-found' } | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus };

/** One entry added to the AI notes of the owner's draft. `contentHashOf` is given the draft as it is stored and the AI notes it will hold, and returns the hash of everything the Save dialog would snapshot. */
export interface AiNotesAppendWrite {
  readonly investigationId: string;
  readonly ownerId: string;
  readonly expectedVersion: number;
  readonly entry: AiNotesEntryInput;
  readonly maxEntries: number;
  readonly contentHashOf: (held: { readonly layout: LayoutDocument; readonly queryContext: QueryContextDocument; readonly notes: string | null; readonly aiNotes: unknown }) => string;
  /** For a person something is hidden from: the answered save state is judged as they are shown the work. */
  readonly shownAlike?: ShownAlike | undefined;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

export type AiNotesAppendResult =
  | { readonly outcome: 'appended' | 'already-stored'; readonly version: number; readonly save: InvestigationSave }
  | { readonly outcome: 'conflict' }
  | { readonly outcome: 'full' }
  | { readonly outcome: 'not-found' }
  | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus };

export type AiNotesReadResult = { readonly outcome: 'read'; readonly entries: readonly Record<string, unknown>[]; readonly version: number; readonly save: InvestigationSave } | { readonly outcome: 'not-found' };

/** What a title change or a status change asks of the investigation of `investigationId`. */
interface InvestigationChange {
  readonly investigationId: string;
  readonly ownerId: string;
  readonly expectedVersion: number;
}

export interface TitleChange extends InvestigationChange {
  readonly title: string;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

export interface StatusChange extends InvestigationChange {
  readonly status: InvestigationRow['status'];
  /** Runs inside the transaction before a close or an archive is written, with the row locked; a throw changes nothing. */
  readonly beforeClose?: (transaction: AuditTransaction) => Promise<void>;
  /** Runs inside the transaction before it commits, with the row as changed; a throw rolls the change back. */
  readonly beforeCommit: (row: InvestigationRow, transaction: AuditTransaction) => Promise<void>;
}

/** `unchanged` is a change to what the investigation already has: nothing was written and `row` is as stored. */
export type TitleChangeResult = { readonly outcome: 'renamed' | 'unchanged'; readonly row: InvestigationRow } | { readonly outcome: 'conflict' } | { readonly outcome: 'not-found' } | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus };

export type StatusChangeResult = { readonly outcome: 'changed' | 'unchanged'; readonly row: InvestigationRow } | { readonly outcome: 'conflict' } | { readonly outcome: 'not-allowed' } | { readonly outcome: 'not-found' };

export interface DeleteChange extends InvestigationChange {
  /** The days the row stays restorable, asked on this transaction once the row is known to be theirs and unchanged. */
  readonly retentionDays: (transaction: AuditTransaction) => Promise<number>;
  /** Runs inside the transaction before it commits, with the row as deleted; a throw rolls the delete back. */
  readonly beforeCommit: (row: InvestigationRow, transaction: AuditTransaction) => Promise<void>;
}

export interface RestoreChange extends InvestigationChange {
  readonly beforeCommit: (row: InvestigationRow, transaction: AuditTransaction) => Promise<void>;
}

/** `deletedAt` and `purgeAfter` are the database's times of the delete and of the last moment it can be restored. */
export type DeleteResult = { readonly outcome: 'deleted'; readonly row: InvestigationRow; readonly deletedAt: string; readonly purgeAfter: string } | { readonly outcome: 'conflict' } | { readonly outcome: 'not-found' };

export type RestoreResult = { readonly outcome: 'restored'; readonly row: InvestigationRow } | { readonly outcome: 'conflict' } | { readonly outcome: 'not-found' };

export interface PurgedInvestigation {
  readonly id: string;
  readonly sourceId: string;
}

export interface ReusableQuery {
  readonly ownerId: string;
  readonly sourceId: string;
  readonly caseRef: string;
  readonly entityType: string;
  readonly stableId: string;
}

/** `created` is false when the owner already had an open investigation for the same source, case reference and starting entity, and `row` is that one. */
export interface CreatedInvestigation {
  readonly row: InvestigationRow;
  readonly created: boolean;
}

export interface StoredInvestigation {
  readonly investigation: InvestigationRow;
  readonly draft: DraftRow;
  /** When the named view the draft equals was made, or null when the draft equals none. */
  readonly savedAt: string | null;
}

/** A live investigation as the oversight open reads it: the layout and filters of its newest named view that is not deleted, or of its owner's draft where it has none. No notes. */
export interface ReviewedInvestigation {
  readonly investigation: InvestigationRow;
  readonly ownerName: string;
  readonly layout: unknown;
  readonly queryContext: unknown;
  readonly mappingHash: string;
}

export interface ListedInvestigation extends InvestigationRow {
  readonly deletedAt?: string;
  readonly purgeAfter?: string;
  readonly sourceAlias: string;
  readonly save: InvestigationSave;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly countsPolicyVersion: string;
  /** `lastEditedAt` as the database holds it, in microseconds, so the next page starts after exactly this row. */
  readonly lastEditedKey: string;
}

/** A row of the open, closed and archived lists, with its owner's display name as the store holds it at the read. */
export interface OwnedListedInvestigation extends ListedInvestigation {
  readonly ownerName: string;
}

/** Where a page of the list starts: after the row last edited at `editedKey` (microsecond text) with this `id`. */
export interface ListPosition {
  readonly editedKey: string;
  readonly id: string;
}

/** The rows of a list whose generated title is not shown to the person asking: the text of a search is matched against what each row shows. */
export interface WithheldRows {
  /** Every row of these sources. */
  readonly sourceIds: readonly string[];
  /** Where given, also every row that was not made on one of these sources as it is now. */
  readonly current?: readonly { readonly sourceId: string; readonly identityHash: string }[];
  /** Entity types whose ID is personal data now. A generated title of one that holds the ID, stored while it was not, is shown as the type's `name`, so a search matches that in its place. */
  readonly keyed?: readonly { readonly sourceId: string; readonly entityType: string; readonly name: string }[];
}

/** Where a page of the deleted list starts: after the row deleted at `editedKey` (microsecond text) with this `id`. */
interface DeletedListQuery {
  readonly withheld?: WithheldRows;
  readonly ownerId: string;
  readonly sourceIds: readonly string[];
  readonly sourceId: string | undefined;
  readonly text: string | undefined;
  readonly limit: number;
  readonly after: ListPosition | undefined;
}

type DeletedMatchQuery = Omit<DeletedListQuery, 'limit' | 'after'>;

interface ListFilters {
  readonly status: 'open' | 'closed' | 'archived';
  readonly sourceId: string | undefined;
  /** A fragment of the title or the case reference. */
  readonly text: string | undefined;
}

/** Whose investigations a list reads: one person's, or `null` for everyone's, which only the oversight list asks for. */
type Owners = string | null;

interface ListQuery extends ListFilters {
  readonly withheld?: WithheldRows;
  readonly ownerId: Owners;
  readonly sourceIds: readonly string[];
  readonly limit: number;
  readonly after: ListPosition | undefined;
}

export type MatchQuery = Omit<ListQuery, 'limit' | 'after'>;

interface CountQuery {
  readonly ownerId: string;
  readonly sourceIds: readonly string[];
}

interface OpenCountQuery {
  readonly ownerId: Owners;
  readonly sourceIds: readonly string[];
}

interface InvestigationCounts {
  readonly investigations: number;
  readonly sources: number;
}

interface NamedViewCounts {
  readonly views: number;
  readonly lastEditedAt: string | null;
}

/** The live investigations of one owner among the ids asked about, on the sources given: open ones, or of any status when `anyStatus` is set. */
interface NamedQuery {
  /** Every status, not only open ones. */
  readonly anyStatus?: boolean;
  readonly ownerId: string;
  readonly ids: readonly string[];
  readonly sourceIds: readonly string[];
}

interface NamedInvestigation extends InvestigationRow {
  readonly sourceAlias: string;
}

/** What a view save snapshots, as stored. */
export interface SavedWork {
  readonly layout: unknown;
  readonly queryContext: unknown;
  readonly notes: string | null;
  readonly aiNotes: unknown;
}

/** How a person something is hidden from is shown the work of a source; `undefined` for one nothing of it is hidden from. */
export type AlikeFor = (sourceId: string) => ShownAlike | undefined;

/** A draft and the live named view it is based on; `savedAt` is when the view was made. */
export interface SaveBasis {
  readonly draft: SavedWork;
  readonly view: SavedWork & { readonly savedAt: string };
}

/** The reads of one list call, all at the snapshot the first of them took. */
export interface LibraryReader {
  readSaveBasis(investigationId: string, ownerId: string): Promise<SaveBasis | undefined>;
  listInvestigationSourceIds(ownerId: Owners): Promise<string[]>;
  readNamedInvestigations(query: NamedQuery): Promise<NamedInvestigation[]>;
  listInvestigations(query: ListQuery): Promise<OwnedListedInvestigation[]>;
  countMatching(query: MatchQuery): Promise<number>;
  countInvestigations(query: OpenCountQuery): Promise<InvestigationCounts>;
  /** Those of every status, the deleted ones that can still be restored among them. */
  countEveryInvestigation(query: CountQuery): Promise<number>;
  countNamedViews(query: CountQuery): Promise<NamedViewCounts>;
  listDeletedInvestigationSourceIds(ownerId: string): Promise<string[]>;
  listDeletedInvestigations(query: DeletedListQuery): Promise<ListedInvestigation[]>;
  countDeletedMatching(query: DeletedMatchQuery): Promise<number>;
}

export interface InvestigationStore {
  /** Nothing where the draft is based on no live named view. A deleted investigation's is read too. */
  readSaveBasis(investigationId: string, ownerId: string): Promise<SaveBasis | undefined>;
  /** Writes the investigation and its draft, or, when the input has a case reference and the owner already has an open investigation for it, returns that one and writes nothing. The two are decided in one step, so two calls at once make one investigation. */
  createInvestigation(input: NewInvestigation): Promise<CreatedInvestigation>;
  findReusableInvestigation(query: ReusableQuery): Promise<InvestigationRow | undefined>;
  /** `alikeFor` is given where the draft is answered to its owner: `savedAt` is then as a person something is hidden from is shown the work, read with the draft. */
  readInvestigation(id: string, ownerId: string, alikeFor?: AlikeFor): Promise<StoredInvestigation | undefined>;
  /** Whose an undeleted investigation is and on which source, whoever owns it: what the oversight open decides on before it reads the documents. */
  readOversightTarget(id: string): Promise<Pick<InvestigationRow, 'ownerId' | 'sourceId'> | undefined>;
  /** Whoever owns it: only for the oversight open, which decides who may have it. */
  readForOversight(id: string): Promise<ReviewedInvestigation | undefined>;
  /** The owner's deleted investigation that can still be restored, read as `readInvestigation` reads a live one: what a restore would answer with. */
  readDeletedInvestigation(id: string, ownerId: string, alikeFor?: AlikeFor): Promise<StoredInvestigation | undefined>;
  /** The source of the owner's investigation, a deleted one too, and nothing else of it. */
  readInvestigationSourceId(id: string, ownerId: string): Promise<string | undefined>;
  /** Replaces the owner's draft when `expectedVersion` is its version, in one transaction under a lock on the draft row, so two writes with one version make one winner. `last_edited_at` of the investigation moves only when the content changed, and for a write with `shownAlike` only when what that person is shown of it changed. */
  saveDraft(write: DraftWrite): Promise<DraftWriteResult>;
  /** Adds an entry to the AI notes of the owner's draft in one transaction under a lock on the draft row: a token id already stored changes nothing (and is decided before the version is compared), else a stale version is a conflict, a full list is refused, and an append raises the version, rehashes the draft and moves `last_edited_at`. */
  appendAiNotes(write: AiNotesAppendWrite): Promise<AiNotesAppendResult>;
  /** The AI notes of the owner's draft with its version and save state. */
  readAiNotes(investigationId: string, ownerId: string, shownAlike?: ShownAlike): Promise<AiNotesReadResult>;
  /** Changes the title in one transaction under a lock on the investigation: the order of checks is the owner's investigation, then read-only, then the version. `last_edited_at` does not move. */
  renameInvestigation(change: TitleChange): Promise<TitleChangeResult>;
  /** Moves the investigation to another status in one transaction under a lock on the investigation; a request for its current status writes nothing, and a stale `expectedVersion` is a conflict. `last_edited_at` does not move. */
  changeInvestigationStatus(change: StatusChange): Promise<StatusChangeResult>;
  /** Marks the investigation deleted in one statement, guarded by its live row and `expectedVersion`, whatever its status; the draft, the views and `last_edited_at` are not touched. A stale version is a conflict; an investigation that is not the owner's, unknown or already deleted is not found. */
  deleteInvestigation(change: DeleteChange): Promise<DeleteResult>;
  /** Clears the deletion in one statement, guarded by the row being deleted, not yet past `purge_after` by the database's clock, and `expectedVersion`; the purge's own predicate is the opposite, so one of the two takes the row. */
  restoreInvestigation(change: RestoreChange): Promise<RestoreResult>;
  /** Deletes the investigations whose purge date has passed, each in a transaction of its own that locks the row first (rows another transaction holds are left for the next run), with the views and the draft following by cascade. `beforeDelete` runs inside that transaction, so a throw keeps the investigation and stops the run. Answers how many were deleted. */
  purgeExpiredInvestigations(beforeDelete: (purged: PurgedInvestigation, transaction: AuditTransaction) => Promise<void>): Promise<number>;
  /** Runs the reads of one list call at one snapshot; what they return is not changed by an investigation another call creates meanwhile. */
  readLibrary<T>(read: (reader: LibraryReader) => Promise<T>): Promise<T>;
}

interface InvestigationRecord {
  readonly id: string;
  readonly source_id: string;
  readonly source_identity_hash: string;
  readonly owner_id: string;
  readonly title: string;
  readonly title_source: TitleSource | null;
  readonly case_ref: string | null;
  readonly starting_entity_type: string | null;
  readonly starting_stable_id: string | null;
  readonly status: InvestigationRow['status'];
  readonly created_at: Date;
  readonly last_edited_at: Date;
  readonly closed_at: Date | null;
  readonly archived_at: Date | null;
  readonly version: number;
}

const COLUMNS = `id, source_id, source_identity_hash, owner_id, title, title_source, case_ref, starting_entity_type, starting_stable_id, status, created_at, last_edited_at, closed_at, archived_at, version`;
const QUALIFIED_COLUMNS = COLUMNS.split(', ').map((column) => `i.${column}`).join(', ');

function rowOf(record: InvestigationRecord): InvestigationRow {
  return {
    id: record.id,
    sourceId: record.source_id,
    sourceIdentityHash: record.source_identity_hash,
    ownerId: record.owner_id,
    title: record.title,
    titleSource: record.title_source,
    caseRef: record.case_ref,
    startingEntityType: record.starting_entity_type,
    startingStableId: record.starting_stable_id,
    status: record.status,
    createdAt: record.created_at.toISOString(),
    lastEditedAt: record.last_edited_at.toISOString(),
    closedAt: record.closed_at === null ? null : record.closed_at.toISOString(),
    archivedAt: record.archived_at === null ? null : record.archived_at.toISOString(),
    version: record.version,
  };
}

/** The draft as it will be written, after its documents are checked against their schemas: a document that does not fit is refused here, before any row is written. */
export function validatedDraft(draft: NewDraft): NewDraft {
  return { ...draft, layout: layoutDocumentSchema.parse(draft.layout), queryContext: queryContextDocumentSchema.parse(draft.queryContext) };
}

interface Queryable {
  query<R extends pg.QueryResultRow>(text: string, values: unknown[]): Promise<pg.QueryResult<R>>;
}

async function newestReusable(db: Queryable, query: ReusableQuery): Promise<InvestigationRow | undefined> {
  const result = await db.query<InvestigationRecord>(
    `SELECT ${COLUMNS} FROM investigations
     WHERE owner_id = $1 AND source_id = $2 AND case_ref = $3 AND starting_entity_type = $4 AND starting_stable_id = $5 AND status = 'open' AND deleted_at IS NULL
     ORDER BY last_edited_at DESC, id DESC LIMIT 1`,
    [query.ownerId, query.sourceId, query.caseRef, query.entityType, query.stableId],
  );
  const [row] = result.rows;
  return row === undefined ? undefined : rowOf(row);
}

/**
 * Writes the investigation and its draft in one transaction, so a failure of the second insert leaves neither. With a case reference the lookup of an investigation to reuse is made in the same transaction under a lock on the owner, source, case reference and starting entity, so concurrent calls for them make one investigation.
 */
export async function createInvestigation(pool: pg.Pool, input: NewInvestigation): Promise<CreatedInvestigation> {
  const draft = validatedDraft(input.draft);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // held against a disable and a transfer, which then move this row or have already refused it; shared, so creates by one person do not wait for each other
    const owner = await client.query(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR SHARE`, [input.ownerId]);
    if (owner.rowCount === 0) throw new AppError('UNAUTHENTICATED');
    if (input.caseRef !== null) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['open-investigation', input.ownerId, input.sourceId, input.caseRef, input.startingEntityType, input.startingStableId])]);
      const existing = await newestReusable(client, { ownerId: input.ownerId, sourceId: input.sourceId, caseRef: input.caseRef, entityType: input.startingEntityType, stableId: input.startingStableId });
      if (existing !== undefined) {
        await commitTransaction(client);
        return { row: existing, created: false };
      }
    }
    const created = await client.query<InvestigationRecord>(
      `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title, title_source, case_ref, starting_entity_type, starting_stable_id)
       VALUES ($1, $2, $3, $4, $5, 'generated', $6, $7, $8) RETURNING ${COLUMNS}`,
      [input.id, input.sourceId, input.sourceIdentityHash, input.ownerId, input.title, input.caseRef, input.startingEntityType, input.startingStableId],
    );
    await client.query(
      `INSERT INTO saved_views (id, investigation_id, kind, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, saved_access)
       VALUES ($1, $2, 'draft', $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [draft.id, input.id, JSON.stringify(draft.layout), JSON.stringify(draft.queryContext), draft.mappingHash, draft.contentHash, draft.nodeCount, draft.edgeCount, draft.countsPolicyVersion, input.ownerId, accessColumn(draft.access)],
    );
    await input.beforeWrite?.();
    await commitTransaction(client);
    const [row] = created.rows;
    if (row === undefined) throw new Error('the investigation was not returned by its insert');
    return { row: rowOf(row), created: true };
  } catch (error) {
    // A failed rollback must not hide the error that caused it; the connection is released either way.
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** The caller's own open, undeleted investigation with this source, case reference and starting entity; the newest if there is more than one. */
export function findReusableInvestigation(db: pg.Pool, query: ReusableQuery): Promise<InvestigationRow | undefined> {
  return newestReusable(db, query);
}

interface StoredRecord extends InvestigationRecord {
  readonly saved_access: unknown;
  readonly draft_id: string;
  readonly draft_version: number;
  readonly layout: unknown;
  readonly query_context: unknown;
  readonly notes: string | null;
  readonly mapping_hash: string;
  readonly based_on_view_id: string | null;
  readonly saved_at: Date | null;
}

type StoredState = 'i.deleted_at IS NULL' | 'i.deleted_at IS NOT NULL AND i.purge_after > now()';

export function readInvestigation(db: pg.Pool, id: string, ownerId: string, alikeFor?: AlikeFor): Promise<StoredInvestigation | undefined> {
  return readShownRow(db, 'i.deleted_at IS NULL', id, ownerId, alikeFor);
}

export function readDeletedInvestigation(db: pg.Pool, id: string, ownerId: string, alikeFor?: AlikeFor): Promise<StoredInvestigation | undefined> {
  return readShownRow(db, 'i.deleted_at IS NOT NULL AND i.purge_after > now()', id, ownerId, alikeFor);
}

/** Runs `work` with every read of it at the snapshot the first takes. */
function atOneSnapshot<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    return work(client);
  });
}

async function readShownRow(pool: pg.Pool, state: StoredState, id: string, ownerId: string, alikeFor: AlikeFor | undefined): Promise<StoredInvestigation | undefined> {
  if (alikeFor === undefined) return readStoredRow(pool, state, id, ownerId);
  return atOneSnapshot(pool, async (client) => {
    const stored = await readStoredRow(client, state, id, ownerId);
    if (stored === undefined) return undefined;
    const save = await answeredSave(stored.savedAt === null ? saveOf(null) : { state: 'saved', savedAt: stored.savedAt }, alikeFor(stored.investigation.sourceId), () => readSaveBasis(client, id, ownerId));
    return { ...stored, savedAt: save.savedAt };
  });
}

async function readStoredRow(db: pg.Pool | pg.PoolClient, state: StoredState, id: string, ownerId: string): Promise<StoredInvestigation | undefined> {
  const result = await db.query<StoredRecord>(
    `SELECT ${QUALIFIED_COLUMNS}, v.id AS draft_id, v.version AS draft_version, v.layout, v.query_context, v.notes, v.mapping_hash, v.saved_access, named.id AS based_on_view_id, CASE WHEN named.content_hash = v.content_hash THEN named.created_at END AS saved_at
     FROM investigations i JOIN saved_views v ON v.investigation_id = i.id AND v.kind = 'draft' AND v.created_by = i.owner_id
     LEFT JOIN saved_views named ON named.id = v.based_on_view_id AND named.kind = 'named' AND named.deleted_at IS NULL
     WHERE i.id = $1 AND i.owner_id = $2 AND ${state}`,
    [id, ownerId],
  );
  const [record] = result.rows;
  if (record === undefined) return undefined;
  return { investigation: rowOf(record), draft: { id: record.draft_id, version: record.draft_version, layout: record.layout, queryContext: record.query_context, notes: record.notes, basedOnViewId: record.based_on_view_id, mappingHash: record.mapping_hash, access: record.saved_access }, savedAt: record.saved_at === null ? null : record.saved_at.toISOString() };
}

export async function readOversightTarget(db: pg.Pool, id: string): Promise<Pick<InvestigationRow, 'ownerId' | 'sourceId'> | undefined> {
  const result = await db.query<{ readonly owner_id: string; readonly source_id: string }>('SELECT owner_id, source_id FROM investigations WHERE id = $1 AND deleted_at IS NULL', [id]);
  const [record] = result.rows;
  return record === undefined ? undefined : { ownerId: record.owner_id, sourceId: record.source_id };
}

export async function readForOversight(db: pg.Pool, id: string): Promise<ReviewedInvestigation | undefined> {
  const result = await db.query<InvestigationRecord & { owner_name: string; layout: unknown; query_context: unknown; mapping_hash: string }>(
    `SELECT ${QUALIFIED_COLUMNS}, u.display_name AS owner_name, COALESCE(newest.layout, draft.layout) AS layout, COALESCE(newest.query_context, draft.query_context) AS query_context,
            COALESCE(newest.mapping_hash, draft.mapping_hash) AS mapping_hash
     FROM investigations i
     JOIN users u ON u.id = i.owner_id
     JOIN saved_views draft ON draft.investigation_id = i.id AND draft.kind = 'draft' AND draft.created_by = i.owner_id
     LEFT JOIN LATERAL (SELECT layout, query_context, mapping_hash FROM saved_views WHERE investigation_id = i.id AND kind = 'named' AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1) newest ON true
     WHERE i.id = $1 AND i.deleted_at IS NULL`,
    [id],
  );
  const [record] = result.rows;
  return record === undefined ? undefined : { investigation: rowOf(record), ownerName: record.owner_name, layout: record.layout, queryContext: record.query_context, mappingHash: record.mapping_hash };
}

export async function readInvestigationSourceId(db: pg.Pool, id: string, ownerId: string): Promise<string | undefined> {
  const result = await db.query<{ readonly source_id: string }>('SELECT source_id FROM investigations WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return result.rows[0]?.source_id;
}

interface DraftRecord {
  readonly id: string;
  readonly version: number;
  readonly content_hash: string;
  readonly notes: string | null;
  readonly ai_notes: unknown;
  readonly mapping_hash: string;
  readonly saved_at: Date | null;
  readonly investigation_status: InvestigationRow['status'];
}

const DRAFT_STATE = `SELECT i.status AS investigation_status, draft.id, draft.version, draft.content_hash, draft.notes, draft.ai_notes, draft.mapping_hash, CASE WHEN named.content_hash = draft.content_hash THEN named.created_at END AS saved_at
     FROM saved_views draft
     JOIN investigations i ON i.id = draft.investigation_id AND i.owner_id = draft.created_by
     LEFT JOIN saved_views named ON named.id = draft.based_on_view_id AND named.kind = 'named' AND named.deleted_at IS NULL
     WHERE i.id = $1 AND i.owner_id = $2 AND i.deleted_at IS NULL AND draft.kind = 'draft'`;

/** The `saved_access` column of a write. */
const accessColumn = (access: SavedAccess | undefined): string | null => (access === undefined ? null : JSON.stringify(access));

const saveOf = (savedAt: Date | null): InvestigationSave => (savedAt === null ? { state: 'unsaved', savedAt: null } : { state: 'saved', savedAt: savedAt.toISOString() });

interface HeldDocuments {
  readonly layout: unknown;
  readonly query_context: unknown;
}

const HELD_DOCUMENTS = `SELECT draft.layout, draft.query_context FROM saved_views draft WHERE draft.id = $1 AND draft.kind = 'draft'`;

/** Whether the person is shown the same of what a write stores as of the draft it replaces, which has not been written yet. */
async function writesWhatIsShown(client: pg.PoolClient, held: DraftRecord, written: SavedWork, alike: ShownAlike): Promise<boolean> {
  const found = await client.query<HeldDocuments>(HELD_DOCUMENTS, [held.id]);
  const [row] = found.rows;
  if (row === undefined) throw new Error('the draft was not returned before its write');
  return alike({ layout: row.layout, queryContext: row.query_context, notes: held.notes, aiNotes: held.ai_notes }, written);
}

export async function saveDraft(pool: pg.Pool, write: DraftWrite): Promise<DraftWriteResult> {
  const layout = layoutDocumentSchema.parse(write.layout);
  const queryContext = queryContextDocumentSchema.parse(write.queryContext);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockLiveInvestigation(client, write.investigationId, write.ownerId);
    const found = await client.query<DraftRecord>(`${DRAFT_STATE} FOR UPDATE OF draft`, [write.investigationId, write.ownerId]);
    const [held] = found.rows;
    if (held === undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'not-found' };
    }
    const readOnly = readOnlyStatusOf(held.investigation_status);
    if (readOnly !== undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'read-only', status: readOnly };
    }
    if (held.version !== write.expectedVersion) {
      await client.query('ROLLBACK');
      return { outcome: 'conflict' };
    }
    const contentHash = write.contentHashOf({ aiNotes: held.ai_notes });
    await client.query(`UPDATE saved_views SET saved_access = $2 WHERE id = $1`, [held.id, accessColumn(write.access)]);
    // read before the commit, so that it is of this write and a read that fails stores nothing
    const answered = (savedAt: Date | null) => answeredSave(saveOf(savedAt), write.shownAlike, () => readSaveBasis(client, write.investigationId, write.ownerId));
    if (contentHash === held.content_hash) {
      if (held.mapping_hash === write.mappingHash) {
        const save = await answered(held.saved_at);
        await write.beforeWrite?.();
        await commitTransaction(client);
        return { outcome: 'unchanged', version: held.version, save };
      }
      // the content is the same but was written under another mapping: only the hash moves, and the investigation's last edit does not
      await client.query(`UPDATE saved_views SET mapping_hash = $2, version = version + 1, updated_at = now() WHERE id = $1`, [held.id, write.mappingHash]);
      const rehashed = await client.query<DraftRecord>(DRAFT_STATE, [write.investigationId, write.ownerId]);
      const [current] = rehashed.rows;
      if (current === undefined) throw new Error('the draft was not returned after its write');
      const save = await answered(current.saved_at);
      await write.beforeWrite?.();
      await commitTransaction(client);
      return { outcome: 'saved', version: current.version, save };
    }
    const edit = write.shownAlike === undefined || !(await writesWhatIsShown(client, held, { layout, queryContext, notes: write.notes, aiNotes: held.ai_notes }, write.shownAlike));
    await client.query(
      `UPDATE saved_views SET layout = $2, query_context = $3, notes = $8, mapping_hash = $4, content_hash = $5, node_count = $6, edge_count = $7, counts_policy_version = $9, version = version + 1, updated_at = now() WHERE id = $1`,
      [held.id, JSON.stringify(layout), JSON.stringify(queryContext), write.mappingHash, contentHash, write.nodeCount, write.edgeCount, write.notes, write.countsPolicyVersion],
    );
    if (edit) await client.query(`UPDATE investigations SET last_edited_at = now() WHERE id = $1`, [write.investigationId]);
    const after = await client.query<DraftRecord>(DRAFT_STATE, [write.investigationId, write.ownerId]);
    const [now] = after.rows;
    if (now === undefined) throw new Error('the draft was not returned after its write');
    const save = await answered(now.saved_at);
    await write.beforeWrite?.();
    await commitTransaction(client);
    return { outcome: 'saved', version: now.version, save };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}



export async function appendAiNotes(pool: pg.Pool, write: AiNotesAppendWrite): Promise<AiNotesAppendResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockLiveInvestigation(client, write.investigationId, write.ownerId);
    const found = await client.query<DraftRecord>(`${DRAFT_STATE} FOR UPDATE OF draft`, [write.investigationId, write.ownerId]);
    const [held] = found.rows;
    if (held === undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'not-found' };
    }
    const readOnly = readOnlyStatusOf(held.investigation_status);
    if (readOnly !== undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'read-only', status: readOnly };
    }
    const stored = held.ai_notes === null ? { entries: [] } : storedAiNotesSchema.parse(held.ai_notes);
    const answered = (savedAt: Date | null) => answeredSave(saveOf(savedAt), write.shownAlike, () => readSaveBasis(client, write.investigationId, write.ownerId));
    if (stored.entries.some((entry) => entry.tokenId === write.entry.tokenId)) {
      const save = await answered(held.saved_at);
      await commitTransaction(client);
      return { outcome: 'already-stored', version: held.version, save };
    }
    if (held.version !== write.expectedVersion) {
      await client.query('ROLLBACK');
      return { outcome: 'conflict' };
    }
    if (stored.entries.length >= write.maxEntries) {
      await client.query('ROLLBACK');
      return { outcome: 'full' };
    }
    const documents = await client.query<HeldDocuments>(HELD_DOCUMENTS, [held.id]);
    const [row] = documents.rows;
    if (row === undefined) throw new Error('the draft was not returned for its AI notes');
    const aiNotes = { entries: [...stored.entries, write.entry] };
    const contentHash = write.contentHashOf({ layout: layoutDocumentSchema.parse(row.layout), queryContext: queryContextDocumentSchema.parse(row.query_context), notes: held.notes, aiNotes });
    await client.query(`UPDATE saved_views SET ai_notes = $2, content_hash = $3, version = version + 1, updated_at = now() WHERE id = $1`, [held.id, JSON.stringify(aiNotes), contentHash]);
    await client.query(`UPDATE investigations SET last_edited_at = now() WHERE id = $1`, [write.investigationId]);
    const after = await client.query<DraftRecord>(DRAFT_STATE, [write.investigationId, write.ownerId]);
    const [now] = after.rows;
    if (now === undefined) throw new Error('the draft was not returned after its AI notes were written');
    const save = await answered(now.saved_at);
    await write.beforeWrite?.();
    await commitTransaction(client);
    return { outcome: 'appended', version: now.version, save };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface SaveBasisRecord {
  readonly layout: unknown;
  readonly query_context: unknown;
  readonly notes: string | null;
  readonly ai_notes: unknown;
  readonly view_layout: unknown;
  readonly view_query_context: unknown;
  readonly view_notes: string | null;
  readonly view_ai_notes: unknown;
  readonly view_saved_at: Date;
}

export async function readSaveBasis(db: pg.Pool | pg.PoolClient, investigationId: string, ownerId: string): Promise<SaveBasis | undefined> {
  const found = await db.query<SaveBasisRecord>(
    `SELECT draft.layout, draft.query_context, draft.notes, draft.ai_notes, named.layout AS view_layout, named.query_context AS view_query_context, named.notes AS view_notes, named.ai_notes AS view_ai_notes, named.created_at AS view_saved_at
     FROM saved_views draft
     JOIN investigations i ON i.id = draft.investigation_id AND i.owner_id = draft.created_by
     JOIN saved_views named ON named.id = draft.based_on_view_id AND named.kind = 'named' AND named.deleted_at IS NULL
     WHERE i.id = $1 AND i.owner_id = $2 AND draft.kind = 'draft'`,
    [investigationId, ownerId],
  );
  const [record] = found.rows;
  if (record === undefined) return undefined;
  return {
    draft: { layout: record.layout, queryContext: record.query_context, notes: record.notes, aiNotes: record.ai_notes },
    view: { layout: record.view_layout, queryContext: record.view_query_context, notes: record.view_notes, aiNotes: record.view_ai_notes, savedAt: record.view_saved_at.toISOString() },
  };
}

export function readAiNotes(pool: pg.Pool, investigationId: string, ownerId: string, shownAlike?: ShownAlike): Promise<AiNotesReadResult> {
  return atOneSnapshot(pool, async (client): Promise<AiNotesReadResult> => {
    const found = await client.query<DraftRecord>(DRAFT_STATE, [investigationId, ownerId]);
    const [held] = found.rows;
    if (held === undefined) return { outcome: 'not-found' };
    const stored = held.ai_notes === null ? { entries: [] } : storedAiNotesSchema.parse(held.ai_notes);
    const save = await answeredSave(saveOf(held.saved_at), shownAlike, () => readSaveBasis(client, investigationId, ownerId));
    return { outcome: 'read', entries: stored.entries, version: held.version, save };
  });
}

/** Runs `work` in a transaction on one connection; a throw rolls back, and the error that caused it is the one reported. */
export async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const answer = await work(client);
    await commitTransaction(client);
    return answer;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function lockInvestigation(client: pg.PoolClient, change: InvestigationChange): Promise<InvestigationRow | undefined> {
  const found = await client.query<InvestigationRecord>(`SELECT ${COLUMNS} FROM investigations WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL FOR UPDATE`, [change.investigationId, change.ownerId]);
  const [record] = found.rows;
  return record === undefined ? undefined : rowOf(record);
}

export async function renameInvestigation(pool: pg.Pool, change: TitleChange): Promise<TitleChangeResult> {
  return inTransaction(pool, async (client) => {
    const held = await lockInvestigation(client, change);
    if (held === undefined) return { outcome: 'not-found' };
    const readOnly = readOnlyStatusOf(held.status);
    if (readOnly !== undefined) return { outcome: 'read-only', status: readOnly };
    if (held.version !== change.expectedVersion) return { outcome: 'conflict' };
    // only a typed title is compared: one made by the server may be withheld from them, and an unchanged version would confirm a guess of it
    if (held.title === change.title && held.titleSource === 'typed') {
      await change.beforeWrite?.();
      return { outcome: 'unchanged', row: held };
    }
    const updated = await client.query<InvestigationRecord>(`UPDATE investigations SET title = $2, title_source = 'typed', version = version + 1 WHERE id = $1 RETURNING ${COLUMNS}`, [change.investigationId, change.title]);
    const [record] = updated.rows;
    if (record === undefined) throw new Error('the investigation was not returned after its rename');
    await change.beforeWrite?.();
    return { outcome: 'renamed', row: rowOf(record) };
  });
}

const TIME_COLUMN_SQL: Readonly<Record<StatusChangePlan['closedAt'], (column: string) => string>> = {
  keep: (column) => column,
  now: () => 'now()',
  clear: () => 'NULL',
};

/** Held shared by a close or an archive and alone by a change of the chat retention rule, so none of them acts on a rule that is being replaced. Taken before the investigation's row lock. */
const CHAT_RULE_SHARED = "SELECT pg_advisory_xact_lock_shared(hashtextextended('retention.assistant_threads', 0))";

export async function changeInvestigationStatus(pool: pg.Pool, change: StatusChange): Promise<StatusChangeResult> {
  return inTransaction(pool, async (client) => {
    if (change.status !== 'open') await client.query(CHAT_RULE_SHARED);
    const held = await lockInvestigation(client, change);
    if (held === undefined) return { outcome: 'not-found' };
    const plan = planStatusChange(held.status, change.status);
    if (plan === 'unchanged') return { outcome: 'unchanged', row: held };
    if (held.version !== change.expectedVersion) return { outcome: 'conflict' };
    if (plan === 'not-allowed') return { outcome: 'not-allowed' };
    if (change.status !== 'open') await change.beforeClose?.(client);
    const updated = await client.query<InvestigationRecord>(
      `UPDATE investigations SET status = $2, closed_at = ${TIME_COLUMN_SQL[plan.closedAt]('closed_at')}, archived_at = ${TIME_COLUMN_SQL[plan.archivedAt]('archived_at')}, version = version + 1 WHERE id = $1 RETURNING ${COLUMNS}`,
      [change.investigationId, change.status],
    );
    const [record] = updated.rows;
    if (record === undefined) throw new Error('the investigation was not returned after its status change');
    const row = rowOf(record);
    await change.beforeCommit(row, client);
    return { outcome: 'changed', row };
  });
}

export async function deleteInvestigation(pool: pg.Pool, change: DeleteChange): Promise<DeleteResult> {
  return inTransaction(pool, async (client) => {
    const held = await client.query<{ version: number }>(`SELECT version FROM investigations WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL FOR UPDATE`, [change.investigationId, change.ownerId]);
    const [current] = held.rows;
    if (current === undefined) return { outcome: 'not-found' };
    if (current.version !== change.expectedVersion) return { outcome: 'conflict' };
    const days = await change.retentionDays(client);
    const updated = await client.query<InvestigationRecord & { deleted_at: Date; purge_after: Date }>(
      `UPDATE investigations SET deleted_at = now(), purge_after = now() + make_interval(days => $3), deleted_by = $2, version = version + 1
       WHERE id = $1
       RETURNING ${COLUMNS}, deleted_at, purge_after`,
      [change.investigationId, change.ownerId, days],
    );
    const [record] = updated.rows;
    if (record === undefined) throw new Error('the deleted investigation was not returned');
    const row = rowOf(record);
    await change.beforeCommit(row, client);
    return { outcome: 'deleted', row, deletedAt: record.deleted_at.toISOString(), purgeAfter: record.purge_after.toISOString() };
  });
}

export async function restoreInvestigation(pool: pg.Pool, change: RestoreChange): Promise<RestoreResult> {
  return inTransaction(pool, async (client) => {
    const updated = await client.query<InvestigationRecord>(
      `UPDATE investigations SET deleted_at = NULL, purge_after = NULL, deleted_by = NULL, version = version + 1
       WHERE id = $1 AND owner_id = $2 AND deleted_at IS NOT NULL AND purge_after > now() AND version = $3
       RETURNING ${COLUMNS}`,
      [change.investigationId, change.ownerId, change.expectedVersion],
    );
    const [record] = updated.rows;
    if (record === undefined) {
      const restorable = await client.query(`SELECT 1 FROM investigations WHERE id = $1 AND owner_id = $2 AND deleted_at IS NOT NULL AND purge_after > now()`, [change.investigationId, change.ownerId]);
      return restorable.rowCount === 0 ? { outcome: 'not-found' } : { outcome: 'conflict' };
    }
    const row = rowOf(record);
    await change.beforeCommit(row, client);
    return { outcome: 'restored', row };
  });
}

interface ListedRecord extends InvestigationRecord {
  readonly source_alias: string;
  readonly last_edited_key: string;
  readonly node_count: number | null;
  readonly edge_count: number | null;
  readonly counts_policy_version: string | null;
  readonly saved_at: Date | null;
}

async function listInvestigationSourceIds(db: pg.Pool | pg.PoolClient, ownerId: Owners): Promise<string[]> {
  const result = await db.query<{ source_id: string }>(`SELECT DISTINCT source_id FROM investigations WHERE ($1::uuid IS NULL OR owner_id = $1) AND deleted_at IS NULL`, [ownerId]);
  return result.rows.map((record) => record.source_id);
}

const EDITED_KEY = `to_char(i.last_edited_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * Whether the title a row shows, or its case reference, matches the pattern at `$pattern`: the plain title stands in place of a generated one that is withheld, and the type's name in place of one that
 * holds a keyed ID. Takes the eight parameters of `withheldParameters`, from position `first` on. The stored title is compared as it is, and the arm of each stand-in starts with a comparison of constants,
 * which folds it away unless the stand-in itself matches: so the trigram index of the title still serves.
 */
function textMatches(pattern: number, first: number): string {
  const [sources, ids, hashes, plain, keyedSources, keyedTypes, keyedNames, anyName] = [0, 1, 2, 3, 4, 5, 6, 7].map((offset) => `$${first + offset}`);
  const withheld = `(i.title_source IS DISTINCT FROM 'typed' AND (i.source_id = ANY(${sources}::text[])
            OR (${ids}::text[] IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest(${ids}::text[], ${hashes}::text[]) AS now(source_id, identity_hash)
                  WHERE now.source_id = i.source_id AND now.identity_hash = i.source_identity_hash))))`;
  const keyed = `unnest(${keyedSources}::text[], ${keyedTypes}::text[], ${keyedNames}::text[]) AS keyed(source_id, entity_type, name) WHERE keyed.source_id = i.source_id AND keyed.entity_type = i.starting_entity_type`;
  // as the row is shown: a generated title is `<name> <ID>`, or cut at the limit inside the ID; an ID stored encoded cannot be compared, so its title counts as holding it
  const holdsKeyed = `coalesce(i.title_source IS DISTINCT FROM 'typed' AND (right(i.title, char_length(i.starting_stable_id) + 1) = ' ' || i.starting_stable_id
            OR (char_length(i.title) = ${MAX_TITLE_LENGTH} AND right(i.title, 1) = '…') OR i.starting_stable_id LIKE '~e1:%') AND EXISTS (SELECT 1 FROM ${keyed}), false)`;
  return `(i.title ILIKE $${pattern} AND NOT ${withheld} AND NOT ${holdsKeyed}) OR (${withheld} AND ${plain}::text ILIKE $${pattern})
            OR (${anyName}::text ILIKE $${pattern} AND NOT ${withheld} AND ${holdsKeyed} AND EXISTS (SELECT 1 FROM ${keyed} AND keyed.name ILIKE $${pattern})) OR i.case_ref ILIKE $${pattern}`;
}

const withheldParameters = (withheld: WithheldRows | undefined) => [
  withheld?.sourceIds ?? [],
  withheld?.current?.map((each) => each.sourceId) ?? null,
  withheld?.current?.map((each) => each.identityHash) ?? null,
  WITHHELD_TITLE,
  withheld?.keyed?.map((each) => each.sourceId) ?? [],
  withheld?.keyed?.map((each) => each.entityType) ?? [],
  withheld?.keyed?.map((each) => each.name) ?? [],
  withheld?.keyed?.map((each) => each.name).join('\n') ?? '',
];

const FILTER_WHERE = `($1::uuid IS NULL OR i.owner_id = $1) AND i.source_id = ANY($2::text[]) AND i.status = $3 AND i.deleted_at IS NULL
     AND ($4::text IS NULL OR i.source_id = $4)
     AND ($5::text IS NULL OR ${textMatches(5, 6)})`;

/** The text becomes an ILIKE pattern that matches it as a fragment, with `\`, `%` and `_` standing for themselves. */
function containsPattern(text: string | undefined): string | null {
  return text === undefined ? null : `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}

const filterParameters = (query: MatchQuery) => [query.ownerId, [...query.sourceIds], query.status, query.sourceId ?? null, containsPattern(query.text), ...withheldParameters(query.withheld)];

async function listInvestigations(db: pg.Pool | pg.PoolClient, query: ListQuery): Promise<OwnedListedInvestigation[]> {
  const after = query.after;
  const result = await db.query<ListedRecord & { owner_name: string }>(
    `SELECT ${QUALIFIED_COLUMNS}, s.alias AS source_alias, u.display_name AS owner_name, ${EDITED_KEY} AS last_edited_key,
            draft.node_count, draft.edge_count, draft.counts_policy_version,
            CASE WHEN named.content_hash = draft.content_hash THEN named.created_at END AS saved_at
     FROM investigations i
     JOIN sources s ON s.id = i.source_id
     JOIN users u ON u.id = i.owner_id
     LEFT JOIN saved_views draft ON draft.investigation_id = i.id AND draft.kind = 'draft' AND draft.created_by = i.owner_id
     LEFT JOIN saved_views named ON named.id = draft.based_on_view_id AND named.kind = 'named' AND named.deleted_at IS NULL
     WHERE ${FILTER_WHERE}
       AND ($14::text IS NULL OR (i.last_edited_at, i.id) < ($14::timestamptz, $15::uuid))
     ORDER BY i.last_edited_at DESC, i.id DESC
     LIMIT $16`,
    [...filterParameters(query), after?.editedKey ?? null, after?.id ?? null, query.limit],
  );
  return result.rows.map((record) => ({
    ...rowOf(record),
    sourceAlias: record.source_alias,
    ownerName: record.owner_name,
    save: record.saved_at === null ? { state: 'unsaved', savedAt: null } : { state: 'saved', savedAt: record.saved_at.toISOString() },
    nodeCount: record.node_count ?? 0,
    edgeCount: record.edge_count ?? 0,
    countsPolicyVersion: record.counts_policy_version ?? '',
    lastEditedKey: record.last_edited_key,
  }));
}

async function readNamedInvestigations(db: pg.Pool | pg.PoolClient, query: NamedQuery): Promise<NamedInvestigation[]> {
  if (query.ids.length === 0) return [];
  const result = await db.query<InvestigationRecord & { source_alias: string }>(
    `SELECT ${QUALIFIED_COLUMNS}, s.alias AS source_alias
     FROM investigations i
     JOIN sources s ON s.id = i.source_id
     WHERE i.owner_id = $1 AND i.id = ANY($2::uuid[]) AND i.source_id = ANY($3::text[]) AND ($4::boolean OR i.status = 'open') AND i.deleted_at IS NULL`,
    [query.ownerId, [...query.ids], [...query.sourceIds], query.anyStatus === true],
  );
  return result.rows.map((record) => ({ ...rowOf(record), sourceAlias: record.source_alias }));
}

async function countMatching(db: pg.Pool | pg.PoolClient, query: MatchQuery): Promise<number> {
  const result = await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM investigations i WHERE ${FILTER_WHERE}`, filterParameters(query));
  return result.rows[0]?.total ?? 0;
}

async function countInvestigations(db: pg.Pool | pg.PoolClient, query: OpenCountQuery): Promise<InvestigationCounts> {
  const result = await db.query<{ investigations: number; sources: number }>(
    `SELECT count(*)::int AS investigations, count(DISTINCT source_id)::int AS sources
     FROM investigations
     WHERE ($1::uuid IS NULL OR owner_id = $1) AND source_id = ANY($2::text[]) AND status = 'open' AND deleted_at IS NULL`,
    [query.ownerId, [...query.sourceIds]],
  );
  const [row] = result.rows;
  if (row === undefined) throw new Error('the counts were not returned');
  return { investigations: row.investigations, sources: row.sources };
}

async function countEveryInvestigation(db: pg.Pool | pg.PoolClient, query: CountQuery): Promise<number> {
  const result = await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM investigations WHERE owner_id = $1 AND source_id = ANY($2::text[]) AND (deleted_at IS NULL OR purge_after > now())`, [query.ownerId, [...query.sourceIds]]);
  return result.rows[0]?.total ?? 0;
}

async function countNamedViews(db: pg.Pool | pg.PoolClient, query: CountQuery): Promise<NamedViewCounts> {
  const result = await db.query<{ views: number; last_edited_at: Date | null }>(
    `SELECT count(*)::int AS views, max(v.updated_at) AS last_edited_at
     FROM saved_views v
     JOIN investigations i ON i.id = v.investigation_id
     WHERE v.kind = 'named' AND v.deleted_at IS NULL AND i.owner_id = $1 AND i.source_id = ANY($2::text[]) AND i.deleted_at IS NULL`,
    [query.ownerId, [...query.sourceIds]],
  );
  const [row] = result.rows;
  if (row === undefined) throw new Error('the named view counts were not returned');
  return { views: row.views, lastEditedAt: row.last_edited_at === null ? null : row.last_edited_at.toISOString() };
}

async function listDeletedInvestigationSourceIds(db: pg.Pool | pg.PoolClient, ownerId: string): Promise<string[]> {
  const result = await db.query<{ source_id: string }>(`SELECT DISTINCT source_id FROM investigations WHERE owner_id = $1 AND deleted_at IS NOT NULL AND purge_after > now()`, [ownerId]);
  return result.rows.map((record) => record.source_id);
}

const DELETED_KEY = `to_char(i.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const DELETED_WHERE = `i.owner_id = $1 AND i.source_id = ANY($2::text[]) AND i.deleted_at IS NOT NULL AND i.purge_after > now()
     AND ($3::text IS NULL OR i.source_id = $3)
     AND ($4::text IS NULL OR ${textMatches(4, 5)})`;

const deletedParameters = (query: DeletedMatchQuery) => [query.ownerId, [...query.sourceIds], query.sourceId ?? null, containsPattern(query.text), ...withheldParameters(query.withheld)];

async function listDeletedInvestigations(db: pg.Pool | pg.PoolClient, query: DeletedListQuery): Promise<ListedInvestigation[]> {
  const after = query.after;
  const result = await db.query<ListedRecord & { deleted_at: Date; purge_after: Date }>(
    `SELECT ${QUALIFIED_COLUMNS}, i.deleted_at, i.purge_after, s.alias AS source_alias, ${DELETED_KEY} AS last_edited_key,
            CASE WHEN named.content_hash = draft.content_hash AND named.deleted_at IS NULL THEN named.created_at END AS saved_at
     FROM investigations i
     JOIN sources s ON s.id = i.source_id
     LEFT JOIN saved_views draft ON draft.investigation_id = i.id AND draft.kind = 'draft' AND draft.created_by = i.owner_id
     LEFT JOIN saved_views named ON named.id = draft.based_on_view_id AND named.kind = 'named' AND named.deleted_at IS NULL
     WHERE ${DELETED_WHERE}
       AND ($13::text IS NULL OR (i.deleted_at, i.id) < ($13::timestamptz, $14::uuid))
     ORDER BY i.deleted_at DESC, i.id DESC
     LIMIT $15`,
    [...deletedParameters(query), after?.editedKey ?? null, after?.id ?? null, query.limit],
  );
  return result.rows.map((record) => ({
    ...rowOf(record),
    deletedAt: record.deleted_at.toISOString(),
    purgeAfter: record.purge_after.toISOString(),
    sourceAlias: record.source_alias,
    save: record.saved_at === null ? { state: 'unsaved', savedAt: null } : { state: 'saved', savedAt: record.saved_at.toISOString() },
    nodeCount: 0,
    edgeCount: 0,
    countsPolicyVersion: '',
    lastEditedKey: record.last_edited_key,
  }));
}

async function countDeletedMatching(db: pg.Pool | pg.PoolClient, query: DeletedMatchQuery): Promise<number> {
  const result = await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM investigations i WHERE ${DELETED_WHERE}`, deletedParameters(query));
  return result.rows[0]?.total ?? 0;
}

const PURGE_PASS_SIZE = 100;

async function purgeOne(pool: pg.Pool, beforeDelete: (purged: PurgedInvestigation, transaction: AuditTransaction) => Promise<void>): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    const found = await client.query<{ id: string; source_id: string }>(
      `SELECT id, source_id FROM investigations WHERE deleted_at IS NOT NULL AND purge_after <= now() ORDER BY purge_after, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    const [held] = found.rows;
    if (held === undefined) return false;
    await beforeDelete({ id: held.id, sourceId: held.source_id }, client);
    await client.query(`DELETE FROM investigations WHERE id = $1 AND deleted_at IS NOT NULL AND purge_after <= now()`, [held.id]);
    return true;
  });
}

export async function purgeExpiredInvestigations(pool: pg.Pool, beforeDelete: (purged: PurgedInvestigation, transaction: AuditTransaction) => Promise<void>): Promise<number> {
  let purged = 0;
  for (;;) {
    for (let inPass = 0; inPass < PURGE_PASS_SIZE; inPass += 1) {
      if (!(await purgeOne(pool, beforeDelete))) return purged;
      purged += 1;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

export async function readLibrary<T>(pool: pg.Pool, read: (reader: LibraryReader) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const answer = await read({
      readSaveBasis: (investigationId, ownerId) => readSaveBasis(client, investigationId, ownerId),
      listInvestigationSourceIds: (ownerId) => listInvestigationSourceIds(client, ownerId),
      listInvestigations: (query) => listInvestigations(client, query),
      readNamedInvestigations: (query) => readNamedInvestigations(client, query),
      countMatching: (query) => countMatching(client, query),
      countInvestigations: (query) => countInvestigations(client, query),
      countEveryInvestigation: (query) => countEveryInvestigation(client, query),
      countNamedViews: (query) => countNamedViews(client, query),
      listDeletedInvestigationSourceIds: (ownerId) => listDeletedInvestigationSourceIds(client, ownerId),
      listDeletedInvestigations: (query) => listDeletedInvestigations(client, query),
      countDeletedMatching: (query) => countDeletedMatching(client, query),
    });
    await commitTransaction(client);
    return answer;
  } catch (error) {
    // The error that stopped the read is the one to report; a connection whose rollback failed may still hold the transaction, so it is destroyed and not returned to the pool.
    await client.query('ROLLBACK').catch(() => {
      discard = true;
    });
    throw error;
  } finally {
    client.release(discard);
  }
}
