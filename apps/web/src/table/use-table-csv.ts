import { useCallback, useEffect } from 'react';
import type { TableTab } from '@neburyx/contracts';
import type { ApiClient, DownloadedFile } from '../api/client.js';
import type { BannerController } from '../banner/banner-controller.js';
import { keyAfter, newExportKey } from '../exports/export-attempt.js';
import { showDownloadRefused, showDownloadSourceChanged } from '../exports/refused-banner.js';
import { mayCopyView, writeAllowed } from '../access/clipboard-held.js';
import { viewRefsOf } from '../exports/export-attempt.js';
import { madeUnderReply, releasesKept, saveArrived, saveKept, type Released } from '../access/file-held.js';
import type { Held } from '../access/gate.js';
import { askedOnce, heldAccessOf, isOutOfDate, useHeld } from '../access/held-access.js';
import type { Made, OutOfDate } from '../access/held-made.js';
import type { ClientState } from '../state/client-state.js';
import { workspaceOf, exportBlockedOf } from '../state/investigation-state.js';
import { createStore, useStoreSelector, type Store } from '../state/store.js';
import type { CopyState, ExportState } from './csv-actions.js';
import { exportFailureOf } from './csv-failure.js';
import { CSV_WORDS, copiedText, readyText } from './csv-words.js';
import { tableCopyOf, tableExportRequestOf, type ListedTable } from './table-csv.js';
import { clearedFileLine } from '../exports/copy.js';

/** How long the copy confirmation stays, as T8 draws it. */
const COPIED_FOR_MS = 4000;
/** The longest delay `setTimeout` keeps; a longer one fires at once. */
const LONGEST_TIMER_MS = 2_147_483_647;

interface ReadyFile {
  readonly id: string;
  readonly expiresAt: number;
  /** The access it was asked for under. */
  readonly made: Made;
  /** The bytes of a download that could not be checked as they arrived. */
  readonly kept?: Held<DownloadedFile>;
}

/** The copy and export of the open investigation's table: kept while the menu is closed, so the ready file is offered again when it opens. */
export interface TableCsvState {
  readonly investigationId: string | null;
  readonly workspace: string | number;
  readonly copy: CopyState;
  readonly exporting: ExportState;
  readonly ready: ReadyFile | undefined;
  /** The ready file a press to save is out for: one at a time, and what it loses is said as not saved. */
  readonly saving: string | undefined;
  /** The key the next try sends: a new one for each export the person starts, the same one after an answer that never came. */
  readonly key: string;
  /** The export in flight, counted so that an answer to one that was dropped or replaced is set aside. */
  readonly attempt: number;
  /** Whether the export in flight was asked for masked: the mask switched on drops one that was not. */
  readonly sentMasked: boolean;
  /** The tab of the last export, which Export again opens. */
  readonly lastTab: TableTab;
  /** Export again was pressed: the menu exports once it is open on that tab. */
  readonly exportOnOpen: boolean;
  /** What the live region says, and how many times something was said, which the region keys its words by so the same words said again are heard again. */
  readonly said: { readonly text: string; readonly count: number };
}

const IDLE = { kind: 'idle' } as const;
const initial = (investigationId: string | null, workspace: string | number): TableCsvState => ({ investigationId, workspace, copy: IDLE, exporting: IDLE, ready: undefined, saving: undefined, key: newExportKey(), attempt: 0, sentMasked: false, lastTab: 'entities', exportOnOpen: false, said: { text: '', count: 0 } });

const stores = new WeakMap<ClientState, Store<TableCsvState>>();

/** The one store of a client state's table copy and export. */
export function tableCsvStore(state: ClientState): Store<TableCsvState> {
  const held = stores.get(state);
  if (held !== undefined) return held;
  const made = createStore(initial(state.investigation.getState().id, workspaceOf(state.investigation.getState())));
  stores.set(state, made);
  return made;
}

function update(store: Store<TableCsvState>, change: (state: TableCsvState) => Partial<TableCsvState>): void {
  const current = store.getState();
  store.setState({ ...current, ...change(current) });
}

const say = (state: TableCsvState, text: string): Pick<TableCsvState, 'said'> => ({ said: { text, count: state.said.count + 1 } });

function dropFile(store: Store<TableCsvState>, why: OutOfDate): void {
  update(store, (held) => {
    const unsaved = (held.saving !== undefined && held.saving === held.ready?.id) || held.exporting.kind === 'exporting' ? ('file' as const) : undefined;
    return { exporting: { kind: 'cleared', why, unsaved }, ready: undefined, attempt: held.attempt + 1, key: newExportKey(), ...say(held, clearedFileLine(why, unsaved)) };
  });
}

/** Closing the menu ends every message but the ready file (without the line of a failed download), its expiry and the copy confirmation, which ends by itself (T8). */
export function closeMessages(store: Store<TableCsvState>): void {
  update(store, (state) => ({
    copy: state.copy.kind === 'refused' ? IDLE : state.copy,
    exporting: state.exporting.kind === 'refused' || state.exporting.kind === 'failed' || state.exporting.kind === 'cleared' ? IDLE : state.exporting.kind === 'ready' && state.exporting.downloadFailed === true ? { ...state.exporting, downloadFailed: false } : state.exporting,
  }));
}

