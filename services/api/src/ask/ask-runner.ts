import { expandNeighborsTemplate } from '../gate/templates/expand-neighbors.js';
import { linkedEntitiesTemplate } from '../gate/templates/linked-entities.js';
import { searchExactTemplate } from '../gate/templates/search-exact.js';
import { sharedAttributeTemplate } from '../gate/templates/shared-attribute.js';
import { shortestPathsTemplate } from '../gate/templates/shortest-paths.js';
import { keepingLimits } from '../mapping/limits-in-force.js';
import { derivedRuleRunTemplate } from '../gate/templates/derived-rule-run.js';
import { patternTemplate } from '../gate/templates/pattern.js';
import { askNarrowedSearchInputSchema, askResumeInputSchema, ASK_TEMPLATE_PARAMS, ExtensionRefusal, FILE_QUERY_RESULT_ID, PACK_PATTERN_TEMPLATE_ID, packPatternParamsSchema, SAVED_PATTERN_TEMPLATE_ID, parseExtensionRefusal, storedSavedPatternParamsSchema, type AskCallOptions, type AskNarrowedScope, type AskNarrowedSearchRun, type AskSearchableRun, type AskResumeInput, type AskResumeResult, type AskSearchNarrow, type AskResumeRun, type AskRun, type AskRunOptions, type AskRunner, type AskRunInput, type AskRunResult, type AskRunScope, type ExtensionRefusalFields, type FileQueryResult } from '@neburyx/contracts';
import type { EdgeReader } from '../edges/edge-reader.js';
import type { EntityReader } from '../entities/entity-reader.js';
import { AppError, detailsOf, errorResponse, RequestCancelled, RulesRefusal } from '../errors.js';
import type { DegreePreviewService } from '../graph/degree-preview-service.js';
import type { DerivedNeighborsService } from '../graph/derived-neighbors-service.js';
import type { ExpandService } from '../graph/expand-service.js';
import type { PathsService } from '../graph/paths-service.js';
import type { TemplateRunService } from '../graph/template-run-service.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import type { PatternRunService } from '../patterns/run-service.js';
import type { SavedPatternRunService } from '../patterns/saved-run-service.js';
import type { FileQueryRequest } from '../gate/types.js';
import { searchableOf, type SearchableType } from '../search/searchable.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { SearchService } from '../search/search-service.js';
import type { Principal } from '../seams/seams.js';

/** The services the manual routes use, each through the gate: a run is these and no other read. */
export interface AskRunnerServices {
  readonly templateRuns: Pick<TemplateRunService, 'run'>;
  readonly entities: Pick<EntityReader, 'read'>;
  readonly degrees: Pick<DegreePreviewService, 'preview'>;
  readonly expansions: Pick<ExpandService, 'expand'>;
  readonly derivedNeighbors: Pick<DerivedNeighborsService, 'derive'>;
  readonly edges: Pick<EdgeReader, 'read'>;
  /** `more` is the next page of a search group, which a resumed read uses; a set of services without it cannot resume a search. */
  readonly searching: Pick<SearchService, 'search'> & Partial<Pick<SearchService, 'more'>>;
  readonly paths: Pick<PathsService, 'find'>;
  readonly savedRuns: Pick<SavedPatternRunService, 'find' | 'run'>;
  /** The run of a pattern definition, for a pack pattern of the mapping; a set of services without it runs no pack pattern of that form. */
  readonly patternRuns?: Pick<PatternRunService, 'run'>;
  /** The file queries of the operator's Ask folder, through the gate. */
  readonly fileQueries: { run(request: FileQueryRequest): Promise<FileQueryResult> };
  readonly mapping: MappingModel;
  /** The access check of the caller for a source: a runner built without it offers no list of the searchable properties. */
  readonly access?: Pick<SourceAccess, 'requireView' | 'pageInForce'>;
  /** The source as the caller sees it, for a run that names a rule or a pattern of the mapping before it reaches a service. */
  readonly views: Pick<SourceAccess, 'requireView'>;
}

/** What a run is for: who asked, the trace of the request and its abort signal, which are the request's own. */
export interface AskRunContext {
  readonly principal: Principal;
  readonly traceId: string;
  readonly signal?: AbortSignal;
  /** Reads the person again once a run is planned and before anything of it is read; rejects with the application's error when their access has changed. */
  readonly confirmPerson?: () => Promise<void>;
}

const invalidRun: ExtensionRefusalFields = { code: 'ASK_INTENT_INVALID' };

