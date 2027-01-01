import { layoutDocumentSchema, queryContextDocumentSchema, type AuditTransaction, type InvestigationSave, type LayoutDocument, type NamedView, type QueryContextDocument, commitTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { readSaveBasis, type SavedWork } from './investigations-repository.js';
import { readOnlyStatusOf, type ReadOnlyStatus } from '../investigations/read-only.js';
import { answeredSave, type ShownAlike } from '../investigations/shown-save.js';
import { lockLiveInvestigation } from './locks.js';

/** What a view save writes. `contentHashOf` is given the draft as it is stored, with the `ai_notes` it holds, and returns the hash of the draft once it carries the new notes. */
export interface ViewSave {
  readonly investigationId: string;
  readonly ownerId: string;
  readonly viewId: string;
  readonly expectedDraftVersion: number;
  readonly name: string;
  /** Whether the name is the title the application made for the investigation. */
  readonly nameGenerated: boolean;
  readonly notes: string | null;
  readonly title: { readonly value: string; readonly expectedInvestigationVersion: number } | undefined;
  readonly contentHashOf: (held: { readonly layout: LayoutDocument; readonly queryContext: QueryContextDocument; readonly aiNotes: unknown }) => string;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

export type ViewSaveResult =
  | {
      readonly outcome: 'saved';
      readonly view: NamedView;
      readonly draft: { readonly version: number; readonly notes: string | null; readonly basedOnViewId: string };
      readonly save: { readonly state: 'saved'; readonly savedAt: string };
      readonly investigation: { readonly title: string; readonly version: number } | undefined;
    }
  | { readonly outcome: 'draft-conflict' }
  | { readonly outcome: 'investigation-conflict' }
  | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus }
  | { readonly outcome: 'not-found' };

interface HeldDraft {
  readonly investigation_status: 'open' | 'closed' | 'archived';
  readonly id: string;
  readonly version: number;
  readonly layout: unknown;
  readonly query_context: unknown;
  readonly ai_notes: unknown;
  readonly mapping_hash: string;
  readonly node_count: number;
  readonly edge_count: number;
  readonly counts_policy_version: string;
  readonly saved_access: unknown;
}

interface InsertedView {
  readonly id: string;
  readonly name: string;
  readonly notes: string | null;
  readonly created_at: Date;
  readonly version: number;
  readonly display_name: string;
}

const LOCK_DRAFT = `SELECT i.status AS investigation_status, draft.id, draft.version, draft.layout, draft.query_context, draft.ai_notes, draft.mapping_hash, draft.node_count, draft.edge_count, draft.counts_policy_version, draft.saved_access
     FROM saved_views draft
     JOIN investigations i ON i.id = draft.investigation_id AND i.owner_id = draft.created_by
     WHERE i.id = $1 AND i.owner_id = $2 AND i.deleted_at IS NULL AND draft.kind = 'draft'
     FOR UPDATE OF draft`;

/** Where a page of views starts: after the view made at `createdKey`, microsecond text as the database holds it, with this `id`. */
export interface ViewPosition {
  readonly createdKey: string;
  readonly id: string;
}

export interface ViewListQuery {
  readonly investigationId: string;
  readonly ownerId: string;
  readonly limit: number;
  readonly after: ViewPosition | undefined;
}

/** A named view as it is stored: with whether its name is the made title, which no answer carries. */
export type StoredView = NamedView & { readonly nameGenerated: boolean };

export type ViewListResult =
  | {
      readonly outcome: 'listed';
      /** At most `limit` views, newest first. */
      readonly items: readonly StoredView[];
      /** Where the next page starts, when there is one. */
      readonly next: ViewPosition | undefined;
      readonly count: number;
      readonly draft: { readonly basedOnViewId: string | null; readonly updatedAt: string };
    }
  | { readonly outcome: 'not-found' };

export interface ViewRename {
  readonly investigationId: string;
  readonly viewId: string;
  readonly ownerId: string;
  readonly expectedVersion: number;
  readonly name: string;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

export type ViewRenameResult = { readonly outcome: 'renamed'; readonly view: StoredView } | { readonly outcome: 'conflict' } | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus } | { readonly outcome: 'not-found' };

export interface ViewRestore {
  readonly investigationId: string;
  readonly viewId: string;
  readonly ownerId: string;
  readonly expectedDraftVersion: number;
  /** Called inside the transaction of a restore that changes the draft, with the source of the investigation; when it rejects, the draft is not changed. */
  readonly beforeCommit: (sourceId: string, transaction: AuditTransaction) => Promise<void>;
  /** Given where the caller is shown less than is stored: a restore that changes nothing they are shown is no edit of the investigation. */
  readonly shownAlike?: ShownAlike | undefined;
}

/** The draft as the restore wrote it, read in the same transaction; `savedAt` is when the view was made, which the draft now equals. */
export type ViewRestoreResult =
  | { readonly outcome: 'restored'; readonly savedAt: string; readonly mappingHash: string; readonly draft: { readonly version: number; readonly layout: unknown; readonly queryContext: unknown; readonly notes: string | null; readonly basedOnViewId: string; readonly access?: unknown } }
  | { readonly outcome: 'draft-conflict' }
  | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus }
  | { readonly outcome: 'not-found' };