interface Deps {
  readonly state: ClientState;
  readonly client: ApiClient;
  readonly banner: BannerController;
  readonly sourceName: string;
  /** Export cannot be used now (a Viewer, no listed row, no investigation): Export again then only opens the menu. */
  readonly blocked: boolean;
  readonly writeText?: (text: string) => Promise<void>;
}

/** The actions of the menu's copy and export, over the table as it is listed now. */
export function useTableCsv(listed: ListedTable | undefined, deps: Deps) {
  const { state, client, banner, sourceName } = deps;
  const store = tableCsvStore(state);
  const csv = useStoreSelector(store, (held) => held);
  const menuOpen = useStoreSelector(state.presentation.view, (view) => view.tableColumnsOpen);
  const write = deps.writeText;

  const copy = useCallback(async () => {
    if (listed === undefined) return;
    const made = tableCopyOf(listed);
    const workspace = workspaceOf(state.investigation.getState());
    // what answers after the workspace was left is not said of the one that took its place
    const left = (): boolean => workspaceOf(state.investigation.getState()) !== workspace;
    const { sourceId } = state.investigation.getState();
    const mask = state.mask.getState();
    const allowed = async (): Promise<boolean> => (await mayCopyView(state, client, sourceId, viewRefsOf(listed.loaded), mask)) && !left() && state.mask.getState() === mask;
    try {
      await writeAllowed(state, made.text, allowed, write);
    } catch {
      if (!left()) update(store, (held) => ({ copy: { kind: 'refused' }, ...say(held, CSV_WORDS.copyRefused) }));
      return;
    }
    if (left()) return;
    const copied: CopyState = { kind: 'copied', rows: made.rows, of: listed.shownRows, columns: made.columns };
    update(store, (held) => ({ copy: copied, ...say(held, copiedText(made.rows, listed.shownRows, made.columns)) }));
    setTimeout(() => update(store, (held) => (held.copy === copied ? { copy: IDLE } : {})), COPIED_FOR_MS);
  }, [listed, state, store, client, write]);

  const send = useCallback(async () => {
    const investigationId = state.investigation.getState().id;
    if (listed === undefined || investigationId === null) return;
    const { request, sent } = tableExportRequestOf(listed, state.mask.getState());
    const rows = request.rows.length;
    const loaded = listed.shownRows;
    const key = store.getState().key;
    const attempt = store.getState().attempt + 1;
    update(store, () => ({ exporting: { kind: 'exporting', rows }, ready: undefined, attempt, sentMasked: request.mask === true, lastTab: listed.tab, exportOnOpen: false }));
    const asked = askedOnce(state, state.sourceOfInvestigation(investigationId) ?? null);
    const made = await client.createExport(investigationId, request, key);
    if (store.getState().investigationId !== investigationId || store.getState().attempt !== attempt) return;
    const stamped = made.ok ? madeUnderReply(state, asked, made.value) : asked;
    const standing = typeof stamped === 'string' ? stamped : heldAccessOf(state).standing(stamped);
    if (typeof stamped === 'string' || isOutOfDate(standing)) {
      dropFile(store, standing as OutOfDate);
      return;
    }
    if (!made.ok) {
      update(store, (held) => {
        const failed = exportFailureOf(made.failure, sent, sourceName);
        return { exporting: failed, key: keyAfter(made.failure, key), ...say(held, failed.kind === 'refused' || failed.kind === 'failed' ? failed.sentence : '') };
      });
      return;
    }
    if (!('id' in made.value)) {
      update(store, (held) => ({ exporting: { kind: 'failed', sentence: CSV_WORDS.failed, retry: { kind: 'now' } }, ...say(held, CSV_WORDS.failed) }));
      return;
    }
    const ready: ReadyFile = { id: made.value.id, expiresAt: Date.parse(made.value.expiresAt), made: stamped };
    update(store, (held) => ({ exporting: { kind: 'ready', rows, loaded }, ready, key: newExportKey(), ...say(held, state.presentation.view.getState().tableColumnsOpen ? readyText(rows, loaded) : CSV_WORDS.readyClosed) }));
  }, [listed, state, store, client, sourceName]);

  const startExport = useCallback(() => {
    update(store, () => ({ key: newExportKey() }));
    void send();
  }, [store, send]);

  const exportAgain = useCallback(() => {
    update(store, () => ({ exportOnOpen: true }));
    state.presentation.setTableOpen(true);
    state.presentation.setTableTab(store.getState().lastTab);
    state.presentation.setTableColumnsOpen(true);
  }, [state, store]);

  const save = useCallback(async () => {
    const ready = store.getState().ready;
    if (ready === undefined) return;
    // a download starting ends the line of the last one that failed
    update(store, (held) => (held.exporting.kind === 'ready' && held.exporting.downloadFailed === true ? { exporting: { ...held.exporting, downloadFailed: false } } : {}));
    const { investigationId } = store.getState();
    const wanted = (): boolean => store.getState().ready === ready;
    // a file made under other access is dropped with its line; one that cannot be judged now stays, not offered
    const settle = (released: Released): void => {
      if (released.saved || released.why === 'not-wanted' || !wanted()) return;
      if (released.why === 'unchecked') update(store, () => ({ ready: { ...ready, kept: released.kept } }));
      else dropFile(store, released.why);
    };
    if (ready.kept !== undefined && releasesKept(state, ready.made.sourceId)) {
      settle(await saveKept(state, ready.kept, wanted));
      return;
    }
    const file = await client.downloadExport(ready.id, undefined, investigationId === null ? undefined : state.sourceOfInvestigation(investigationId));
    // the file was dropped or replaced while it was on its way: nothing more is said of it
    if (!wanted()) return;
    if (file.ok) {
      settle(await saveArrived(state, ready.made, file.value, wanted));
      return;
    }
    const { failure } = file;
    const reason = 'details' in failure ? failure.details?.reason : undefined;
    if (failure.code === 'ACCESS_DENIED' && reason === 'export-source-changed') {
      update(store, () => ({ exporting: IDLE, ready: undefined }));
      showDownloadSourceChanged(banner);
      return;
    }
    if (failure.code === 'ACCESS_DENIED') {
      update(store, () => ({ exporting: IDLE, ready: undefined }));
      showDownloadRefused(banner, exportAgain);
      return;
    }
    if (failure.code === 'NOT_FOUND') {
      update(store, (held) => ({ exporting: { kind: 'expired' }, ready: undefined, ...say(held, CSV_WORDS.expired) }));
      return;
    }
    // any other failure leaves the file kept: the box stays with Download CSV, which tries again, and says so
    update(store, (held) => (held.ready === ready && held.exporting.kind === 'ready' ? { exporting: { ...held.exporting, downloadFailed: true }, ...say(held, CSV_WORDS.downloadFailed.join(' ')) } : {}));
  }, [state, store, client, banner, exportAgain]);

  const download = useCallback(async () => {
    const id = store.getState().ready?.id;
    if (id === undefined || store.getState().saving === id) return;
    update(store, () => ({ saving: id }));
    try {
      await save();
    } finally {
      update(store, (held) => (held.saving === id ? { saving: undefined } : {}));
    }
  }, [store, save]);

  // Export again opened the menu: export what is listed now, once, unless Export cannot be used now
  useEffect(() => {
    if (!menuOpen || !csv.exportOnOpen || listed === undefined || listed.tab !== csv.lastTab) return;
    if (deps.blocked) update(store, () => ({ exportOnOpen: false }));
    else startExport();
  }, [menuOpen, csv.exportOnOpen, csv.lastTab, listed, startExport, deps.blocked, store]);

  const unchecked = useHeld(state, csv.ready?.made) === 'unchecked';
  const shown = unchecked && csv.exporting.kind === 'ready' ? { ...csv, exporting: { kind: 'held' as const, reread: heldAccessOf(state).reread } } : csv;

  return { csv: shown, copy, startExport, retry: send, download };
}