/** The largest delay a timer takes, and so the largest deadline a call may carry. */
const MAX_DEADLINE_MS = 2 ** 31 - 1;

/** What one call stops on: the signal the services get, whether it has fired, and the release of its timer and of the listeners it put on the signals it joined. */
interface Call {
  readonly signal: AbortSignal | undefined;
  readonly stopped: () => boolean;
  readonly close: () => void;
}

const uncalled = (context: AskRunContext): Call => ({ signal: context.signal, stopped: () => false, close: () => undefined });

/**
 * The signal one call's read stops on: the request's own signal, the call's `signal`, and a timer of the call's `deadlineMs`, whichever fires first. A call with neither gets the request's signal as it is, with no timer and no
 * listener. Only `signal`, `deadlineMs` and the members the call is allowed (`continue` for a run) may be present, so nothing else of the options reaches a service. `undefined` when an option is not what it should be (an
 * unknown member, a `signal` that is not an `AbortSignal`, a deadline that is not a positive safe integer of at most 2^31-1), before anything is taken or read.
 */
function callOf(context: AskRunContext, options: object | undefined, allowed: readonly string[]): Call | undefined {
  if (options === undefined) return uncalled(context);
  if (typeof options !== 'object' || options === null || Object.keys(options).some((key) => key !== 'signal' && key !== 'deadlineMs' && !allowed.includes(key))) return undefined;
  const signal: unknown = Object.getOwnPropertyDescriptor(options, 'signal')?.value;
  const deadlineMs: unknown = Object.getOwnPropertyDescriptor(options, 'deadlineMs')?.value;
  if (signal !== undefined && !(signal instanceof AbortSignal)) return undefined;
  if (deadlineMs !== undefined && (typeof deadlineMs !== 'number' || !Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > MAX_DEADLINE_MS)) return undefined;
  if (signal === undefined && deadlineMs === undefined) return uncalled(context);
  const combined = new AbortController();
  const joined: { readonly source: AbortSignal; readonly onAbort: () => void }[] = [];
  for (const source of [context.signal, signal]) {
    if (source === undefined) continue;
    if (source.aborted) {
      combined.abort(source.reason);
      continue;
    }
    const onAbort = (): void => combined.abort(source.reason);
    source.addEventListener('abort', onAbort, { once: true });
    joined.push({ source, onAbort });
  }
  const timer = deadlineMs === undefined ? undefined : setTimeout(() => combined.abort(new Error('deadline')), deadlineMs);
  return {
    signal: combined.signal,
    stopped: () => combined.signal.aborted,
    close: () => {
      if (timer !== undefined) clearTimeout(timer);
      for (const { source, onAbort } of joined) source.removeEventListener('abort', onAbort);
    },
  };
}

/** What a call came to, unless its signal or deadline fired first: a result that arrives after that is dropped, so nothing of a read the caller was told was stopped reaches it. */
function settled<T>(call: Call, answer: T): T {
  if (call.stopped()) throw new RequestCancelled();
  return answer;
}

/**
 * The refusal an error of a service is, with the code and the details the manual route answers it with: only the errors of the gate and of the access check are, and `INVALID_REQUEST` (the service
 * refused the parameters of the run) is invalid parameters. Any other error is not a refusal and is not given back.
 */
export function refusalOfError(error: unknown): ExtensionRefusalFields | undefined {
  // a failure of the type rules is thrown as it is, so that what runs the question knows it for one
  if (!(error instanceof AppError) || error instanceof RulesRefusal) return undefined;
  if (error.code === 'INVALID_REQUEST') {
    // the refusals of a file query say which rule refused it; any other refusal of the parameters is an invalid one
    const details = detailsOf(error);
    const reason: unknown = typeof details === 'object' && details !== null && 'reason' in details ? details.reason : undefined;
    return typeof reason === 'string' && reason.startsWith('file-query-') ? parseExtensionRefusal({ name: 'ExtensionRefusal', code: 'INVALID_REQUEST', reason }) ?? invalidRun : invalidRun;
  }
  const details = errorResponse(error.code, '', detailsOf(error)).error.details;
  const fields = error.code === 'ACCESS_DENIED' ? {} : (details ?? {});
  return parseExtensionRefusal({ name: 'ExtensionRefusal', code: error.code, ...fields });
}

