import { AppError, detailsOf, RequestCancelled } from '../errors.js';
import { makeToken } from '../reference/token.js';
import { mapPositionReferences } from './cursor/references.js';
import { AdapterError } from '../sources/errors.js';
import { COMMUNITY_POLICY_VERSION, type AuditDetail, type PolicyDecision } from '@neburyx/contracts';
import { noteSourceOf } from '../identity/request-sources.js';
import { sourceDecisionOf } from '../identity/source-decision.js';
import { restrictionKeyOf, restrictionOf, type Restriction } from '../mapping/narrow.js';
import { keepingLimits } from '../mapping/limits-in-force.js';
import { holdDecision } from './one-decision.js';
import { viewChanged } from './planned-from.js';
import { isRevealed } from '../masking/reveal-permit.js';
import { faultsWhenUnanswered, personOfRead } from '../seams/work-person.js';
import { readAuditOf, type AuditEvent, type ReadRole } from '../seams/seams.js';
import { auditResultFor, FALLBACK_AUDIT_ACTION } from './audit.js';
import { authorizeRequest } from './authorize.js';
import { acquireLease, executeRead, releaseWhenClosed, type ExecuteDeps, type ExecuteResult, type SharedLease } from './execute.js';
import { gapOf, readIndexSnapshot, worstGapOf, type IndexGap } from './index-guard.js';
import { createSchemaReadReuse, type SchemaReadReuse } from './schema-read-reuse.js';
import { exhaustive } from './exhaustive.js';
import type { GateDeps } from './deps.js';
import { styledItems } from './style-rules.js';
import { boundItems, positionFitsBound } from './bound.js';
import { isSystemId, SYSTEM_PRINCIPAL } from './system-principal.js';
import { FILE_QUERY_ID, fileQueryAuditDetail, type FileQueryAuditDetail } from './file-query.js';
import type { FileQueryRequest, Gate, GateContext, IndexReader, IndexSnapshot, GatePage, GateRequest, GateStage, Params, SystemRunner, Template } from './types.js';
import { findTemplate, HELD_FIELD, namedStableIds, PAGE_FIELD, validateRequest, type Validated } from './validate.js';

/** The deps of one gate, and the schema reads its traces share. */
interface Runtime extends GateDeps {
  readonly schemaReads: SchemaReadReuse;
}

interface Progress {
  stage: GateStage;
  action: string;
  /** What the event adds to its detail besides the reason of a cancelled or timed-out read; set by a template that has something to say of its run (the file query), and by no other. */
  detail?: FileQueryAuditDetail;
  /** Set when the policy answered that it could not decide, so that the denial is not read as a lost right. */
  policyUnavailable?: true;
  /** Set when the read timed out and the page holds the rows it had streamed: the event's result is then `partial`. */
  partial?: boolean;
  /** The values and titles the bound step cut or left out, over the pages this read returned, and the limit that applied; absent when it cut none. */
  valuesCut?: { values: number; readonly limit: number };
  /** The events of the index reads this read made for itself, started and not awaited: their rows commit while the data read runs, and the read is released only when they and its own event are stored. */
  deferred?: Promise<void>[];
}

async function inStage<T>(deps: GateDeps, progress: Progress, stage: GateStage, work: () => T | Promise<T>): Promise<T> {
  progress.stage = stage;
  try {
    const value = await work();
    deps.observer?.stage(stage, 'ok');
    return value;
  } catch (error) {
    deps.observer?.stage(stage, 'failed');
    throw error;
  }
}

/** The person's decision on the source. A person who carries the system ID is refused without asking the policy. */
function decisionFor(deps: GateDeps, request: GateRequest): Promise<PolicyDecision> {
  if (isSystemId(request.principal.id)) return Promise.resolve({ allowed: false, reason: 'no-grant' });
  return sourceDecisionOf(deps.seams.policy, { principal: request.principal, sourceId: request.sourceId }, deps.declaredTypesOf);
}

/** What a read is executed with: the record of the type rules is asked through the same declared types as the decision on the source. */
const executeDepsOf = (deps: Runtime): ExecuteDeps => ({
  coordinator: deps.seams.coordinator,
  executor: deps.executor,
  clock: deps.clock,
  logger: deps.logger,
  confirmRules: async (sourceId) => deps.declaredTypesOf?.(sourceId).confirmRules?.(),
});