/** Keeps the store true to the investigation: another investigation starts afresh, a changed source drops the ready file, the mask switched on drops a file (or an export in flight) that may be less masked than the table, and a file that expires says so. */
export function useTableCsvLifecycle(state: ClientState, now: () => number = Date.now): void {
  const store = tableCsvStore(state);
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const workspace = useStoreSelector(state.investigation, workspaceOf);
  const masked = useStoreSelector(state.mask, (held) => held);
  const sourceChanged = useStoreSelector(state.investigation, (held) => exportBlockedOf(held.record));
  const ready = useStoreSelector(store, (held) => held.ready);
  const standing = useHeld(state, ready?.made);
  useEffect(() => {
    if (isOutOfDate(standing)) dropFile(store, standing);
  }, [store, standing]);
  useEffect(() => {
    if (store.getState().workspace !== workspace) store.setState(initial(investigationId, workspace));
  }, [store, investigationId, workspace]);
  useEffect(() => {
    if (!masked) return;
    update(store, (held) => {
      const unmaskedInFlight = held.exporting.kind === 'exporting' && !held.sentMasked;
      return held.ready === undefined && held.exporting.kind !== 'expired' && !unmaskedInFlight ? {} : { exporting: IDLE, ready: undefined, attempt: held.attempt + 1 };
    });
  }, [store, masked]);
  useEffect(() => {
    if (sourceChanged) update(store, (held) => ({ exporting: IDLE, ready: undefined, attempt: held.attempt + 1 }));
  }, [store, sourceChanged]);
  useEffect(() => {
    if (ready === undefined) return undefined;
    const expire = (): void => update(store, (held) => (held.ready === ready ? { exporting: { kind: 'expired' }, ready: undefined } : {}));
    let timer: ReturnType<typeof setTimeout> | undefined;
    // a timer longer than the longest one a browser keeps fires at once, so a long wait is taken in turns
    const wait = (): void => {
      const left = ready.expiresAt - now();
      if (left <= 0) expire();
      else timer = setTimeout(wait, Math.min(left, LONGEST_TIMER_MS));
    };
    wait();
    return () => clearTimeout(timer);
  }, [store, ready, now]);
}
