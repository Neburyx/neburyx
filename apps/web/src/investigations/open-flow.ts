import type { DraftWriteRequest, GraphEdge, GraphNode, Investigation, InvestigationResponse, MeResponse, QueryContextDocument, ReferenceOpenRequest, ValueOpenRequest } from '@neburyx/contracts';
import { ACCESS_CHANGED, SOURCE_UNCHECKED, type ApiClient, type ApiFailure, type ApiResult } from '../api/client.js';
import type { ClientState, Activation } from '../state/client-state.js';
import { StateError } from '../state/errors.js';
import { readOnlyOf } from '../state/investigation-state.js';
import type { SaveState } from '../state/investigation-state.js';
import { DEFAULT_FILTER_HASH, DEFAULT_POLICY_VERSION, type QueryKey } from '../state/keys.js';
import { LAYOUTS } from '../state/layout-choice.js';
import { elementKey } from '../state/keys.js';
import type { Group } from '../groups/group-model.js';
import { restoredGroups } from '../groups/group-restore.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { carriedOf, edgeIdentity, type CarriedContext, type KeptItems } from '../draft/draft-document.js';
import { isOpeningDraft, readDraftItems } from '../draft/restore.js';
import { isUnmappedStart, notReadEdge, notReadNode } from '../draft/unmapped.js';
import { accessNoticesOf } from '../draft/access-notice.js';
import { listsNoAccess } from '../access/held-record.js';
import { accessMoved } from '../access/use-covered.js';
import { mappingNoticesOf } from '../draft/mapping-notice.js';
import { savedListPresenceOf } from './saved-list-presence.js';
import { dropOutsideReads } from './outside-reads.js';

export type OpenOutcome =
  /** `id` is null for what is shown unsaved, which belongs to no investigation. */
  | { readonly kind: 'shown'; readonly id: string | null; readonly activation: Activation; readonly someMissing?: true }
  /** The investigation shown has changes that could not be saved and the person did not go on without them (or the open was cancelled meanwhile): nothing was opened. */
  | { readonly kind: 'held' }
  | { readonly kind: 'failed'; readonly failure: ApiFailure; readonly sourceId?: string };

export interface OpenContext {
  readonly principalId: string;
  /** The person may explore and save nothing, so an entity is opened unsaved. */
  readonly viewOnly?: boolean;
  /** People sign in here, so access can end while the page is open: what the session holds of an investigation is shown again only once the server has answered for it. */
  readonly signedIn?: boolean;
  /** The investigation is another person's, read by an Administrator: it is shown view-only and marked as oversight. */
  readonly oversight?: boolean;
  /** Asks for the person's record again and applies it, given where people sign in. */
  readonly readMe?: () => Promise<ApiResult<MeResponse>>;
  /** Drops what the answer being shown replaces, in the same step as the showing. */
  readonly replacing?: () => void;
}

const failedIn = (sourceId: string, failure: ApiFailure): OpenOutcome => ({ kind: 'failed', failure, sourceId });
const mismatchIn = (sourceId: string): OpenOutcome => failedIn(sourceId, { code: 'SCHEMA_MISMATCH' });

export function openedKey(sourceId: string, principalId: string, investigationId: string, mask: boolean, access?: string): QueryKey {
  return { sourceId, principalId, policyVersion: access ?? DEFAULT_POLICY_VERSION, filterHash: DEFAULT_FILTER_HASH, params: `open:${investigationId}`, mask };
}