/** A request as the gate itself may make it: the schema listing it reads for a person's read is narrowed as that read is. */
type InternalRequest = GateRequest & { readonly narrowedBy?: Restriction | undefined };

/** What is hidden from this read: the person's restriction, none for a source diagnostic, whose findings describe the whole source, and for a system read the one the gate made it under. */
function restrictionFor(deps: GateDeps, request: InternalRequest, system: boolean, decision: PolicyDecision | undefined): Restriction | undefined {
  if (system) return request.narrowedBy;
  return deps.catalog.find(request.templateId)?.scope === 'system' ? undefined : restrictionOf(decision);
}

/** A source refused altogether is left to the authorize stage, which answers it as one that is not there. */
function refuseAnotherView(request: GateRequest, context: GateContext): void {
  if (context.refused === true) return;
  if (!context.system) holdDecision(context.sourceId, context);
  if (request.plannedFrom === undefined) return;
  if (viewChanged(request.plannedFrom, context)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
}

async function resolveContext(deps: GateDeps, request: InternalRequest, system: boolean, role: ReadRole, progress: Progress): Promise<GateContext> {
  const configured = deps.budgetsFor(request.sourceId);
  const principal = system ? request.principal : await personOfRead(request.principal);
  // decided before the validate stage, which refuses a request that could use a masked property as an oracle
  const decision = system ? undefined : await decisionFor(deps, { ...request, principal });
  if (faultsWhenUnanswered(request.unanswered) && decision?.allowed === false && decision.reason === 'policy-unavailable') throw new AppError('INTERNAL_ERROR');
  if (decision?.allowed === false && decision.reason === 'policy-unavailable') progress.policyUnavailable = true;
  if (decision?.allowed === true) noteSourceOf(principal, request.sourceId, deps.catalog.find(request.templateId)?.auditAction ?? FALLBACK_AUDIT_ACTION);
  // a refused decision refuses the read at authorize; until then it is masked
  const policyMasks = decision !== undefined && (!decision.allowed || decision.maskSensitive);
  const restriction = restrictionFor(deps, request, system, decision);
  // a person who may reveal is masked until they ask otherwise in so many words and the reveal is on record
  const mayReveal = decision?.allowed === true && decision.mayReveal === true;
  const revealed = decision !== undefined && isRevealed(decision, principal, request.sourceId, request.mask);
  // a refused read reads nothing, so it asks for no saved limits and is answered as it would be without any
  const inForce = decision?.allowed === false ? undefined : await deps.budgetsInForce?.(request.sourceId, { system, traceId: request.traceId });
  if (inForce === 'unavailable') throw new AppError('INTERNAL_ERROR');
  // a saved page bounds what a person reads, not the system's own listings: the login's privileges are judged whole or not at all
  const listing = deps.catalog.find(request.templateId)?.scope === 'system';
  const budgets = inForce === undefined ? configured : listing ? { ...inForce, maxPage: configured.maxPage } : inForce;
  return {
    traceId: request.traceId,
    principal,
    system,
    role,
    sourceId: request.sourceId,
    budgets,
    ...(system && inForce === undefined ? { fileSettings: true as const } : {}),
    allowlist: deps.allowlistFor(request.sourceId, restriction),
    ...(restriction === undefined ? {} : { restriction }),
    policyVersion: decision?.allowed === true ? decision.policyVersion : COMMUNITY_POLICY_VERSION,
    ...(deps.sourceIdentityHash === undefined ? {} : { sourceIdentityHash: deps.sourceIdentityHash(request.sourceId) }),
    mask: (policyMasks && !revealed) || (!system && request.mask === true),
    maskedBy: policyMasks && !mayReveal ? 'policy' : 'request',
    ...(decision?.allowed === false ? { refused: true as const } : {}),
    model: deps.modelFor(request.sourceId, restriction),
    deadlineAt: deps.clock() + budgets.requestTimeoutMs,
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  };
}

interface SchemaRequest {
  readonly traceId: string;
  readonly sourceId: string;
  readonly signal?: AbortSignal;
  readonly narrowedBy?: Restriction | undefined;
}

async function readSchema(runtime: Runtime, { narrowedBy, ...request }: SchemaRequest, deferred?: Promise<void>[]): Promise<IndexSnapshot | 'unverified'> {
  const snapshot = await readIndexSnapshot(async (read) => {
    try {
      return await runGate(runtime, { ...read, principal: SYSTEM_PRINCIPAL, narrowedBy }, true, 'index', deferred);
    } finally {
      runtime.schemaReadTally?.settled(read.traceId);
    }
  }, request);
  return snapshot === 'unverified' || narrowedBy === undefined ? snapshot : { ...snapshot, view: restrictionKeyOf(narrowedBy) };
}

/** The schema read of the trace and source: one the trace made a short time ago, or a new one, whose event the data read waits for with its own. */
function sharedSchemaRead(runtime: Runtime, request: SchemaRequest, policyVersion: string, progress: Progress): Promise<IndexSnapshot | 'unverified'> {
  const key = { traceId: request.traceId, sourceId: request.sourceId, policyVersion, view: restrictionKeyOf(request.narrowedBy) };
  return runtime.schemaReads.read(key, request.signal, (events) => readSchema(runtime, request, events), (progress.deferred ??= []));
}

/** Finds out, before the data read, that the indexes a template needs are online: from the snapshot the caller gave or from the trace's schema read; a refusal that names why when one is not. */
async function guardIndexes(deps: Runtime, request: GateRequest, context: GateContext, template: Template, params: Params, progress: Progress): Promise<void> {
  const needs = template.indexNeeds?.(params, context.allowlist) ?? [];
  if (needs.length === 0) return;
  if (request.indexes === 'unverified') return;
  const held = request.indexes?.sourceId === request.sourceId && (request.indexes.view ?? '') === restrictionKeyOf(context.restriction) ? request.indexes : undefined;
  if (held !== undefined && 'failure' in held) throw held.failure;
  const snapshot = held ?? (await sharedSchemaRead(deps, { traceId: request.traceId, sourceId: request.sourceId, narrowedBy: context.restriction, ...(request.signal === undefined ? {} : { signal: request.signal }) }, context.policyVersion, progress));
  if (snapshot === 'unverified') return;
  const gap = worstGapOf(needs.flatMap((need): IndexGap[] => {
    const found = gapOf(snapshot, need, context.allowlist);
    return found === undefined ? [] : [found];
  }));
  if (gap !== undefined) throw new AppError('SOURCE_UNAVAILABLE', undefined, gap);
}

// a template with no next page would hand on a cut result as if it were whole; only a declared cut has a meaning of its own (a duplicate of the entity read, a lower bound of a capped read), and no cursor is signed for it
function refuseCut(deps: GateDeps, template: Template, read: ExecuteResult): ExecuteResult {
  if (!template.paged && template.cutMeans === undefined && read.hasMore) {
    deps.logger.warn({ event: 'gate.read_cut', templateId: template.id }, 'gate read of a template that is not paged returned more rows than its limit');
    throw new AppError('INTERNAL_ERROR', undefined, 'read-cut');
  }
  return read;
}

async function finishPage(deps: GateDeps, progress: Progress, request: GateRequest, context: GateContext, validated: Validated, result: ExecuteResult): Promise<GatePage> {
  const { template, params, binding, rendered } = validated;
  // a system template returns names, counts and flags and never a value (catalog test), so it is not bounded
  const bound = template.scope === 'system' ? undefined : context.budgets.maxValueBytes;
  const items = await inStage(deps, progress, 'normalize', () =>
    template.normalize(result.rows, result.plan, { sourceId: context.sourceId, hasMore: result.hasMore, model: context.model, limit: request.limit, countCap: context.budgets.countCap, params, references: deps.references, suppliedIds: new Set(namedStableIds(template, params, context)), ...(bound === undefined ? {} : { maxValueBytes: bound }) }),
  );
  return inStage(deps, progress, 'redact', () => {
    const styled = styledItems(deps.redact(items, context), context);
    // after the masks and the style rules, which are decided on whole values, and before the cursor, so a cut value feeds neither
    const bounded = bound === undefined ? { items: styled, cut: 0 } : boundItems(styled, bound);
    const held = template.heldOf === undefined ? undefined : validated.held + template.heldOf(bounded.items, request.notHeld, validated.held);
    // the page after this one, when there is one: the template says where it starts and the gate signs it for this request, with the hits held so far when the template counts them
    const position = template.paged && result.hasMore ? template.nextPosition?.(result.rows, request.limit) : undefined;
    const mapped = position === undefined ? undefined : mapPositionReferences(template, position, context, (entityType, stableId) => makeToken(deps.references, { sourceId: context.sourceId, entityType }, stableId));
    // a cursor is signed, not encrypted: a position that would show a value over the bound is withheld, and the page says there is more without a way to it
    const withheld = position !== undefined && mapped !== undefined && bound !== undefined && !positionFitsBound(template, position, mapped, bound);
    const signed = mapped === undefined || withheld ? undefined : { ...mapped, ...(held === undefined ? {} : { [HELD_FIELD]: held }), ...(validated.page === undefined ? {} : { [PAGE_FIELD]: validated.page + 1 }) };
    if (result.timedOut === true) progress.partial = true;
    const page = { items: bounded.items, hasMore: result.hasMore, ...(result.timedOut === true ? { partial: true as const } : {}), ...(signed === undefined ? {} : { nextCursor: deps.cursors.mint(binding, signed) }), ...(withheld ? { cursorWithheld: true as const } : {}), ...(held === undefined ? {} : { held }), ...(validated.page === undefined ? {} : { pageIndex: validated.page }) };
    if (bound !== undefined && bounded.cut > 0) progress.valuesCut = { values: (progress.valuesCut?.values ?? 0) + bounded.cut, limit: bound };
    return page;
  });
}

async function runStages(deps: Runtime, request: InternalRequest, system: boolean, role: ReadRole, progress: Progress): Promise<GatePage> {
  const context = await inStage(deps, progress, 'resolve', () => resolveContext(deps, request, system, role, progress));
  const validated = await inStage(deps, progress, 'validate', () => {
    const found = findTemplate(deps.catalog, request);
    progress.action = found.auditAction;
    if (found.fileQuery !== undefined) progress.detail = fileQueryAuditDetail(deps.fileQueries, request.sourceId, request.params);
    // before the request is judged against what the person may see now, which it was not built from
    refuseAnotherView(request, context);
    return validateRequest(deps.catalog, found, request, context, deps.cursors, deps.references, deps.fileQueries);
  });
  const { template, params, rendered } = validated;
  await inStage(deps, progress, 'authorize', () => authorizeRequest(context, template));
  const result = await inStage(deps, progress, 'execute', async (): Promise<ExecuteResult> => {
    if (template.readsNothing?.(params, context.allowlist) === true) return { rows: [], hasMore: false };
    if (context.signal?.aborted === true) throw new RequestCancelled();
    if (!system) await guardIndexes(deps, request, context, template, params, progress);
    return refuseCut(deps, template, await executeRead(executeDepsOf(deps), context, template, rendered, request.limit, undefined, request.readLog === undefined ? undefined : { readLog: request.readLog, params: request.params }));
  });
  return finishPage(deps, progress, request, context, validated, result);
}

/** One read of a request that reads several pages: the stages of each page, and the one lease its reads share. */
async function runManyStages(deps: Runtime, requests: readonly GateRequest[], progress: Progress): Promise<readonly GatePage[]> {
  const [first] = requests;
  if (first === undefined) return [];
  // one authorize stage covers the request, so every page of it is read with the same template, for the same source, person and masking
  if (requests.some((request) => request.templateId !== first.templateId || request.sourceId !== first.sourceId || request.principal.id !== first.principal.id || (request.mask ?? false) !== (first.mask ?? false))) throw new AppError('INVALID_REQUEST');
  const context = await inStage(deps, progress, 'resolve', () => resolveContext(deps, first, false, 'data', progress));
  const validated = await inStage(deps, progress, 'validate', () =>
    requests.map((request) => {
      const found = findTemplate(deps.catalog, request);
      progress.action = found.auditAction;
      // a file query is run by `fileQuery` alone: its audit event holds the intent and the hash, which a run of several pages would not give
      if (found.fileQuery !== undefined) throw new AppError('INVALID_REQUEST');
      refuseAnotherView(request, context);
      return validateRequest(deps.catalog, found, request, context, deps.cursors, deps.references, deps.fileQueries);
    }),
  );
  const [lead] = validated;
  if (lead === undefined) return [];
  await inStage(deps, progress, 'authorize', () => authorizeRequest(context, lead.template));
  const results = await inStage(deps, progress, 'execute', async (): Promise<readonly ExecuteResult[]> => {
    const reads = validated.filter((entry) => entry.template.readsNothing?.(entry.params, context.allowlist) !== true);
    const executeDeps = executeDepsOf(deps);
    if (reads.length > 0 && context.signal?.aborted === true) throw new RequestCancelled();
    // the schema is read once for the request, or taken from the trace's, before the data lease is taken, so that no two leases are held at once
    let indexes = first.indexes;
    for (const entry of reads) {
      if (indexes === undefined && (entry.template.indexNeeds?.(entry.params, context.allowlist) ?? []).length > 0) {
        indexes = await sharedSchemaRead(deps, { traceId: first.traceId, sourceId: first.sourceId, narrowedBy: context.restriction, ...(first.signal === undefined ? {} : { signal: first.signal }) }, context.policyVersion, progress);
      }
    }
    if (reads.length === 0) return validated.map(() => ({ rows: [], hasMore: false }));
    for (const [index, entry] of validated.entries()) {
      const request = requests[index];
      if (request !== undefined && reads.includes(entry)) await guardIndexes(deps, { ...request, ...(indexes === undefined ? {} : { indexes }) }, context, entry.template, entry.params, progress);
    }
    const shared: SharedLease = { lease: await acquireLease(executeDeps, context), closings: [] };
    try {
      const out: ExecuteResult[] = [];
      for (const [index, entry] of validated.entries()) {
        const request = requests[index];
        if (request === undefined) throw new AppError('INTERNAL_ERROR');
        out.push(reads.includes(entry) ? refuseCut(deps, entry.template, await executeRead(executeDeps, context, entry.template, entry.rendered, request.limit, shared, request.readLog === undefined ? undefined : { readLog: request.readLog, params: request.params })) : { rows: [], hasMore: false });
      }
      return out;
    } finally {
      await releaseWhenClosed(shared.lease, shared.closings, deps.logger, shared.outcome);
    }
  });
  const pages: GatePage[] = [];
  for (const [index, entry] of validated.entries()) {
    const request = requests[index];
    const result = results[index];
    if (request === undefined || result === undefined) throw new AppError('INTERNAL_ERROR');
    pages.push(await finishPage(deps, progress, request, context, entry, result));
  }
  return pages;
}

const stopReason = (failure: AppError | RequestCancelled | undefined): 'cancelled' | 'timeout' | undefined => (failure instanceof RequestCancelled ? 'cancelled' : failure?.code === 'QUERY_TIMEOUT' ? 'timeout' : undefined);

/** The rules of a file query the event of its run names: what the mask or the person's access forbids. */
function refusedByRule(failure: AppError | RequestCancelled | undefined): 'file-query-masked' | 'file-query-restricted' | undefined {
  if (!(failure instanceof AppError) || failure.code !== 'INVALID_REQUEST') return undefined;
  const reason: unknown = Object.getOwnPropertyDescriptor(detailsOf(failure) ?? {}, 'reason')?.value;
  return reason === 'file-query-masked' || reason === 'file-query-restricted' ? reason : undefined;
}

/**
 * The detail of the event: the reason of a read that was cancelled or timed out, or denied because the policy could not decide, what the template added (a run of a file query: its intent, the hash of its query and, when the mask or the person's access refused it, that reason) and, for a
 * read that returned its pages, how many values they hold cut and the limit; a read that failed returned nothing, so it claims no cut.
 */
function detailOf(progress: Progress, failure: AppError | RequestCancelled | undefined): { readonly detail?: AuditDetail } {
  const unanswered = progress.policyUnavailable === true && failure instanceof AppError && failure.code === 'ACCESS_DENIED';
  const reason = unanswered ? ('policy-unavailable' as const) : stopReason(failure);
  const cut = failure === undefined ? progress.valuesCut : undefined;
  // a person's restriction refuses a query before its intent is looked at, so the event names the rule even for an intent the folder does not hold
  if (progress.detail === undefined && refusedByRule(failure) === 'file-query-restricted') return { detail: { fileQuery: {}, reason: 'file-query-restricted' } };
  if (progress.detail === undefined) return cut !== undefined ? { detail: { cut: { values: cut.values, limit: cut.limit } } } : reason === undefined ? {} : { detail: { reason } };
  if (cut !== undefined) return { detail: { fileQuery: { ...progress.detail.fileQuery, cut: { values: cut.values, limit: cut.limit } } } };
  const said = refusedByRule(failure) ?? reason;
  return { detail: { ...progress.detail, ...(said === undefined ? {} : { reason: said }) } };
}

/**
 * `strict`: the loss of the event is an error even for a read that failed, for the event of an index read whose answer a data read goes on with. It always is for a read that answers `NOT_FOUND`: a refused type would
 * otherwise still say so while a record that is not there, whose read succeeded, says that the audit is unavailable.
 */
async function recordAudit(deps: GateDeps, request: GateRequest, progress: Progress, failure: AppError | RequestCancelled | undefined, strict = false): Promise<void> {
  const event: AuditEvent = {
    actorId: request.principal.id,
    actorRole: request.principal.role,
    action: progress.action,
    result: failure === undefined && progress.partial === true ? 'partial' : auditResultFor(failure, request.namesHidden),
    sourceId: request.sourceId,
    traceId: request.traceId,
    ...detailOf(progress, failure),
  };
  try {
    // the event of every read is written without the caller's signal: a read that ran on the source is always recorded, whether the caller is still there or not, and what a caller that has gone is told is its own matter
    await readAuditOf(deps.seams).record(event);
  } catch {
    deps.observer?.stage('audit', 'failed');
    // fixed fields only: the sink's error can hold the row
    deps.logger.warn({ event: 'gate.audit_failed', action: progress.action, traceId: request.traceId }, 'the event of a read could not be stored');
    // a read that succeeded is refused, so no data leaves without its stored event; a read that already failed keeps its own error, since nothing is returned either way, `NOT_FOUND` excepted
    if (failure === undefined || strict || (failure instanceof AppError && failure.code === 'NOT_FOUND')) throw new AppError('AUDIT_UNAVAILABLE');
    return;
  }
  deps.observer?.stage('audit', 'ok');
}

function asAppError(deps: GateDeps, error: unknown, stage: GateStage): AppError | RequestCancelled {
  if (error instanceof AppError || error instanceof RequestCancelled) return error;
  deps.logger.warn({ event: 'gate.internal_error', stage }, 'gate stage failed unexpectedly');
  // the tag tells a read the adapter could not run (already logged with the server code) from any other internal failure
  return error instanceof AdapterError && error.code === 'READ_FAILED' && stage === 'execute' ? new AppError('INTERNAL_ERROR', undefined, 'read-failed') : new AppError('INTERNAL_ERROR');
}

type Attempt = { readonly status: 'page'; readonly page: GatePage } | { readonly status: 'failure'; readonly failure: AppError | RequestCancelled };

async function attempt(deps: Runtime, request: InternalRequest, system: boolean, role: ReadRole, progress: Progress): Promise<Attempt> {
  try {
    return { status: 'page', page: await runStages(deps, request, system, role, progress) };
  } catch (error) {
    return { status: 'failure', failure: asAppError(deps, error, progress.stage) };
  }
}

/** `deferred`, for the index read a data read makes for itself: the event of a successful read is started and put in the list, and the data read awaits it with its own event. */
async function runGate(deps: Runtime, request: InternalRequest, system: boolean, role: ReadRole, deferred?: Promise<void>[]): Promise<GatePage> {
  const progress: Progress = { stage: 'resolve', action: FALLBACK_AUDIT_ACTION };
  const outcome = await attempt(deps, request, system, role, progress);
  // decided from the catalog entry of the requested template, so it holds whatever stage the run fails in
  const audited = !(system && deps.catalog.find(request.templateId)?.auditSystemRuns === false);
  switch (outcome.status) {
    case 'page':
      if (deferred !== undefined) {
        const started = audited ? recordAudit(deps, request, progress, undefined) : Promise.resolve();
        // nothing awaits it yet: a refusal is handled by the data read that does
        started.catch(() => undefined);
        deferred.push(started);
      } else await Promise.all([audited ? recordAudit(deps, request, progress, undefined) : undefined, ...(progress.deferred ?? [])]);
      return outcome.page;
    case 'failure':
      if (deferred !== undefined) {
        // the data read that asked for the index read goes on, or not, with its answer: the loss of this event is its to refuse
        const started = audited ? recordAudit(deps, request, progress, outcome.failure, true) : Promise.resolve();
        started.catch(() => undefined);
        deferred.push(started);
        throw outcome.failure;
      }
      // the standalone index reader turns a refused listing into "unverified" and goes on, so the loss of the event of that one failure must stop it; any other failure is its own answer
      if (audited) await recordAudit(deps, request, progress, outcome.failure, role === 'index' && outcome.failure instanceof AppError && outcome.failure.code === 'SOURCE_UNAVAILABLE' && outcome.failure.reason === 'refused');
      // the events of the index reads are still waited for, and the failure of the read is the answer whatever they say
      await Promise.allSettled(progress.deferred ?? []);
      throw outcome.failure;
    default:
      return exhaustive(outcome);
  }
}

/** A request that reads several pages under one lease: every page or the failure, and one audit event for the whole. */
async function runManyGate(deps: Runtime, requests: readonly GateRequest[]): Promise<readonly GatePage[]> {
  const [first] = requests;
  if (first === undefined) return [];
  const progress: Progress = { stage: 'resolve', action: FALLBACK_AUDIT_ACTION };
  let pages: readonly GatePage[];
  try {
    pages = await runManyStages(deps, requests, progress);
  } catch (error) {
    const failure = asAppError(deps, error, progress.stage);
    await recordAudit(deps, first, progress, failure);
    await Promise.allSettled(progress.deferred ?? []);
    throw failure;
  }
  // outside the catch above, so a refused append is never followed by a second one, and the pages are held until the events are stored
  await Promise.all([recordAudit(deps, first, progress, undefined), ...(progress.deferred ?? [])]);
  return pages;
}

/** The request of the file-query template for a run: the intent and the values as its parameters, and the source's `max_page` as its limit. */
async function fileQueryRequestOf(deps: GateDeps, request: FileQueryRequest): Promise<GateRequest> {
  const configured = deps.budgetsFor(request.sourceId);
  // limits that cannot be read are refused by the read itself, after the decision on the person
  const inForce = await deps.budgetsInForce?.(request.sourceId, { system: false, traceId: request.traceId });
  return {
    traceId: request.traceId,
    principal: request.principal,
    sourceId: request.sourceId,
    templateId: FILE_QUERY_ID,
    params: { intent: request.intent, values: request.values },
    limit: (inForce === undefined || inForce === 'unavailable' ? configured : inForce).maxPage,
    ...(request.mask === undefined ? {} : { mask: request.mask }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  };
}

export function createGates(gateDeps: GateDeps): { readonly gate: Gate; readonly system: SystemRunner; readonly indexes: IndexReader } {
  const deps: Runtime = { ...gateDeps, schemaReads: createSchemaReadReuse(gateDeps.clock, gateDeps.schemaReadReuseMs) };
  return {
    gate: {
      run: (request) => keepingLimits(() => runGate(deps, request, false, 'data')),
      runMany: (requests) => keepingLimits(() => runManyGate(deps, requests)),
      fileQuery: (request) => keepingLimits(async () => {
        let built: GateRequest;
        try {
          built = await fileQueryRequestOf(deps, request);
        } catch (error) {
          // building the request (the source's budgets) can fail before any stage runs: the failure is audited like every other failed read, and keeps its own error
          const failure = asAppError(deps, error, 'resolve');
          const stub: GateRequest = { traceId: request.traceId, principal: request.principal, sourceId: request.sourceId, templateId: FILE_QUERY_ID, params: {}, limit: 1 };
          await recordAudit(deps, stub, { stage: 'resolve', action: FALLBACK_AUDIT_ACTION }, failure);
          throw failure;
        }
        return runGate(deps, built, false, 'data');
      }),
    },
    indexes: {
      async read({ plannedFrom, ...request }) {
        const decision = await sourceDecisionOf(deps.seams.policy, { principal: await personOfRead(request.principal), sourceId: request.sourceId }, deps.declaredTypesOf);
        if (!decision.allowed) return undefined;
        const narrowedBy = restrictionOf(decision);
        holdDecision(request.sourceId, { restriction: narrowedBy, policyVersion: decision.policyVersion });
        if (plannedFrom !== undefined && restrictionKeyOf(plannedFrom.restriction) !== restrictionKeyOf(narrowedBy)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
        try {
          return await readSchema(deps, { ...request, narrowedBy });
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          return { failure: error, sourceId: request.sourceId, ...(narrowedBy === undefined ? {} : { view: restrictionKeyOf(narrowedBy) }) };
        }
      },
    },
    system: {
      run: (request) =>
        runGate(deps, { traceId: request.traceId, principal: SYSTEM_PRINCIPAL, sourceId: request.sourceId, templateId: request.templateId, params: request.params, limit: request.limit }, true, 'background'),
    },
  };
}

