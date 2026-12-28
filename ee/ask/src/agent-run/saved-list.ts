import { z } from 'zod';
import {
  COMMUNITY_POLICY_VERSION,
  ExtensionRefusal,
  readViewKeys,
  runShortIdOf,
  SAVED_CHECKED_LIST_RUN_STATES,
  savedCheckedListParamsSchema,
  savedCheckedListQuerySchema,
  savedCheckedListResponseSchema,
  saveCheckedListRequestSchema,
  saveCheckedListResponseSchema,
  type AuditEvent,
  type AuditSink,
  type ExtensionRequest,
  type ExtensionRoute,
  type SaveCheckedListResponse,
  type SavedCheckedListDocument,
  type SavedCheckedListResponse,
  type SavedListAuditDetail,
  withheldByPolicy,
  sourceVersionNow,
} from '@neburyx/contracts';
import { storeThreadDelivery } from '../assistant/thread-delivery.js';
import { checkedListOf, savedListOf, withoutPatternChecks, type SavedListDisplay } from './checked-list.js';
import { consideredPatterns, PLAN_CONSTANTS, unmappedChecksOf, widenScopeOf } from '../agent/plan.js';
import { hidesTypes, narrowedFrom, seesRunPatterns, shownLabel } from './status.js';
import { recordedMappingVersion, type RunRow } from './model.js';
import type { RunRecordAnswer } from './record.js';
import { codeOf, listKeysNow } from './list-access.js';
import type { AgentRunStore } from './run-store.js';
import type { HeldInvestigation, SavedListStore, SavedListTransaction } from './saved-list-store.js';
import { recordLostAccess, requireListGrant } from './lost-access.js';

export const CHECKED_LIST_SAVE_ACTION = 'checked-list.save';
export const CHECKED_LIST_SAVE_REFUSED_ACTION = 'checked-list.save.refused';

type RefusalReason = Extract<SavedListAuditDetail, { readonly phase: 'refused' }>['reason'];

/** A refusal of a save, with the reason its queued event records; a source that changed is the host's own answer, passed on as it came. */
class SaveRefused extends Error {
  constructor(
    readonly reason: RefusalReason,
    readonly answer: unknown,
    /** Refused because of the person's access; a reference no longer readable and a changed source are of access by their reason. */
    readonly ofAccess = reason === 'record-no-longer-valid' || reason === 'source-changed',
  ) {
    super(reason);
  }
}

const refusalOf = (reason: Exclude<RefusalReason, 'source-changed' | 'already-saved'>): SaveRefused =>
  new SaveRefused(reason, reason === 'not-found' ? new ExtensionRefusal({ code: 'NOT_FOUND' }) : new ExtensionRefusal({ code: 'CONFLICT', reason }));

/** The save of a person with no grant on the source: the one not found, recorded as denied. */
const notGranted = (): SaveRefused => new SaveRefused('not-found', new ExtensionRefusal({ code: 'NOT_FOUND' }), true);

const AUDIT_UNAVAILABLE = (): ExtensionRefusal => new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });

/** The host's refusal of an investigation whose source was re-pointed or is no longer configured. */
const sourceChangedSchema = z.object({ code: z.literal('CONFLICT'), details: z.object({ reason: z.literal('source-changed') }) });

export interface SaveCheckedListOptions {
  /** The run rows, to tell a run still going from one that is not found. */
  readonly runs: Pick<AgentRunStore, 'get'>;
  /** The record's accessor in its strict, all-or-nothing form: any binding that changed is one identical answer. */
  readonly readRecord: (request: ExtensionRequest, investigationId: string, runId: string) => Promise<RunRecordAnswer>;
  readonly lists: Omit<SavedListStore, 'readShown' | 'close'>;
  /** The application's durable audit writer; absent, nothing is saved. */
  readonly durable: () => AuditSink | undefined;
  readonly newId: () => string;
  readonly now?: () => Date;
}

/** The investigation the save is for, the person's and open: a deleted or unknown one is not found, a closed or archived one is read-only. */
function openInvestigation(held: HeldInvestigation | undefined): HeldInvestigation {
  if (held === undefined) throw refusalOf('not-found');
  if (held.status !== 'open') throw refusalOf('investigation-read-only');
  return held;
}

/** Whether the host's check of an investigation answered that it is not the person's, is deleted or is for another source. */
const isNotFound = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && error.code === 'NOT_FOUND';