/** Shows an investigation whose items are read: nothing is applied when the page was left meanwhile, and the source, the investigation and the graph change together. */
function show(state: ClientState, investigation: Investigation, access: string | undefined, items: { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] }, context: OpenContext, mask: boolean, signal: AbortSignal | undefined, save: SaveState = { kind: 'unsaved' }): OpenOutcome {
  if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
  context.replacing?.();
  // read with the setting its source had then; a change since refuses it
  const key = openedKey(investigation.sourceId, context.principalId, investigation.id, mask, access);
  try {
    const activation = state.show(
      { ...(access === undefined ? {} : { access }), id: investigation.id, sourceId: investigation.sourceId, record: { title: investigation.title, caseRef: investigation.caseRef, status: investigation.status, readOnly: readOnlyOf(investigation.status, investigation.sourceState) || context.viewOnly === true, ...(context.viewOnly === true ? { viewOnly: true, canDelete: false } : {}), ...(context.oversight === true ? { oversight: true } : {}), sourceState: investigation.sourceState, startingEntity: investigation.startingEntity === null ? null : { entityType: investigation.startingEntity.entityType, stableId: investigation.startingEntity.stableId }, version: investigation.version, save }, resultKeys: [key], nodeRefs: items.nodes.map((node) => node.ref), edgeRefs: items.edges.map((edge) => edge.ref) },
      [{ key, result: { sourceId: investigation.sourceId, nodes: [...items.nodes], edges: [...items.edges] } }],
    );
    // in the same step as the showing, so a panel opened while the answer was awaited is closed too, and a failed open leaves one's own panels alone
    if (context.oversight === true) closeAiPanels(state);
    return { kind: 'shown', id: investigation.id, activation };
  } catch (error) {
    if (error instanceof StateError) return error.code === 'MASK_CHANGED' ? { kind: 'failed', failure: { code: 'ABORTED' } } : mismatchIn(investigation.sourceId);
    throw error;
  }
}

const nodeIdentity = (type: string, id: string): string => `${type}\u0000${id}`;

/** Puts back what the stored draft says of the view: the layout, positions, pins, hidden entities and the viewport. The type filters wait for the mapping of the source. */
function applyPresentation(state: ClientState, draft: InvestigationResponse['draft'], nodes: readonly GraphNode[]): void {
  const keys = new Map(nodes.map((node) => [nodeIdentity(node.ref.entityType, node.ref.stableId), elementKey(node.ref)]));
  const positions = new Map<string, { x: number; y: number }>();
  const pinned: string[] = [];
  const hidden: string[] = [];
  for (const entry of draft.layout.nodes) {
    const key = keys.get(nodeIdentity(entry.t, entry.id));
    if (key === undefined) continue;
    if (entry.x !== undefined && entry.y !== undefined) positions.set(key, { x: entry.x, y: entry.y });
    if (entry.pinned) pinned.push(key);
    if (entry.hidden) hidden.push(key);
  }
  const layout = LAYOUTS.find((candidate) => candidate.id === draft.layout.layout);
  if (layout !== undefined) state.presentation.setLayout(layout.id);
  if (positions.size > 0) state.presentation.setPositions(positions);
  if (pinned.length > 0) state.presentation.pin(pinned);
  if (hidden.length > 0) state.hide(hidden);
  const groups = restoredGroups(draft.layout.groups, (type, id) => keys.get(nodeIdentity(type, id)));
  if (groups.length > 0) state.presentation.setGroups(groups);
  if (draft.layout.viewport !== undefined) state.presentation.setViewport(draft.layout.viewport);
}

/** Whether a stored draft, as it is answered, shows no item. */
const showsNothing = ({ layout, queryContext }: InvestigationResponse['draft']): boolean => layout.nodes.length === 0 && queryContext.loaded.nodes.length === 0;

/** The write that stores the draft under the current mapping waits until the banner has been shown, and is not made for an investigation that cannot be changed, or by a person who can save nothing. */
function adoptDraft(state: ClientState, sync: ReturnType<typeof draftSyncOf>, read: InvestigationResponse, held: { readonly notes: string | null; readonly kept?: KeptItems; readonly filters?: QueryContextDocument['filters']; readonly carried?: CarriedContext }, viewOnly: boolean): void {
  const { investigation, draft, unmapped, mappingChange } = read;
  const canChange = investigation.status === 'open' && !viewOnly;
  const rehash = mappingChange !== undefined && canChange;
  accessNoticesOf(state).set(read.accessChanged === true ? investigation.id : undefined);
  mappingNoticesOf(state).set(mappingChange === undefined ? undefined : { investigationId: investigation.id, droppedFilters: mappingChange.droppedFilters, hasUnmapped: (unmapped?.nodes.length ?? 0) + (unmapped?.edges.length ?? 0) > 0, canChange, ...(rehash ? { onShown: () => sync.releaseRehash(investigation.id) } : {}) });
  const basis = read.basis === undefined ? {} : { basis: read.basis };
  const paced = read.reusable === false ? { paced: true, readEmpty: showsNothing(draft) } : {};
  sync.adopt(investigation.id, { version: draft.version, basedOnViewId: draft.basedOnViewId, ...basis, ...paced, ...held, writable: true, ...(rehash ? { rehash: true } : {}) });
}

