import { ERROR_TABLE, windowSchema, type DraftWriteRequest, type EdgeRef, type ElementRef, type ErrorCode, type QueryContextDocument } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { StateError } from '../state/errors.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import { refreshRecord } from '../lifecycle/refresh-record.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { draftOf, keptFrom, NOTHING_KEPT, type CarriedContext, type KeptItems } from './draft-document.js';
import { conditionOf } from './property-conditions.js';

/** How long the draft waits after the last change before it is written. */
export const AUTOSAVE_DELAY_MS = 3000;
/** The waits before the first retries of a failed write, and the wait after those; a longer `Retry-After` of the server wins. */
export const RETRY_DELAYS_MS: readonly number[] = [3000, 6000, 12000];
export const RETRY_STEADY_MS = 30000;
/** After this long of failed writes the status says the changes are still not saved. */
export const STALLED_AFTER_MS = 120000;
/** The most a request that outlives the page may carry: below the 64 KiB the browser allows. */
export const KEEPALIVE_LIMIT_BYTES = 60000;

/** What the person is told about the draft; it changes only when the state changes, never on each retry. */
export type DraftStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'failing'; readonly stalled: boolean }
  | { readonly kind: 'rejected' }
  /** The investigation was deleted (in another tab): nothing more is sent. */
  | { readonly kind: 'deleted' }
  | { readonly kind: 'conflict' };

const IDLE: DraftStatus = { kind: 'idle' };

interface DraftSession {
  readonly version: number;
  readonly notes: string | null;
  /** The named view the draft was last saved as or restored from. */
  readonly basedOnViewId: string | null;
  readonly kept?: KeptItems;
  /** What the stored draft holds that the web does not edit (see `CarriedContext`), written back as it was read. */
  readonly carried?: CarriedContext;
  /** The filters of the stored draft, applied once the mapping of the source is known. */
  readonly filters?: QueryContextDocument['filters'];
  /** False until the draft was restored in full or in part: a write before then would replace it with what was not read. */
  readonly writable: boolean;
  /** The draft was written under another mapping: one write follows `releaseRehash`, even if nothing changed. */
  readonly rehash?: boolean;
}