/** The source of the investigation as it left it, asked of the host before anything is read: a re-pointed or removed source is the host's own refusal, not found is not found, and any other failure is thrown as it came. */
async function sourceUnchanged(request: ExtensionRequest, investigationId: string, sourceId: string): Promise<void> {
  const check = request.investigationReadable;
  // every host of the agent's routes gives the check; one that does not is wired wrong, and nothing is saved
  if (check === undefined) throw new Error('the request has no check of the investigation');
  try {
    await check(investigationId, sourceId);
  } catch (error) {
    if (sourceChangedSchema.safeParse(error).success) throw new SaveRefused('source-changed', error);
    if (isNotFound(error)) throw refusalOf('not-found');
    throw error;
  }
}

/** The run's record, or the refusal of a run that is not the person's, still going, ended without a record, or bound to what has changed. */
async function recordOf(options: SaveCheckedListOptions, request: ExtensionRequest, investigationId: string, runId: string): Promise<RunRow> {
  const row = await options.runs.get(runId);
  if (row !== undefined && row.userId === request.principalId && row.investigationId === investigationId && (row.state === 'running' || row.state === 'waiting')) throw refusalOf('run-not-ended');
  const record = await options.readRecord(request, investigationId, runId);
  if (!record.ok) throw refusalOf(record.code === 'NOT_FOUND' ? 'not-found' : 'record-no-longer-valid');
  return record.row;
}

/** The list built from the record at the click, each check with the distinct keys of its calls. */
function listOf(request: ExtensionRequest, row: RunRow): { readonly list: ReturnType<typeof checkedListOf>; readonly keys: ReadonlyMap<string, readonly string[]> } {
  const patterns = request.packPatterns?.(row.sourceId);
  const labels = patterns !== undefined && patterns.version === row.patternListVersion ? patterns.patterns.map((pattern) => pattern.label) : undefined;
  const keys = new Map<string, readonly string[]>();
  const list = checkedListOf(row, labels, { collect: (checkId, held) => keys.set(checkId, held) });
  return { list, keys };
}

/** The document of a list: the references of every check once, in order, each check naming its own by position. */
function documentOf(built: ReturnType<typeof listOf>, row: RunRow, held: HeldInvestigation, request: ExtensionRequest, listId: string, savedAt: string): SavedCheckedListDocument {
  const references: string[] = [];
  const at = new Map<string, number>();
  const items = built.list.items.map((check) => {
    const refs = (built.keys.get(check.checkId) ?? []).map((key) => {
      const known = at.get(key);
      if (known !== undefined) return known;
      at.set(key, references.length);
      references.push(key);
      return references.length - 1;
    });
    return { check, refs };
  });
  const { list } = built;
  const runState = SAVED_CHECKED_LIST_RUN_STATES.find((state) => state === row.state);
  // the record's accessor answers only a run that ended with a result
  if (runState === undefined) throw refusalOf('not-found');
  return {
    listId,
    savedBy: request.principalId,
    savedAt,
    runId: row.id,
    runShortId: runShortIdOf(row.id),
    sourceId: row.sourceId,
    bindings: { policyVersion: row.policyVersion, mask: row.mask, mappingVersion: row.mappingVersion, planVersion: row.planVersion, sourceIdentity: held.sourceIdentity },
    runState,
    ...(list.resultKind === undefined || list.limit === undefined ? {} : { resultKind: list.resultKind, limit: list.limit }),
    references,
    items,
  };
}

/** Whether the run's row, read again in the transaction, is still bound to what the record was read under. */
const sameBindings = (row: RunRow, now: Awaited<ReturnType<SavedListTransaction['runBindings']>>): boolean =>
  now !== undefined && now.policyVersion === row.policyVersion && now.mask === row.mask && now.mappingVersion === row.mappingVersion && now.planVersion === row.planVersion;

const checksOf = (document: SavedCheckedListDocument): Extract<SavedListAuditDetail, { readonly phase: 'saved' }>['checks'] => {
  const count = (state: string): number => document.items.filter((item) => item.check.state === state).length;
  return { completed: count('completed'), partial: count('partial'), failed: count('failed'), 'not-run': count('not-run') };
};

/**
 * `POST /v1/investigations/{id}/checked-lists`: saves the checked list of one of the person's runs that ended with a result, built by the server from the run's record at the click. The body names the run and nothing else. In this order:
 * the person must hold the grant of the source; the investigation must be theirs and open, its source as it was and the run's record valid under every binding; the record's references are read again through the gate for the person, before
 * anything is locked, and one they may no longer read refuses the save. Then, in one transaction, the investigation's row is held, its status and the run's bindings are checked again, the person's earlier list is replaced and the durable event is written: a list is stored
 * if and only if its event is. A refusal writes one queued event with its reason.
 */