const nodeEntryIdentity = (entry: { readonly t: string; readonly id: string }): string => nodeIdentity(entry.t, entry.id);

/**
 * Shows the saved layout of an investigation whose source was re-pointed or removed: every item the draft holds is a placeholder at its saved place, pin and hidden flag, and nothing is read from the source and nothing is adopted for writing,
 * so no autosave runs. The stored IDs are not shown (the placeholder never carries a title taken from them).
 */
function openSavedLayout(state: ClientState, read: InvestigationResponse, save: SaveState, context: OpenContext, signal: AbortSignal | undefined): OpenOutcome {
  const { investigation, draft } = read;
  const entries = new Map<string, { readonly t: string; readonly id: string }>();
  for (const entry of [...draft.layout.nodes, ...draft.queryContext.loaded.nodes]) entries.set(nodeEntryIdentity(entry), { t: entry.t, id: entry.id });
  const nodes = [...entries.values()].map((entry) => notReadNode(investigation.sourceId, entry));
  const edges = draft.queryContext.loaded.edges.map((edge) => notReadEdge(investigation.sourceId, edge));
  const shown = show(state, investigation, read.access, { nodes, edges }, context, state.maskFor(investigation.sourceId), signal, save);
  if (shown.kind === 'shown' && shown.activation === 'fresh') applyPresentation(state, draft, nodes);
  return shown;
}

/**
 * Where a request about a held investigation failed, its failure says nothing of the access where the server could decide none, which it answers as a fault or as no such investigation: then the record,
 * read again, lists the source with no access, the outcome says the source did not answer, and where it cannot be read, it is that failure; either way what is held stays. Nothing otherwise.
 */
async function uncheckedOutcome(state: ClientState, id: string, context: OpenContext, signal: AbortSignal | undefined): Promise<OpenOutcome | undefined> {
  const sourceId = state.sourceOfInvestigation(id);
  if (context.signedIn !== true || context.readMe === undefined || sourceId === undefined || signal?.aborted === true) return undefined;
  const me = await context.readMe();
  // a record that cannot be read says nothing either way, so the failure is not taken as a decision
  if (!me.ok) return failedIn(sourceId, me.failure);
  return listsNoAccess(me.value, sourceId) ? failedIn(sourceId, SOURCE_UNCHECKED) : undefined;
}

/** What the session holds of the investigation, shown again, unless the page was left meanwhile; nothing when it holds none. */
function resumeHeld(state: ClientState, id: string, signal: AbortSignal | undefined): OpenOutcome | undefined {
  if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
  const held = state.resume(id);
  return held === undefined ? undefined : { kind: 'shown', id, activation: held };
}

/**
 * Reads the person's record again before anything is drawn: a failure to read it, a source it lists with no access to compare, or one it names under other access than the investigation was answered
 * under, is the outcome. Nothing where nobody signs in.
 */
async function refusedByRecord(read: InvestigationResponse, context: OpenContext): Promise<OpenOutcome | undefined> {
  if (context.signedIn !== true || context.readMe === undefined) return undefined;
  const { sourceId, sourceState } = read.investigation;
  const me = await context.readMe();
  if (!me.ok) return failedIn(sourceId, me.failure);
  // a removed source is not listed, and nothing is read from it
  if (sourceState === 'removed') return undefined;
  const listed = me.value.sources.find((source) => source.sourceId === sourceId);
  if (listsNoAccess(me.value, sourceId)) return failedIn(sourceId, SOURCE_UNCHECKED);
  return listed?.access !== read.access ? failedIn(sourceId, ACCESS_CHANGED) : undefined;
}

/**
 * For a person something is hidden from (an answer that may not be reused), the server read every item just before it answered: one that does not come back to the page's own read means what they may see
 * changed between the two, so both are discarded and nothing says an item is missing.
 */
const shortOf = (answer: InvestigationResponse, missing: boolean): ApiFailure | undefined => (missing && answer.reusable === false ? ACCESS_CHANGED : undefined);

/**
 * Shows again the work the server would not keep. What the session held of it is dropped and its items are read by reference, in the chunks of a restore and under the access the answer names: one that no longer
 * comes back is left out, since a node may have gained a hidden label since it was drawn. Until that read succeeds the work stays held. The draft sync keeps the stored draft, so the work is written again, and refused again, as before.
 */