export interface ViewDelete {
  readonly investigationId: string;
  readonly viewId: string;
  readonly ownerId: string;
  readonly expectedVersion: number;
  /** Why, as the person typed it; `null` when there is no note. Kept with the deleted view and returned by no read. */
  readonly note: string | null;
  /** For a person something is hidden from: the answered save state is judged as they are shown the work. */
  readonly shownAlike?: ShownAlike | undefined;
  /** Asked inside the transaction, after its locks and right before it commits; one that rejects rolls the write back. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

export type ViewDeleteResult =
  | {
      readonly outcome: 'deleted';
      readonly id: string;
      readonly version: number;
      readonly deletedAt: string;
      readonly draft: { readonly version: number; readonly basedOnViewId: string | null };
      readonly save: InvestigationSave;
      /** The investigation's named views that are not deleted. */
      readonly count: number;
    }
  | { readonly outcome: 'conflict' }
  | { readonly outcome: 'read-only'; readonly status: ReadOnlyStatus }
  | { readonly outcome: 'not-found' };

export interface ViewStore {
  /** Marks a named view deleted when `expectedVersion` is its version, taking the investigation's row, then the draft's, then the view's, so it waits for no writer that holds a later one of them. The draft is not written. */
  deleteNamedView(deletion: ViewDelete): Promise<ViewDeleteResult>;
  saveNamedView(save: ViewSave): Promise<ViewSaveResult>;
  /** The investigation's named views, newest first by (time, id), with the exact number of them and what the draft is based on, all read at one snapshot. */
  listNamedViews(query: ViewListQuery): Promise<ViewListResult>;
  /** Changes the name of a named view when `expectedVersion` is its version, and nothing else of it or of the investigation. */
  renameNamedView(rename: ViewRename): Promise<ViewRenameResult>;
  /** Copies a named view over the owner's draft when `expectedDraftVersion` is the draft's version, in one transaction under a lock on the draft row. The view is not touched; `last_edited_at` moves only when the draft's content changed. */
  restoreNamedView(restore: ViewRestore): Promise<ViewRestoreResult>;
  /** The stored documents of a live named view of the owner's live investigation: what a restore would put over the draft. */
  readNamedViewDocuments(investigationId: string, viewId: string, ownerId: string): Promise<ViewDocuments | undefined>;
}

export interface ViewDocuments {
  readonly layout: unknown;
  readonly queryContext: unknown;
}