export function createSaveCheckedListRoute(options: SaveCheckedListOptions): ExtensionRoute {
  const now = options.now ?? (() => new Date());
  return {
    method: 'POST',
    url: '/v1/investigations/:id/checked-lists',
    refusalAction: 'checked-list.save',
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    params: savedCheckedListParamsSchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    requestSchema: saveCheckedListRequestSchema,
    responseSchema: saveCheckedListResponseSchema,
    successStatus: 201,
    async handler(request: ExtensionRequest): Promise<SaveCheckedListResponse> {
      const bound = request.investigation;
      if (bound === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const { runId } = saveCheckedListRequestSchema.parse(request.body);
      const event = (action: string, result: AuditEvent['result'], detail: SavedListAuditDetail): AuditEvent => ({
        actorId: request.principalId,
        actorRole: request.principalRole,
        action,
        result,
        sourceId: bound.sourceId,
        investigationId: bound.id,
        traceId: request.traceId,
        detail: { savedList: detail },
      });
      try {
        if (request.sourceGranted === undefined) throw new Error('the request cannot tell whether the source is granted');
        if (!(await request.sourceGranted(bound.sourceId))) throw notGranted();
        const before = openInvestigation(await options.lists.readInvestigation(bound.id, request.principalId));
        await sourceUnchanged(request, bound.id, bound.sourceId);
        const row = await recordOf(options, request, bound.id, runId);
        const built = listOf(request, row);
        const keys = [...new Set([...built.keys.values()].flat())];
        const checked = await listKeysNow(request, { investigationId: bound.id, sourceId: row.sourceId, mask: row.mask, policyVersion: row.policyVersion }, keys);
        // a list is never saved with a reference dropped: it must be what the person saw
        if (checked === 'source-changed' || keys.some((key) => !checked.readable.has(key))) {
          // a reference lost with the person's access is answered as that change
          await request.confirmPerson?.();
          throw refusalOf('record-no-longer-valid');
        }
        return await options.lists.transaction(async (work) => {
          const held = openInvestigation(await work.holdInvestigation(bound.id, request.principalId));
          // a source re-pointed while the references were read: what was read is no longer what the investigation shows
          if (held.sourceIdentity !== before.sourceIdentity || !sameBindings(row, await work.runBindings(row.id))) throw refusalOf('record-no-longer-valid');
          const own = await work.findOwn(bound.id, request.principalId);
          if (own !== undefined && own.runId === row.id)
            throw new SaveRefused('already-saved', new ExtensionRefusal({ code: 'CONFLICT', reason: 'already-saved', savedListId: own.listId, savedAt: own.savedAt }));
          const document = documentOf(built, row, held, request, options.newId(), now().toISOString());
          // the person is read again after the wait for the row and right before the write, so that a refusal stores neither the list nor its event
          await request.confirmBeforeKeeping?.();
          const { replaced } = await work.replaceOwn(bound.id, document);
          const writer = options.durable();
          if (writer === undefined) throw AUDIT_UNAVAILABLE();
          const { bindings } = document;
          const saved: SavedListAuditDetail = {
            phase: 'saved',
            listId: document.listId,
            runId: row.id,
            ...(replaced === undefined ? {} : { replaced }),
            versions: { policy: bindings.policyVersion, mask: bindings.mask, mapping: recordedMappingVersion(request, bindings.mappingVersion), plan: bindings.planVersion },
            checks: checksOf(document),
          };
          const transaction = work.audit;
          try {
            await writer.record(event(CHECKED_LIST_SAVE_ACTION, 'success', saved), { transaction });
          } catch {
            throw AUDIT_UNAVAILABLE();
          }
          return { listId: document.listId, savedAt: document.savedAt, runShortId: document.runShortId };
        });
      } catch (error) {
        if (!(error instanceof SaveRefused)) throw error;
        const refusalAudit = request.audit;
        const result = error.ofAccess ? 'denied' : 'refused';
        const refused = event(CHECKED_LIST_SAVE_REFUSED_ACTION, result, { phase: 'refused', reason: error.reason });
        refusalAudit.record(refused).catch(() => refusalAudit.failed?.(refused));
        throw error.answer;
      }
    },
  };
}

export interface ShowSavedListOptions {
  readonly lists: Pick<SavedListStore, 'readShown'>;
  /** The plan version the server runs now: the configured plan's, or the plan it ships when the agent is not configured. */
  readonly planVersion: () => string;
  readonly durable: () => AuditSink | undefined;
}

const CHECKED_LIST_READ_ACTION = 'checked-list.read';

/** The gate could not answer, other than with a refusal of its own: the one stable answer, and no part of the list. */
const UNREADABLE = (): ExtensionRefusal => new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });

/**
 * The request with each chunk's read of the gate tried once more, that chunk alone, when the source could not be reached or the read failed with no answer. A refusal (the audit not written, the rate spent, access lost, the source
 * changed) is never read again: it is answered as it is.
 */
function withChunkRetried(request: ExtensionRequest): ExtensionRequest {
  const read = request.readElements;
  if (read === undefined) return request;
  return {
    ...request,
    readElements: async (scope, refs) => {
      try {
        return await read(scope, refs);
      } catch (error) {
        const code = codeOf(error);
        if (code !== undefined && code !== 'SOURCE_UNAVAILABLE') throw error;
        return await read(scope, refs);
      }
    },
  };
}

/**
 * Refuses the list where what is hidden of the source is no longer what the request's catalogs hid as it began: those choose the checks and the pattern names it shows, and a type hidden since would be named.
 */
async function requireHiddenAsBegan(request: ExtensionRequest, sourceId: string): Promise<void> {
  if (request.hiddenTypesNow === undefined) return;
  const [began, now] = [request.hiddenTypes?.(sourceId), await request.hiddenTypesNow(sourceId)];
  if (narrowedFrom(began, now) || narrowedFrom(now, began)) throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
}

/** The patterns a run of theirs would list, where the run's list is not theirs; none where the mapping, which defines the patterns, changed since the run, or the run's checks name no list. */
function ownPatterns(request: ExtensionRequest, sourceId: string, run: { readonly patternListVersion: string | undefined; readonly mappingVersion: string }): NonNullable<SavedListDisplay['narrowed']>['patterns'] {
  const own = request.packPatterns?.(sourceId);
  if (own === undefined || own.patterns.length === 0 || run.patternListVersion === undefined || request.mappingVersion?.(sourceId) !== run.mappingVersion) return undefined;
  const considered = consideredPatterns(own.patterns, PLAN_CONSTANTS);
  return { version: own.version, labels: own.patterns.slice(0, considered).map((pattern) => shownLabel(pattern.label)), past: own.patterns.length - considered };
}

/** What of the plan is theirs to be told of now, by the catalogs a run of theirs would be planned from and what they may see of the selection the saved run read. */
function planSeenBy(request: ExtensionRequest, sourceId: string, document: SavedCheckedListDocument): NonNullable<SavedListDisplay['narrowed']> {
  const patterns = request.packPatterns?.(sourceId).patterns ?? [];
  const roles = request.analysisRoles?.(sourceId);
  // the day decides only the windows of the widening, never whether it has anything to go along
  const widen = widenScopeOf(roles, request.typeDescriptions?.(sourceId), request.relationshipEnds?.(sourceId), patterns, new Date().toISOString().slice(0, 10));
  const typeOf = (key: string): string | undefined => {
    const read = readViewKeys([key], sourceId);
    return read.ok ? read.refs.entities[0]?.entityType : undefined;
  };
  const hidden = new Set(request.hiddenTypes?.(sourceId)?.entityTypes);
  const selected = document.items.find(({ check }) => check.checkId === 'read-selection')?.refs.flatMap((at) => document.references[at] ?? []).filter((key) => typeOf(key) !== undefined) ?? [];
  const selection = selected.filter((key) => !hidden.has(typeOf(key) ?? ''));
  return { unmapped: unmappedChecksOf(roles, widen, selection, sourceId), unanchored: selection.length === 0 && selected.length > 0 };
}