async function showRefusedWork(client: ApiClient, state: ClientState, read: InvestigationResponse, work: Pick<InvestigationResponse['draft'], 'layout' | 'queryContext'>, context: OpenContext, signal: AbortSignal | undefined): Promise<OpenOutcome> {
  const { investigation, unmapped, access } = read;
  const draft = { ...read.draft, ...work };
  const mask = state.maskFor(investigation.sourceId);
  const restore = await readDraftItems(client, investigation.sourceId, mask, draft, unmapped, signal, { access });
  if (!restore.ok) return failedIn(investigation.sourceId, restore.failure);
  const refused = await refusedByRecord(read, context);
  if (refused !== undefined) return refused;
  if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
  state.conceal(investigation.id);
  state.forget(investigation.id, { keepConcealed: true });
  dropOutsideReads(state);
  const save: SaveState = read.save.state === 'saved' ? { kind: 'saved', at: read.save.savedAt } : { kind: 'unsaved' };
  const shown = show(state, investigation, access, restore.restored, context, mask, signal, save);
  if (shown.kind !== 'shown') return shown;
  applyPresentation(state, draft, restore.restored.nodes);
  draftSyncOf(state, client).restoreRefused(investigation.id, read.draft, draft.queryContext.filters, read.basis);
  accessNoticesOf(state).set(read.accessChanged === true ? investigation.id : undefined);
  return shown;
}

/**
 * Shows the work that waited for another access on what was just read under it: the items this access answers, where and as the person left them, and then writes it. What it does not answer is left
 * out; what the stored draft holds and the read did not give back stays in the draft, as after any open.
 */
async function showWaitingWork(client: ApiClient, state: ClientState, read: InvestigationResponse, work: DraftWriteRequest, context: OpenContext, signal: AbortSignal | undefined): Promise<OpenOutcome> {
  const { investigation, unmapped, access } = read;
  const draft = { ...read.draft, layout: work.layout, queryContext: work.queryContext, notes: work.notes };
  const mask = state.maskFor(investigation.sourceId);
  const restore = await readDraftItems(client, investigation.sourceId, mask, draft, unmapped, signal, { access });
  if (!restore.ok) return failedIn(investigation.sourceId, restore.failure);
  const { nodes, edges } = restore.restored;
  const storedNodes = new Set(read.draft.layout.nodes.map(nodeEntryIdentity));
  const storedEdges = new Set(read.draft.queryContext.loaded.edges.map(edgeIdentity));
  const kept: KeptItems = { nodes: restore.restored.kept.nodes.filter((node) => storedNodes.has(nodeEntryIdentity(node))), edges: restore.restored.kept.edges.filter((edge) => storedEdges.has(edgeIdentity(edge))) };
  const short = shortOf(read, kept.nodes.length + kept.edges.length > 0);
  if (short !== undefined) return failedIn(investigation.sourceId, short);
  const refused = await refusedByRecord(read, context);
  if (refused !== undefined) return refused;
  const save: SaveState = read.save.state === 'saved' ? { kind: 'saved', at: read.save.savedAt } : { kind: 'unsaved' };
  const shown = show(state, investigation, access, { nodes, edges }, context, mask, signal, save);
  if (shown.kind !== 'shown') return shown;
  applyPresentation(state, draft, nodes);
  const sync = draftSyncOf(state, client);
  adoptDraft(state, sync, read, { notes: draft.notes, kept, filters: draft.queryContext.filters, carried: carriedOf(draft, state.presentation.view.getState().layout, LAYOUTS.some((candidate) => candidate.id === draft.layout.layout)) }, context.viewOnly === true);
  sync.writeWaiting(investigation.id);
  return kept.nodes.length + kept.edges.length > 0 ? { ...shown, someMissing: true } : shown;
}

/**
 * Opens an investigation by its ID. Where the access changed while it was read, everything read is discarded and it is opened once more; a second change is the failure.
 */
export async function openById(client: ApiClient, state: ClientState, id: string, context: OpenContext, signal?: AbortSignal): Promise<OpenOutcome> {
  const outcome = await openOnce(client, state, id, context, signal);
  return outcome.kind === 'failed' && outcome.failure === ACCESS_CHANGED && signal?.aborted !== true ? openOnce(client, state, id, context, signal) : outcome;
}