/** Writes the named view, points the draft at it and, when asked, changes the title, in one transaction under a lock on the draft row, so two saves with one version make one winner and a refused save leaves nothing behind. */
export async function saveNamedView(pool: pg.Pool, save: ViewSave): Promise<ViewSaveResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockLiveInvestigation(client, save.investigationId, save.ownerId);
    const found = await client.query<HeldDraft>(LOCK_DRAFT, [save.investigationId, save.ownerId]);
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
    if (held.version !== save.expectedDraftVersion) {
      await client.query('ROLLBACK');
      return { outcome: 'draft-conflict' };
    }
    const investigation = await changeTitle(client, save);
    if (investigation === 'conflict') {
      await client.query('ROLLBACK');
      return { outcome: 'investigation-conflict' };
    }
    const contentHash = save.contentHashOf({ layout: layoutDocumentSchema.parse(held.layout), queryContext: queryContextDocumentSchema.parse(held.query_context), aiNotes: held.ai_notes });
    const inserted = await client.query<InsertedView>(
      `WITH inserted AS (
         INSERT INTO saved_views (id, investigation_id, kind, name, notes, ai_notes, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, saved_access, name_generated)
         VALUES ($1, $2, 'named', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING id, name, notes, created_at, version, created_by)
       SELECT inserted.id, inserted.name, inserted.notes, inserted.created_at, inserted.version, u.display_name FROM inserted JOIN users u ON u.id = inserted.created_by`,
      [save.viewId, save.investigationId, save.name, save.notes, held.ai_notes === null ? null : JSON.stringify(held.ai_notes), JSON.stringify(held.layout), JSON.stringify(held.query_context), held.mapping_hash, contentHash, held.node_count, held.edge_count, held.counts_policy_version, save.ownerId, held.saved_access === null ? null : JSON.stringify(held.saved_access), save.nameGenerated],
    );
    const [view] = inserted.rows;
    if (view === undefined) throw new Error('the view was not returned after it was written');
    const updated = await client.query<{ version: number }>(
      `UPDATE saved_views SET notes = $2, content_hash = $3, based_on_view_id = $4, version = version + 1, updated_at = now() WHERE id = $1 RETURNING version`,
      [held.id, save.notes, contentHash, save.viewId],
    );
    await client.query(`UPDATE investigations SET last_edited_at = now() WHERE id = $1`, [save.investigationId]);
    await save.beforeWrite?.();
    await commitTransaction(client);
    const [draft] = updated.rows;
    if (draft === undefined) throw new Error('the draft was not returned after its write');
    return {
      outcome: 'saved',
      view: { id: view.id, name: view.name, notes: view.notes, savedBy: { name: view.display_name }, createdAt: view.created_at.toISOString(), version: view.version },
      draft: { version: draft.version, notes: save.notes, basedOnViewId: save.viewId },
      save: { state: 'saved', savedAt: view.created_at.toISOString() },
      investigation,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function changeTitle(client: pg.PoolClient, save: ViewSave): Promise<{ readonly title: string; readonly version: number } | undefined | 'conflict'> {
  if (save.title === undefined) return undefined;
  const result = await client.query<{ title: string; version: number }>(
    `UPDATE investigations SET title = $2, title_source = 'typed', version = version + 1 WHERE id = $1 AND version = $3 RETURNING title, version`,
    [save.investigationId, save.title.value, save.title.expectedInvestigationVersion],
  );
  const [changed] = result.rows;
  return changed === undefined ? 'conflict' : changed;
}

interface ListedView {
  readonly id: string;
  readonly name: string;
  readonly notes: string | null;
  readonly created_at: Date;
  readonly created_key: string;
  readonly version: number;
  readonly display_name: string;
  readonly name_generated: boolean | null;
}

const CREATED_KEY = `to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const viewOf = (row: ListedView): StoredView => ({ nameGenerated: row.name_generated === true, id: row.id, name: row.name, notes: row.notes, savedBy: { name: row.display_name }, createdAt: row.created_at.toISOString(), version: row.version });

export async function listNamedViews(pool: pg.Pool, query: ViewListQuery): Promise<ViewListResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const draft = await client.query<{ based_on_view_id: string | null; updated_at: Date }>(
      `SELECT named.id AS based_on_view_id, draft.updated_at
       FROM saved_views draft
       JOIN investigations i ON i.id = draft.investigation_id AND i.owner_id = draft.created_by
       LEFT JOIN saved_views named ON named.id = draft.based_on_view_id AND named.kind = 'named' AND named.deleted_at IS NULL
       WHERE i.id = $1 AND i.owner_id = $2 AND i.deleted_at IS NULL AND draft.kind = 'draft'`,
      [query.investigationId, query.ownerId],
    );
    const [held] = draft.rows;
    if (held === undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'not-found' };
    }
    const after = query.after;
    const page = await client.query<ListedView>(
      `SELECT v.id, v.name, v.name_generated, v.notes, v.created_at, ${CREATED_KEY} AS created_key, v.version, u.display_name
       FROM saved_views v JOIN users u ON u.id = v.created_by
       WHERE v.investigation_id = $1 AND v.kind = 'named' AND v.deleted_at IS NULL AND ($2::text IS NULL OR (v.created_at, v.id) < ($2::timestamptz, $3::uuid))
       ORDER BY v.created_at DESC, v.id DESC
       LIMIT $4`,
      [query.investigationId, after?.createdKey ?? null, after?.id ?? null, query.limit + 1],
    );
    const counted = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM saved_views WHERE investigation_id = $1 AND kind = 'named' AND deleted_at IS NULL`, [query.investigationId]);
    await commitTransaction(client);
    const shown = page.rows.slice(0, query.limit);
    const last = shown.at(-1);
    return {
      outcome: 'listed',
      items: shown.map(viewOf),
      next: page.rows.length > query.limit && last !== undefined ? { createdKey: last.created_key, id: last.id } : undefined,
      count: counted.rows[0]?.total ?? 0,
      draft: { basedOnViewId: held.based_on_view_id, updatedAt: held.updated_at.toISOString() },
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function renameNamedView(pool: pg.Pool, rename: ViewRename): Promise<ViewRenameResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockLiveInvestigation(client, rename.investigationId, rename.ownerId);
    const found = await client.query<{ version: number; investigation_status: 'open' | 'closed' | 'archived' }>(
      `SELECT v.version, i.status AS investigation_status FROM saved_views v JOIN investigations i ON i.id = v.investigation_id
       WHERE v.id = $1 AND v.investigation_id = $2 AND v.kind = 'named' AND v.deleted_at IS NULL AND i.owner_id = $3 AND i.deleted_at IS NULL
       FOR UPDATE OF v`,
      [rename.viewId, rename.investigationId, rename.ownerId],
    );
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
    if (held.version !== rename.expectedVersion) {
      await client.query('ROLLBACK');
      return { outcome: 'conflict' };
    }
    const updated = await client.query<ListedView>(
      `WITH changed AS (UPDATE saved_views v SET name_generated = (v.name_generated IS TRUE AND v.name = $2), name = $2, version = version + 1, updated_at = now() WHERE v.id = $1 RETURNING v.id, v.name, v.name_generated, v.notes, v.created_at, v.version, v.created_by)
       SELECT v.id, v.name, v.name_generated, v.notes, v.created_at, '' AS created_key, v.version, u.display_name FROM changed v JOIN users u ON u.id = v.created_by`,
      [rename.viewId, rename.name],
    );
    await rename.beforeWrite?.();
    await commitTransaction(client);
    const [view] = updated.rows;
    if (view === undefined) throw new Error('the view was not returned after its rename');
    return { outcome: 'renamed', view: viewOf(view) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface RestoredFrom {
  readonly id: string;
  readonly content_hash: string;
  readonly created_at: Date;
}

async function shownAlikeOf(client: pg.PoolClient, draftId: string, viewId: string, alike: ShownAlike): Promise<boolean> {
  const found = await client.query<{ id: string; layout: unknown; query_context: unknown; notes: string | null; ai_notes: unknown }>(`SELECT id, layout, query_context, notes, ai_notes FROM saved_views WHERE id IN ($1, $2) AND deleted_at IS NULL`, [draftId, viewId]);
  const [draft, view] = [draftId, viewId].map((id) => found.rows.find((row) => row.id === id));
  if (draft === undefined || view === undefined) throw new Error('the draft and the view were not both read');
  const workOf = (row: typeof draft): SavedWork => ({ layout: row.layout, queryContext: row.query_context, notes: row.notes, aiNotes: row.ai_notes });
  return alike(workOf(draft), workOf(view));
}

export async function restoreNamedView(pool: pg.Pool, restore: ViewRestore): Promise<ViewRestoreResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockLiveInvestigation(client, restore.investigationId, restore.ownerId);
    const draft = await client.query<{ id: string; version: number; content_hash: string; source_id: string; investigation_status: 'open' | 'closed' | 'archived' }>(
      `SELECT i.status AS investigation_status, i.source_id, draft.id, draft.version, draft.content_hash
       FROM saved_views draft JOIN investigations i ON i.id = draft.investigation_id AND i.owner_id = draft.created_by
       WHERE i.id = $1 AND i.owner_id = $2 AND i.deleted_at IS NULL AND draft.kind = 'draft'
       FOR UPDATE OF draft`,
      [restore.investigationId, restore.ownerId],
    );
    const [held] = draft.rows;
    const view = await client.query<RestoredFrom>(`SELECT id, content_hash, created_at FROM saved_views WHERE id = $1 AND investigation_id = $2 AND kind = 'named' AND deleted_at IS NULL FOR UPDATE`, [restore.viewId, restore.investigationId]);
    const [from] = view.rows;
    if (held === undefined || from === undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'not-found' };
    }
    const readOnly = readOnlyStatusOf(held.investigation_status);
    if (readOnly !== undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'read-only', status: readOnly };
    }
    if (held.version !== restore.expectedDraftVersion) {
      await client.query('ROLLBACK');
      return { outcome: 'draft-conflict' };
    }
    const alike = held.content_hash === from.content_hash || (restore.shownAlike !== undefined && (await shownAlikeOf(client, held.id, from.id, restore.shownAlike)));
    const written = await client.query<{ version: number; layout: unknown; query_context: unknown; notes: string | null; mapping_hash: string; saved_access: unknown }>(
      `UPDATE saved_views AS draft SET layout = v.layout, query_context = v.query_context, notes = v.notes, ai_notes = v.ai_notes, mapping_hash = v.mapping_hash, node_count = v.node_count, edge_count = v.edge_count,
         counts_policy_version = CASE WHEN v.created_by = draft.created_by THEN v.counts_policy_version ELSE '' END, saved_access = v.saved_access, content_hash = v.content_hash, based_on_view_id = v.id, version = draft.version + 1, updated_at = now()
       FROM saved_views v WHERE draft.id = $1 AND v.id = $2 AND v.deleted_at IS NULL
       RETURNING draft.version, draft.layout, draft.query_context, draft.notes, draft.mapping_hash, draft.saved_access`,
      [held.id, from.id],
    );
    const [draftNow] = written.rows;
    if (draftNow === undefined) throw new Error('the draft was not returned after its restore');
    if (!alike) await client.query(`UPDATE investigations SET last_edited_at = now() WHERE id = $1`, [restore.investigationId]);
    await restore.beforeCommit(held.source_id, client);
    await commitTransaction(client);
    return { outcome: 'restored', savedAt: from.created_at.toISOString(), mappingHash: draftNow.mapping_hash, draft: { version: draftNow.version, layout: draftNow.layout, queryContext: draftNow.query_context, notes: draftNow.notes, basedOnViewId: from.id, access: draftNow.saved_access } };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteNamedView(pool: pg.Pool, deletion: ViewDelete): Promise<ViewDeleteResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockLiveInvestigation(client, deletion.investigationId, deletion.ownerId);
    const found = await client.query<{ investigation_status: 'open' | 'closed' | 'archived'; version: number; content_hash: string; based_on_view_id: string | null }>(
      `SELECT i.status AS investigation_status, draft.version, draft.content_hash, draft.based_on_view_id
       FROM saved_views draft JOIN investigations i ON i.id = draft.investigation_id AND i.owner_id = draft.created_by
       WHERE i.id = $1 AND i.owner_id = $2 AND i.deleted_at IS NULL AND draft.kind = 'draft'
       FOR UPDATE OF draft`,
      [deletion.investigationId, deletion.ownerId],
    );
    const [draft] = found.rows;
    const view = await client.query<{ version: number }>(
      `SELECT version FROM saved_views WHERE id = $1 AND investigation_id = $2 AND kind = 'named' AND deleted_at IS NULL FOR UPDATE`,
      [deletion.viewId, deletion.investigationId],
    );
    const [held] = view.rows;
    if (draft === undefined || held === undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'not-found' };
    }
    const readOnly = readOnlyStatusOf(draft.investigation_status);
    if (readOnly !== undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'read-only', status: readOnly };
    }
    if (held.version !== deletion.expectedVersion) {
      await client.query('ROLLBACK');
      return { outcome: 'conflict' };
    }
    const deleted = await client.query<{ version: number; deleted_at: Date }>(
      `UPDATE saved_views SET deleted_at = now(), deleted_by = $2, deletion_note = $3, version = version + 1, updated_at = now() WHERE id = $1 RETURNING version, deleted_at`,
      [deletion.viewId, deletion.ownerId, deletion.note],
    );
    const counted = await client.query<{ total: number; saved_at: Date | null; based_on: string | null }>(
      `SELECT count(*)::int AS total, (SELECT named.id FROM saved_views named WHERE named.id = $2 AND named.kind = 'named' AND named.deleted_at IS NULL) AS based_on, (SELECT named.created_at FROM saved_views named WHERE named.id = $2 AND named.kind = 'named' AND named.deleted_at IS NULL AND named.content_hash = $3) AS saved_at
       FROM saved_views WHERE investigation_id = $1 AND kind = 'named' AND deleted_at IS NULL`,
      [deletion.investigationId, draft.based_on_view_id, draft.content_hash],
    );
    const [changed] = deleted.rows;
    const [after] = counted.rows;
    if (changed === undefined || after === undefined) throw new Error('the deleted view was not returned');
    const save = await answeredSave(after.saved_at === null ? { state: 'unsaved', savedAt: null } : { state: 'saved', savedAt: after.saved_at.toISOString() }, deletion.shownAlike, () => readSaveBasis(client, deletion.investigationId, deletion.ownerId));
    await deletion.beforeWrite?.();
    await commitTransaction(client);
    return {
      outcome: 'deleted',
      id: deletion.viewId,
      version: changed.version,
      deletedAt: changed.deleted_at.toISOString(),
      draft: { version: draft.version, basedOnViewId: after.based_on },
      save,
      count: after.total,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function readNamedViewDocuments(pool: pg.Pool, investigationId: string, viewId: string, ownerId: string): Promise<ViewDocuments | undefined> {
  const found = await pool.query<{ readonly layout: unknown; readonly query_context: unknown }>(
    `SELECT v.layout, v.query_context FROM saved_views v JOIN investigations i ON i.id = v.investigation_id
     WHERE v.id = $1 AND v.investigation_id = $2 AND v.kind = 'named' AND v.deleted_at IS NULL AND i.owner_id = $3 AND i.deleted_at IS NULL`,
    [viewId, investigationId, ownerId],
  );
  const [view] = found.rows;
  return view === undefined ? undefined : { layout: view.layout, queryContext: view.query_context };
}