/** How the saved list may be shown now: stale when the source changed or the policy or mapping it was saved under is no longer the source's; else current, with the references the gate returns to the reader under their mask now. */
async function displayOf(request: ExtensionRequest, document: SavedCheckedListDocument, investigationId: string, sourceId: string, mask: boolean): Promise<SavedListDisplay> {
  const check = request.investigationReadable;
  // every host of the extension's routes gives the check; one that does not is wired wrong, and nothing is shown
  if (check === undefined || request.policyVersion === undefined || request.mappingVersion === undefined) throw new Error("the request has no check of the investigation or of its source's versions");
  try {
    await check(investigationId, sourceId);
  } catch (error) {
    // a source re-pointed or removed is never read: what the list references may be another database's
    if (sourceChangedSchema.safeParse(error).success) return { bindings: 'stale' };
    if (isNotFound(error)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
    throw error;
  }
  const { bindings } = document;
  if (document.sourceId !== sourceId || (await sourceVersionNow(request, sourceId)) !== bindings.policyVersion || request.mappingVersion(sourceId) !== bindings.mappingVersion) return { bindings: 'stale' };
  try {
    const checked = await listKeysNow(request, { sourceId, investigationId, mask, policyVersion: bindings.policyVersion }, document.references, withChunkRetried(request));
    return checked === 'source-changed' ? { bindings: 'stale' } : { bindings: 'current', ...checked };
  } catch (caught) {
    if (sourceChangedSchema.safeParse(caught).success) return { bindings: 'stale' };
    if (isNotFound(caught)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
    throw codeOf(caught) === undefined ? UNREADABLE() : caught;
  }
}

/**
 * `GET /v1/investigations/{id}/checked-list`: the saved checked list of an investigation the reader may open (the host's binding of the investigation, the one rule every route of an investigation follows): the reader's own, else the
 * investigation's newest, addressed by the investigation and never by a list's identifier, and only while the reader holds the grant of its source. Its saver is shown it whole; any other reader as `audience: other` allows. It is built from the stored document alone, so it stays readable when
 * the run's record has expired, the investigation is closed or the plan has changed; its references are read again through the gate for the reader under the mask they ask for now, and its figures follow what they may see. An
 * investigation the reader may not open, deleted, unknown or with no saved list is the one identical NOT_FOUND. It is mounted wherever the extension is loaded, whether or not the agent is available.
 */
export function createShowSavedListRoute(options: ShowSavedListOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/investigations/:id/checked-list',
    refusalAction: 'checked-list.read',
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    params: savedCheckedListParamsSchema,
    query: savedCheckedListQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: savedCheckedListResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<SavedCheckedListResponse> {
      const bound = request.investigation;
      if (bound === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      await requireListGrant(request, bound, CHECKED_LIST_READ_ACTION);
      const stored = await options.lists.readShown(bound.id, request.principalId);
      if (stored === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const lost = { action: CHECKED_LIST_READ_ACTION, investigationId: bound.id, resourceType: 'checked-list', resourceRef: stored.id };
      if (await withheldByPolicy(request, stored.document.bindings.mask)) {
        await recordLostAccess(request, bound.sourceId, lost, { madeMasked: stored.document.bindings.mask });
        throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      }
      const { document } = stored;
      const audience = document.savedBy === request.principalId ? 'saver' : 'other';
      const asked = savedCheckedListQuerySchema.parse(request.query ?? {}).mask;
      // a reader who asks for no masking is masked, never given the saver's choice; the saver gets the mask they saved under
      const mask = asked === undefined ? audience === 'other' || document.bindings.mask : asked === 'true';
      const display = await displayOf(request, document, bound.id, bound.sourceId, mask);
      // with a sign-in the grant is held, and a source removed or re-pointed is not a lost one; with none, a stale list of a source that can no longer be read is recorded
      if (display.bindings === 'stale' && (await sourceVersionNow(request, bound.sourceId)) === COMMUNITY_POLICY_VERSION) await recordLostAccess(request, bound.sourceId, lost, { stillShown: true });
      await requireHiddenAsBegan(request, bound.sourceId);
      // the pattern checks name the list that numbered them
      const run = { patternListVersion: document.items.map(({ check }) => check.version.patternList).find((version) => version !== undefined), mappingVersion: document.bindings.mappingVersion };
      const asRun = seesRunPatterns(request, bound.sourceId, run);
      const patterns = asRun ? undefined : ownPatterns(request, bound.sourceId, run);
      const narrowed = hidesTypes(request, bound.sourceId) ? { ...planSeenBy(request, bound.sourceId, document), patterns } : undefined;
      const built = savedListOf(document, { ...display, narrowed }, document.bindings.planVersion !== options.planVersion(), audience);
      const list = asRun || patterns !== undefined ? built : withoutPatternChecks(built);
      await storeThreadDelivery(options.durable, request, CHECKED_LIST_READ_ACTION, { id: bound.id, sourceId: bound.sourceId }, { resourceType: 'checked-list', resourceRef: stored.id, detail: { delivered: { items: list.items.length } } });
      return { savedAt: document.savedAt, ...(stored.saverName === '' ? {} : { saverName: stored.saverName }), runShortId: document.runShortId, list };
    },
  };
}