const NO_ITEMS = { nodes: [], edges: [] } as const;

/**
 * Shows what an answer says of an investigation: the items of its draft, read from the source, or, for a source that changed, the saved layout. Another person's investigation shows none of the saved
 * layout: its canvas is empty.
 */
async function showRead(client: ApiClient, state: ClientState, read: InvestigationResponse, context: OpenContext, signal?: AbortSignal): Promise<OpenOutcome> {
  const { investigation, draft, unmapped, access } = read;
  const save: SaveState = read.save.state === 'saved' ? { kind: 'saved', at: read.save.savedAt } : { kind: 'unsaved' };
  if (investigation.sourceState !== 'available') return (await refusedByRecord(read, context)) ?? (context.oversight === true ? show(state, investigation, access, NO_ITEMS, context, state.maskFor(investigation.sourceId), signal, save) : openSavedLayout(state, read, save, context, signal));
  // none where the person is not answered the entity the investigation started from
  const start = investigation.startingEntity;
  const sync = draftSyncOf(state, client);
  const mask = state.maskFor(investigation.sourceId);
  if (start !== null && isOpeningDraft(draft, start) && !isUnmappedStart(unmapped, start)) {
    const entity = await client.getEntity({ sourceId: investigation.sourceId, entityType: start.entityType, stableId: start.stableId }, { mask }, signal);
    if (!entity.ok) return failedIn(investigation.sourceId, shortOf(read, entity.failure.code === 'NOT_FOUND') ?? entity.failure);
    if (entity.value.ref.sourceId !== investigation.sourceId) return mismatchIn(investigation.sourceId);
    if (entity.access !== access) return failedIn(investigation.sourceId, ACCESS_CHANGED);
    const refused = await refusedByRecord(read, context);
    if (refused !== undefined) return refused;
    const shown = show(state, investigation, access, { nodes: [entity.value], edges: [] }, context, mask, signal, save);
    if (shown.kind === 'shown') adoptDraft(state, sync, read, { notes: draft.notes }, context.viewOnly === true);
    return shown;
  }
  const restore = await readDraftItems(client, investigation.sourceId, mask, draft, unmapped, signal, { access });
  if (!restore.ok) return failedIn(investigation.sourceId, restore.failure);
  const short = shortOf(read, restore.restored.someMissing);
  if (short !== undefined) return failedIn(investigation.sourceId, short);
  const refused = await refusedByRecord(read, context);
  if (refused !== undefined) return refused;
  const { nodes, edges, kept, someMissing } = restore.restored;
  const shown = show(state, investigation, access, { nodes, edges }, context, mask, signal, save);
  if (shown.kind !== 'shown') return shown;
  if (shown.activation === 'fresh') applyPresentation(state, draft, nodes);
  adoptDraft(state, sync, read, { notes: draft.notes, kept, filters: draft.queryContext.filters, carried: carriedOf(draft, state.presentation.view.getState().layout, LAYOUTS.some((candidate) => candidate.id === draft.layout.layout)) }, context.viewOnly === true);
  return someMissing ? { ...shown, someMissing: true } : shown;
}

