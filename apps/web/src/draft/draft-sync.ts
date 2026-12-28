import { ERROR_TABLE, windowSchema, type DraftWriteRequest, type EdgeRef, type ElementRef, type ErrorCode, type QueryContextDocument } from '@neburyx/contracts';
import { heldAccessOf, listsNoAccess } from '../access/held-record.js';
import { SOURCE_UNCHECKED, type ApiClient, type ApiFailure } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { StateError } from '../state/errors.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import { noteRefusal, refreshRecord } from '../lifecycle/refresh-record.js';
import { draftOf, keptFrom, NOTHING_KEPT, type CarriedContext, type KeptItems } from './draft-document.js';
import { conditionOf } from './property-conditions.js';
import { accessMoved } from '../access/use-covered.js';
import { noteDropped } from '../investigations/dropped.js';
import { dropOutsideReads } from '../investigations/outside-reads.js';

/** How long the draft waits after the last change before it is written. */
export const AUTOSAVE_DELAY_MS = 3000;
/** The waits before the first retries of a failed write, and the wait after those; a longer `Retry-After` of the server wins. */
export const RETRY_DELAYS_MS: readonly number[] = [3000, 6000, 12000];
export const RETRY_STEADY_MS = 30000;
/** After a write of a paced draft, the next delayed one waits this many times as long as the write took, up to `PACE_LIMIT_MS`. */
export const PACE_FACTOR = 5;
export const PACE_LIMIT_MS = 120_000;
/** After this long of failed writes the status says the changes are still not saved. */
export const STALLED_AFTER_MS = 120000;
/** The most a request that outlives the page may carry: below the 64 KiB the browser allows. */
export const KEEPALIVE_LIMIT_BYTES = 60000;

/** What the person is told about the draft; it changes only when the state changes, never on each retry. */
export type DraftStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'failing'; readonly stalled: boolean }
  /** `why` is what the server said, of the one refusal told in its words. */
  | { readonly kind: 'rejected'; readonly why?: string }
  /** The investigation was deleted (in another tab): nothing more is sent. */
  | { readonly kind: 'deleted' }
  | { readonly kind: 'conflict' };

const IDLE: DraftStatus = { kind: 'idle' };

interface DraftSession {
  readonly version: number;
  readonly notes: string | null;
  /** The named view the draft was last saved as or restored from. */
  readonly basedOnViewId: string | null;
  /** For a signed-in person, which read of the stored draft this is; a write sends it back, and each answer gives the next. */
  readonly basis?: string;
  readonly kept?: KeptItems;
  /** What the stored draft holds that the web does not edit (see `CarriedContext`), written back as it was read. */
  readonly carried?: CarriedContext;
  /** The filters of the stored draft, applied once the mapping of the source is known. */
  readonly filters?: QueryContextDocument['filters'];
  /** False until the draft was restored in full or in part: a write before then would replace it with what was not read. */
  readonly writable: boolean;
  /** The draft was written under another mapping: one write follows `releaseRehash`, even if nothing changed. */
  readonly rehash?: boolean;
  /** Something is hidden from the person: the server reads the whole draft again at each write, so after a slow one autosave waits longer. */
  readonly paced?: boolean;
  /** The read this draft was taken from showed no item of it. */
  readonly readEmpty?: boolean;
}

interface Session {
  version: number;
  notes: string | null;
  basedOnViewId: string | null;
  basis: string | undefined;
  kept: KeptItems;
  writable: boolean;
  conflicted: boolean;
  /** A write was refused because the source changed: what the person changed since is not sent, not even when the investigation is left, until the record shown is no longer read-only. */
  refused: boolean;
  pendingFilters: QueryContextDocument['filters'] | undefined;
  carried: CarriedContext | undefined;
  rehashHeld: boolean;
  carriedTypes: { readonly entityTypes: readonly string[]; readonly relTypes: readonly string[] } | undefined;
  /** The type filters as applied from the stored draft; `listed` stays true only while the person has not changed that kind. */
  applied: { readonly entityTypes: { listed: boolean; readonly off: string }; readonly relTypes: { listed: boolean; readonly off: string } } | undefined;
  /** The draft held no viewport when it was adopted, so the first one the drawing makes is the drawing's own and not a change of the person's. */
  awaitingFit: boolean;
  /** The draft held no position for any entity when it was adopted and cannot be written (the investigation is closed or archived): the places the drawing's layout gives are the drawing's own too, since nothing waits to write them and the person made no change. */
  awaitingPlaces: boolean;
  /** The document last stored or read, as text. */
  lastJson: string | undefined;
  /** The write of this draft made after it was taken off the screen, while it is going on; it answers the failure when the server gave no answer. */
  sending: Promise<ApiFailure | undefined> | undefined;
  /** What such a write could not store: it is sent again before the server is asked for the investigation. */
  unsent: Watched | undefined;
  /** The draft the server would not keep, as too much or as made from a read that showed nothing: what was drawn since the last save is held only here. */
  refusedBody: DraftWriteRequest | undefined;
  /** The held draft was made from a read that showed nothing: it holds the person who leaves, though the draft is conflicted. */
  heldConflict: boolean;
  readonly paced: boolean;
  /** The draft was taken from a read that showed nothing, and no write of it has been stored since. */
  readEmpty: boolean;
  /** The earliest a delayed write of this draft is made. */
  notBefore: number;
  /** The person chose to go on without saving it: it no longer holds them back. */
  abandoned: boolean;
  /** The access the draft was read under, and the source of the investigation. */
  readonly access: string | undefined;
  readonly sourceId: string | undefined;
  /** The filters that wait are of work shown again, not of the stored draft: applying them leaves them to be written. */
  filtersUnstored: boolean;
  /** Work of this draft is held apart for other access: a write of it, or undoing it, ends that. */
  heldApart?: boolean | undefined;
  /** As it was last shown: what is changed on a closed or archived one is nothing to hold. */
  shownReadOnly?: boolean;
}

/** The draft of the investigation shown, as it would be written now. */
interface Watched {
  readonly id: string;
  readonly session: Session;
  readonly body: DraftWriteRequest;
  readonly json: string;
}

interface Timers {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  readonly now: () => number;
}

interface PageEvents {
  addEventListener(type: 'beforeunload' | 'pagehide', listener: (event: Event) => void): void;
  removeEventListener(type: 'beforeunload' | 'pagehide', listener: (event: Event) => void): void;
}