interface Session {
  version: number;
  notes: string | null;
  basedOnViewId: string | null;
  kept: KeptItems;
  writable: boolean;
  conflicted: boolean;
  pendingFilters: QueryContextDocument['filters'] | undefined;
  carried: CarriedContext | undefined;
  rehashHeld: boolean;
  carriedTypes: { readonly entityTypes: readonly string[]; readonly relTypes: readonly string[] } | undefined;
  /** The type filters as applied from the stored draft; `listed` stays true only while the person has not changed that kind. */
  applied: { readonly entityTypes: { listed: boolean; readonly off: string }; readonly relTypes: { listed: boolean; readonly off: string } } | undefined;
  /** The draft held no viewport when it was adopted, so the first one the drawing makes is the drawing's own and not a change of the person's. */
  awaitingFit: boolean;
  /** The document last stored or read, as text. */
  lastJson: string | undefined;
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
  discard(investigationId: string): void;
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
  /** The draft of the investigation shown as it would be written now; none when it cannot be written. */
  snapshot(): Pick<DraftWriteRequest, 'layout' | 'queryContext'> | undefined;
  /** Keeps in the draft the items of `before` that a read did not give back, as a restore does, so that the next write does not drop them. */
  keepMissing(before: Pick<DraftWriteRequest, 'layout' | 'queryContext'>, missing: { readonly entities: readonly ElementRef[]; readonly edges: readonly EdgeRef[] }): void;
  /** Writes what is waiting before another investigation takes the place of the one shown: true when the person may go on, false when the open was cancelled. When the write fails for a reason other than a conflict it waits, with `leaving` set, until the changes are saved or `leaveAnyway` is called. */
  settle(signal?: AbortSignal): Promise<boolean>;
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

/** How long a failed read of the record of a refused investigation waits before another is started. */
const RECHECK_AFTER_FAILURE_MS = 5000;

const realTimers: Timers = { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now() };

type WriteResult = 'saved' | 'conflict' | 'failed' | 'skipped';

type Verdict = 'conflict' | 'read-only' | 'source-changed' | 'retry' | 'rejected' | 'deleted';

function verdictOf(failure: ApiFailure): Verdict {
  if (failure.code === 'CONFLICTED_VIEW_VERSION') return 'conflict';
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'investigation-read-only') return 'read-only';
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'source-changed') return 'source-changed';
  if (failure.code === 'NOT_FOUND') return 'deleted';
  if (failure.code === 'SCHEMA_MISMATCH') return 'rejected';
  if (!(failure.code in ERROR_TABLE)) return 'retry';
  const status = ERROR_TABLE[failure.code as ErrorCode].status;
  return status >= 500 || status === 429 ? 'retry' : 'rejected';
}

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
  let deferred: NonNullable<typeof watched> | undefined;
  /** The investigations whose draft write was refused because the source changed, each with whether the record has shown the change since: only a record that went from changed to available clears one. */
  const refusedWrites = new Map<string, boolean>();
  const rechecking = new Set<string>();
  let watched: { readonly id: string; readonly session: Session; readonly body: DraftWriteRequest; readonly json: string } | undefined;
  let writing = false;
  let again = false;
  let failureCount = 0;
  let retrying = false;
  let stalled = false;
  let stallTimer: unknown;
  let inFlight: Promise<WriteResult> | undefined;
  let gate: ((leave: boolean) => void) | undefined;
  const leaving = createStore<boolean>(false);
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
    if (current.kind === next.kind && (current.kind !== 'failing' || next.kind !== 'failing' || current.stalled === next.stalled)) return;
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
    if (shown === undefined) return false;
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

  const schedule = (ms: number): void => {
    cancel();
    timer = timers.setTimeout(() => {
      timer = undefined;
      void write();
    }, ms);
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

  async function attempt(keepalive: boolean): Promise<WriteResult> {
    const shown = shownSession();
    if (shown === undefined || readOnlyNow() || refusedWrites.has(shown.id)) return 'skipped';
    const body = liveDocumentOf(shown.id, shown.session);
    if (body === undefined) return 'skipped';
    const json = JSON.stringify(body);
    if (json === shown.session.lastJson) return 'skipped';
    writing = true;
    const { id, session } = shown;
    const result = await client.saveDraft(id, session.version, body, keepalive ? { keepalive: true } : undefined);
    writing = false;
    const stillShown = state.investigation.getState().id === id;
    if (result.ok) {
      session.version = result.value.version;
      session.notes = result.value.notes;
      session.lastJson = json;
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
    if (verdict === 'read-only') {
      if (stillShown) {
        cancel();
        endFailing();
        setStatus(IDLE);
        // closed in another tab: the refusal names the status, so writes stop at once, even if the record cannot be read again for its title and version
        const held = state.investigation.getState().record;
        const refused = 'details' in result.failure ? result.failure.details?.status : undefined;
        if (held !== null && refused !== undefined) state.describeInvestigation({ ...held, status: refused, readOnly: true });
        void refreshRecord(client, state, id).then(() => releaseGate(true));
      }
      sendDeferred();
      return 'failed';
    }
    if (verdict === 'source-changed') {
      // what was refused is not sent again, not even when it was deferred because another investigation took its place, until the record says the source is as it was
      refusedWrites.set(id, false);
      if (stillShown) {
        cancel();
        endFailing();
        setStatus(IDLE);
        // the refusal names the source's state when it can, so writes stop before the record is read again
        const held = state.investigation.getState().record;
        const changed = 'details' in result.failure ? result.failure.details?.sourceState : undefined;
        if (held !== null) state.describeInvestigation({ ...held, readOnly: true, writeRefused: true, ...(changed === undefined ? {} : { sourceState: changed }) });
        void refreshRecord(client, state, id).then(() => releaseGate(true));
      }
      sendDeferred();
      return 'failed';
    }
    if (verdict === 'conflict') {
      session.conflicted = true;
      if (stillShown) {
        cancel();
        endFailing();
        setStatus({ kind: 'conflict' });
        // the conflict has its own state, so it does not hold the person back from the page they asked for
        releaseGate(true);
      }
      sendDeferred();
      return 'conflict';
    }
    if (!stillShown) {
      sendDeferred();
      return 'failed';
    }
    if (verdict === 'rejected' || verdict === 'deleted') {
      // an investigation that is gone takes no more writes, whatever the canvas does, and holds nobody back from leaving
      if (verdict === 'deleted') session.writable = false;
      cancel();
      endFailing();
      setStatus({ kind: verdict });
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

  /** The draft of the investigation that was shown, sent once when another takes its place, since the timer and the page events look at the one shown. A write of the shown one that is still going on is waited for first. A failure leaves it unsaved, and it is written when that investigation is shown again and changes; a conflict is remembered for when it is. */
  function sendPrevious(previous: NonNullable<typeof watched>): void {
    const { id, session, body, json } = previous;
    if (json === session.lastJson || !session.writable || session.conflicted || refusedWrites.has(id)) return;
    if (writing) {
      deferred = previous;
      return;
    }
    void client.saveDraft(id, session.version, body).then((result) => {
      if (result.ok) {
        session.version = result.value.version;
        session.notes = result.value.notes;
        session.lastJson = json;
      } else if (verdictOf(result.failure) === 'conflict') {
        session.conflicted = true;
      }
    });
  }

  function sendDeferred(): void {
    const waiting = deferred;
    deferred = undefined;
    if (waiting !== undefined) sendPrevious(waiting);
    if (!retrying && !writing && timer === undefined && isDirty()) schedule(AUTOSAVE_DELAY_MS);
  }

  /** An investigation whose write was refused while another was shown comes back with the record it had: the server is asked again, and its answer says whether the edit may be written or the banner must say it was not. */
  function recheckRefused(id: string): void {
    if (rechecking.has(id)) return;
    rechecking.add(id);
    void refreshRecord(client, state, id).then((read) => {
      // a read that failed is not asked again for a while, so a canvas that keeps changing does not start one at every change
      if (read) rechecking.delete(id);
      else timers.setTimeout(() => rechecking.delete(id), RECHECK_AFTER_FAILURE_MS);
      const held = state.investigation.getState();
      if (!read || held.id !== id || held.record === null || !refusedWrites.has(id)) return;
      if (isSourceChanged(held.record.sourceState)) {
        if (held.record.writeRefused !== true) state.describeInvestigation({ ...held.record, writeRefused: true });
        // the leave guard that the skipped write opened has nothing left to wait for, as after any refusal
        releaseGate(true);
      } else if (refusedWrites.get(id) === false) {
        refusedWrites.delete(id);
        onChange();
        // a record that came back closed or archived has nothing to write, so a guard that waits is let go
        if (gate !== undefined) {
          if (isDirty()) void write();
          else releaseGate(true);
        }
      }
    });
  }

  function onChange(): void {
    const { id, record } = state.investigation.getState();
    const refused = id === null ? undefined : refusedWrites.get(id);
    if (id !== null && refused !== undefined && record !== null) {
      if (isSourceChanged(record.sourceState)) refusedWrites.set(id, true);
      else if (refused) refusedWrites.delete(id);
      else recheckRefused(id);
    }
    handleChange();
    refreshUnsaved();
  }

  /** The text of a draft without its viewport. */
  const withoutViewport = (json: string): string => {
    const parsed = JSON.parse(json) as { layout?: { viewport?: unknown } };
    if (parsed.layout !== undefined) delete parsed.layout.viewport;
    return JSON.stringify(parsed);
  };

  /** Moves what the draft is compared with to the first viewport the drawing made of an opened draft that held none, as long as nothing else differs, so that opening is not a change to write: whether the fit comes before or after the draft is adopted. */
  function absorbFit(session: Session, body: DraftWriteRequest, next: string): void {
    const stored = session.lastJson;
    if (stored === undefined || withoutViewport(next) !== withoutViewport(stored)) {
      session.awaitingFit = false;
      return;
    }
    session.lastJson = next;
    if (body.layout.viewport !== undefined) session.awaitingFit = false;
  }

  function handleChange(): void {
    const currentId = state.investigation.getState().id;
    if (watched !== undefined && watched.id !== currentId) {
      const previous = watched;
      watched = undefined;
      cancel();
      endFailing();
      const next = currentId === null ? undefined : sessions.get(currentId);
      setStatus(next?.conflicted === true ? { kind: 'conflict' } : IDLE);
      sendPrevious(previous);
    }
    if (state.rereading.getState()) return;
    const shown = shownSession();
    if (shown === undefined) return;
    applyFilters(shown.session);
    const body = documentOf(shown.session);
    const next = JSON.stringify(body);
    if (shown.session.awaitingFit) absorbFit(shown.session, body, next);
    watched = { id: shown.id, session: shown.session, body, json: next };
    if (next === shown.session.lastJson) {
      if (!retrying && !writing) cancel();
      return;
    }
    if (status.getState().kind === 'rejected') setStatus(IDLE);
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
    if (shown !== undefined && shown.session.lastJson !== undefined) shown.session.lastJson = JSON.stringify(documentOf(shown.session));
  }

  const flush = (): void => {
    cancel();
    if (isDirty()) void write();
  };

  const onHidden = (): void => {
    if (doc?.visibilityState === 'hidden') flush();
  };

  const onBeforeUnload = (event: Event): void => {
    // a write refused because the source changed leaves the edit on screen and nothing to save, so leaving asks nothing
    if (state.investigation.getState().record?.writeRefused === true) return;
    if (!differs() && !writing) return;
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
      const adopted: Session = { version: session.version, notes: session.notes, basedOnViewId: session.basedOnViewId, kept: session.kept ?? NOTHING_KEPT, writable: session.writable, conflicted: false, pendingFilters: session.filters, carried: session.carried, rehashHeld: session.rehash === true, carriedTypes: undefined, applied: undefined, awaitingFit: false, lastJson: undefined };
      sessions.set(investigationId, adopted);
      if (state.investigation.getState().id === investigationId && adopted.writable) {
        applyFilters(adopted);
        const document = documentOf(adopted);
        adopted.lastJson = JSON.stringify(document);
        adopted.awaitingFit = document.layout.viewport === undefined;
      }
      refreshUnsaved();
    },
    releaseRehash(investigationId) {
      const held = sessions.get(investigationId);
      if (held === undefined || !held.rehashHeld) return;
      held.rehashHeld = false;
      if (state.investigation.getState().id !== investigationId || !held.writable || held.conflicted) return;
      held.lastJson = undefined;
      schedule(0);
    },
    discard(investigationId) {
      const held = sessions.get(investigationId);
      if (held !== undefined) held.writable = false;
      if (state.investigation.getState().id === investigationId) cancel();
      refreshUnsaved();
    },
    flush,
    leaving: readable(leaving),
    needsSettle: () => writing || isDirty(),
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
    async settle(signal) {
      let last: WriteResult = 'saved';
      for (let round = 0; round < 3; round += 1) {
        if (writing && inFlight !== undefined) await inFlight;
        if (!isDirty()) return true;
        cancel();
        last = await write();
        // a conflict is already the state of that investigation, the banner says so and it is remembered; the changes cannot be saved, so they do not hold the person back
        if (last === 'conflict') return true;
        if (last !== 'saved') break;
      }
      // changes that kept coming while the writes succeeded are not a failure: the one that is left is sent as the investigation is left
      if (last === 'saved' || !isDirty()) return true;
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
    leaveAnyway: () => releaseGate(true),
    retry() {
      const { kind } = status.getState();
      if (kind !== 'rejected' && kind !== 'failing') {
        const { id } = state.investigation.getState();
        // a guard that waits on a refused write has no write to retry: the server is asked again, whatever the cooldown of an earlier failed read
        if (gate !== undefined && id !== null && refusedWrites.has(id)) {
          rechecking.delete(id);
          recheckRefused(id);
        } else if (gate !== undefined) flush();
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