/** One opening by ID: shows what the session holds (for a signed-in person, once the server has answered for it, and dropped when it answers that there is no such investigation), else reads the investigation and, when its source is as it was, the items of its draft: its first entity when the draft is no more than that, otherwise every item the draft names, in bounded calls. */
async function openOnce(client: ApiClient, state: ClientState, id: string, context: OpenContext, signal?: AbortSignal): Promise<OpenOutcome> {
  // where the record already names other access than what is shown was read under, the workspace covers it: it stays in place until the new read replaces it, so that what the person typed over it stays
  const covered = context.signedIn === true && state.investigation.getState().id === id && accessMoved(state);
  // nothing of a signed-in person's investigation is on screen while the server is asked
  if (context.signedIn === true) {
    state.conceal(id);
    // put straight back, which sends what waited to be written as taking it off does, with no frame that shows neither
    if (covered) state.resume(id);
    // what waited to be written is written before the server is asked, so that the answer holds it and nothing is dropped unwritten
    const unwritten = await draftSyncOf(state, client).written(id);
    if (unwritten !== undefined) return (await uncheckedOutcome(state, id, context, signal)) ?? { kind: 'failed', failure: unwritten };
  }
  if (state.investigation.getState().id !== id && !(await draftSyncOf(state, client).settle(signal))) return { kind: 'held' };
  if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
  if (context.signedIn !== true) {
    const held = resumeHeld(state, id, signal);
    if (held !== undefined) return held;
  }
  const presence = savedListPresenceOf(state);
  const started = presence.readStarted();
  const read = await client.getInvestigation(id, signal);
  if (!read.ok) {
    const unchecked = await uncheckedOutcome(state, id, context, signal);
    if (unchecked !== undefined) return unchecked;
    if (read.failure.code === 'NOT_FOUND') {
      draftSyncOf(state, client).discard(id);
      state.forget(id);
    }
    return { kind: 'failed', failure: read.failure };
  }
  presence.fromRead(id, read.value.savedCheckedList, started);
  const { investigation, draft, unmapped, access, reusable } = read.value;
  // work the server would not keep is nowhere else: where the server answers the same access and the same read it was drawn from, it is shown again, read anew
  const work = context.signedIn !== true || access === undefined || investigation.sourceState !== 'available' ? undefined : draftSyncOf(state, client).refusedWork(id, access, read.value.basis, showsNothing(draft));
  if (work !== undefined) return showRefusedWork(client, state, read.value, work, context, signal);
  const showAnswer = (answering: OpenContext): Promise<OpenOutcome> => {
    // work made under another access goes with the answer only where it can still be written
    const waited = context.signedIn === true && investigation.sourceState === 'available' && investigation.status === 'open' && context.viewOnly !== true ? draftSyncOf(state, client).waitingWork(id) : undefined;
    return waited === undefined ? showRead(client, state, read.value, answering, signal) : showWaitingWork(client, state, read.value, waited, answering, signal);
  };
  if (context.signedIn === true && state.holds(id)) {
    // what is held was read under the access it was opened with: under another, or where a type is hidden, it is dropped and the investigation opens as new
    if (reusable !== true || access === undefined || state.accessOf(id) !== access) {
      // under other access what is not saved of it is held apart, and put back on what that access shows
      if (covered || state.accessOf(id) !== access) draftSyncOf(state, client).keepForNewAccess(id);
      const drop = (): void => {
        // the draft goes first, so that taking the investigation off sends nothing of it
        draftSyncOf(state, client).discard(id, { keepWaiting: true });
        state.conceal(id);
        state.forget(id, { keepConcealed: true });
        dropOutsideReads(state);
      };
      if (covered) return showAnswer({ ...context, replacing: drop });
      drop();
    } else {
      const refused = await refusedByRecord(read.value, context);
      if (refused !== undefined) return refused;
      const held = resumeHeld(state, id, signal);
      // what the banner says is this answer's, not an earlier open's
      if (held?.kind === 'shown') accessNoticesOf(state).set(read.value.accessChanged === true ? investigation.id : undefined);
      if (held !== undefined) return held;
    }
  }
  return showAnswer(context);
}

/** No AI panel left open over one's own work stays open over another person's. */
function closeAiPanels(state: ClientState): void {
  state.presentation.setAskOpen(false);
  state.presentation.setAssistantOpen(false);
  state.presentation.setSummaryOpen(false);
  state.presentation.setAgentOpen(false);
  state.presentation.closeScreening();
}

/** Whether what is on screen is the person's own work, which nothing done for an oversight open may drop. */
export function ownWorkShown(state: ClientState): boolean {
  const { record } = state.investigation.getState();
  return record !== null && record.oversight !== true;
}

/**
 * Another person's investigation, for an Administrator: read from the oversight route on every showing, which records it. Nothing the session holds under its ID is shown again, and nothing of it is
 * written. Where the access changed while it was read it is read once more, as an open by ID is.
 */