interface DocumentEvents {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface DraftSyncOptions {
  readonly client: ApiClient;
  readonly state: ClientState;
  readonly timers?: Timers;
  readonly page?: PageEvents;
  readonly document?: DocumentEvents;
}

/** What a write of the draft other than autosave leaves it at, when the server took it. */
interface DraftAccepted {
  readonly version: number;
  readonly notes: string | null;
  readonly basedOnViewId: string | null;
}

/** The draft of the investigation shown, held for one write of its own: autosave waits until `release` or `conflict`, and the write goes out with `version`. */
interface DraftHold {
  readonly id: string;
  readonly version: number;
  /** The write is over: the draft takes what the server answered, when it took the write, and autosave goes on from there. */
  release(accepted?: DraftAccepted): void;
  /** The server refused `version`: the draft changed elsewhere, as when an autosave is refused. */
  conflict(): void;
}

/** `failed`: the changes waiting could not be written, so nothing was held. `conflict`: the draft already changed elsewhere. `none`: no draft of the investigation shown can be written. */
type HoldOutcome = { readonly kind: 'held'; readonly hold: DraftHold } | { readonly kind: 'failed' } | { readonly kind: 'conflict' } | { readonly kind: 'none' };

export interface DraftSync {
  readonly status: ReadableStore<DraftStatus>;
  /** Holds the draft for a write of its own. The changes that wait are written first, so the write is of the draft as it is; with `discardPending` they are dropped instead, and only a write already going on is awaited, for a write that replaces the draft whole. */
  hold(options?: { readonly discardPending?: boolean }): Promise<HoldOutcome>;
  /** What the sync holds of the draft of an investigation: its version, notes and the view it is based on. */
  stateOf(investigationId: string): DraftAccepted | undefined;
  /** How many times a draft was taken over for the investigation (opened, or replaced by a restored view, even the same one again). */
  adoptionsOf(investigationId: string): number;
  /** Starts writing the draft of an investigation that is shown: from now on its changes are saved. */
  adopt(investigationId: string, session: DraftSession): void;
  /** Stops writing the draft of an investigation that no longer exists (it was deleted): what waits, and what would be sent as the page is left, is dropped. */
  discard(investigationId: string, options?: { readonly keepWaiting?: boolean }): void;
  /** Holds apart what of the investigation is not saved, before what it was made under is dropped. */
  keepForNewAccess(investigationId: string): void;
  /** The work that waits for a read under the access the person has now; none when nothing does. */
  waitingWork(investigationId: string): DraftWriteRequest | undefined;
  /** Writes what is shown of the waiting work, on the version it was made on, so that a draft saved elsewhere since is told as a conflict. */
  writeWaiting(investigationId: string): void;
  /** Writes at once what is waiting. */
  flush(): void;
  /** Sends the write that stores the draft of this investigation under the current mapping, which `adopt` held back with `rehash`. */
  releaseRehash(investigationId: string): void;
  /** Tries again at once, when the writes were refused or are being retried. */
  retry(): void;
  /** True while the person is held at a page they were about to leave, because their changes could not be saved. */
  readonly leaving: ReadableStore<boolean>;
  /** Whether something is waiting to be written or is being written, so that leaving the investigation shown needs `settle` first. */
  needsSettle(): boolean;
  /** Waits for the write of a draft taken off the screen, sending once more what such a write could not store; answers the failure when it still cannot, and then the draft is kept. */
  written(investigationId: string): Promise<ApiFailure | undefined>;
  /** The work the server would not keep of the investigation, where it was drawn under this access and from the read `basis` names, or where that read or this one (`readEmpty`) showed nothing. */
  refusedWork(investigationId: string, access: string, basis: string | undefined, readEmpty: boolean): Pick<DraftWriteRequest, 'layout' | 'queryContext'> | undefined;
  /** Takes up work that is shown again: it is written on the notes and view of the answer, and on its version where `basis` is the read it was drawn from; its filters are applied once the mapping of its source is known. */
  restoreRefused(investigationId: string, stored: DraftAccepted, filters: QueryContextDocument['filters'], basis: string | undefined): void;
  /** Whether a signed-in person's work is held only here for some investigation. */
  holdsUnsaved(): boolean;
  /** The person chose to go on without what is held: it no longer holds them back. */
  dropUnsaved(): void;
  /** Changes each time a write is taken or what was held is dropped, so that a person told of unsaved work is told again of later work. */
  readonly cleared: ReadableStore<number>;
  /** Drops what is held of the investigations of these sources, which the person may no longer read; the one on screen is left to be asked about. */
  discardSources(gone: ReadonlySet<string>): void;
  /** The draft of the investigation shown as it would be written now; none when it cannot be written. */
  snapshot(): Pick<DraftWriteRequest, 'layout' | 'queryContext'> | undefined;
  /** Keeps in the draft the items of `before` that a read did not give back, as a restore does, so that the next write does not drop them. */
  keepMissing(before: Pick<DraftWriteRequest, 'layout' | 'queryContext'>, missing: { readonly entities: readonly ElementRef[]; readonly edges: readonly EdgeRef[] }): void;
  /** Writes what is waiting before another investigation takes the place of the one shown: true when the person may go on, false when the open was cancelled. When the write fails for a reason other than a conflict it waits, with `leaving` set, until the changes are saved or `leaveAnyway` is called. A write refused as made under other access holds nobody back: the work waits for what the new access shows, unless the investigation `stays`, where the answer is false. */
  settle(signal?: AbortSignal, options?: { readonly stays?: boolean }): Promise<boolean>;
  /** The person chose to go on without saving: the `settle` that waits answers true. */
  leaveAnyway(): void;
  dispose(): void;
}

const unsavedStores = new WeakMap<ClientState, ReturnType<typeof createStore<boolean>>>();

function unsavedChangesStoreOf(state: ClientState): ReturnType<typeof createStore<boolean>> {
  let store = unsavedStores.get(state);
  if (store === undefined) {
    store = createStore<boolean>(false);
    unsavedStores.set(state, store);
  }
  return store;
}

/** True while the canvas differs from the draft last read or written, whether or not the investigation can be written; the header says so for a closed or archived investigation. It needs no API client. */
export function unsavedChangesOf(state: ClientState): ReadableStore<boolean> {
  return readable(unsavedChangesStoreOf(state));
}


const realTimers: Timers = { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now() };

/** What the server said, where it refused a write as more than it would keep. */
const tooMuchOf = (failure: ApiFailure): string | undefined => ('details' in failure && failure.details?.reason === 'draft-over-read-limit' ? failure.message : undefined);

/** A save made from a read that showed nothing of the source, which shows something now. */
const showedNothing = (failure: ApiFailure): boolean => failure.code === 'CONFLICTED_VIEW_VERSION' && 'details' in failure && failure.details?.reason === 'read-showed-nothing';

type WriteResult = 'saved' | 'conflict' | 'reopened' | 'failed' | 'skipped';

type Verdict = 'conflict' | 'access-changed' | 'read-only' | 'source-changed' | 'retry' | 'rejected' | 'deleted';

function verdictOf(failure: ApiFailure): Verdict {
  if (failure.code === 'CONFLICTED_VIEW_VERSION') return 'conflict';
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'investigation-read-only') return 'read-only';
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'source-changed') return 'source-changed';
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'read-access-changed') return 'access-changed';
  if (failure.code === 'NOT_FOUND') return 'deleted';
  if (failure.code === 'SCHEMA_MISMATCH') return 'rejected';
  if (!(failure.code in ERROR_TABLE)) return 'retry';
  const status = ERROR_TABLE[failure.code as ErrorCode].status;
  return status >= 500 || status === 429 ? 'retry' : 'rejected';
}