/** The look at the person, refusing as an extension does: a person who has changed is no refusal of the run, so it is thrown and not given back as one. */
function lookOf({ confirmPerson }: AskRunContext): AskRunContext['confirmPerson'] {
  if (confirmPerson === undefined) return undefined;
  return async () => {
    try {
      await confirmPerson();
    } catch (error) {
      const refusal = refusalOfError(error);
      throw refusal === undefined ? error : new ExtensionRefusal(refusal);
    }
  };
}

/**
 * The runner for one request: it runs the template a question's intent names with the services of the manual routes, on the one source of its scope, as the caller, with the request's abort signal. A refusal of
 * the gate comes back as a refusal and never with part of a result; a failure that is not one of the gate's is thrown.
 */
export function createAskRunnerFactory(services: AskRunnerServices): (context: AskRunContext) => (scope: AskRunScope) => AskRunner {
  // the services of a caller that runs no search may hold no search service at all
  const more = services.searching?.more;
  const { access } = services;
  return (context) => (scope) => ({
    ...(access?.pageInForce === undefined ? {} : { pageInForce: () => access.pageInForce?.(scope.sourceId, context.traceId) ?? Promise.resolve(undefined) }),
    async run(asked, options?: AskRunOptions): Promise<AskRun> {
      const confirmPerson = lookOf(context);
      const call = callOf(context, options, ['continue']);
      if (call === undefined) return { status: 'refused', refusal: invalidRun };
      const base = { traceId: context.traceId, principal: context.principal, sourceId: scope.sourceId, mask: scope.mask, ...(call.signal === undefined ? {} : { signal: call.signal }) };
      try {
        const result = await keepingLimits(() => runOf(services, base, asked, options?.continue === true, confirmPerson));
        return settled<AskRun>(call, result === undefined ? { status: 'refused', refusal: invalidRun } : { status: 'ok', result });
      } catch (error) {
        const refusal = refusalOfError(error);
        if (refusal === undefined) throw error;
        return settled<AskRun>(call, { status: 'refused', refusal });
      } finally {
        call.close();
      }
    },
    ...(access === undefined ? {} : { searchableProperties: async (): Promise<AskSearchableRun> => {
      try {
        const { view } = await access.requireView({ traceId: context.traceId, principal: context.principal, sourceId: scope.sourceId, auditAction: searchExactTemplate.auditAction });
        return { status: 'ok', types: searchableOf(view.source, scope.mask).map((type) => ({ entityType: type.entityType, exact: [...type.exact], related: [...type.related] })) };
      } catch (error) {
        const refusal = refusalOfError(error);
        if (refusal === undefined) throw error;
        return { status: 'refused', refusal };
      }
    } }),
    async searchNarrowed(asked, options?: AskCallOptions): Promise<AskNarrowedSearchRun> {
      const confirmPerson = lookOf(context);
      const call = callOf(context, options, []);
      if (call === undefined) return { status: 'refused', refusal: invalidRun };
      const parsed = askNarrowedSearchInputSchema.safeParse(asked);
      if (!parsed.success) {
        call.close();
        return { status: 'refused', refusal: invalidRun };
      }
      const { params, narrow } = parsed.data;
      try {
        const { view } = await services.views.requireView({ traceId: context.traceId, principal: context.principal, sourceId: scope.sourceId, auditAction: searchExactTemplate.auditAction });
        await confirmPerson?.();
        const result = await services.searching.search({
          traceId: context.traceId,
          principal: context.principal,
          sourceId: scope.sourceId,
          mask: scope.mask,
          text: params.text,
          entityTypes: params.entityTypes,
          matchModes: [narrow.group],
          narrowed: true,
          ...(narrow.property === undefined ? {} : { property: narrow.property }),
          ...(call.signal === undefined ? {} : { signal: call.signal }),
        });
        return settled<AskNarrowedSearchRun>(call, { status: 'ok', result: { narrowed: narrowedScopeOf(view.source, scope.mask, params.entityTypes, narrow), result } });
      } catch (error) {
        const refusal = refusalOfError(error);
        if (refusal === undefined) throw error;
        return settled<AskNarrowedSearchRun>(call, { status: 'refused', refusal });
      } finally {
        call.close();
      }
    },
    // a set of services without the next page of a search group has no resume at all, so the runner never offers one it cannot answer
    ...(more === undefined ? {} : { resume: async (asked: AskResumeInput, options?: AskCallOptions): Promise<AskResumeRun> => {
      const confirmPerson = lookOf(context);
      const call = callOf(context, options, []);
      if (call === undefined) return { status: 'refused', refusal: invalidRun };
      const base = { traceId: context.traceId, principal: context.principal, sourceId: scope.sourceId, mask: scope.mask, ...(call.signal === undefined ? {} : { signal: call.signal }) };
      const parsed = askResumeInputSchema.safeParse(asked);
      if (!parsed.success) {
        call.close();
        return { status: 'refused', refusal: invalidRun };
      }
      try {
        await confirmPerson?.();
        return settled<AskResumeRun>(call, { status: 'ok', result: await resumeOf(services, more, base, parsed.data) });
      } catch (error) {
        const refusal = refusalOfError(error);
        if (refusal === undefined) throw error;
        return settled<AskResumeRun>(call, { status: 'refused', refusal });
      } finally {
        call.close();
      }
    } }),
  });
}