export async function openOversight(client: ApiClient, state: ClientState, id: string, context: OpenContext, signal?: AbortSignal): Promise<OpenOutcome> {
  const dropHeld = (): void => {
    draftSyncOf(state, client).discard(id);
    state.forget(id);
  };
  const reading = async (): Promise<OpenOutcome> => {
    // one's own work under this ID stays until the answer: the server refuses this route for it, and what is held may be the only copy
    if (state.holdsOversight(id)) dropHeld();
    if (!(await draftSyncOf(state, client).settle(signal))) return { kind: 'held' };
    if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
    const answer = await client.readOversight(id, signal);
    if (!answer.ok) return { kind: 'failed', failure: answer.failure };
    dropHeld();
    const { investigation, layout, queryContext, unmapped, mappingChange, access, reusable } = answer.value;
    const { owner: _owner, access: _kind, ...rest } = investigation;
    // the answer holds no version, note or view: what stands for them is never written
    const read: InvestigationResponse = { investigation: { ...rest, version: 1 }, draft: { layout, queryContext, notes: '', version: 1, basedOnViewId: null }, save: { state: 'unsaved', savedAt: null }, ...(unmapped === undefined ? {} : { unmapped }), ...(mappingChange === undefined ? {} : { mappingChange }), ...(access === undefined ? {} : { access }), ...(reusable === undefined ? {} : { reusable }) };
    return showRead(client, state, read, { ...context, viewOnly: true, oversight: true }, signal);
  };
  const outcome = await reading();
  return outcome.kind === 'failed' && outcome.failure === ACCESS_CHANGED && signal?.aborted !== true ? reading() : outcome;
}

/** What opens an entity: its reference as the API returned it, or a raw value to resolve; the mask comes from the context. */
export type OpenEntityRequest = Omit<ReferenceOpenRequest, 'mask'> | Omit<ValueOpenRequest, 'mask'>;

export type OpenEntityOutcome = OpenOutcome & { readonly created?: boolean };

async function openUnsaved(client: ApiClient, state: ClientState, request: OpenEntityRequest, context: OpenContext, signal: AbortSignal | undefined): Promise<OpenEntityOutcome> {
  const { sourceId, entity, caseRef } = request;
  if (entity.sourceId !== sourceId) return mismatchIn(sourceId);
  const mask = state.maskFor(sourceId);
  const asked = { sourceId, mask };
  const read = await client.lookupEntity('value' in entity ? { ...asked, value: { entityType: entity.entityType, value: entity.value } } : { ...asked, ref: { entityType: entity.entityType, stableId: entity.stableId } }, signal);
  if (!read.ok) return failedIn(sourceId, read.failure);
  if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
  const node = read.value;
  const key = openedKey(sourceId, context.principalId, 'unsaved', mask);
  try {
    state.showUnsaved(
      { sourceId, record: { title: '', caseRef: caseRef ?? null, status: 'open', readOnly: true, viewOnly: true, canDelete: false, sourceState: 'available', startingEntity: { entityType: node.ref.entityType, stableId: node.ref.stableId }, version: 0, save: { kind: 'unsaved' } }, resultKeys: [key], nodeRefs: [node.ref], edgeRefs: [] },
      [{ key, result: { sourceId, nodes: [node], edges: [] } }],
    );
    return { kind: 'shown', id: null, activation: 'fresh' };
  } catch (error) {
    if (error instanceof StateError) return error.code === 'MASK_CHANGED' ? { kind: 'failed', failure: { code: 'ABORTED' } } : mismatchIn(sourceId);
    throw error;
  }
}

/** Opens an entity as an investigation: the entity the answer carries is shown, so the page that follows reads nothing. A person who can save nothing is shown the entity unsaved. */
export async function openEntity(client: ApiClient, state: ClientState, request: OpenEntityRequest, context: OpenContext, signal?: AbortSignal): Promise<OpenEntityOutcome> {
  if (!(await draftSyncOf(state, client).settle(signal))) return { kind: 'held' };
  if (signal?.aborted === true) return { kind: 'failed', failure: { code: 'ABORTED' } };
  if (context.viewOnly === true) return openUnsaved(client, state, request, context, signal);
  const started = savedListPresenceOf(state).readStarted();
  const mask = state.maskFor(request.sourceId);
  const answer = await client.openInvestigation({ ...request, mask }, signal);
  if (!answer.ok) return failedIn(request.sourceId, answer.failure);
  const body = answer.value;
  if (body.investigation.sourceId !== request.sourceId) return mismatchIn(request.sourceId);
  if ('entity' in body && body.entity.ref.sourceId !== body.investigation.sourceId) return mismatchIn(request.sourceId);
  // an investigation whose source changed is shown from its saved layout, as when it is opened by its ID
  if (!('entity' in body)) return { ...(await openById(client, state, body.investigation.id, context, signal)), created: false };
  // an investigation that was resumed has a draft of its own, which is restored whole; one that was just made holds its first entity only
  if (!body.created) return { ...(await openById(client, state, body.investigation.id, context, signal)), created: false };
  const shown = show(state, body.investigation, body.access, { nodes: [body.entity], edges: [] }, context, mask, signal);
  if (shown.kind === 'shown') {
    // an investigation made just now has no saved checked list yet
    savedListPresenceOf(state).fromRead(body.investigation.id, false, started);
    draftSyncOf(state, client).adopt(body.investigation.id, { version: body.draft.version, notes: body.draft.notes, basedOnViewId: body.draft.basedOnViewId, ...(body.basis === undefined ? {} : { basis: body.basis }), ...(body.reusable === false ? { paced: true } : {}), writable: true });
  }
  return { ...shown, created: true };
}