/** The document as sent: the basis says which read it was made from and is no part of the draft, so it is never compared. */
const sentOf = (session: { readonly basis: string | undefined }, body: DraftWriteRequest): DraftWriteRequest => (session.basis === undefined ? body : { ...body, basis: session.basis });

const retryAfterOf = (failure: ApiFailure): number => ('details' in failure && failure.details !== undefined && 'retryAfterMs' in failure.details && typeof failure.details.retryAfterMs === 'number' ? failure.details.retryAfterMs : 0);

export function createDraftSync(options: DraftSyncOptions): DraftSync {
  const { client, state } = options;
  const timers = options.timers ?? realTimers;
  const page: PageEvents | undefined = options.page ?? (typeof window === 'undefined' ? undefined : window);
  const doc: DocumentEvents | undefined = options.document ?? (typeof document === 'undefined' ? undefined : document);
  const status = createStore<DraftStatus>(IDLE);
  const sessions = new Map<string, Session>();
  const adoptions = new Map<string, number>();
  let timer: unknown;
  let deferred: Watched | undefined;
  const waiting = new Map<string, { readonly version: number; readonly body: DraftWriteRequest; readonly sourceId: string | undefined }>();
  let watched: Watched | undefined;
  let writing = false;
  let again = false;
  let failureCount = 0;
  let retrying = false;
  let stalled = false;
  let stallTimer: unknown;
  let inFlight: Promise<WriteResult> | undefined;
  let gate: ((leave: boolean) => void) | undefined;
  const leaving = createStore<boolean>(false);
  const cleared = createStore<number>(0);
  const noteCleared = (): void => cleared.setState(cleared.getState() + 1);
  const unsavedChanges = unsavedChangesStoreOf(state);

  const releaseGate = (leave: boolean): void => {
    const open = gate;
    gate = undefined;
    if (open === undefined) return;
    leaving.setState(false);
    open(leave);
  };

  const setStatus = (next: DraftStatus): void => {
    const current = status.getState();
    if (current.kind === 'failing' && next.kind === 'failing' && current.stalled === next.stalled) return;
    if (current.kind === 'rejected' && next.kind === 'rejected' && current.why === next.why) return;
    if (current.kind === next.kind && current.kind !== 'failing' && current.kind !== 'rejected') return;
    status.setState(next);
  };

  const shownSession = (): { readonly id: string; readonly session: Session } | undefined => {
    const { id } = state.investigation.getState();
    const session = id === null ? undefined : sessions.get(id);
    return id !== null && session !== undefined && session.writable && !session.conflicted ? { id, session } : undefined;
  };

  const offKey = (off: ReadonlySet<string>): string => JSON.stringify([...off].sort());

  const keepListsOf = (session: Session) => {
    const { applied } = session;
    if (applied === undefined) return undefined;
    const filter = state.presentation.view.getState().typeFilter;
    if (applied.entityTypes.off !== offKey(filter.offEntityTypes)) applied.entityTypes.listed = false;
    if (applied.relTypes.off !== offKey(filter.offRelationshipTypes)) applied.relTypes.listed = false;
    return { entityTypes: applied.entityTypes.listed, relTypes: applied.relTypes.listed };
  };

  const documentOf = (session: Session): DraftWriteRequest => {
    const held = state.investigation.getState();
    // the first other layout the person picks ends the carry of a layout name the web does not offer, for good
    if (session.carried?.layout !== undefined && state.presentation.view.getState().layout !== session.carried.layout.shown) session.carried = { ...session.carried, layout: undefined };
    // a stored time window the web cannot read is written back until the person sets a window of their own
    if (session.carried !== undefined && session.carried.time !== null && state.presentation.view.getState().typeFilter.time !== undefined) session.carried = { ...session.carried, time: null };
    return draftOf({ nodeRefs: held.nodeRefs, graph: state.loadedGraph(), presentation: state.presentation.view.getState(), notes: session.notes, kept: session.kept, storedFilters: session.pendingFilters, carried: session.carried, carriedTypes: session.carriedTypes, keepLists: keepListsOf(session) });
  };

  /** What would be written now: while the view is read again after a change of masking, the draft as it was before, since the view holds no relationship then; none when there is none. */
  const liveDocumentOf = (id: string, session: Session): DraftWriteRequest | undefined => {
    if (!state.rereading.getState()) return documentOf(session);
    return watched?.id === id ? watched.body : undefined;
  };

  const readOnlyNow = (): boolean => state.investigation.getState().record?.readOnly === true;

  const differs = (): boolean => {
    const shown = shownSession();
    // nothing of another person's investigation is ever kept, so nothing of it is unsaved
    if (shown === undefined || state.investigation.getState().record?.oversight === true) return false;
    const live = liveDocumentOf(shown.id, shown.session);
    return live !== undefined && JSON.stringify(live) !== shown.session.lastJson;
  };

  /** What there is to write: a closed or archived investigation refuses its draft, so nothing is waiting for it. */
  const isDirty = (): boolean => !readOnlyNow() && differs();

  const refreshUnsaved = (): void => {
    const next = differs();
    if (unsavedChanges.getState() !== next) unsavedChanges.setState(next);
  };

  const endFailing = (): void => {
    retrying = false;
    stalled = false;
    failureCount = 0;
    if (stallTimer !== undefined) timers.clearTimeout(stallTimer);
    stallTimer = undefined;
  };

  const cancel = (): void => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };

  /** A write after a delay, and no sooner than the draft shown may be written again, unless `atOnce`. */
  const schedule = (ms: number, atOnce = false): void => {
    cancel();
    const notBefore = atOnce ? 0 : (shownSession()?.session.notBefore ?? 0);
    timer = timers.setTimeout(
      () => {
        timer = undefined;
        void write();
      },
      Math.max(ms, notBefore - timers.now()),
    );
  };

  /** After a write of a paced draft that took long, the next delayed one waits a multiple of that time. */
  const pace = (session: Session, startedAt: number): void => {
    if (session.paced) session.notBefore = timers.now() + Math.min((timers.now() - startedAt) * PACE_FACTOR, PACE_LIMIT_MS);
  };

  const retryDelay = (failure: ApiFailure): number => Math.max(RETRY_DELAYS_MS[failureCount - 1] ?? RETRY_STEADY_MS, retryAfterOf(failure));

  function write(keepalive = false): Promise<WriteResult> {
    if (writing) {
      again = true;
      return Promise.resolve('skipped');
    }
    const run = attempt(keepalive);
    inFlight = run;
    return run;
  }

  /**
   * Sends one write. A signed-in person's write is answered as of no such investigation also where the server can decide no access: that answer stands only where the record, read again, was read and
   * does not list the source with none. Otherwise it is a failure that keeps the write to be sent again, and nothing held is dropped.
   */
  async function send(id: string, session: Session, body: DraftWriteRequest, sending?: Parameters<ApiClient['saveDraft']>[3]): ReturnType<ApiClient['saveDraft']> {
    const result = await (sending === undefined ? client.saveDraft(id, session.version, sentOf(session, body)) : client.saveDraft(id, session.version, sentOf(session, body), sending));
    if (result.ok || result.failure.code !== 'NOT_FOUND' || session.basis === undefined) return result;
    const access = heldAccessOf(state);
    const sourceId = state.sourceOfInvestigation(id);
    if (!access.watched() || sourceId === undefined) return result;
    const me = await access.read();
    return me.ok && !listsNoAccess(me.value, sourceId) ? result : { ok: false, failure: SOURCE_UNCHECKED };
  }

  async function attempt(keepalive: boolean): Promise<WriteResult> {
    const shown = shownSession();
    if (shown === undefined || readOnlyNow()) return 'skipped';
    const body = liveDocumentOf(shown.id, shown.session);
    if (body === undefined) return 'skipped';
    const json = JSON.stringify(body);
    if (json === shown.session.lastJson) return 'skipped';
    writing = true;
    const { id, session } = shown;
    const startedAt = timers.now();
    const result = await send(id, session, body, keepalive ? { keepalive: true } : undefined);
    writing = false;
    pace(session, startedAt);
    const stillShown = state.investigation.getState().id === id;
    if (result.ok) {
      session.version = result.value.version;
      session.notes = result.value.notes;
      session.basis = result.value.basis;
      session.lastJson = json;
      session.unsent = undefined;
      session.refusedBody = undefined;
      if (session.heldApart === true) waiting.delete(id);
      session.heldConflict = false;
      session.readEmpty = false;
      noteCleared();
      if (stillShown) {
        endFailing();
        setStatus(IDLE);
        const record = state.investigation.getState().record;
        if (record !== null) {
          const save = result.value.save.state === 'saved' ? ({ kind: 'saved', at: result.value.save.savedAt } as const) : ({ kind: 'unsaved' } as const);
          state.describeInvestigation({ ...record, save });
        }
        if (gate !== undefined && !isDirty()) releaseGate(true);
        else if (gate !== undefined) void write();
        else if (again || isDirty()) {
          again = false;
          schedule(AUTOSAVE_DELAY_MS);
        }
      }
      sendDeferred();
      return 'saved';
    }
    again = false;
    const verdict = verdictOf(result.failure);
    keepRefused(session, body, result.failure, verdict);
    if (verdict === 'read-only') {
      if (stillShown) {
        cancel();
        endFailing();
        setStatus(IDLE);
        // closed in another tab: the refusal names the status, so writes stop at once, even if the record cannot be read again for its title and version
        const held = state.investigation.getState().record;
        const refused = 'details' in result.failure ? result.failure.details?.status : undefined;
        noteRefusal(state, { fields: true });
        if (held !== null && refused !== undefined) state.describeInvestigation({ ...held, status: refused, readOnly: true });
        void refreshRecord(client, state, id).then(() => releaseGate(true));
      }
      sendDeferred();
      return 'failed';
    }
    if (verdict === 'source-changed') {
      refusedForSourceChange(id, session, result.failure);
      sendDeferred();
      return 'failed';
    }
    if (verdict === 'conflict') {
      session.conflicted = true;
      if (stillShown) {
        cancel();
        endFailing();
        setStatus({ kind: 'conflict' });
        // the conflict has its own state, so it does not hold the person back from the page they asked for; one that holds their only copy of the work does
        if (!session.heldConflict) releaseGate(true);
      }
      sendDeferred();
      return 'conflict';
    }
    if (verdict === 'access-changed') {
      dropForAccessChange(id, session, body);
      sendDeferred();
      return 'reopened';
    }
    if (!stillShown) {
      // kept to be sent again; something newer of it that waits takes its place
      if (verdict === 'retry') session.unsent = { id, session, body, json };
      sendDeferred();
      return 'failed';
    }
    // for a signed-in person it may be the grant that is gone: what is drawn goes, and the page asks the server again and shows what it says
    if (verdict === 'deleted' && session.basis !== undefined) {
      dropForAccessChange(id, session, body);
      sendDeferred();
      return 'reopened';
    }
    if (verdict === 'rejected' || verdict === 'deleted') {
      // an investigation that is gone takes no more writes, whatever the canvas does, and holds nobody back from leaving
      if (verdict === 'deleted') session.writable = false;
      cancel();
      endFailing();
      // one refusal is told in the server's own words
      const why = tooMuchOf(result.failure);
      setStatus(verdict === 'rejected' && why !== undefined ? { kind: verdict, why } : { kind: verdict });
      return 'failed';
    }
    if (!retrying) {
      retrying = true;
      stallTimer = timers.setTimeout(() => {
        stallTimer = undefined;
        if (!retrying) return;
        stalled = true;
        setStatus({ kind: 'failing', stalled: true });
      }, STALLED_AFTER_MS);
    }
    failureCount += 1;
    setStatus({ kind: 'failing', stalled });
    schedule(retryDelay(result.failure));
    return 'failed';
  }

  /** Holds the draft refused as too much, or as made from a read that showed nothing; while one is held, a later one that will not be sent again takes its place, so that no older work is shown again. */
  const keepRefused = (session: Session, body: DraftWriteRequest, failure: ApiFailure, verdict: Verdict): void => {
    // work already held stays the only copy of it also where the newer refusal is a conflict of another kind
    if (showedNothing(failure) || (verdict === 'conflict' && session.refusedBody !== undefined)) session.heldConflict = true;
    if (tooMuchOf(failure) !== undefined || showedNothing(failure) || (session.refusedBody !== undefined && (verdict === 'rejected' || verdict === 'conflict'))) session.refusedBody = body;
  };

  /** The session of the investigation shown whose work is held only here because its read showed nothing, until the person says to go on without it. */
  const heldShown = (): Session | undefined => {
    const { id } = state.investigation.getState();
    const session = id === null ? undefined : sessions.get(id);
    return session?.heldConflict === true && !session.abandoned && session.refusedBody !== undefined ? session : undefined;
  };

  /** Work of the person's own investigation made under another access than they have now waits here until what the new one shows has been read; the newest of it, as the canvas has it where it is on screen. */
  const keepWaiting = (id: string, session: Session, sent?: DraftWriteRequest): void => {
    const shown = state.investigation.getState().id === id;
    // what could not be saved is not held as unsaved work, to be written once it can be
    if (!session.writable || session.abandoned || (shown ? readOnlyNow() : session.shownReadOnly)) return;
    const live = shown ? liveDocumentOf(id, session) : undefined;
    const unsaved = live !== undefined && JSON.stringify(live) !== session.lastJson ? live : ((deferred?.session === session ? deferred.body : undefined) ?? session.unsent?.body ?? sent ?? session.refusedBody);
    if (unsaved !== undefined) {
      waiting.set(id, { version: session.version, body: unsaved, sourceId: session.sourceId });
      session.heldApart = true;
    }
  };

  /**
   * A write was refused because what the person may see is no longer what the draft was read under. Nothing was stored; what the session holds of the investigation is dropped and its page asks
   * for it again, as when an open finds other access.
   */
  function dropForAccessChange(id: string, session: Session, sent: DraftWriteRequest | undefined, leaving = false): void {
    // a refusal that answers a draft session an adoption has replaced says nothing of the one that is held now
    if (sessions.get(id) !== session) return;
    // where the workspace already covers it for other access, the open that reads it again replaces it: nothing is taken off, so that what is typed over it stays
    if (!leaving && state.investigation.getState().id === id && accessMoved(state)) return;
    keepWaiting(id, session, sent);
    sessions.delete(id);
    noteCleared();
    // taking it off the screen must not send the draft once more
    session.writable = false;
    if (state.investigation.getState().id !== id) {
      // the one taken off the screen to be asked for again keeps what is held beside it
      state.forget(id, { keepConcealed: true });
      return;
    }
    cancel();
    endFailing();
    setStatus(IDLE);
    // taken off the workspace first, so that what is held beside it, such as an AI panel's text, stays for the answer
    state.conceal(id);
    state.forget(id, { keepConcealed: true });
    dropOutsideReads(state);
    releaseGate(true);
    // one the person is leaving is not asked for again
    if (!leaving) noteDropped(state, id);
  }

  /** A write was refused because the source changed. The investigation is still shown: writes stop, the header and banner say so at once from the refusal, the leave guard lets go and the record is read again. It is not shown (another took its place, or the write was sent as it was left): what the session holds of it is dropped, so that opening it again reads the record and shows the changed source. */
  function refusedForSourceChange(id: string, session: Session, failure: ApiFailure): void {
    session.refused = true;
    // a refusal that answers a draft session an adoption has replaced says nothing of the one that is held now
    if (sessions.get(id) !== session) return;
    noteCleared();
    if (state.investigation.getState().id !== id) {
      sessions.delete(id);
      state.forget(id, { keepConcealed: true });
      return;
    }
    cancel();
    endFailing();
    setStatus(IDLE);
    noteRefusal(state, { source: true });
    const held = state.investigation.getState().record;
    const changed = 'details' in failure ? failure.details?.sourceState : undefined;
    if (held !== null) state.describeInvestigation({ ...held, readOnly: true, writeRefused: true, ...(changed === undefined ? {} : { sourceState: changed }) });
    releaseGate(true);
    void refreshRecord(client, state, id);
  }

  /** The draft of the investigation that was shown, sent once when another takes its place, since the timer and the page events look at the one shown. A write of the shown one that is still going on is waited for first. A failure leaves it unsaved, and it is written when that investigation is shown again and changes; a conflict is remembered for when it is. */
  function sendPrevious(previous: Watched): void {
    const { id, session, body, json } = previous;
    session.unsent = undefined;
    if (json === session.lastJson || !session.writable || session.conflicted || session.refused) return;
    if (writing) {
      deferred = previous;
      return;
    }
    const startedAt = timers.now();
    session.sending = send(id, session, body).then((result) => {
      session.sending = undefined;
      pace(session, startedAt);
      if (result.ok) {
        session.version = result.value.version;
        session.notes = result.value.notes;
        session.basis = result.value.basis;
        session.lastJson = json;
        session.refusedBody = undefined;
        waiting.delete(id);
        session.readEmpty = false;
        noteCleared();
        return undefined;
      }
      const verdict = verdictOf(result.failure);
      keepRefused(session, body, result.failure, verdict);
      if (verdict === 'retry') {
        session.unsent = previous;
        return result.failure;
      }
      if (verdict === 'conflict') session.conflicted = true;
      // without sign-in the investigation is resumed without asking the server, and its next write is what says it is gone
      // for a signed-in person it may be the grant that is gone: what is held of it goes, so that opening it again asks the server and adopts anew
      else if (verdict === 'deleted' && session.basis !== undefined) dropForAccessChange(id, session, body);
      else if (verdict === 'access-changed') dropForAccessChange(id, session, body);
      else if (verdict === 'source-changed') refusedForSourceChange(id, session, result.failure);
      return undefined;
    });
  }

  function sendDeferred(): void {
    const waiting = deferred;
    deferred = undefined;
    if (waiting !== undefined) sendPrevious(waiting);
    if (!retrying && !writing && timer === undefined && isDirty()) schedule(AUTOSAVE_DELAY_MS);
  }

  function onChange(): void {
    const shown = shownSession();
    if (shown?.session.refused === true && state.investigation.getState().record?.readOnly === false) shown.session.refused = false;
    handleChange();
    refreshUnsaved();
  }

  /** The text of a draft without what the drawing makes of itself: its viewport when `fit` and, when `places`, the position of every entity. */
  const withoutDrawn = (json: string, fit: boolean, places: boolean): string => {
    const parsed = JSON.parse(json) as { layout?: { viewport?: unknown; nodes?: { x?: unknown; y?: unknown }[] } };
    if (parsed.layout !== undefined) {
      if (fit) delete parsed.layout.viewport;
      if (places) for (const node of parsed.layout.nodes ?? []) {
        delete node.x;
        delete node.y;
      }
    }
    return JSON.stringify(parsed);
  };

  /** Moves what the draft is compared with to the first viewport, and for a draft that cannot be written the first places, that the drawing made of an opened draft that held none, as long as nothing else differs, so that opening is not a change to write or to tell: whether the fit comes before or after the draft is adopted. */
  function absorbFit(session: Session, body: DraftWriteRequest, next: string): void {
    const stored = session.lastJson;
    const { awaitingFit: fit, awaitingPlaces: places } = session;
    // the layout places every entity it draws at once, the kept ones it does not draw have none: a place for some of the drawn only is the person moving one
    const placed = body.layout.nodes.filter((node) => node.x !== undefined).length;
    const moved = places && placed > 0 && placed < state.loadedGraph().nodes.length;
    if (stored === undefined || moved || withoutDrawn(next, fit, places) !== withoutDrawn(stored, fit, places)) {
      session.awaitingFit = false;
      session.awaitingPlaces = false;
      return;
    }
    session.lastJson = next;
    if (body.layout.viewport !== undefined) session.awaitingFit = false;
    if (body.layout.nodes.some((node) => node.x !== undefined)) session.awaitingPlaces = false;
  }

  function handleChange(): void {
    const currentId = state.investigation.getState().id;
    if (watched !== undefined && watched.id !== currentId) {
      const previous = watched;
      watched = undefined;
      cancel();
      endFailing();
      setStatus(IDLE);
      sendPrevious(previous);
    }
    // however it came to be on screen, a draft that conflicts says so, and no other says it
    if (currentId !== null && sessions.get(currentId)?.conflicted === true) setStatus({ kind: 'conflict' });
    else if (status.getState().kind === 'conflict') setStatus(IDLE);
    if (state.rereading.getState()) return;
    // what is drawn after such a conflict is held as it is now, since no write of it follows
    const conflicted = currentId === null ? undefined : sessions.get(currentId);
    if (conflicted?.conflicted === true && conflicted.heldConflict && state.investigation.getState().record !== null) {
      const drawn = documentOf(conflicted);
      const json = JSON.stringify(drawn);
      if (json !== JSON.stringify(conflicted.refusedBody)) {
        // taken back to what was read, nothing is left to hold; a change since the person said to go on is held again
        conflicted.refusedBody = json === conflicted.lastJson ? undefined : drawn;
        conflicted.abandoned = false;
      }
    }
    const shown = shownSession();
    if (shown === undefined) return;
    shown.session.shownReadOnly = readOnlyNow();
    // undone, what was held apart of it is nothing to write
    if (shown.session.heldApart === true) {
      const live = liveDocumentOf(shown.id, shown.session);
      if (live !== undefined && JSON.stringify(live) === shown.session.lastJson) waiting.delete(shown.id);
    }
    applyFilters(shown.session);
    const body = documentOf(shown.session);
    const next = JSON.stringify(body);
    if (shown.session.awaitingFit || shown.session.awaitingPlaces) absorbFit(shown.session, body, next);
    if (watched?.id !== shown.id || watched.json !== next) shown.session.abandoned = false;
    // the draft of a person who can save nothing is never held for a later write, so nothing is sent when another investigation takes its place
    watched = state.investigation.getState().record?.viewOnly === true ? undefined : { id: shown.id, session: shown.session, body, json: next };
    const told = status.getState();
    if (next === shown.session.lastJson) {
      if (!retrying && !writing) cancel();
      // what is drawn is what is stored again
      if (told.kind === 'rejected') setStatus(IDLE);
      shown.session.refusedBody = undefined;
      return;
    }
    if (told.kind === 'rejected' && told.why === undefined) setStatus(IDLE);
    if (readOnlyNow()) {
      // nothing is written for it any more, so no retry or failure is left to tell
      cancel();
      endFailing();
      setStatus(IDLE);
      return;
    }
    if (writing || retrying) return;
    schedule(AUTOSAVE_DELAY_MS);
  }

  function applyFilters(session: Session): void {
    const filters = session.pendingFilters;
    const mapped = state.presentation.view.getState().mappedTypes;
    if (filters === undefined || mapped === undefined) return;
    session.pendingFilters = undefined;
    const unstored = session.filtersUnstored;
    session.filtersUnstored = false;
    session.carriedTypes = { entityTypes: filters.entityTypes.filter((type) => !mapped.entityTypes.includes(type)), relTypes: filters.relTypes.filter((type) => !mapped.relationshipTypes.includes(type)) };
    if (filters.entityTypes.length > 0) for (const type of mapped.entityTypes) if (!filters.entityTypes.includes(type)) state.setEntityTypeOff(type, true);
    if (filters.relTypes.length > 0) for (const type of mapped.relationshipTypes) if (!filters.relTypes.includes(type)) state.setRelationshipTypeOff(type, true);
    const stored = windowSchema.safeParse(filters.time);
    if (stored.success) {
      state.setTimeWindow(stored.data);
      session.carried = session.carried === undefined ? undefined : { ...session.carried, time: null };
    }
    for (const entry of filters.properties) {
      const condition = conditionOf(entry);
      if (condition === undefined || (condition.on === 'entity' && (mapped.properties?.entity[condition.type]?.pii.includes(condition.property) ?? false))) continue;
      try {
        state.setPropertyCondition({ on: condition.on, type: condition.type, property: condition.property }, condition);
      } catch (error) {
        if (!(error instanceof StateError)) throw error;
      }
    }
    const filter = state.presentation.view.getState().typeFilter;
    session.applied = { entityTypes: { listed: filters.entityTypes.length > 0, off: offKey(filter.offEntityTypes) }, relTypes: { listed: filters.relTypes.length > 0, off: offKey(filter.offRelationshipTypes) } };
    const shown = shownSession();
    if (!unstored && shown !== undefined && shown.session.lastJson !== undefined) {
      // the stored filters being applied is no change of the draft, and nothing else is rebased with it: the layout the drawing has made since is still waiting to be written
      const stored = JSON.parse(shown.session.lastJson) as { layout: unknown };
      shown.session.lastJson = JSON.stringify({ ...documentOf(shown.session), layout: stored.layout });
    }
  }

  const flush = (): void => {
    cancel();
    if (isDirty()) void write();
  };

  const onHidden = (): void => {
    if (doc?.visibilityState === 'hidden') flush();
  };

  /** Whether a signed-in person's work is held only here for some investigation, shown or not: being written, not yet written, or more than the server keeps. */
  const holdsUnsaved = (): boolean =>
    waiting.size > 0 ||
    [...sessions.values()].some((session) => session.basis !== undefined && session.writable && !session.abandoned && (!session.conflicted || session.heldConflict) && !session.refused && (session.sending !== undefined || session.unsent !== undefined || session.refusedBody !== undefined));

  const drop = (session: Session): void => {
    session.writable = false;
    session.unsent = undefined;
    session.refusedBody = undefined;
    session.heldConflict = false;
    noteCleared();
  };

  const onBeforeUnload = (event: Event): void => {
    // a write refused because the source changed leaves the edit on screen and nothing to save, so leaving asks nothing
    if (state.investigation.getState().record?.writeRefused === true) return;
    if (!differs() && !writing && !holdsUnsaved()) return;
    event.preventDefault();
    Object.assign(event, { returnValue: '' });
  };

  const onPageHide = (): void => {
    const shown = shownSession();
    if (shown === undefined || readOnlyNow()) return;
    const live = liveDocumentOf(shown.id, shown.session);
    if (live === undefined) return;
    const json = JSON.stringify(live);
    if (json === shown.session.lastJson) return;
    cancel();
    if (new TextEncoder().encode(json).byteLength <= KEEPALIVE_LIMIT_BYTES) void write(true);
  };

  const notesOf = (json: string, notes: string | null): string => {
    const parsed: unknown = JSON.parse(json);
    return JSON.stringify(typeof parsed === 'object' && parsed !== null ? { ...parsed, notes } : parsed);
  };

  async function hold(options: { readonly discardPending?: boolean } = {}): Promise<HoldOutcome> {
    const discard = options.discardPending === true;
    const waiting = shownSession();
    // a write that stores the draft under the current mapping is held until the banner has been shown; a view must be made from the draft stored under it, so the write goes first
    if (!discard && waiting !== undefined && waiting.session.rehashHeld) {
      waiting.session.rehashHeld = false;
      waiting.session.lastJson = undefined;
    }
    for (let round = 0; round < 3; round += 1) {
      if (writing && inFlight !== undefined) await inFlight;
      if (discard || !isDirty()) break;
      cancel();
      const last = await write();
      if (last === 'conflict') return { kind: 'conflict' };
      if (last !== 'saved') return { kind: 'failed' };
    }
    const shown = shownSession();
    if (shown === undefined) return { kind: status.getState().kind === 'conflict' ? 'conflict' : 'none' };
    if (writing || (!discard && isDirty())) return { kind: 'failed' };
    cancel();
    writing = true;
    // a `settle` that comes while the hold is kept waits for it, as it waits for a write
    let finish: () => void = () => undefined;
    inFlight = new Promise<WriteResult>((resolve) => {
      finish = () => resolve('saved');
    });
    const { id, session } = shown;
    const resume = (): void => {
      writing = false;
      finish();
      // a draft taken off the screen while it was held is sent now
      if (deferred !== undefined) sendDeferred();
      if (again || isDirty()) {
        again = false;
        schedule(AUTOSAVE_DELAY_MS);
      }
    };
    return {
      kind: 'held',
      hold: {
        id,
        version: session.version,
        release(accepted) {
          if (accepted !== undefined) {
            session.version = accepted.version;
            session.notes = accepted.notes;
            session.basedOnViewId = accepted.basedOnViewId;
            if (session.lastJson !== undefined) session.lastJson = notesOf(session.lastJson, accepted.notes);
          }
          resume();
        },
        conflict() {
          session.conflicted = true;
          if (state.investigation.getState().id === id) {
            cancel();
            endFailing();
            setStatus({ kind: 'conflict' });
            // the conflict has its own state, so it does not hold the person back from the page they asked for
            releaseGate(true);
          }
          writing = false;
          again = false;
          finish();
          sendDeferred();
        },
      },
    };
  }

  const unsubscribes = [state.investigation.subscribe(onChange), state.presentation.view.subscribe(onChange), state.server.subscribe(onChange), state.rereading.subscribe(onChange)];
  doc?.addEventListener('visibilitychange', onHidden);
  page?.addEventListener('beforeunload', onBeforeUnload);
  page?.addEventListener('pagehide', onPageHide);

  return {
    status: readable(status),
    hold,
    stateOf(investigationId) {
      const session = sessions.get(investigationId);
      return session === undefined ? undefined : { version: session.version, notes: session.notes, basedOnViewId: session.basedOnViewId };
    },
    adoptionsOf: (investigationId) => adoptions.get(investigationId) ?? 0,
    adopt(investigationId, session) {
      adoptions.set(investigationId, (adoptions.get(investigationId) ?? 0) + 1);
      const adopted: Session = { version: session.version, notes: session.notes, basedOnViewId: session.basedOnViewId, basis: session.basis, kept: session.kept ?? NOTHING_KEPT, writable: session.writable, conflicted: false, refused: false, pendingFilters: session.filters, carried: session.carried, rehashHeld: session.rehash === true, carriedTypes: undefined, applied: undefined, awaitingFit: false, awaitingPlaces: false, lastJson: undefined, sending: undefined, unsent: undefined, refusedBody: undefined, heldConflict: false, paced: session.paced === true, readEmpty: session.readEmpty === true, notBefore: 0, abandoned: false, access: state.accessOf(investigationId), sourceId: (state.investigation.getState().id === investigationId ? state.investigation.getState().sourceId : null) ?? undefined, filtersUnstored: false, heldApart: sessions.get(investigationId)?.heldApart };
      sessions.set(investigationId, adopted);
      // a conflict told of the draft this one replaces is over
      if (state.investigation.getState().id === investigationId && status.getState().kind === 'conflict') setStatus(IDLE);
      if (state.investigation.getState().id === investigationId && adopted.writable) {
        applyFilters(adopted);
        const document = documentOf(adopted);
        adopted.lastJson = JSON.stringify(document);
        adopted.awaitingFit = document.layout.viewport === undefined;
        adopted.awaitingPlaces = state.investigation.getState().record?.readOnly === true && document.layout.nodes.length > 0 && document.layout.nodes.every((node) => node.x === undefined);
      }
      refreshUnsaved();
    },
    releaseRehash(investigationId) {
      const held = sessions.get(investigationId);
      if (held === undefined || !held.rehashHeld) return;
      held.rehashHeld = false;
      if (state.investigation.getState().id !== investigationId || !held.writable || held.conflicted) return;
      held.lastJson = undefined;
      schedule(0, true);
    },
    discard(investigationId, options) {
      if (options?.keepWaiting !== true) waiting.delete(investigationId);
      const held = sessions.get(investigationId);
      if (held !== undefined) drop(held);
      if (state.investigation.getState().id === investigationId) cancel();
      refreshUnsaved();
    },
    flush,
    leaving: readable(leaving),
    needsSettle: () => writing || isDirty() || heldShown() !== undefined,
    async written(investigationId) {
      // a write already going on ends first: what waits behind it is sent then
      if (writing) await inFlight;
      const session = sessions.get(investigationId);
      if (session !== undefined && session.sending === undefined && session.unsent !== undefined) sendPrevious(session.unsent);
      return session?.sending;
    },
    refusedWork(investigationId, access, basis, readEmpty) {
      const session = sessions.get(investigationId);
      if (basis === undefined || session === undefined || session.access !== access) return undefined;
      // where the read it was drawn on or the one made now shows nothing, the two differ for that alone and the work is kept: the server judges its next write, so that it is never dropped without a word
      return session.basis === basis || (session.paced && (session.readEmpty || readEmpty)) ? session.refusedBody : undefined;
    },
    restoreRefused(investigationId, stored, filters, basis) {
      const session = sessions.get(investigationId);
      if (session === undefined) return;
      // under another read the write keeps its version too, so that a draft saved elsewhere since is told as a conflict
      if (session.basis === basis) session.version = stored.version;
      session.heldConflict = false;
      session.notes = stored.notes;
      session.basedOnViewId = stored.basedOnViewId;
      // another write moved the version and left the items: it is no conflict with the work shown
      session.conflicted = false;
      session.pendingFilters = filters;
      session.filtersUnstored = true;
      handleChange();
    },
    holdsUnsaved,
    cleared: readable(cleared),
    discardSources(gone) {
      for (const [id, session] of sessions) if (id !== state.investigation.getState().id && session.sourceId !== undefined && gone.has(session.sourceId)) drop(session);
      for (const [id, work] of waiting) if (work.sourceId !== undefined && gone.has(work.sourceId)) waiting.delete(id);
    },
    keepForNewAccess(investigationId) {
      const session = sessions.get(investigationId);
      if (session !== undefined) keepWaiting(investigationId, session);
    },
    waitingWork: (investigationId) => waiting.get(investigationId)?.body,
    writeWaiting(investigationId) {
      const work = waiting.get(investigationId);
      const session = sessions.get(investigationId);
      if (work === undefined || session === undefined) return;
      waiting.delete(investigationId);
      session.version = work.version;
      session.lastJson = undefined;
      handleChange();
    },
    dropUnsaved() {
      waiting.clear();
      for (const session of sessions.values()) session.abandoned = true;
    },
    snapshot() {
      const shown = shownSession();
      if (shown === undefined) return undefined;
      const { layout, queryContext } = documentOf(shown.session);
      return { layout, queryContext };
    },
    keepMissing(before, missing) {
      const shown = shownSession();
      const { sourceId } = state.investigation.getState();
      if (shown === undefined || sourceId === null) return;
      const more = keptFrom(sourceId, before.layout, before.queryContext, missing);
      const { kept } = shown.session;
      // one entry for an item, the latest captured: a view that came back and was moved before it went missing again keeps its newer place
      const latest = <T,>(list: readonly T[], identity: (entry: T) => string): T[] => [...new Map(list.map((entry) => [identity(entry), entry])).values()];
      shown.session.kept = {
        nodes: latest([...kept.nodes, ...more.nodes], (entry) => `${entry.t}\u0000${entry.id}`),
        edges: latest([...kept.edges, ...more.edges], (entry) => JSON.stringify([entry.t, entry.from.t, entry.from.id, entry.to.t, entry.to.id, entry.id ?? null, entry.ruleId ?? null])),
      };
    },
    async settle(signal, { stays = false } = {}) {
      let last: WriteResult = 'saved';
      for (let round = 0; round < 3; round += 1) {
        if (writing && inFlight !== undefined) await inFlight;
        if (heldShown() !== undefined) break;
        if (!isDirty()) return true;
        cancel();
        last = await write();
        // refused as made under other access, and left so for the open that would read it again: no write of it can be taken now
        if (last === 'reopened' && isDirty()) {
          const left = shownSession();
          if (!stays && left !== undefined) dropForAccessChange(left.id, left.session, undefined, true);
          return !stays;
        }
        // a conflict is already the state of that investigation, the banner says so and it is remembered; the changes cannot be saved, so they do not hold the person back
        if (last === 'conflict' && heldShown() === undefined) return true;
        if (last !== 'saved') break;
      }
      // changes that kept coming while the writes succeeded are not a failure: the one that is left is sent as the investigation is left
      if (heldShown() === undefined && (last === 'saved' || !isDirty())) return true;
      releaseGate(false);
      if (signal?.aborted === true) return false;
      return new Promise<boolean>((resolve) => {
        const onAbort = (): void => releaseGate(false);
        gate = (leave) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(leave);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        leaving.setState(true);
      });
    },
    leaveAnyway() {
      const left = shownSession()?.session ?? heldShown();
      if (left !== undefined) left.abandoned = true;
      releaseGate(true);
    },
    retry() {
      const { kind } = status.getState();
      if (kind !== 'rejected' && kind !== 'failing') {
        if (gate !== undefined) flush();
        return;
      }
      if (kind === 'rejected') {
        setStatus(IDLE);
        endFailing();
      }
      flush();
    },
    dispose() {
      releaseGate(false);
      cancel();
      endFailing();
      for (const stop of unsubscribes) stop();
      doc?.removeEventListener('visibilitychange', onHidden);
      page?.removeEventListener('beforeunload', onBeforeUnload);
      page?.removeEventListener('pagehide', onPageHide);
    },
  };
}

const syncs = new WeakMap<ClientState, DraftSync>();

/** The one draft sync of a client state: it lives as long as the state does, so a version it holds survives leaving the page and coming back. */
export function draftSyncOf(state: ClientState, client: ApiClient): DraftSync {
  let sync = syncs.get(state);
  if (sync === undefined) {
    sync = createDraftSync({ client, state });
    syncs.set(state, sync);
  }
  return sync;
}