/**
 * The rows to ask for when the person, an intent or a plan asked for `asked`: the source's page as a save has lowered it, where `asked` fitted the page of the file. A number the file itself does not allow stays as asked,
 * so it is refused as it was before any save.
 */
async function fitted(services: AskRunnerServices, base: Base, auditAction: string, asked: number | undefined, boundOf: (budgets: SourceModel['budgets']) => number = (budgets) => budgets.maxPage): Promise<number | undefined> {
  if (asked === undefined) return undefined;
  const configured = services.mapping.sources.find((source) => source.id === base.sourceId);
  if (configured === undefined) return asked;
  const { view } = await services.views.requireView({ traceId: base.traceId, principal: base.principal, sourceId: base.sourceId, auditAction });
  const bound = boundOf(view.source.budgets);
  return asked > bound && asked <= boundOf(configured.budgets) ? bound : asked;
}

/** The next page of one read: the service of the manual route is asked for it with the cursor the core issued, which the gate verifies against the caller, the source, the mask, the operation and the parameters before anything is read. */
async function resumeOf(services: AskRunnerServices, more: NonNullable<AskRunnerServices['searching']['more']>, base: Base, asked: AskResumeInput): Promise<AskResumeResult> {
  if (asked.templateId === 'expand') {
    const { ref, relTypes, neighborTypes, direction, window, limit } = asked.params;
    const [neighborType] = neighborTypes;
    if (neighborType === undefined) throw new AppError('INVALID_REQUEST');
    const rows = await fitted(services, base, expandNeighborsTemplate.auditAction, limit);
    const result = await services.expansions.expand({ ...base, ...ref, ...(relTypes === undefined ? {} : { relTypes }), neighborTypes, direction: direction ?? 'both', ...(window === undefined ? {} : { window }), ...(rows === undefined ? {} : { limit: rows }), cursors: { [neighborType]: asked.resume.cursor } });
    return { templateId: 'expand', result };
  }
  const { narrow } = asked;
  const view = narrow === undefined ? undefined : (await services.views.requireView({ traceId: base.traceId, principal: base.principal, sourceId: base.sourceId, auditAction: searchExactTemplate.auditAction })).view;
  const result = await more({ ...base, text: asked.params.text, entityTypes: asked.params.entityTypes, group: asked.resume.group, cursor: asked.resume.cursor, ...(narrow?.property === undefined ? {} : { property: narrow.property }) });
  return { templateId: 'search-more', result, ...(narrow === undefined || view === undefined ? {} : { narrowed: narrowedScopeOf(view.source, base.mask, asked.params.entityTypes, narrow) }) };
}

/** What the search was narrowed to, as its answer states it: the group, the property, and the entity types it searched (those of the input that hold the property, or any property of the group, in the mapping's order); the evidence group is not read by entity type. */
function narrowedScopeOf(source: SourceModel, mask: boolean, entityTypes: readonly string[], narrow: AskSearchNarrow): AskNarrowedScope {
  const { group, property } = narrow;
  const listOf = (type: SearchableType): readonly string[] => (group === 'exact' ? type.exact : group === 'related' ? type.related : []);
  const searched = searchableOf(source, mask).filter((type) => entityTypes.includes(type.entityType) && (property === undefined ? listOf(type).length > 0 : listOf(type).includes(property)));
  return { group, ...(property === undefined ? {} : { property }), entityTypes: searched.map((type) => type.entityType) };
}

interface Base {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly mask: boolean;
  readonly signal?: AbortSignal;
}