export type ReplaceOutcome = { readonly kind: 'shown'; readonly someMissing: boolean } | { readonly kind: 'failed'; readonly failure: ApiFailure };

/**
 * Replaces the graph of the investigation shown with the items of the draft an open answer carries, read again through the gate, and adopts the draft as an open does, with the mapping banner and the rehash it may call for, so that autosave goes on from its version.
 * Nothing changes when a read fails.
 */
export async function replaceWithRead(client: ApiClient, state: ClientState, answer: InvestigationResponse, signal?: AbortSignal): Promise<ReplaceOutcome> {
  const { id, sourceId, record, resultKeys } = state.investigation.getState();
  const { draft, unmapped } = answer;
  const principalId = resultKeys[0]?.principalId;
  if (id === null || sourceId === null || record === null || principalId === undefined || answer.investigation.id !== id) return { kind: 'failed', failure: { code: 'SCHEMA_MISMATCH' } };
  const mask = state.mask.getState();
  const started = savedListPresenceOf(state).readStarted();
  const read = await readDraftItems(client, sourceId, mask, draft, unmapped, signal, { access: answer.access });
  if (!read.ok) return { kind: 'failed', failure: read.failure };
  const short = shortOf(answer, read.restored.someMissing);
  if (short !== undefined) return { kind: 'failed', failure: short };
  // another investigation may have taken the place of this one while it was read
  if (state.investigation.getState().id !== id) return { kind: 'failed', failure: { code: 'ABORTED' } };
  const { nodes, edges, kept, someMissing } = read.restored;
  const key = openedKey(sourceId, principalId, id, mask, answer.access);
  const save: SaveState = answer.save.state === 'saved' ? { kind: 'saved', at: answer.save.savedAt } : { kind: 'unsaved' };
  try {
    state.replace({ ...(answer.access === undefined ? {} : { access: answer.access }), id, sourceId, record: { ...record, title: answer.investigation.title, status: answer.investigation.status, readOnly: readOnlyOf(answer.investigation.status, answer.investigation.sourceState) || record.viewOnly === true, sourceState: answer.investigation.sourceState, version: answer.investigation.version, save }, resultKeys: [key], nodeRefs: nodes.map((node) => node.ref), edgeRefs: edges.map((edge) => edge.ref) }, [{ key, result: { sourceId, nodes: [...nodes], edges: [...edges] } }]);
  } catch (error) {
    if (error instanceof StateError) return { kind: 'failed', failure: { code: error.code === 'MASK_CHANGED' ? 'ABORTED' : 'SCHEMA_MISMATCH' } };
    throw error;
  }
  if (answer.savedCheckedList !== undefined) savedListPresenceOf(state).fromRead(id, answer.savedCheckedList, started);
  applyPresentation(state, draft, nodes);
  // the drawing that stays mounted has no new graph to fit itself to, so a draft that holds no viewport asks for the view to be fitted
  if (draft.layout.viewport === undefined) state.presentation.applyLayout(new Map());
  adoptDraft(state, draftSyncOf(state, client), answer, { notes: draft.notes, kept, filters: draft.queryContext.filters, carried: carriedOf(draft, state.presentation.view.getState().layout, LAYOUTS.some((candidate) => candidate.id === draft.layout.layout)) }, record.viewOnly === true);
  return { kind: 'shown', someMissing };
}