/** The result of one input, a template run or a file query, or undefined when the parameters it holds are not the template's. */
async function runOf(services: AskRunnerServices, base: Base, asked: AskRunInput, continuing: boolean, confirmPerson: AskRunContext['confirmPerson']): Promise<AskRunResult | undefined> {
  // a pattern run takes the look itself, once it has planned; every other run takes it here, right before its service
  const look = async (): Promise<void> => confirmPerson?.();
  const planned = confirmPerson === undefined ? {} : { confirmPerson };
  if ('fileQuery' in asked) {
    await look();
    const result = await services.fileQueries.run({ traceId: base.traceId, principal: base.principal, sourceId: base.sourceId, intent: asked.fileQuery.intent, values: asked.fileQuery.values, mask: base.mask, ...(base.signal === undefined ? {} : { signal: base.signal }) });
    return { templateId: FILE_QUERY_RESULT_ID, result };
  }
  switch (asked.templateId) {
    case 'shared-attribute':
    case 'linked-entities': {
      const parsed = ASK_TEMPLATE_PARAMS[asked.templateId].safeParse(asked.params);
      if (!parsed.success) return undefined;
      const rows = await fitted(services, base, asked.templateId === 'shared-attribute' ? sharedAttributeTemplate.auditAction : linkedEntitiesTemplate.auditAction, parsed.data.limit);
      const result = await services.templateRuns.run({ ...base, ...planned, id: asked.templateId, params: { ...parsed.data, ...(rows === undefined ? {} : { limit: rows }) }, continue: continuing });
      return { templateId: asked.templateId, result };
    }
    case SAVED_PATTERN_TEMPLATE_ID: {
      const parsed = storedSavedPatternParamsSchema.safeParse(asked.params);
      if (!parsed.success) return undefined;
      const { patternId, patternVersion, ref } = parsed.data;
      // the pattern is read again as the saved run reads it, so a pattern that is unshared, deleted or no longer the caller's is as absent as it is to the manual route; the version of this very row is the one compared
      const pattern = await services.savedRuns.find({ principal: base.principal, id: patternId });
      if (pattern.sourceId !== base.sourceId) throw new AppError('NOT_FOUND');
      if (pattern.version !== patternVersion) throw new AppError('CONFLICT', { reason: 'pattern-changed' });
      const answer = await services.savedRuns.run({ traceId: base.traceId, principal: base.principal, pattern, mask: base.mask, ...(ref === undefined ? {} : { anchor: ref }), continue: continuing, ...planned, ...(base.signal === undefined ? {} : { signal: base.signal }) });
      if (answer.status === 'unavailable') throw new AppError('CONFLICT', { reason: 'pattern-unavailable' });
      return { templateId: SAVED_PATTERN_TEMPLATE_ID, result: answer };
    }
    case PACK_PATTERN_TEMPLATE_ID: {
      const parsed = packPatternParamsSchema.safeParse(asked.params);
      if (!parsed.success) return undefined;
      const { patternId, listVersion, ref, limit } = parsed.data;
      // the pattern is read from the live mapping: a list that is not the one the run is bound to is refused, and the pattern runs as the gate's own form of it, never as text the caller sent
      // the list is the one the person is offered, made from their view, so a hidden pattern is not in it and a change to one is no change to their list
      const { view, policyVersion, masksValues } = await services.views.requireView({ traceId: base.traceId, principal: base.principal, sourceId: base.sourceId, auditAction: patternTemplate.auditAction });
      // the run makes its own decision, and refuses one that is not the one the pattern was chosen under
      const plannedFrom = { restriction: view.restriction, mask: masksValues(base.mask), policyVersion };
      const offered = packPatternsOf(view.source);
      if (offered.version !== listVersion) throw new AppError('CONFLICT', { reason: 'pattern-changed' });
      const pattern = offered.patterns.find((entry) => entry.id === patternId);
      if (pattern === undefined) throw new AppError('NOT_FOUND');
      if (pattern.anchorType !== ref.entityType) throw new AppError('INVALID_REQUEST');
      const signal = base.signal === undefined ? {} : { signal: base.signal };
      const rows = await fitted(services, base, patternTemplate.auditAction, limit);
      if (pattern.form.kind === 'preset') {
        const result = await services.templateRuns.run({ ...base, ...planned, id: pattern.id, params: { ref, ...(rows === undefined ? {} : { limit: rows }) }, continue: continuing, plannedFrom });
        return { templateId: PACK_PATTERN_TEMPLATE_ID, result };
      }
      if (services.patternRuns === undefined) throw new AppError('NOT_FOUND');
      const result = await services.patternRuns.run({ traceId: base.traceId, principal: base.principal, sourceId: base.sourceId, mask: base.mask, definition: pattern.form.definition, anchor: ref, limit: rows, continue: continuing, plannedFrom, ...planned, ...signal });
      return { templateId: PACK_PATTERN_TEMPLATE_ID, result };
    }
    case 'entity': {
      const parsed = ASK_TEMPLATE_PARAMS.entity.safeParse(asked.params);
      if (!parsed.success) return undefined;
      await look();
      return { templateId: 'entity', result: await services.entities.read({ ...base, ...parsed.data.ref, rate: 'count' }) };
    }
    case 'degree-preview': {
      const parsed = ASK_TEMPLATE_PARAMS['degree-preview'].safeParse(asked.params);
      if (!parsed.success) return undefined;
      await look();
      return { templateId: 'degree-preview', result: await services.degrees.preview({ ...base, ...parsed.data.ref }) };
    }
    case 'expand': {
      const parsed = ASK_TEMPLATE_PARAMS.expand.safeParse(asked.params);
      if (!parsed.success) return undefined;
      const { ref, relTypes, neighborTypes, direction, window, limit } = parsed.data;
      const rows = await fitted(services, base, expandNeighborsTemplate.auditAction, limit);
      await look();
      const result = await services.expansions.expand({ ...base, ...ref, ...(relTypes === undefined ? {} : { relTypes }), neighborTypes, direction: direction ?? 'both', ...(window === undefined ? {} : { window }), ...(rows === undefined ? {} : { limit: rows }) });
      return { templateId: 'expand', result };
    }
    case 'derived-rule-run': {
      const parsed = ASK_TEMPLATE_PARAMS['derived-rule-run'].safeParse(asked.params);
      if (!parsed.success) return undefined;
      const { ref, ruleId } = parsed.data;
      // a rule that goes through a hidden type is not one of the person's view, so it is named in no answer, an exact zero included
      const { view, policyVersion, masksValues } = await services.views.requireView({ traceId: base.traceId, principal: base.principal, sourceId: base.sourceId, auditAction: derivedRuleRunTemplate.auditAction });
      const rule = view.source.derived.find((candidate) => candidate.id === ruleId);
      if (rule === undefined) return undefined;
      await look();
      const answer = await services.derivedNeighbors.derive({ ...base, ...ref, plannedFrom: { restriction: view.restriction, mask: masksValues(base.mask), policyVersion } });
      const kept = answer.results.filter((result) => result.ruleId === ruleId);
      // a rule that gives no ends for this entity (its own type is another) answers with an exact zero, not an error
      const empty = { ruleId, ruleVersion: rule.ruleVersion, count: { quality: 'exact' as const, value: 0, scope: 'derived:neighbors' }, nodes: [], edges: [], warnings: [] };
      return { templateId: 'derived-rule-run', result: { ref: answer.ref, results: kept.length > 0 ? kept : [empty] } };
    }
    case 'derived-edge-support': {
      const parsed = ASK_TEMPLATE_PARAMS['derived-edge-support'].safeParse(asked.params);
      if (!parsed.success) return undefined;
      const [from, to] = parsed.data.ends;
      const ref = { sourceId: base.sourceId, derived: { ruleId: parsed.data.ruleId, from: { sourceId: base.sourceId, ...from }, to: { sourceId: base.sourceId, ...to } } };
      const { traceId, principal, mask, signal } = base;
      await look();
      return { templateId: 'derived-edge-support', result: await services.edges.read({ traceId, principal, mask, ref, rate: 'count', ...(signal === undefined ? {} : { signal }) }) };
    }
    case 'search': {
      const parsed = ASK_TEMPLATE_PARAMS.search.safeParse(asked.params);
      if (!parsed.success) return undefined;
      await look();
      return { templateId: 'search', result: await services.searching.search({ ...base, text: parsed.data.text, entityTypes: parsed.data.entityTypes }) };
    }
    case 'shortest-paths': {
      const parsed = ASK_TEMPLATE_PARAMS['shortest-paths'].safeParse(asked.params);
      if (!parsed.success) return undefined;
      const { ends: [from, to], relTypes, maxHops, limit, direction } = parsed.data;
      const paths = await fitted(services, base, shortestPathsTemplate.auditAction, limit, (budgets) => Math.min(budgets.maxPage, budgets.pathResultsCap));
      await look();
      return { templateId: 'shortest-paths', result: await services.paths.find({ ...base, from, to, relTypes, maxHops, limit: paths ?? limit, ...(direction === undefined ? {} : { direction }), continue: continuing }) };
    }
    default: {
      const unreachable: never = asked.templateId;
      return unreachable;
    }
  }
}
