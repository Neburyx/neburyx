import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import { basename } from 'node:path';
import fastifyStatic from '@fastify/static';
import { entryPageOf } from './identity/entry-page.js';
import { type ExtensionCursorBinding, EVIDENCE_PACK_CAPTURE_URL, EVIDENCE_PACK_INVESTIGATION_LIST_URL, EVIDENCE_PACK_LIST_MAX_LIMIT, EVIDENCE_PACK_LIST_URL, evidencePackListQuerySchema, INVESTIGATION_LABEL_IDS_MAX, EVIDENCE_PACK_DOWNLOAD_URL, EVIDENCE_PACK_READ_URL, evidencePackReadParamsSchema, evidencePackReadQuerySchema, type EvidencePackStatus, type AuditCounts, type ErrorCode, type ProfileExtension, aiStatusResponseSchema, evidencePackStatusSchema, lookupDestinationsQuerySchema, lookupDestinationsResponseSchema, lookupDenyRequestSchema, lookupDenyResponseSchema, lookupPrepareRequestSchema, lookupPrepareResponseSchema, lookupSendRequestSchema, lookupSendResponseSchema, preferencesResponseSchema, preferencesWriteRequestSchema, deleteInvestigationResponseSchema, deleteViewRequestSchema, pathsRequestSchema, pathsResponseSchema, deleteViewResponseSchema, restoreInvestigationRequestSchema, MAX_DRAFT_DOCUMENT_BYTES, readRefsRequestSchema, readRefsResponseSchema, exportRequestSchema, exportRecordSchema, createExportResponseSchema, draftWriteRequestSchema, draftWriteResponseSchema, renameRequestSchema, renameResponseSchema, statusChangeRequestSchema, statusChangeResponseSchema, derivedNeighborsRequestSchema, derivedNeighborsResponseSchema, templateListQuerySchema, patternValidateRequestSchema, patternRunRequestSchema, patternRunResponseSchema, savedPatternRunRequestSchema, savedPatternRunResponseSchema, patternPreviewResponseSchema, patternValidateResponseSchema, savePatternRequestSchema, savedPatternSchema, patternListQuerySchema, patternListResponseSchema, changePatternRequestSchema, deletePatternResponseSchema, templateListResponseSchema, templateRunRequestSchema, templateRunResponseSchema, coverageRequestSchema, coverageResponseSchema, degreePreviewRequestSchema, edgeDetailSchema, edgePathSchema, entityLookupRequestSchema, degreePreviewSchema, entityPathSchema, entityQuerySchema, expandRequestSchema, expandResponseSchema, healthResponseSchema, signInFactsSchema, investigationListQuerySchema, investigationListResponseSchema, oversightListResponseSchema, investigationResponseSchema, meResponseSchema, entityReadResponseSchema, parseEdgeRefSegment, parseSourceLinkSegment, sourceLinkPathSchema, sourceLinkQuerySchema, openInvestigationRequestSchema, openInvestigationResponseSchema, readyResponseSchema, searchMoreRequestSchema, searchMoreAnswerSchema, searchRequestSchema, searchResultSchema, sourceProfileSchema, sourceTestReportSchema, sourcesResponseSchema, watchlistsResponseSchema, renameViewRequestSchema, restoreViewResponseSchema, saveViewRequestSchema, saveViewResponseSchema, viewListQuerySchema, viewListResponseSchema, ownedViewListResponseSchema, namedViewSchema, type AnswerTags, type ResolvedPrincipal, exportSchema, type StoredElements, type ThreadRetention } from '@neburyx/contracts';
import { z } from 'zod';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  LogController,
} from 'fastify';
import { setMaxListeners } from 'node:events';
import { AppError, RequestCancelled, codeForFailure, detailsOf, errorResponse, errorStatus } from './errors.js';
import { localPrincipalResolver, personAgainOf, principalOf, resolvePrincipals } from './identity/request-principal.js';
import { AI_ROUTE_CAPABILITY } from './identity/ai-capability.js';
import { enforceRouteCapabilities } from './identity/route-capabilities.js';
import { createRequestIdentity, PROOF_HEADER, type RequestIdentity } from './identity/request-checks.js';
import type { ServerSettings } from './identity/server-settings.js';
import type { AppStore } from './app-store.js';
import { deriveReferenceKeys, type ReferenceKeys } from './reference/keys.js';
import { canonicalLookup, canonicalOpen } from './reference/resolve.js';
import { createCoverageService } from './graph/coverage-service.js';
import { createReadRefsService } from './graph/read-refs-service.js';
import { createExportService } from './exports/export-service.js';
import { decisionMadeFor, keepingDecisions, sourceDecisionOf } from './identity/source-decision.js';
import { lookupCapabilities } from './lookup/capability.js';
import { openApproval } from './lookup/approval.js';
import { createLookupPreparer } from './lookup/prepare.js';
import { createLookupSender } from './lookup/send.js';
import { createLookupTransport, type LookupTransport } from './lookup/transport.js';
import { createLookupRunning, type LookupRunning } from './lookup/running.js';
import { createWatchlistsCapability } from './watchlists/capability.js';
import { EMPTY_WATCHLISTS, type WatchlistRegistry } from './watchlists/registry.js';
import { EMPTY_LOOKUP, type LookupRegistry } from './lookup/registry.js';
import { recordDelivery, replayDelivery, replayRefusal } from './audit/delivery.js';
import { dispositionOf, PERSISTED_PAYLOADS, type PersistedPayload } from './audit/persisted-payloads.js';
import { fingerprintOf, IDEMPOTENT_REPLAY_HEADER, idempotencyKeyOf, replayedSourceOf, runOnce, type ReplayedUnder } from './exports/idempotency.js';
import { elementsOfStoredRun } from './exports/replayed-run.js';
import { raiseMaskFloor, replayedBodyOf, revealValuesOf } from './masking/floor.js';
import { createRevealRecorder } from './masking/reveal.js';
import { createReleaseCheck } from './identity/release-check.js';
import { noteSourceOf } from './identity/request-sources.js';
import { DEFAULT_SHOWN_LIMITS, createShownReader } from './exports/shown-reader.js';
import type { ExportFileStore } from './exports/store.js';
import { createDegreePreviewService } from './graph/degree-preview-service.js';
import { createDerivedNeighborsService } from './graph/derived-neighbors-service.js';
import { createTemplateListService } from './graph/template-list-service.js';
import { createPatternPreviewService } from './patterns/preview-service.js';
import { createPatternRunService } from './patterns/run-service.js';
import { createPatternValidateService } from './patterns/validate-service.js';
import type { PatternHistory } from './patterns/pattern-events.js';
import { createSavedPatternService } from './patterns/saved-pattern-service.js';
import { createSavedPatternRunService } from './patterns/saved-run-service.js';
import { createPathsService } from './graph/paths-service.js';
import { createTemplateRunService } from './graph/template-run-service.js';
import type { TemplateProbe } from './graph/template-probes.js';
import { createExpandService } from './graph/expand-service.js';
import { createRankedReadGuard } from './graph/ranked-read-guard.js';
import { createDegreeCache, type DegreeCacheOptions } from './graph/degree-cache.js';
import { NO_DEGREE_VERDICTS, type DegreeVerdicts } from './source-test/usability.js';
import { createEdgeReader } from './edges/edge-reader.js';
import { createEntityReader, readMarked } from './entities/entity-reader.js';
import { createAccessTags } from './identity/access-tag.js';
import { asksForJsonOnly, REFUSAL_PAGE_CSP, refusalPage } from './source-links/refusal-page.js';
import { createSourceLinkService } from './source-links/source-link-service.js';
import { createSearchService } from './search/search-service.js';
import { createInvestigationService } from './investigations/investigation-service.js';
import { adminAuditExportRequestSchema, adminAuditQuerySchema, adminAuditResponseSchema, adminSourcesQuerySchema, adminSourcesResponseSchema } from '@neburyx/contracts';
import { EXPORT_RETENTION_KEY } from '@neburyx/contracts';
import { adminRow } from './registry/admin-projection.js';
import { createAuditExport, createAuditFileCheck } from './audit/admin-export.js';
import { createAuditView } from './audit/admin-view.js';
import { dayRetentionOf, deletedRetentionOf } from './settings/day-retention.js';
import { chatsAtClose, shownThreadRetention } from './settings/thread-retention.js';
import { readSavedLimits } from './mapping/limits.js';
import { ADMIN_LIMITS_PATH, registerAdminLimits } from './registry/admin-limits.js';
import { adminPage } from './registry/admin-page.js';
import { userDirectoryPage } from './directory/user-directory.js';
import { addTeamMember, createTeam, removeTeamMember, deleteTeam, renameTeam } from './directory/team-changes.js';
import { teamMembersPage, teamPage } from './directory/teams.js';
import { adminOverview } from './overview/admin-overview.js';
import { saveRole, saveStatus, transferInvestigations } from './directory/account-changes.js';
import { personGrants, savePersonGrants } from './directory/person-grants.js';
import { inviteUser, invitesPage, recoveryLink, revokeConsoleInvite } from './directory/invites.js';
import { createOversightList, requireAdministrator } from './investigations/oversight-list.js';
import { createOversightOpen } from './investigations/oversight-open.js';
import { createCaptureReader, sourceDatabaseOf } from './graph/capture-reader.js';
import { SOURCE_READ_AUDIT_ACTION, createElementsReader, createInvestigationCheck, createInvestigationIdentity, createSourceElementsReader } from './graph/elements-reader.js';
import { createCursorCodec, type CursorCodec } from './gate/cursor/codec.js';
import { createViewService } from './investigations/view-service.js';
import { createDraftBasis } from './investigations/draft-basis.js';
import { createStoredCheck } from './investigations/stored-check.js';
import { createReferenceCheck, createVisibleItems, namesNothing } from './investigations/visible-items.js';
import { createOwnedViewService } from './investigations/owned-view-service.js';
import { createStoredReferences } from './investigations/stored-references.js';
import { personAnswerOf, type DeclaredTypesOf } from './identity/source-decision.js';
import { viewUnderLimits } from './gate/source-view.js';
import { createSourceAccess } from './investigations/source-access.js';
import { createSavedLimitsReader, keepingLimits } from './mapping/limits-in-force.js';
import { createRequestLimiter, type RequestLimiter } from './rate/request-limiter.js';
import { defaultCatalog } from './gate/default-catalog.js';
import type { Gate, IndexReader, TemplateCatalog } from './gate/types.js';
import type { SchemaReadTally } from './gate/schema-read-tally.js';
import type { JobRunner } from './jobs/runner.js';
import type { MappingModel } from './mapping/model.js';
import { buildSourceProfile } from './registry/profile.js';
import { hiddenTypesNowOf, routeCatalogsFor } from './registry/route-catalogs.js';
import { sensitiveKeysOf, sensitivityVersionOf } from './mapping/sensitivity.js';
import { matchesEntityTag, profileTagOf } from './registry/etag.js';
import { identityHashOf, sourceIdentityOf } from './registry/identity-hash.js';
import { describedSource, listableViews, policyAnswer, sourcesOfPerson } from './registry/readable-sources.js';
import { reportInView } from './registry/report-view.js';
import { summariesOf } from './registry/summary.js';
import { readinessResponse } from './health/readiness.js';
import { communityAskClassifier, communityCaseSummarizer, communityEvidencePacks, communitySeams } from './seams/community-seams.js';
import { searchExactTemplate } from './gate/templates/search-exact.js';
import { createAskPatternFinder, createAskPatternLister } from './ask/patterns-lister.js';
import { createFileQueryRunner } from './ask/file-query-run.js';
import { createAskRunnerFactory } from './ask/ask-runner.js';
import { createSigner, deriveAuditPayloadKey, deriveSigningKey } from './ask/signing-key.js';
import type { CursorBinding } from './gate/cursor/codec.js';
import { mountExtensionRoutes, withExtensionAnswer, type ExtensionMount } from './profile/mount.js';
import { mountSignInRoutes, serialized } from './profile/sign-in-routes.js';
import { IDENTITY_NO_CHECK_MESSAGE } from './profile/extension.js';
import { personDecisionOf, privilegedAuditOf, readAuditOf, type AuditSink, type Principal, type Seams } from './seams/seams.js';
import { identityModeOf, signInFactsOf } from './identity/mode.js';
import type { RegisteredRoute, RouteCapability } from './permissions.js';
import { ADMIN_AI_DATA_URL, ADMIN_SETTINGS_URL, mountSettingsRoutes } from './settings/routes.js';
import { ADMIN_AI_CONNECTION_TEST_URL } from './settings/connection-test.js';
import { createSwitchLook, type SwitchLook } from './settings/switches.js';
import type { AiEnablement } from './profile/ai-enablement.js';
import { allUnknown, type ReachabilityView } from './source-ping/cache.js';
import type { SourceTester } from './source-test/tester.js';
import { FAILURE_SENTENCES, RULES_DIFFER_REASON } from './source-test/reasons.js';

export interface AppOptions {
  /** The days of the audit retention variable when the deployment sets it. */
  readonly pinnedRetention?: number | undefined;
  /** The chat retention of the deployment's variable, when it is set. */
  readonly pinnedThreadRetention?: ThreadRetention | undefined;
  readonly webRoot: string;
  readonly logger: FastifyBaseLogger;
  readonly store: AppStore;
  readonly jobs?: JobRunner | undefined;
  readonly seams?: Seams | undefined;
  /** Which answers of stored results need an event of their own; absent, the list in `audit/persisted-payloads.ts`. */
  readonly persistedPayloads?: readonly PersistedPayload[] | undefined;
  /** Whether the routes of the extension answer, which they are told; absent, they are told they are off. */
  readonly previewOn?: boolean | undefined;
  /** The extension is loaded for the agent alone: the provider features answer as when no extension is loaded. */
  readonly agentOnly?: boolean | undefined;
  /** What the environment says of the AI features; absent, a provider is configured where the extension serves them, and none is pinned. */
  readonly aiEnablement?: AiEnablement | undefined;
  /** What the console says of the AI features. Absent, it is read from the store where people sign in, and nothing the console saved applies elsewhere. */
  readonly switchLook?: SwitchLook | undefined;
  /** Why the agent is not available where no extension is loaded: the build has none, or the agent is switched off; absent, the status names no agent. */
  readonly agentUnavailable?: 'switched off' | 'not in this build' | undefined;
  /** Where the events of the pattern history are handed to be written; absent, the store writes each at once and an event it cannot write is dropped. */
  readonly patternHistory?: PatternHistory;
  /** What `/readyz` reports of the audit writers of this process; absent, all zero. */
  readonly auditCounts?: () => AuditCounts;
  /** Where the events of the extension's own routes are written; absent, the gate's audit of the seams. */
  readonly extensionAudit?: AuditSink | undefined;
  /** The edition `GET /v1/me` reports; absent, `enterprise` when an extension is given and `community` otherwise. */
  readonly edition?: 'community' | 'enterprise' | undefined;
  readonly mapping?: MappingModel | undefined;
  /** The lists the operator approved, loaded at start; absent, none. */
  readonly watchlists?: WatchlistRegistry | undefined;
  /** The outside lookups in flight, one per person; absent, one made for this application. */
  readonly lookupRunning?: LookupRunning | undefined;
  /** What sends an approved outside lookup; absent, the product's own, which reaches a destination only through the checks of the lookup transport. */
  readonly lookupTransport?: LookupTransport | undefined;
  /** The outside lookup destinations the operator authorized, loaded at start; absent, none. */
  readonly lookup?: LookupRegistry | undefined;
  readonly sourceTester?: SourceTester | undefined;
  readonly gate?: Gate | undefined;
  readonly indexes?: IndexReader | undefined;
  /** The process's count of schema reads by trace, which the extension's long work reads for its own trace. */
  readonly schemaReads?: SchemaReadTally | undefined;
  /** The keys of the reference tokens of keyed entity types; the source summary carries a demo case's keyed starting entity as a token. */
  readonly referenceKeys?: ReferenceKeys | undefined;
  /** Signs and checks the cursors of the lists of the application database; absent, a key made for this copy alone. */
  readonly cursors?: CursorCodec | undefined;
  /** The key that signs the Continue token of a heavy Ask run, derived from the cursor key material; absent, a key made for this copy alone. */
  readonly signingKey?: Buffer | undefined;
  /** The key of the payload hashes the audit keeps (`deriveAuditPayloadKey`); absent, one made for this process. */
  readonly auditPayloadKey?: Buffer | undefined;
  /** What the checks showed about how the source answers a count of neighbors; absent, every degree preview is bounded. */
  readonly degreeVerdicts?: DegreeVerdicts | undefined;
  /** Overrides the lifetime and size of the degree preview cache, which is only kept when the verdicts are given. */
  readonly degreeCache?: DegreeCacheOptions | undefined;
  readonly reachability?: ReachabilityView | undefined;
  readonly stopPing?: (() => void) | undefined;
  readonly drainPing?: (() => Promise<void>) | undefined;
  readonly closeSources?: (() => Promise<void>) | undefined;
  /** The request rate of this copy; a test passes one with its own clock. */
  readonly limiter?: RequestLimiter;
  /** Where export files are kept; without it the export routes are not registered. */
  readonly exportFiles?: ExportFileStore | undefined;
  /** The time an export is stamped with; a test passes its own. */
  readonly exportClock?: (() => Date) | undefined;
  /** The types each source declares, for a test of a policy that restricts some; without it a decision that restricts any type is refused. */
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  /** The catalog the gate validates against, which the template list describes; absent, the shipped one. */
  readonly catalog?: TemplateCatalog | undefined;
  /** The time a window of a template run counts back from; a test passes a fixed one. */
  readonly templateRunClock?: (() => Date) | undefined;
  /** The heavy-operation probes of the pattern templates (tests inject a map without one to reach an `unknown` estimate). */
  readonly templateProbes?: ReadonlyMap<string, TemplateProbe> | undefined;
  /** The enterprise extension, only when the preview switch is on; its routes are mounted and `GET /v1/me` says `enterprise`. */
  readonly extension?: ProfileExtension | undefined;
  /** The sign-in code, loaded where a mode is set: it brings its sign-in routes and none of what `extension` brings. */
  readonly identity?: ProfileExtension;
  /** The `server` settings, read where a sign-in mode is set: with them and the sign-in code, every request is checked for its connection and proofs. A start always gives them with the code; without them nothing is checked, which only a test may ask for. */
  readonly server?: ServerSettings | undefined;
  /** The build has the extension's code but it was not loaded (no setting asked for it): the status of evidence packs then says `not-configured`, not that the edition has none. */
  readonly extensionAvailable?: boolean;
}

const API_PREFIX = '/v1';
/** The audit action of a denied test of a source through the route. */
const SOURCE_TEST_AUDIT_ACTION = 'source.test';
const SOURCE_PROFILE_AUDIT_ACTION = 'source.profile';
const TEMPLATE_LIST_AUDIT_ACTION = 'template.list';
const LOOKUP_DESTINATIONS_AUDIT_ACTION = 'lookup.destinations';
/** The router answers a path parameter longer than its limit as an unknown route (404). No limit here leaves the length of a stable ID to its schema, which answers INVALID_REQUEST, and the length of the whole request line to the HTTP parser. */
const NO_PATH_PARAMETER_LIMIT = Number.MAX_SAFE_INTEGER;
const noQuerySchema = z.strictObject({});
const profileParamsSchema = z.strictObject({ id: z.string() });

/** A version in `If-Match` is the quoted integer the `ETag` of the same resource carried. */
const ifMatchSchema = z.string().regex(/^"[1-9][0-9]{0,9}"$/).transform((tag) => Number(tag.slice(1, -1)));

/** The draft is two documents, each at most twice `MAX_DRAFT_DOCUMENT_BYTES` where the stored one is already past it, so a body may hold four times that and its envelope. */
const DRAFT_BODY_LIMIT = 4 * MAX_DRAFT_DOCUMENT_BYTES + 4096;
/** An export names the items it holds by reference, in a body of at most one megabyte. */
const EXPORT_BODY_LIMIT = 1_048_576;
const NO_AUDIT_COUNTS = (): AuditCounts => ({ written: 0, failed: 0, dropped: 0, queued: 0 });

const PROBE_PATHS: ReadonlySet<string> = new Set(['/healthz', '/readyz']);
const TRACE_HEADER = 'x-trace-id';
const UNMATCHED_ROUTE = 'unmatched';
const UNHANDLED_ERROR_KIND = 'unhandled_error';

function newTraceId(): string {
  return `tr-${randomUUID()}`;
}

function isApiPath(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  return path === API_PREFIX || path.startsWith(`${API_PREFIX}/`);
}

function sendApiError(reply: FastifyReply, request: FastifyRequest, code: ErrorCode, details?: unknown): FastifyReply {
  const body = errorResponse(code, request.id, details);
  const waitMs = code === 'RATE_LIMITED' || code === 'SOURCE_UNAVAILABLE' ? body.error.details?.retryAfterMs : undefined;
  if (waitMs !== undefined) reply.header('retry-after', String(Math.ceil(waitMs / 1000)));
  return reply
    .header(TRACE_HEADER, request.id)
    .code(errorStatus(code))
    .send(body);
}

const apiRoutes = new WeakMap<FastifyInstance, { readonly method: string; readonly url: string }[]>();

export function apiRoutesOf(app: FastifyInstance): readonly { readonly method: string; readonly url: string }[] {
  return apiRoutes.get(app) ?? [];
}

const appSeams = new WeakMap<FastifyInstance, Seams>();
const registeredRoutes = new WeakMap<FastifyInstance, RegisteredRoute[]>();

/** Every route the application registered, whatever its path, with the permission it declared; the web build's file routes are left out. */
export function registeredRoutesOf(app: FastifyInstance): readonly RegisteredRoute[] {
  return registeredRoutes.get(app) ?? [];
}

export function seamsOf(app: FastifyInstance): Seams {
  const seams = appSeams.get(app);
  if (!seams) throw new Error('seamsOf was given an app that buildApp did not build');
  return seams;
}

const SIGNAL_LISTENERS = 32;

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  let identity: RequestIdentity | undefined;
  if (options.identity !== undefined && options.server !== undefined) {
    const guard = options.identity.requestGuard?.();
    if (guard === undefined) throw new Error(IDENTITY_NO_CHECK_MESSAGE);
    identity = createRequestIdentity({ settings: options.server, guard, audit: (options.seams ?? communitySeams()).audit });
  }
  const completed = new WeakSet<FastifyRequest>();
  const cancels = new WeakMap<FastifyRequest, AbortController>();
  /** Aborted when the client closes the connection before the answer is written; the request stream's own close also fires once the body is read, so it is the response's close that counts. */
  const controllerOf = (request: FastifyRequest): AbortController => {
    const found = cancels.get(request);
    if (found !== undefined) return found;
    const held = new AbortController();
    // one request has a handful of reads at once (a search makes up to seven), each with a listener in the slot queue and one in the adapter, removed when it ends: the default of ten is below that
    setMaxListeners(SIGNAL_LISTENERS, held.signal);
    cancels.set(request, held);
    return held;
  };
  const signalOf = (request: FastifyRequest): AbortSignal => controllerOf(request).signal;
  const unmatched = new WeakSet<FastifyRequest>();
  const waiting = new WeakSet<Socket>();
  const inFlight = new WeakMap<Socket, { readonly request: FastifyRequest; readonly reply: FastifyReply }[]>();

  function logCompleted(request: FastifyRequest, reply: FastifyReply, aborted: boolean, statusCode?: number): void {
    if (completed.has(request)) return;
    completed.add(request);
    const queue = inFlight.get(request.raw.socket);
    const position = queue?.findIndex((entry) => entry.request === request) ?? -1;
    if (position >= 0) queue?.splice(position, 1);
    request.log.info(
      {
        event: 'request.completed',
        method: request.method,
        route:
          request.is404 || unmatched.has(request) ? UNMATCHED_ROUTE : (request.routeOptions.url ?? UNMATCHED_ROUTE),
        statusCode: statusCode ?? reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
        ...(aborted ? { aborted: true } : {}),
      },
      'request completed',
    );
  }

  function writeParserFailure(socket: Socket, traceId: string, headOnly: boolean): void {
    const body = JSON.stringify(errorResponse('INVALID_REQUEST', traceId));
    socket.end(
      `HTTP/1.1 400 Bad Request\r\nx-trace-id: ${traceId}\r\ncontent-type: application/json\r\n${identity?.rawHeaderLines ?? ''}` +
        `content-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${headOnly ? '' : body}`,
    );
  }

  function answerUnparsedData(socket: Socket): void {
    const traceId = newTraceId();
    options.logger.info(
      { event: 'request.completed', traceId, method: 'unknown', route: UNMATCHED_ROUTE, statusCode: 400, durationMs: 0 },
      'request completed',
    );
    writeParserFailure(socket, traceId, false);
  }

  function answerParserFailure(socket: Socket): void {
    const queue = inFlight.get(socket) ?? [];
    const last = queue.at(-1);
    const owner = last !== undefined && !last.request.raw.complete ? last : undefined;
    const pending = owner === undefined ? queue : queue.slice(0, -1);
    const lastPending = pending.at(-1);
    if (lastPending !== undefined) {
      // Responses go out in the order the requests came in, so the bad data waits for the ones before it.
      if (waiting.has(socket)) return;
      waiting.add(socket);
      lastPending.reply.raw.once('close', () => {
        waiting.delete(socket);
        if (socket.writable) answerParserFailure(socket);
      });
      return;
    }
    if (owner === undefined) return answerUnparsedData(socket);
    if (owner.reply.raw.headersSent) {
      logCompleted(owner.request, owner.reply, true);
      socket.destroy();
      return;
    }
    logCompleted(owner.request, owner.reply, false, 400);
    writeParserFailure(socket, owner.request.id, owner.request.method === 'HEAD');
  }

  const app = Fastify({
    loggerInstance: options.logger,
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: 'traceId' }),
    genReqId: newTraceId,
    routerOptions: { maxParamLength: NO_PATH_PARAMETER_LIMIT },
    requestIdHeader: false,
    frameworkErrors: (_error, request, reply) => {
      identity?.setHeaders(request, reply);
      sendApiError(reply, request, 'INVALID_REQUEST');
      logCompleted(request, reply, false);
    },
    clientErrorHandler: (_error, socket) => {
      if (socket.writable) answerParserFailure(socket);
    },
  });

  let stoppingJobs: Promise<void> | undefined;
  app.addHook('preClose', () => {
    options.stopPing?.();
    stoppingJobs = options.jobs?.stop();
    stoppingJobs?.catch(() => undefined);
  });
  app.addHook('onClose', async () => {
    await stoppingJobs;
    await options.drainPing?.();
    await options.closeSources?.();
    await options.store.close();
  });

  const routes: { readonly method: string; readonly url: string }[] = [];
  apiRoutes.set(app, routes);
  const registered: RegisteredRoute[] = [];
  registeredRoutes.set(app, registered);
  const getRoutesWithHead = new Set<string>();
  // installed before any route exists, so a route added anywhere is seen; only the web build's file routes are skipped
  let registeringWebFiles = false;
  app.addHook('onRoute', (route) => {
    if (registeringWebFiles) {
      route.config = { ...route.config, permission: 'public' };
      return;
    }
    for (const method of [route.method].flat()) registered.push({ method, url: route.url, permission: route.config?.permission, ...(route.config?.capability === undefined ? {} : { capability: route.config.capability }) });
    if (!route.url.startsWith(API_PREFIX) && !PROBE_PATHS.has(route.url)) return;
    const headIsGenerated = getRoutesWithHead.has(route.url);
    for (const method of [route.method].flat()) {
      if (method === 'GET' && route.exposeHeadRoute !== false) getRoutesWithHead.add(route.url);
      if (!(method === 'HEAD' && headIsGenerated)) routes.push({ method, url: route.url });
    }
  });

  // where people sign in, no spelling of the entry page is served as the built file: each falls to the handler that answers with the tagged page
  const entryPage = entryPageOf(options.webRoot, identityModeOf(options.mapping ?? { sources: [] }));
  const builtFile = (pathname: string): boolean => entryPage === undefined || (pathname !== '/' && pathname !== '/index.html');

  registeringWebFiles = true;
  try {
    // the address of a page can be a signed link, which no later request of that page may carry: the entry page sends its address to nobody, with or without a sign-in mode
    await app.register(fastifyStatic, {
      root: options.webRoot,
      allowedPath: builtFile,
      setHeaders: (reply, path) => {
        if (basename(path) === 'index.html') void reply.header('referrer-policy', 'no-referrer');
      },
    });
  } finally {
    registeringWebFiles = false;
  }

  app.addHook('onRequest', async (request, reply) => {
    inFlight.set(request.raw.socket, [...(inFlight.get(request.raw.socket) ?? []), { request, reply }]);
    reply.header(TRACE_HEADER, request.id);
    identity?.setHeaders(request, reply);
    // set before the person is resolved, so a refusal says it too
    if (request.routeOptions.config.signIn === true || request.routeOptions.url === '/v1/admin/sources' || request.routeOptions.url === '/v1/admin/audit' || request.routeOptions.url === '/v1/admin/overview' || request.routeOptions.url === '/v1/admin/users' || request.routeOptions.url === '/v1/admin/teams' || request.routeOptions.url === '/v1/admin/teams/:id/members' || request.routeOptions.url === '/v1/admin/invites' || request.routeOptions.url === ADMIN_LIMITS_PATH || request.routeOptions.url === ADMIN_AI_DATA_URL || request.routeOptions.url === ADMIN_AI_CONNECTION_TEST_URL || request.routeOptions.url?.startsWith(ADMIN_SETTINGS_URL) === true || request.routeOptions.url === '/v1/admin/users/:id/grants' || request.routeOptions.url === '/v1/admin/users/:id/role' || request.routeOptions.url === '/v1/admin/users/:id/disable' || request.routeOptions.url === '/v1/admin/users/:id/enable' || request.routeOptions.url === '/v1/admin/users/:id/reset-password' || request.routeOptions.url === '/v1/admin/users/:id/reset-mfa' || request.routeOptions.url === '/v1/admin/users/:id/transfer-investigations') reply.header('Cache-Control', 'no-store');
    reply.raw.once('close', () => {
      const aborted = !reply.raw.writableFinished;
      if (aborted) controllerOf(request).abort();
      logCompleted(request, reply, aborted);
    });
    const servedByApiRoute = request.routeOptions.url?.startsWith(API_PREFIX) ?? false;
    if (isApiPath(request.url) && !servedByApiRoute) {
      unmatched.add(request);
      return sendApiError(reply, request, 'NOT_FOUND');
    }
    return undefined;
  });

  if (identity !== undefined) {
    app.addHook('onRequest', identity.check);
    app.addHook('onSend', async (request, reply, payload) => {
      identity.setHeaders(request, reply);
      return payload;
    });
  }
  const principals = options.seams?.principals ?? options.extension?.principalResolver?.() ?? localPrincipalResolver(options.store);
  resolvePrincipals(app, principals, (options.seams ?? communitySeams()).audit, identity);
  // one look at the person before anything is released, on every route that resolved one
  const release = createReleaseCheck(app, { again: personAgainOf(principals, identity), policy: (options.seams ?? communitySeams()).policy, declaredTypesOf: options.declaredTypesOf, audit: (options.seams ?? communitySeams()).audit, durableAudit: readAuditOf(options.seams ?? communitySeams()) });
  /** A change takes the look before release ahead of its write, so that a refusal changes nothing. */
  const beforeWriteOf = (request: FastifyRequest) => (): Promise<void> => release.of(request).confirm();
  const lookOf = (request: FastifyRequest) => (): Promise<void> => release.of(request).confirm();
  /** The looks at the person of a request that is run once per key. */
  const keyedLooksOf = (request: FastifyRequest) => ({
    lookRefused: (): boolean => release.of(request).refused(),
    beforeKeeping: beforeWriteOf(request),
    beforeRelease: (): Promise<void> => release.of(request).confirmForRelease(),
    inPlaceOf: (error: unknown): Promise<unknown> => release.of(request).refusedInPlaceOf(error),
  });
  enforceRouteCapabilities(app, (options.seams ?? communitySeams()).policy, (options.seams ?? communitySeams()).audit);
  // what an investigation says of an AI feature is told only to a person who may use it
  const extensionFor = async (principal: Principal) => {
    try {
      const decision = await personDecisionOf((options.seams ?? communitySeams()).policy, { principal });
      return decision.allowed && decision.capabilities.includes('ai') ? options.extension : undefined;
    } catch {
      return undefined;
    }
  };
  const fallbackKeyMaterial = randomBytes(32);
  const listCursors = options.cursors ?? createCursorCodec({ key: fallbackKeyMaterial, clock: Date.now });
  const signApproval = createSigner(options.signingKey ?? deriveSigningKey(fallbackKeyMaterial));
  const openHeldApproval = (token: string) => {
    const opened = openApproval(signApproval, token, Date.now());
    return opened === undefined || opened.expiresAtMs <= Date.now() ? undefined : opened.approval;
  };
  const floorPolicy = (options.seams ?? communitySeams()).policy;
  const revealRecorder = createRevealRecorder({ mapping: options.mapping ?? { sources: [] }, audit: readAuditOf(options.seams ?? communitySeams()), refusals: (options.seams ?? communitySeams()).audit, records: { readExport: (id, ownerId) => options.store.readExport(id, ownerId), readInvestigation: (id, ownerId) => options.store.readInvestigation(id, ownerId), readRunnablePattern: (id, ownerId) => options.store.readRunnablePattern(id, ownerId), openApproval: openHeldApproval }, logger: options.logger, declaredTypesOf: options.declaredTypesOf });
  raiseMaskFloor(app, floorPolicy, revealRecorder);

  app.addHook('onResponse', async (request, reply) => {
    logCompleted(request, reply, false);
  });

  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof RequestCancelled) {
      // the client is gone: there is nobody to answer, and the one log line is the request's completion
      reply.hijack();
      return;
    }
    const failure = await release.of(request).refusedInPlaceOf(error).catch((unread: unknown) => unread);
    const code = codeForFailure(failure);
    if (code === 'INTERNAL_ERROR') {
      request.log.error({ event: 'request.failed', errorKind: UNHANDLED_ERROR_KIND }, 'request failed');
    }
    return sendApiError(reply, request, code, detailsOf(failure));
  });

  app.setNotFoundHandler(async (request, reply) => {
    const servesPage = (request.method === 'GET' || request.method === 'HEAD') && !isApiPath(request.url);
    if (!servesPage) return sendApiError(reply, request, 'NOT_FOUND');
    if (entryPage === undefined) return reply.sendFile('index.html');
    // kept in no cache and with no validator, so a deployment whose sign-in mode changed is never answered from an older copy
    return reply.header('cache-control', 'no-store').type('text/html; charset=utf-8').send(entryPage);
  });

  app.get('/healthz', { config: { permission: 'public' } }, async () => healthResponseSchema.parse({ status: 'ok' }));

  const reachability = options.reachability ?? allUnknown(options.mapping?.sources.length ?? 0);

  app.get('/readyz', { config: { permission: 'public' } }, async (_request, reply) => {
    const signIn = options.identity !== undefined;
    const { statusCode, body } = readinessResponse(await options.store.readiness({ retention: signIn }), reachability.counts(), (options.auditCounts ?? NO_AUDIT_COUNTS)(), signIn);
    return reply.code(statusCode).send(readyResponseSchema.parse(body));
  });

  const mapping: MappingModel = options.mapping ?? { sources: [] };
  // what the console saved applies only where people sign in; elsewhere the deployment's settings alone decide
  const signInHere = identity !== undefined && identityModeOf(mapping) !== 'none';
  const switchLook = options.switchLook ?? (signInHere && options.extension !== undefined ? createSwitchLook(options.store, options.logger) : undefined);
  const limiter = options.limiter ?? createRequestLimiter();
  app.addHook('onClose', async () => limiter.close());
  const referenceKeys = options.referenceKeys ?? deriveReferenceKeys(randomBytes(32));
  const accessTags = createAccessTags(referenceKeys.accessTag);
  const savedLimits = createSavedLimitsReader(options.identity?.sourceLimits, (traceId) => options.logger.warn({ event: 'gate.saved_limits_unavailable', traceId }, 'saved source limits are unavailable'));
  // the services and the gate of one request are held to one answer of the saved limits
  app.addHook('preHandler', (_request, _reply, done) => keepingLimits(done));
  const access = createSourceAccess({ savedLimits, mapping, tags: accessTags, seams: options.seams ?? communitySeams(), durableAudit: readAuditOf(options.seams ?? communitySeams()), declaredTypesOf: options.declaredTypesOf, logger: options.logger, limiter });
  const sourceIdentity = (sourceId: string): string => {
    const source = mapping.sources.find((candidate) => candidate.id === sourceId);
    return source === undefined ? '' : identityHashOf(source);
  };
  /** What an answer about one source says of it, from the decisions of the request that made it: see `answerTagFields`. Asked inside `keepingDecisions`. */
  const answerTagsFor = (principal: Pick<ResolvedPrincipal, 'id' | 'grantsVersion'>, sourceId: string): AnswerTags => accessTags.tagsOf(principal, sourceId, decisionMadeFor(principal.id, sourceId), sourceIdentity(sourceId));

  app.get('/v1/auth/sign-in', { exposeHeadRoute: false, config: { permission: 'public', signIn: true } }, async (request, reply) => {
    void reply.header('Cache-Control', 'no-store');
    const before = identity?.preSession(request);
    if (before !== undefined) {
      if (before.cookie !== undefined) void reply.header('Set-Cookie', serialized(before.cookie));
      void reply.header(PROOF_HEADER, before.proof);
    }
    return signInFactsSchema.parse(signInFactsOf(mapping));
  });

  app.get('/v1/me', { exposeHeadRoute: false, config: { permission: 'principal', withoutRole: true } }, async (request, reply) => {
    const principal = principalOf(request);
    const proof = identity?.sessionProof(request);
    if (proof !== undefined) void reply.header(PROOF_HEADER, proof);
    void reply.header('Cache-Control', 'no-store');
    const { policy } = options.seams ?? communitySeams();
    const [deployment, rows, decision, readable] = await Promise.all([
      options.store.deployment(),
      principal.role === null ? [] : options.store.listSources(),
      policyAnswer(() => personAnswerOf(policy, principal)),
      principal.role === null ? new Map<string, never>() : sourcesOfPerson(policy, mapping, principal, options.declaredTypesOf),
    ]);
    // a policy that cannot answer for the person has not said that nothing is readable
    if (!decision.allowed && decision.reason === 'policy-unavailable') throw new AppError('INTERNAL_ERROR');
    const sources = summariesOf(rows, mapping, undefined, options.referenceKeys).flatMap(({ id: sourceId, synthetic }) => {
      const listed = readable.get(sourceId);
      if (listed === undefined) return [];
      const { decision: held, confirmed } = listed;
      const source = mapping.sources.find((candidate) => candidate.id === sourceId);
      // where the record does not bear the rules out, nothing the page holds of the source is confirmed: it says of it what it says where no decision was made
      const standing = confirmed ? held : undefined;
      const mark = standing === undefined ? undefined : accessTags.markOf(principal.id, standing, source);
      const tags = accessTags.tagsOf(principal, sourceId, standing, source === undefined ? undefined : identityHashOf(source));
      // with no decision nothing is offered: no right to values, and they are drawn masked
      const allowed = { viewSensitive: held?.sensitiveGrant === true, maskedByPolicy: held?.maskSensitive !== false, canReveal: held?.mayReveal === true };
      return [{ sourceId, ...allowed, synthetic, ...(mark === undefined ? {} : { access: mark.access }), ...tags }];
    });
    return meResponseSchema.parse({ ...deployment, principal: { id: principal.id, displayName: principal.displayName, role: principal.role, ...(principal.localAccount === true ? { localAccount: true } : {}) }, capabilities: decision.allowed ? decision.capabilities : [], edition: options.edition ?? (options.extension === undefined ? 'community' : 'enterprise'), sources });
  });

  app.get('/v1/me/preferences', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    if (!noQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
    const principal = principalOf(request);
    return preferencesResponseSchema.parse({ preferences: await options.store.readPreferences(principal.id) });
  });

  app.put('/v1/me/preferences', { config: { permission: 'principal' } }, async (request) => {
    const body = preferencesWriteRequestSchema.safeParse(request.body);
    if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
    const principal = principalOf(request);
    return preferencesResponseSchema.parse({ preferences: await options.store.writePreferences(principal.id, body.data.preferences, beforeWriteOf(request)) });
  });
  app.get('/v1/ai/status', { exposeHeadRoute: false, config: { permission: 'principal' } }, async () => aiStatusResponseSchema.parse(await currentAi()));

  const evidencePackStatus = (): EvidencePackStatus => {
    const seams = options.seams ?? communitySeams();
    const store = seams.evidencePacks !== undefined && seams.evidencePacks !== communityEvidencePacks ? seams.evidencePacks : (options.extension?.evidencePacks?.() ?? communityEvidencePacks);
    if (store === communityEvidencePacks && options.extensionAvailable === true) return evidencePackStatusSchema.parse({ available: false, reason: 'not-configured' });
    return evidencePackStatusSchema.parse(store.availability());
  };
  app.get('/v1/evidence-packs/status', { exposeHeadRoute: false, config: { permission: 'principal' } }, async () => evidencePackStatus());
  // the capture route is the evidence extension's when it is loaded; a build with none answers the one refusal, without reading the body, and the path is registered once either way
  if (options.extension?.routeGroups.some((group) => group.routes.some((route) => route.method === 'POST' && route.url === EVIDENCE_PACK_CAPTURE_URL)) !== true) {
    app.post(EVIDENCE_PACK_CAPTURE_URL, { config: { permission: 'principal' } }, async () => {
      const status = evidencePackStatus();
      throw new AppError('EVIDENCE_UNAVAILABLE', { reason: status.available ? 'not-in-this-edition' : status.reason });
    });
  }
  // the two lists of packs are the extension's when it is loaded; a build with none validates the query and answers the one refusal, reading nothing
  for (const listUrl of [EVIDENCE_PACK_LIST_URL, EVIDENCE_PACK_INVESTIGATION_LIST_URL]) {
    if (options.extension?.routeGroups.some((group) => group.routes.some((route) => route.method === 'GET' && route.url === listUrl)) === true) continue;
    app.get(listUrl, { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const parsed = evidencePackListQuerySchema.safeParse(request.query);
      if (!parsed.success) throw new AppError('INVALID_REQUEST');
      const { limit } = parsed.data;
      if (limit !== undefined) {
        if (!/^[0-9]+$/.test(limit) || Number(limit) < 1) throw new AppError('INVALID_REQUEST');
        if (Number(limit) > EVIDENCE_PACK_LIST_MAX_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: EVIDENCE_PACK_LIST_MAX_LIMIT });
      }
      const status = evidencePackStatus();
      throw new AppError('EVIDENCE_UNAVAILABLE', { reason: status.available ? 'not-in-this-edition' : status.reason });
    });
  }

  // the same for the two routes that read a stored pack: the evidence extension's when it is loaded, otherwise the path and the query are checked as it would check them and the one refusal answers, before anything is read
  for (const url of [EVIDENCE_PACK_READ_URL, EVIDENCE_PACK_DOWNLOAD_URL]) {
    if (options.extension?.routeGroups.some((group) => group.routes.some((route) => route.method === 'GET' && route.url === url)) === true) continue;
    app.get(url, { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      if (!evidencePackReadParamsSchema.safeParse(request.params).success || !evidencePackReadQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
      const status = evidencePackStatus();
      throw new AppError('EVIDENCE_UNAVAILABLE', { reason: status.available ? 'not-in-this-edition' : status.reason });
    });
  }

  // the assistant answers that it is not available while no AI code is loaded for it (no provider, or every AI feature off, the extension loaded for the agent alone or not at all); with the code loaded its own route answers
  if (options.extension === undefined || options.agentOnly === true) {
    app.post('/v1/assistant/turns', { config: { permission: 'principal', capability: AI_ROUTE_CAPABILITY } }, async () => {
      throw new AppError('ACCESS_DENIED', { reason: 'ai-off' });
    });
    app.get('/v1/assistant/investigations/:id/thread', { exposeHeadRoute: false, config: { permission: 'principal', capability: AI_ROUTE_CAPABILITY } }, async () => {
      throw new AppError('ACCESS_DENIED', { reason: 'ai-off' });
    });
    app.post('/v1/assistant/investigations/:id/thread/clear', { config: { permission: 'principal', capability: AI_ROUTE_CAPABILITY } }, async () => {
      throw new AppError('ACCESS_DENIED', { reason: 'ai-off' });
    });
  }

  const askRunners: { current?: NonNullable<ExtensionMount['askRunnerFor']> } = {};
  const askSourceChecks: { current?: NonNullable<ExtensionMount['askSourceReadableFor']> } = {};
  const askPatternLists: { current?: NonNullable<ExtensionMount['askPatternsFor']> } = {};
  const askPatternFinders: { current?: NonNullable<ExtensionMount['askPatternFindFor']> } = {};
  const captureReaders: { current?: NonNullable<ExtensionMount['readCaptureFor']> } = {};
  const elementReaders: { current?: NonNullable<ExtensionMount['readElementsFor']>; source?: NonNullable<ExtensionMount['readSourceElementsFor']> } = {};
  const investigationChecks: { current?: NonNullable<ExtensionMount['investigationReadableFor']> } = {};
  const replayChecks: { current?: NonNullable<NonNullable<ExtensionMount['idempotency']>['stillShown']> } = {};
  const storedChecks: { current?: NonNullable<ExtensionMount['checkStoredFor']> } = {};
  const investigationIdentities: { current?: NonNullable<ExtensionMount['investigationIdentityFor']> } = {};
  const investigationAnchors: { current?: NonNullable<ExtensionMount['investigationAnchorFor']> } = {};
  const chatInvestigationLists: { current?: NonNullable<ExtensionMount['chatInvestigationsFor']> } = {};
  const extensionCursors: { current?: NonNullable<ExtensionMount['cursorsFor']> } = {};
  const listVersions: { current?: NonNullable<ExtensionMount['listVersionFor']> } = {};
  const investigationLabelLists: { current?: NonNullable<ExtensionMount['investigationLabelsFor']> } = {};
  const investigationSources: { current?: NonNullable<ExtensionMount['investigationSourceFor']> } = {};
  const aiNotesCapabilities: { current?: NonNullable<ExtensionMount['aiNotesFor']> } = {};
  const clientAddressFor = identity?.clientAddress;
  if (options.identity !== undefined) mountSignInRoutes(app, options.identity, clientAddressFor, signalOf);
  if (options.extension !== undefined) {
    mountSignInRoutes(app, options.extension, clientAddressFor, signalOf);
    mountExtensionRoutes(app, options.extension, {
      previewOn: options.previewOn === true,
      switchLook,
      threadRetention: () => shownThreadRetention({ pinned: options.pinnedThreadRetention, store: options.store }),
      audit: options.extensionAudit ?? (options.seams ?? communitySeams()).audit,
      askClassifier: (options.seams ?? communitySeams()).askClassifier ?? communityAskClassifier,
      caseSummarizer: (options.seams ?? communitySeams()).caseSummarizer ?? communityCaseSummarizer,
      idempotency: {
        store: options.store,
        policy: (options.seams ?? communitySeams()).policy,
        declaredTypesOf: options.declaredTypesOf,
        stillReadable: (sourceId) => Promise.resolve(mapping.sources.some((source) => source.id === sourceId)),
        sourceIdentity: (sourceId) => replayedSourceOf(mapping.sources, sourceId),
        replayAudit: readAuditOf(options.seams ?? communitySeams()),
        refusalAudit: (options.seams ?? communitySeams()).audit,
        stillShown: (call, under, elements) => replayChecks.current?.(call, under, elements) ?? Promise.resolve(false),
      },
      signText: createSigner(options.signingKey ?? deriveSigningKey(fallbackKeyMaterial)),
      ...(principals.current === undefined ? {} : { currentPrincipal: principals.current }),
      release,
      askRunnerFor: (context) => askRunners.current?.(context),
      askSourceReadableFor: (context) => askSourceChecks.current?.(context),
      askPatternsFor: (context) => askPatternLists.current?.(context),
      askPatternFindFor: (context) => askPatternFinders.current?.(context),
      catalogsFor: (principal) => routeCatalogsFor((options.seams ?? communitySeams()).policy, mapping, principal, options.declaredTypesOf),
      hiddenTypesNowFor: (principal) => (sourceId) => hiddenTypesNowOf((options.seams ?? communitySeams()).policy, mapping, principal, sourceId, options.declaredTypesOf),
      sensitiveKeys: (sourceId) => sensitiveKeysOf(mapping.sources.find((source) => source.id === sourceId)),
      sensitivityVersion: (sourceId) => sensitivityVersionOf(mapping.sources.find((source) => source.id === sourceId)),
      // a source that is no longer in the mapping has no version, so nothing bound to one matches it
      mappingVersion: (sourceId) => mapping.sources.find((source) => source.id === sourceId)?.configHash ?? '',
      sourceIdentity,
      answerTagsFor,
      watchlistsFor: ({ signal }) => createWatchlistsCapability(options.watchlists ?? EMPTY_WATCHLISTS, signal),
      ...(options.schemaReads === undefined ? {} : { schemaReadsFor: options.schemaReads.track }),
      revealValuesFor: (request) => revealValuesOf(floorPolicy, revealRecorder, request),
      readCaptureFor: (context) => captureReaders.current?.(context),
      readElementsFor: (context) => elementReaders.current?.(context),
      readSourceElementsFor: (context) => elementReaders.source?.(context),
      investigationReadableFor: (context) => investigationChecks.current?.(context),
      checkStoredFor: (context) => storedChecks.current?.(context),
      investigationIdentityFor: (context) => investigationIdentities.current?.(context),
      investigationAnchorFor: (context) => investigationAnchors.current?.(context),
      chatInvestigationsFor: (context) => chatInvestigationLists.current?.(context),
      cursorsFor: (context) => extensionCursors.current?.(context),
      listVersionFor: (context) => listVersions.current?.(context),
      investigationLabelsFor: (context) => investigationLabelLists.current?.(context),
      aiNotesFor: (context) => aiNotesCapabilities.current?.(context),
      investigationSourceFor: (context) => investigationSources.current?.(context),
      signalOf,
      abortOf: (request, reason) => controllerOf(request).abort(reason),
    });
  }

  const sourcePage = async (request: FastifyRequest, admin?: { readonly cursor?: string | undefined }) => {
    const principal = principalOf(request);
    const { views, unserved } = await listableViews((options.seams ?? communitySeams()).policy, mapping, principal, options.declaredTypesOf);
    const ids = [...views.keys(), ...unserved];
    const page = admin === undefined ? { ids, nextCursor: null } : adminPage(principal, ids, listCursors, admin.cursor);
    const rows = await options.store.listSources(page.ids);
    const listed = new Set(rows.map((row) => row.id));
    const checked = mapping.sources.filter((source) => listed.has(source.id) && views.has(source.id)).map((source) => ({ id: source.id, identityHash: identityHashOf(source), configHash: source.configHash }));
    const unreadable = (sourceId: string): void => options.logger.warn({ event: 'source.check_unreadable', sourceId }, 'a stored check could not be read');
    const latest = await options.store.latestChecksFor(checked, unreadable);
    // the state of a narrowed view is worked out from the check that reached the source, however long ago
    const narrowed = checked.filter((source) => views.get(source.id)?.restriction !== undefined);
    const reached = narrowed.length === 0 ? [] : await options.store.latestQualifyingChecks(narrowed, new Date(0).toISOString(), unreadable);
    // the figures of a stored check were read, and audited, when the check ran; the list says whether handing them out again needs an event of its own
    if ((admin === undefined ? latest.length > 0 : rows.length > 0) && dispositionOf(options.persistedPayloads ?? PERSISTED_PAYLOADS, admin === undefined ? 'sources.stored-check' : 'admin-sources.stored-check') === 'delivery-event') {
      await recordDelivery(readAuditOf(options.seams ?? communitySeams()), { actorId: principal.id, actorRole: principal.role, action: 'source.list', result: 'success', traceId: request.id }, options.logger);
    }
    // the list states the limits in force; with the saved ones unreadable every read is refused and it states none
    const saved = await readSavedLimits(options.identity?.sourceLimits, [...views.keys()], () => options.logger.warn({ event: 'gate.saved_limits_unavailable', traceId: request.id }, 'saved source limits are unavailable'));
    const stated = new Map([...views].map(([id, view]) => [id, viewUnderLimits(view, saved === 'unavailable' ? undefined : saved.get(id))]));
    const summaries = summariesOf(rows, mapping, new Map(latest.map((check) => [check.sourceId, check.report])), options.referenceKeys, stated, new Map(reached.map((check) => [check.sourceId, check.report])), { sourceIds: unserved, reason: principal.role === 'administrator' ? RULES_DIFFER_REASON : FAILURE_SENTENCES.unreachable });
    const items = saved === 'unavailable' ? summaries.map(({ timeoutMs: _timeoutMs, maxHops: _maxHops, ...summary }) => summary) : summaries;
    return { items, nextCursor: page.nextCursor };
  };

  app.get('/v1/sources', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    if (!noQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
    return sourcesResponseSchema.parse(await sourcePage(request));
  });

  app.get('/v1/admin/sources', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = principalOf(request);
    const seams = options.seams ?? communitySeams();
    const action = 'access.denied';
    // The local workspace principal has the Administrator role too, but it has no signed-in person.
    if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
      await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
    const query = adminSourcesQuerySchema.safeParse(request.query);
    if (!query.success) throw new AppError('INVALID_REQUEST');
    const { items, nextCursor } = await sourcePage(request, query.data);
    const served = items.filter((item) => item.mappingSummary !== null).map((item) => item.id);
    const counts = served.length === 0 ? undefined : await options.identity?.sourceAccessTotals?.(served).catch(() => {
      options.logger.warn({ event: 'admin.access_totals_unavailable', traceId: request.id }, 'source access totals are unavailable');
      return undefined;
    });
    const saved = await readSavedLimits(options.identity?.sourceLimits, served, () => options.logger.warn({ event: 'admin.saved_limits_unavailable', traceId: request.id }, 'saved source limits are unavailable'));
    const page = items.map((item) => adminRow(item, mapping.sources.find(({ id }) => id === item.id), counts?.get(item.id), saved));
    return adminSourcesResponseSchema.parse({ items: page, nextCursor });
  });

  app.get('/v1/admin/audit', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = principalOf(request);
    const seams = options.seams ?? communitySeams();
    const action = 'access.denied';
    // The local workspace principal has the Administrator role too, but it has no signed-in person.
    if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
      await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
    const query = adminAuditQuerySchema.safeParse(request.query);
    if (!query.success) throw new AppError('INVALID_REQUEST');
    const read = createAuditView({ cursors: listCursors, store: options.store, mapping, policy: seams.policy, declaredTypesOf: options.declaredTypesOf, audit: readAuditOf(seams), logger: options.logger, clock: Date.now });
    return adminAuditResponseSchema.parse(await read({ principal, traceId: request.id, ...query.data, confirm: beforeWriteOf(request) }));
  });

  const auditFiles = options.exportFiles;
  if (auditFiles !== undefined) {
    const seams = options.seams ?? communitySeams();
    const exportAudit = createAuditExport({ store: options.store, files: auditFiles, mapping, policy: seams.policy, declaredTypesOf: options.declaredTypesOf, audit: privilegedAuditOf(seams), delivery: readAuditOf(seams), refusals: seams.audit, logger: options.logger, clock: Date.now, retentionDays: () => dayRetentionOf({ mapping, store: options.store, logger: options.logger }, EXPORT_RETENTION_KEY) });
    app.post('/v1/admin/audit/exports', { config: { permission: 'principal' } }, async (request, reply) => {
      const principal = principalOf(request);
      const action = 'access.denied';
      // as for the list: the local workspace principal is no signed-in person
      if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
        await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
        throw new AppError('ACCESS_DENIED');
      }
      await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
      const body = adminAuditExportRequestSchema.safeParse(request.body);
      const key = idempotencyKeyOf(request.headers['idempotency-key']);
      if (!noQuerySchema.safeParse(request.query).success || !body.success || key === undefined) throw new AppError('INVALID_REQUEST');
      const fingerprint = fingerprintOf({ method: 'POST', path: request.url.split('?')[0] ?? '', query: '', body: request.body, source: '' });
      const answer = await exportAudit({ principal, traceId: request.id, request: body.data, key, fingerprint, confirm: beforeWriteOf(request) });
      if (answer.replayed) reply.header(IDEMPOTENT_REPLAY_HEADER, 'true');
      return reply.code(201).send(exportRecordSchema.parse(answer.record));
    });
  }

  app.get('/v1/admin/overview', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = principalOf(request);
    const seams = options.seams ?? communitySeams();
    const action = 'access.denied';
    // as for the sources: the local workspace principal is no signed-in person
    if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
      await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
    return adminOverview({ directory: options.identity?.userDirectory, store: options.store, mapping, policy: seams.policy, declaredTypesOf: options.declaredTypesOf, audit: readAuditOf(seams), logger: options.logger, clock: Date.now }, { principal, traceId: request.id, confirm: beforeWriteOf(request) });
  });

  /** The caller and what a read of the teams needs, for a signed-in Administrator only. */
  const teamsReaderOf = async (request: FastifyRequest) => {
    const principal = principalOf(request);
    const seams = options.seams ?? communitySeams();
    const action = 'access.denied';
    // as for the sources: the local workspace principal is no signed-in person
    if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
      await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
    return { deps: { teams: options.identity?.consoleTeams, cursors: listCursors, markKey: referenceKeys.filterHash, audit: readAuditOf(seams), logger: options.logger }, ask: { principal, traceId: request.id, query: request.query } };
  };
  app.get('/v1/admin/teams', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const { deps, ask } = await teamsReaderOf(request);
    return teamPage(deps, ask);
  });
  app.get<{ Params: { id: string } }>('/v1/admin/teams/:id/members', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const { deps, ask } = await teamsReaderOf(request);
    return teamMembersPage(deps, { ...ask, teamId: request.params.id });
  });

  app.get('/v1/admin/users', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = principalOf(request);
    const seams = options.seams ?? communitySeams();
    const action = 'access.denied';
    // as for the sources: the local workspace principal is no signed-in person
    if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
      await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
    // the sources of the Sources page: what the Administrator may see of their own grants
    const sources = async (): Promise<readonly { id: string; name: string }[]> => {
      const { views, unserved } = await listableViews(seams.policy, mapping, principal, options.declaredTypesOf);
      const granted = new Set(principal.grants?.map((grant) => grant.sourceId));
      const ids = [...views.keys(), ...unserved].filter((id) => granted.has(id));
      return ids.length === 0 ? [] : (await options.store.listSources(ids)).map((row) => ({ id: row.id, name: row.alias }));
    };
    return userDirectoryPage({ directory: options.identity?.userDirectory, sources, cursors: listCursors, markKey: referenceKeys.filterHash, audit: readAuditOf(seams), logger: options.logger }, { principal, traceId: request.id, query: request.query });
  });

  registerAdminLimits(app, {
    mapping,
    signsIn: identity !== undefined && identityModeOf(mapping) !== 'none',
    seams: options.seams ?? communitySeams(),
    access,
    durableAudit: readAuditOf(options.seams ?? communitySeams()),
    principalOf,
    logger: options.logger,
    cursors: listCursors,
    savedLimits: options.identity?.sourceLimits,
    changeAudit: privilegedAuditOf(options.seams ?? communitySeams()),
    beforeWriteOf,
  });

  /** What the AI features can do as the environment and the extension have them. */
  const configuredAi = () => options.extension?.aiAvailability?.() ?? { ask: { available: false as const }, summary: { available: false as const }, assistant: { available: false as const }, ...(options.agentUnavailable === undefined ? {} : { agent: { available: false as const, reason: options.agentUnavailable } }) };
  /** The same as the console leaves it, read for each answer. */
  const currentAi = async () => {
    const configured = configuredAi();
    if (switchLook === undefined) return configured;
    const off = await Promise.all((['ask', 'summary', 'assistant'] as const).map(async (feature) => (configured[feature].available && (await switchLook([feature])) !== undefined ? feature : undefined)));
    return { ...configured, ...Object.fromEntries(off.filter((feature) => feature !== undefined).map((feature) => [feature, { available: false as const }])) };
  };
  mountSettingsRoutes(app, {
    signIn: signInHere,
    seams: options.seams ?? communitySeams(),
    logger: options.logger,
    store: options.store,
    changeAudit: privilegedAuditOf(options.seams ?? communitySeams()),
    beforeWriteOf,
    enablement: options.aiEnablement ?? { providerConfigured: options.extension !== undefined && options.agentOnly !== true, ask: true, summary: true, assistant: true },
    configured: configuredAi,
    aiData: options.extension?.aiDataFacts,
    probes: options.extension?.aiConnectionProbes,
    testAudit: readAuditOf(options.seams ?? communitySeams()),
    signalOf,
    pinnedRetention: options.pinnedRetention,
    pinnedThreadRetention: options.pinnedThreadRetention,
    mapping,
  });

  /** The signed-in Administrator of a console request; anyone else is refused and recorded. */
  const consoleAdministrator = async (request: FastifyRequest): Promise<Principal> => {
    const principal = principalOf(request);
    const seams = options.seams ?? communitySeams();
    const action = 'access.denied';
    // as for the other pages of the console: the local workspace principal is no signed-in person
    if (identity === undefined || identityModeOf(mapping) === 'none' || principal.grantsVersion === undefined) {
      await seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });
    return principal;
  };
  const grantsDeps = () => ({
    accountKind: options.identity?.directoryAccountKind,
    store: options.identity?.personGrants,
    // every configured source, by alias: the one list that names sources the caller holds no grant for, so that they can be assigned
    sources: async (): Promise<readonly { id: string; name: string }[]> => {
      const ids = mapping.sources.map((source) => source.id);
      return ids.length === 0 ? [] : (await options.store.listSources(ids)).map((row) => ({ id: row.id, name: row.alias }));
    },
    audit: readAuditOf(options.seams ?? communitySeams()),
    logger: options.logger,
  });
  app.get<{ Params: { id: string } }>('/v1/admin/users/:id/grants', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    return personGrants(grantsDeps(), { principal, traceId: request.id, personId: request.params.id });
  });
  app.put<{ Params: { id: string } }>('/v1/admin/users/:id/grants', { config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    const saved = await savePersonGrants(grantsDeps(), { principal, traceId: request.id, personId: request.params.id, body: request.body, confirm: beforeWriteOf(request) });
    // a change of the caller's own grants has moved their access: the answer names no source, and leaves only if they are still an Administrator
    if (request.params.id.toLowerCase() === principal.id.toLowerCase()) await release.of(request).releaseOwnChange();
    return saved;
  });

  app.put<{ Params: { id: string } }>('/v1/admin/users/:id/role', { config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    const { answer, changed } = await saveRole(options.identity?.accountChanges?.(), { principal, traceId: request.id, personId: request.params.id, body: request.body, confirm: beforeWriteOf(request) });
    // the caller's own sessions went with the change: nothing is left to look at them with
    if (changed && request.params.id.toLowerCase() === principal.id.toLowerCase()) release.of(request).releaseOwnEnd();
    return answer;
  });

  app.post<{ Params: { id: string } }>('/v1/admin/users/:id/transfer-investigations', { config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    return transferInvestigations(options.identity?.accountChanges?.(), { principal, traceId: request.id, personId: request.params.id, body: request.body, confirm: beforeWriteOf(request) });
  });

  for (const [verb, status] of [['disable', 'disabled'], ['enable', 'active']] as const) {
    app.post<{ Params: { id: string } }>(`/v1/admin/users/:id/${verb}`, { config: { permission: 'principal' } }, async (request) => {
      const principal = await consoleAdministrator(request);
      const { answer, changed } = await saveStatus(options.identity?.accountChanges?.(), status, { principal, traceId: request.id, personId: request.params.id, body: request.body, confirm: beforeWriteOf(request) });
      // the caller's own sessions went with the account
      if (changed && status === 'disabled' && request.params.id.toLowerCase() === principal.id.toLowerCase()) release.of(request).releaseOwnEnd();
      return answer;
    });
  }

  app.post<{ Params: { id: string } }>('/v1/admin/users/:id/reset-password', { config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    return recoveryLink(options.identity?.userInvites?.(), 'password_reset', { principal, traceId: request.id, personId: request.params.id, body: request.body, confirm: beforeWriteOf(request) });
  });

  app.post<{ Params: { id: string } }>('/v1/admin/users/:id/reset-mfa', { config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    return recoveryLink(options.identity?.userInvites?.(), 'mfa_reset', { principal, traceId: request.id, personId: request.params.id, body: request.body, confirm: beforeWriteOf(request) });
  });

  const teamChangeOf = async (request: FastifyRequest) => ({ principal: await consoleAdministrator(request), traceId: request.id, confirm: beforeWriteOf(request) });
  app.post('/v1/admin/teams', { config: { permission: 'principal' } }, async (request) => {
    const ask = await teamChangeOf(request);
    return createTeam(options.identity?.consoleTeams?.()?.changes, ask, request.body);
  });
  app.put<{ Params: { id: string } }>('/v1/admin/teams/:id', { config: { permission: 'principal' } }, async (request) => {
    const ask = await teamChangeOf(request);
    return renameTeam(options.identity?.consoleTeams?.()?.changes, ask, request.params.id, request.body);
  });
  app.delete<{ Params: { id: string } }>('/v1/admin/teams/:id', { config: { permission: 'principal' } }, async (request, reply) => {
    const ask = await teamChangeOf(request);
    const expected = ifMatchSchema.safeParse(request.headers['if-match']);
    await deleteTeam(options.identity?.consoleTeams?.()?.changes, ask, request.params.id, expected.success ? expected.data : undefined);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/v1/admin/teams/:id/members', { config: { permission: 'principal' } }, async (request) => {
    const ask = await teamChangeOf(request);
    return addTeamMember(options.identity?.consoleTeams?.()?.changes, ask, request.params.id, request.body);
  });
  app.delete<{ Params: { id: string; userId: string } }>('/v1/admin/teams/:id/members/:userId', { config: { permission: 'principal' } }, async (request, reply) => {
    const ask = await teamChangeOf(request);
    const expected = ifMatchSchema.safeParse(request.headers['if-match']);
    await removeTeamMember(options.identity?.consoleTeams?.()?.changes, ask, request.params.id, request.params.userId, expected.success ? expected.data : undefined);
    return reply.code(204).send();
  });

  app.post('/v1/admin/users', { config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    return inviteUser(options.identity?.userInvites?.(), { principal, traceId: request.id, body: request.body, confirm: beforeWriteOf(request) });
  });

  app.get('/v1/admin/invites', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = await consoleAdministrator(request);
    return invitesPage(options.identity?.userInvites?.(), { cursors: listCursors, audit: readAuditOf(options.seams ?? communitySeams()), logger: options.logger }, { principal, traceId: request.id, query: request.query });
  });

  app.delete<{ Params: { id: string } }>('/v1/admin/invites/:id', { config: { permission: 'principal' } }, async (request, reply) => {
    const principal = await consoleAdministrator(request);
    await revokeConsoleInvite(options.identity?.userInvites?.(), { principal, traceId: request.id, id: request.params.id, confirm: beforeWriteOf(request) });
    return reply.code(204).send();
  });

  const lookupRunning = options.lookupRunning ?? createLookupRunning();
  app.get('/v1/lookup/destinations', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request, reply) => {
    const query = lookupDestinationsQuerySchema.safeParse(request.query);
    if (!query.success) throw new AppError('INVALID_REQUEST');
    const principal = principalOf(request);
    const { sourceId } = query.data;
    return keepingDecisions(async () => {
      const { view, policyUnavailable } = await describedSource((options.seams ?? communitySeams()).policy, mapping, principal, sourceId, options.declaredTypesOf);
      if (view === undefined) return access.refuseUnreadable({ traceId: request.id, principal, sourceId, auditAction: LOOKUP_DESTINATIONS_AUDIT_ACTION, policyUnavailable });
      noteSourceOf(principal, sourceId, LOOKUP_DESTINATIONS_AUDIT_ACTION);
      const lookup = options.lookup ?? EMPTY_LOOKUP;
      void reply.header('Cache-Control', 'no-store');
      return lookupDestinationsResponseSchema.parse({ ...answerTagsFor(principal, sourceId), configured: lookup.configured, destinations: lookup.summaries(view.source) });
    });
  });

  app.get('/v1/watchlists', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    if (!noQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
    return watchlistsResponseSchema.parse({ items: (options.watchlists ?? EMPTY_WATCHLISTS).summaries().map((registered) => registered.summary) });
  });

  app.get('/v1/sources/:id/profile', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request, reply) => {
    if (!noQuerySchema.safeParse(request.query).success) throw new AppError('INVALID_REQUEST');
    const params = profileParamsSchema.safeParse(request.params);
    if (!params.success) throw new AppError('NOT_FOUND');
    const { view, policyUnavailable } = await describedSource((options.seams ?? communitySeams()).policy, mapping, principalOf(request), params.data.id, options.declaredTypesOf);
    if (view === undefined) return access.refuseUnreadable({ traceId: request.id, principal: principalOf(request), sourceId: params.data.id, auditAction: SOURCE_PROFILE_AUDIT_ACTION, policyUnavailable });
    noteSourceOf(principalOf(request), params.data.id, SOURCE_PROFILE_AUDIT_ACTION);
    const profile = buildSourceProfile(view.source);
    const tag = profileTagOf(view, profile);
    reply.header('etag', tag);
    if (matchesEntityTag(request.headers['if-none-match'], tag)) return reply.code(304).send();
    return sourceProfileSchema.parse(profile);
  });

  app.post('/v1/sources/:id/test', { config: { permission: 'principal' } }, async (request) => {
    if (!noQuerySchema.safeParse(request.query).success || request.body !== undefined) throw new AppError('INVALID_REQUEST');
    const params = profileParamsSchema.safeParse(request.params);
    if (!params.success) throw new AppError('INVALID_REQUEST');
    if (options.sourceTester === undefined) throw new AppError('INTERNAL_ERROR');
    const principal = principalOf(request);
    const { view } = await access.requireView({ traceId: request.id, principal: principal, sourceId: params.data.id, auditAction: SOURCE_TEST_AUDIT_ACTION, rate: 'count' });
    const whole = mapping.sources.find((candidate) => candidate.id === params.data.id);
    if (whole === undefined) throw new AppError('NOT_FOUND');
    const report = await options.sourceTester.run({ traceId: request.id, principal: principal, sourceId: params.data.id, beforeKeeping: beforeWriteOf(request) });
    return sourceTestReportSchema.parse(reportInView(report, whole, view));
  });

  if (options.gate !== undefined) {
    /** The mapping a typed value is read with: the source as the person sees it, so how a value is taken does not tell that a type hidden from them is keyed. A reference needs none. */
    const seenBy = async (traceId: string, principal: Principal, sourceId: string): Promise<Pick<MappingModel, 'sources'>> => ({ sources: [(await access.requireView({ traceId, principal, sourceId })).view.source] });
    const entities = createEntityReader({ gate: options.gate, mapping, access });
    const marked = { gate: options.gate, access };
    app.get('/v1/entities/:sourceId/:entityType/:stableId', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const path = entityPathSchema.safeParse(request.params);
      const query = entityQuerySchema.safeParse(request.query);
      if (!path.success || !query.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const node = await readMarked(marked, { traceId: request.id, principal: principal, ...path.data, mask: query.data.mask === 'true', rate: 'count', signal: signalOf(request) });
      return entityReadResponseSchema.parse(node);
    });

    const lookupPreparer = createLookupPreparer({
      registry: options.lookup ?? EMPTY_LOOKUP,
      mapping,
      store: options.store,
      entities,
      access,
      running: lookupRunning,
      sign: signApproval,
      refusalAudit: (options.seams ?? communitySeams()).audit,
      answerTagsFor,
    });
    const outside = lookupCapabilities({ registry: options.lookup ?? EMPTY_LOOKUP, store: options.store, sign: signApproval });
    app.post('/v1/lookup/prepare', { config: { permission: 'principal', capability: outside.prepare } }, async (request, reply) => {
      const body = lookupPrepareRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const prepared = await keepingDecisions(() => lookupPreparer.prepare({ traceId: request.id, principal: principal, request: body.data, signal: signalOf(request), beforeWrite: beforeWriteOf(request) }));
      void reply.header('Cache-Control', 'no-store');
      return lookupPrepareResponseSchema.parse(prepared);
    });

    const lookupSender = createLookupSender({
      registry: options.lookup ?? EMPTY_LOOKUP,
      mapping,
      store: options.store,
      entities,
      access,
      confirmRules: async (sourceId) => options.declaredTypesOf?.(sourceId).confirmRules?.(),
      running: lookupRunning,
      transport: options.lookupTransport ?? createLookupTransport(),
      sign: signApproval,
      recordedHash: createSigner(options.auditPayloadKey ?? deriveAuditPayloadKey(fallbackKeyMaterial)),
      durable: readAuditOf(options.seams ?? communitySeams()),
      refusalAudit: (options.seams ?? communitySeams()).audit,
      logger: options.logger,
      answerTagsFor,
    });
    app.post('/v1/lookup/send', { config: { permission: 'principal', capability: outside.send } }, async (request, reply) => {
      const body = lookupSendRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      void reply.header('Cache-Control', 'no-store');
      const sent = await keepingDecisions(() => lookupSender.send({ traceId: request.id, principal: principal, request: body.data, signal: signalOf(request), release: release.of(request) }));
      return lookupSendResponseSchema.parse(sent);
    });
    app.post('/v1/lookup/deny', { config: { permission: 'principal' } }, async (request, reply) => {
      const body = lookupDenyRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      await lookupSender.deny({ traceId: request.id, principal: principal, approvalToken: body.data.approvalToken, beforeWrite: beforeWriteOf(request) });
      void reply.header('Cache-Control', 'no-store');
      return lookupDenyResponseSchema.parse({ denied: true });
    });

    const edges = createEdgeReader({ gate: options.gate, access });
    app.get('/v1/edges/:ref', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const path = edgePathSchema.safeParse(request.params);
      const query = entityQuerySchema.safeParse(request.query);
      const ref = path.success ? parseEdgeRefSegment(path.data.ref) : undefined;
      if (!path.success || !query.success || ref === undefined) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const detail = await edges.read({ traceId: request.id, principal: principal, ref, mask: query.data.mask === 'true', rate: 'count', signal: signalOf(request) });
      return edgeDetailSchema.parse(detail);
    });

    const sourceLinks = createSourceLinkService({ access, mapping, entities, edges, audit: readAuditOf(options.seams ?? communitySeams()), references: referenceKeys, logger: options.logger });
    app.get('/v1/source-links/:ref', { exposeHeadRoute: false, config: { permission: 'principal', navigation: true } }, async (request, reply) => {
      const path = sourceLinkPathSchema.safeParse(request.params);
      const query = sourceLinkQuerySchema.safeParse(request.query);
      const link = path.success ? parseSourceLinkSegment(path.data.ref) : undefined;
      if (!path.success || !query.success || link === undefined || (link.form === 'entity') === (query.data.record !== undefined)) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      let address: string;
      try {
        if (identity !== undefined && !identity.navigationAllowed(request)) await sourceLinks.refuseNavigation({ traceId: request.id, principal, link });
        address = await sourceLinks.open({ traceId: request.id, principal: principal, link, record: query.data.record, mask: query.data.mask === 'true', headers: request.headers, signal: signalOf(request) });
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'NOT_FOUND' || asksForJsonOnly(request.headers.accept)) throw error;
        return reply.code(404).header('content-type', 'text/html; charset=utf-8').header('content-security-policy', REFUSAL_PAGE_CSP).header('x-content-type-options', 'nosniff').send(refusalPage(request.id));
      }
      return reply.code(302).header('location', address).send();
    });

    app.post('/v1/entities/lookup', { config: { permission: 'principal' } }, async (request) => {
      const body = entityLookupRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      // a typed value is read with the source as the person sees it, so the access check, with its one denied event, comes before the mapping says anything about the value
      const read = 'value' in body.data ? await seenBy(request.id, principal, body.data.sourceId) : mapping;
      const lookup = canonicalLookup(read, referenceKeys, body.data);
      const node = await readMarked(marked, { traceId: request.id, principal: principal, sourceId: body.data.sourceId, ...lookup, mask: body.data.mask === true, rate: 'count', signal: signalOf(request) });
      return entityReadResponseSchema.parse(node);
    });

    const searching = createSearchService({ gate: options.gate, access, references: referenceKeys, ...(options.indexes === undefined ? {} : { indexes: options.indexes }) });
    app.post('/v1/search/entities', { config: { permission: 'principal' } }, async (request) => {
      const body = searchRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const narrowing = body.data.typeahead === true ? {} : { ...(body.data.startsWith === true ? { startsWith: true } : {}), ...(body.data.entityTypes === undefined ? {} : { entityTypes: body.data.entityTypes }), ...(body.data.matchModes === undefined ? {} : { matchModes: body.data.matchModes }) };
      const result = await searching.search({ traceId: request.id, principal: principal, sourceId: body.data.sourceId, text: body.data.text, mask: body.data.mask === true, typeahead: body.data.typeahead === true, signal: signalOf(request), ...narrowing });
      return searchResultSchema.parse(result);
    });

    app.post('/v1/search/entities/more', { config: { permission: 'principal' } }, async (request) => {
      const body = searchMoreRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const { sourceId, text, group, cursor, entityTypes, exactRefs } = body.data;
      const asked = { traceId: request.id, principal: principal, sourceId, text, group, cursor, mask: body.data.mask === true, signal: signalOf(request), ...(entityTypes === undefined ? {} : { entityTypes }), ...(exactRefs === undefined ? {} : { exactRefs }) };
      return searchMoreAnswerSchema.parse(group === 'startsWith' ? await searching.moreStartsWith(asked) : await searching.more(asked));
    });

    const degreeCache = options.degreeVerdicts === undefined ? undefined : { store: createDegreeCache(options.degreeCache) };
    const auditSink = readAuditOf(options.seams ?? communitySeams());
    const degrees = createDegreePreviewService({ gate: options.gate, access, entities, verdicts: options.degreeVerdicts ?? NO_DEGREE_VERDICTS, ...(degreeCache === undefined ? {} : { cache: { ...degreeCache, audit: auditSink, logger: options.logger } }) });
    app.post('/v1/graph/preview-expansion', { config: { permission: 'principal' } }, async (request) => {
      const body = degreePreviewRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const preview = await degrees.preview({ traceId: request.id, principal: principal, sourceId: body.data.sourceId, ...body.data.ref, mask: body.data.mask === true, signal: signalOf(request) });
      return degreePreviewSchema.parse(preview);
    });

    const derivedNeighbors = createDerivedNeighborsService({ gate: options.gate, access, entities });
    app.post('/v1/graph/derived-neighbors', { config: { permission: 'principal' } }, async (request) => {
      const body = derivedNeighborsRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await derivedNeighbors.derive({ traceId: request.id, principal: principal, sourceId: body.data.sourceId, ...body.data.ref, mask: body.data.mask === true, signal: signalOf(request) });
      return derivedNeighborsResponseSchema.parse(answer);
    });

    const paths = createPathsService({ gate: options.gate, access, ...(options.templateRunClock === undefined ? {} : { now: options.templateRunClock }), ...(options.templateProbes === undefined ? {} : { probes: options.templateProbes }) });
    app.post('/v1/graph/paths', { config: { permission: 'principal' } }, async (request) => {
      const body = pathsRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const { mask, ...asked } = body.data;
      const answer = await paths.find({ ...asked, traceId: request.id, principal: principal, mask: mask === true, signal: signalOf(request) });
      return pathsResponseSchema.parse(answer);
    });

    const templateList = createTemplateListService({ catalog: options.catalog ?? defaultCatalog() });
    app.get('/v1/templates', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const query = templateListQuerySchema.safeParse(request.query);
      if (!query.success) throw new AppError('INVALID_REQUEST');
      const { view, policyUnavailable } = await describedSource((options.seams ?? communitySeams()).policy, mapping, principalOf(request), query.data.sourceId, options.declaredTypesOf);
      if (view === undefined) return access.refuseUnreadable({ traceId: request.id, principal: principalOf(request), sourceId: query.data.sourceId, auditAction: TEMPLATE_LIST_AUDIT_ACTION, policyUnavailable });
      noteSourceOf(principalOf(request), query.data.sourceId, TEMPLATE_LIST_AUDIT_ACTION);
      return templateListResponseSchema.parse(templateList.list(view.source));
    });

    const readRefs = createReadRefsService({ gate: options.gate, access, audit: auditSink, logger: options.logger });
    const checkStoredRefs = createReferenceCheck({ access, readRefs });
    /** Whether everything the references name still comes back to a person a type is hidden from: what a stored answer is replayed to them by. */
    const storedElementsShown = async (call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string; readonly signal: AbortSignal }, under: ReplayedUnder, elements: StoredElements): Promise<boolean> => {
      if (namesNothing(elements)) return true;
      let failure: AppError | undefined;
      const [result] = await checkStoredRefs({ ...call, restriction: under.restriction, judgedUnder: under.policyVersion, copies: [elements], onUnchecked: (error) => void (failure = error) });
      // the source gave no answer: the read's own error, and the key is kept
      if (failure !== undefined) throw failure;
      return result === 'checked';
    };
    replayChecks.current = storedElementsShown;
    /** A stored answer of a run is replayed to them only when it states no figure over elements it does not list and everything it names still comes back. */
    const storedRunShown = (call: Parameters<typeof storedElementsShown>[0], under: ReplayedUnder, response: unknown): Promise<boolean> => {
      const elements = elementsOfStoredRun(response);
      return elements === undefined ? Promise.resolve(false) : storedElementsShown(call, under, elements);
    };
    const templateRuns = createTemplateRunService({ gate: options.gate, mapping, access, ...(options.templateRunClock === undefined ? {} : { now: options.templateRunClock }), ...(options.templateProbes === undefined ? {} : { probes: options.templateProbes }) });
    const runSeams = options.seams ?? communitySeams();
    app.post('/v1/templates/:id/run', { config: { permission: 'principal' } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = templateRunRequestSchema.safeParse(request.body);
      const key = idempotencyKeyOf(request.headers['idempotency-key']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || key === undefined) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const sourceId = body.data.sourceId;
      const answer = await keepingDecisions(() => runOnce(
        { store: options.store, policy: runSeams.policy, declaredTypesOf: options.declaredTypesOf },
        { principal, sourceId, key, traceId: request.id, fingerprint: fingerprintOf({ method: 'POST', path: request.url.split('?')[0] ?? '', query: '', body: replayedBodyOf(request), source: replayedSourceOf(mapping.sources, sourceId) }), sourceConfigured: () => Promise.resolve(mapping.sources.some((source) => source.id === sourceId)), ...keyedLooksOf(request), shownUnderRestriction: (response, under) => storedRunShown({ traceId: request.id, principal, sourceId, signal: signalOf(request) }, under, response), onReplay: replayDelivery({ sink: auditSink, logger: options.logger, route: 'template.run', traceId: request.id, principal, sourceId }), onRefused: replayRefusal({ sink: runSeams.audit, logger: options.logger, route: 'template.run', traceId: request.id, principal, sourceId }) },
        async () => {
          const made = await templateRuns.run({ traceId: request.id, principal, sourceId, id: params.data.id, params: body.data.params, mask: body.data.mask === true, continue: body.data.continue === true, signal: signalOf(request), confirmPerson: lookOf(request) });
          return { statusCode: 200, body: { ...templateRunResponseSchema.parse(made), ...answerTagsFor(principal, sourceId) }, replayed: false };
        },
        (error) => (error instanceof AppError && error.code !== 'RATE_LIMITED' ? { statusCode: errorStatus(error.code), body: errorResponse(error.code, request.id, error.details) } : undefined),
      ));
      if (answer.replayed) reply.header(IDEMPOTENT_REPLAY_HEADER, 'true');
      return reply.code(answer.statusCode).send(answer.body);
    });

    const patternRuns = createPatternRunService({ gate: options.gate, access, ...(options.templateRunClock === undefined ? {} : { now: options.templateRunClock }), ...(options.templateProbes === undefined ? {} : { probes: options.templateProbes }) });
    app.post('/v1/patterns/run', { config: { permission: 'principal' } }, async (request, reply) => {
      const body = patternRunRequestSchema.safeParse(request.body);
      const key = idempotencyKeyOf(request.headers['idempotency-key']);
      if (!noQuerySchema.safeParse(request.query).success || !body.success || key === undefined) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const sourceId = body.data.sourceId;
      const answer = await keepingDecisions(() => runOnce(
        { store: options.store, policy: runSeams.policy, declaredTypesOf: options.declaredTypesOf },
        { principal, sourceId, key, traceId: request.id, fingerprint: fingerprintOf({ method: 'POST', path: request.url.split('?')[0] ?? '', query: '', body: replayedBodyOf(request), source: replayedSourceOf(mapping.sources, sourceId) }), sourceConfigured: () => Promise.resolve(mapping.sources.some((source) => source.id === sourceId)), ...keyedLooksOf(request), shownUnderRestriction: (response, under) => storedRunShown({ traceId: request.id, principal, sourceId, signal: signalOf(request) }, under, response), onReplay: replayDelivery({ sink: auditSink, logger: options.logger, route: 'pattern.run', traceId: request.id, principal, sourceId }), onRefused: replayRefusal({ sink: runSeams.audit, logger: options.logger, route: 'pattern.run', traceId: request.id, principal, sourceId }) },
        async () => {
          const made = await patternRuns.run({ traceId: request.id, principal, sourceId, definition: body.data.definition, anchor: body.data.anchor, limit: body.data.limit, mask: body.data.mask === true, continue: body.data.continue === true, cursor: body.data.cursor, signal: signalOf(request), confirmPerson: lookOf(request) });
          return { statusCode: 200, body: { ...patternRunResponseSchema.parse(made), ...answerTagsFor(principal, sourceId) }, replayed: false };
        },
        (error) => (error instanceof AppError && error.code !== 'RATE_LIMITED' ? { statusCode: errorStatus(error.code), body: errorResponse(error.code, request.id, error.details) } : undefined),
      ));
      if (answer.replayed) reply.header(IDEMPOTENT_REPLAY_HEADER, 'true');
      return reply.code(answer.statusCode).send(answer.body);
    });

    app.post('/v1/graph/read-refs', { config: { permission: 'principal' } }, async (request) => {
      const body = readRefsRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await readRefs.read({ traceId: request.id, principal: principal, request: body.data, signal: signalOf(request) });
      return readRefsResponseSchema.parse(answer);
    });

    const coverage = createCoverageService({ access, verdicts: options.degreeVerdicts ?? NO_DEGREE_VERDICTS, audit: auditSink, logger: options.logger, ...(degreeCache === undefined ? {} : { cache: degreeCache }) });
    const exportShownReader = createShownReader({ access, readRefs, coverage });
    const summaryShownReader = createShownReader({ access, readRefs, coverage, limits: { ...DEFAULT_SHOWN_LIMITS, maxEntities: Number.MAX_SAFE_INTEGER, maxRelationships: Number.MAX_SAFE_INTEGER, maxAggregates: Number.MAX_SAFE_INTEGER } });
    app.post('/v1/graph/coverage', { config: { permission: 'principal' } }, async (request) => {
      const body = coverageRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await coverage.coverage({ traceId: request.id, principal: principal, sourceId: body.data.sourceId, mask: body.data.mask === true, entities: body.data.entities });
      return coverageResponseSchema.parse(answer);
    });

    const patternValidate = createPatternValidateService({ access });
    app.post('/v1/patterns/validate', { config: { permission: 'principal' } }, async (request) => {
      const body = patternValidateRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await patternValidate.validate({ traceId: request.id, principal: principal, sourceId: body.data.sourceId, definition: body.data.definition, mask: body.data.mask === true });
      return patternValidateResponseSchema.parse(answer);
    });

    const patternPreview = createPatternPreviewService({ access });
    app.post('/v1/patterns/preview', { config: { permission: 'principal' } }, async (request) => {
      const body = patternValidateRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const { sourceId, definition } = body.data;
      const answer = await keepingDecisions(async () => {
        const previewed = await patternPreview.preview({ traceId: request.id, principal: principal, sourceId, definition, mask: body.data.mask === true });
        return { ...previewed, ...answerTagsFor(principal, sourceId) };
      });
      return patternPreviewResponseSchema.parse(answer);
    });

    const exportFiles = options.exportFiles;
    if (exportFiles !== undefined) {
      const seams = options.seams ?? communitySeams();
      const exportService = createExportService({
        retentionDays: () => dayRetentionOf({ mapping, store: options.store, logger: options.logger }, EXPORT_RETENTION_KEY),
        store: options.store,
        files: exportFiles,
        reader: exportShownReader,
        mapping,
        access,
        references: createStoredReferences(mapping, referenceKeys),
        readRefs,
        policy: seams.policy,
        declaredTypesOf: options.declaredTypesOf,
        audit: privilegedAuditOf(seams),
        refusalAudit: seams.audit,
        auditFiles: createAuditFileCheck({ store: options.store, mapping, policy: seams.policy, declaredTypesOf: options.declaredTypesOf }),
        logger: options.logger,
        // the installed summarizer as the extension routes get it: the seams' own first, then the extension's, then the Community one
        summarizer: () => (seams.caseSummarizer !== undefined && seams.caseSummarizer !== communityCaseSummarizer ? seams.caseSummarizer : (options.extension?.caseSummarizer?.() ?? communityCaseSummarizer)),
        previewOn: options.previewOn === true,
        ...(options.exportClock === undefined ? {} : { clock: options.exportClock }),
      });
      const exporting: RouteCapability = {
        needs: 'export',
        refusal: 'export-not-allowed',
        auditAction: 'export.create',
        about: async (request) => {
          const params = z.object({ id: z.uuid() }).safeParse(request.params);
          const sourceId = params.success ? await options.store.readInvestigationSourceId(params.data.id, principalOf(request).id) : undefined;
          const asked = exportRequestSchema.safeParse(request.body).data;
          const table = asked?.kind === 'table-csv' ? { kind: asked.kind, tab: asked.tab } : {};
          return {
            // a source was found only for an investigation that is the caller's: any other is not named
            ...(sourceId === undefined || params.data === undefined ? {} : { sourceId, investigationId: params.data.id }),
            ...(asked === undefined ? {} : { detail: { export: { format: asked.format, ...table, refusal: 'export-not-allowed' as const } } }),
          };
        },
      };
      app.post('/v1/investigations/:id/exports', { bodyLimit: EXPORT_BODY_LIMIT, config: { permission: 'principal', capability: exporting } }, async (request, reply) => {
        const params = profileParamsSchema.safeParse(request.params);
        const body = exportRequestSchema.safeParse(request.body);
        const key = idempotencyKeyOf(request.headers['idempotency-key']);
        if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || key === undefined) throw new AppError('INVALID_REQUEST');
        const principal = principalOf(request);
        const stored = await options.store.readInvestigation(params.data.id, principal.id);
        if (stored === undefined) throw new AppError('NOT_FOUND');
        const summaryLook = body.data.kind !== 'table-csv' && body.data.summaryToken !== undefined ? switchLook : undefined;
        let switchedOff = false;
        const summaryStillOn = summaryLook === undefined ? undefined : async (): Promise<boolean> => {
          const on = (await summaryLook(['summary'])) === undefined;
          switchedOff ||= !on;
          return on;
        };
        const create = (look = summaryStillOn) => exportService.create({ traceId: request.id, principal, investigationId: params.data.id, request: body.data, signal: signalOf(request), beforeWrite: beforeWriteOf(request), ...(look === undefined ? {} : { summaryStillOn: look }) });
        // with the summary switched off the request is refused as it arrives: no stored answer is given again for it, and nothing is kept under its key
        if (summaryStillOn !== undefined && !(await summaryStillOn())) {
          // held to the answer just given, so a second look cannot make the file of a request that is refused
          await create(() => Promise.resolve(false));
          throw new AppError('ACCESS_DENIED', { reason: 'summary-refused' });
        }
        const answer = await keepingDecisions(() => runOnce(
          { store: options.store, policy: seams.policy, declaredTypesOf: options.declaredTypesOf },
          { principal, sourceId: stored.investigation.sourceId, key, traceId: request.id, fingerprint: fingerprintOf({ method: 'POST', path: request.url.split('?')[0] ?? '', query: '', body: replayedBodyOf(request), source: replayedSourceOf(mapping.sources, stored.investigation.sourceId) }), sourceConfigured: () => Promise.resolve(mapping.sources.some((source) => source.id === stored.investigation.sourceId)), ...keyedLooksOf(request), lookRefused: () => release.of(request).refused() || switchedOff, commits: true, shownUnderRestriction: async (response, under) => {
            const made = createExportResponseSchema.safeParse(response);
            // the header of a picture states how many items are shown; a file's record is told again only while everything the file names still comes back
            if (!made.success || made.data.format === 'png') return false;
            return exportService.showsFile({ traceId: request.id, principal, id: made.data.id, signal: signalOf(request) }, under);
          }, stillReadable: async () => {
            // a replay never reaches the work, so what a role may not make is asked here too, under the refusal the route gives it
            if (body.data.kind === 'table-csv' && principal.role === 'viewer') throw new AppError('ACCESS_DENIED', { reason: 'export-not-allowed' });
            return (await options.store.readInvestigation(params.data.id, principal.id)) !== undefined;
          }, onReplay: replayDelivery({ sink: auditSink, logger: options.logger, route: 'export.create', traceId: request.id, principal, sourceId: stored.investigation.sourceId }), onRefused: replayRefusal({ sink: seams.audit, logger: options.logger, route: 'export.create', traceId: request.id, principal, sourceId: stored.investigation.sourceId, investigationId: params.data.id }) },
          async () => {
            const made = await create();
            return { statusCode: 201, body: { ...createExportResponseSchema.parse(made), ...answerTagsFor(principal, stored.investigation.sourceId) }, replayed: false };
          },
          (error) => (error instanceof AppError ? { statusCode: errorStatus(error.code), body: errorResponse(error.code, request.id, error.details) } : undefined),
        ));
        if (answer.replayed) reply.header(IDEMPOTENT_REPLAY_HEADER, 'true');
        return reply.code(answer.statusCode).send(answer.body);
      });

      app.get('/v1/exports/:id', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
        const params = profileParamsSchema.safeParse(request.params);
        if (!noQuerySchema.safeParse(request.query).success || !params.success) throw new AppError('INVALID_REQUEST');
        const principal = principalOf(request);
        return exportRecordSchema.parse(await exportService.get({ traceId: request.id, principal: principal, id: params.data.id, signal: signalOf(request) }));
      });

      app.get('/v1/exports/:id/download', { exposeHeadRoute: false, config: { permission: 'principal', changesOnRead: true } }, async (request, reply) => {
        const params = profileParamsSchema.safeParse(request.params);
        if (!entityQuerySchema.safeParse(request.query).success || !params.success) throw new AppError('INVALID_REQUEST');
        const principal = principalOf(request);
        const file = await exportService.download({ traceId: request.id, principal: principal, id: params.data.id, signal: signalOf(request), stillAllowed: () => release.of(request).unchangedForRelease() });
        return reply
          .header('content-type', file.contentType)
          .header('content-disposition', `attachment; filename="${file.filename}"`)
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .send(file.bytes);
      });
    }

    const expansions = createExpandService({ gate: options.gate, access, entities, rankedReads: createRankedReadGuard({ degrees, audit: auditSink, logger: options.logger }), ...(options.templateRunClock === undefined ? {} : { now: options.templateRunClock }) });
    app.post('/v1/graph/expand', { config: { permission: 'principal' } }, async (request) => {
      const body = expandRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const { sourceId, ref, relTypes, neighborTypes, direction, filters, rank, window, limit, cursors, mask } = body.data;
      const answer = await expansions.expand({ traceId: request.id, principal: principal, sourceId, entityType: ref.entityType, stableId: ref.stableId, ...(relTypes === undefined ? {} : { relTypes }), neighborTypes, direction: direction ?? 'both', signal: signalOf(request), ...(filters === undefined ? {} : { filters }), ...(rank === undefined ? {} : { rank }), ...(window === undefined ? {} : { window }), ...(limit === undefined ? {} : { limit }), ...(cursors === undefined ? {} : { cursors }), mask: mask === true });
      return expandResponseSchema.parse(answer);
    });
    askSourceChecks.current = ({ principal, traceId, auditAction = SOURCE_READ_AUDIT_ACTION }) => async (sourceId) => {
      await access.require({ traceId, principal, sourceId, auditAction });
    };
    askPatternLists.current = createAskPatternLister({ store: options.store, access });
    askPatternFinders.current = createAskPatternFinder({ store: options.store, access, configured: (sourceId) => mapping.sources.some((source) => source.id === sourceId) });
    const fileQueries = createFileQueryRunner({ gate: options.gate });
    askRunners.current = (context) => createAskRunnerFactory({ templateRuns, entities, degrees, expansions, derivedNeighbors, edges, searching, paths, savedRuns, patternRuns, fileQueries, mapping, access, views: access })(context);

    const storedReferences = createStoredReferences(mapping, referenceKeys);
    const visible = createVisibleItems({ access, readRefs });
    const basis = createDraftBasis(referenceKeys.draftBasis);
    const deletedRetention = deletedRetentionOf({ mapping, store: options.store, logger: options.logger });
    const investigations = createInvestigationService({ chats: chatsAtClose({ pinned: options.pinnedThreadRetention, store: options.store, logger: options.logger }), retention: deletedRetention, cursors: listCursors, store: options.store, entities, mapping, access, references: storedReferences, visible, basis, audit: privilegedAuditOf(options.seams ?? communitySeams()) });
    const seamsNow = options.seams ?? communitySeams();
    const listOversight = createOversightList({ retention: deletedRetention, cursors: listCursors, store: options.store, mapping, access, references: storedReferences, policy: seamsNow.policy, audit: readAuditOf(seamsNow), refusalAudit: seamsNow.audit, logger: options.logger });
    const openOversight = createOversightOpen({ store: options.store, references: storedReferences, access, investigations, policy: seamsNow.policy, audit: readAuditOf(seamsNow), refusalAudit: seamsNow.audit, logger: options.logger });
    captureReaders.current = (context) => createCaptureReader({ shownReader: exportShownReader, investigations, access, databaseOf: sourceDatabaseOf(mapping.sources), clock: Date.now, sourceIdentityHash: sourceIdentityOf(mapping.sources), ...context });
    elementReaders.current = (context) => createElementsReader({ shownReader: summaryShownReader, investigations, access, mapping, ...context });
    elementReaders.source = (context) => createSourceElementsReader({ shownReader: summaryShownReader, access, ...context });
    investigationChecks.current = (context) => createInvestigationCheck({ investigations, ...context });
    storedChecks.current = createStoredCheck({ investigations, access, readRefs });
    investigationIdentities.current = (context) => createInvestigationIdentity({ investigations, sourceIdentityHash: sourceIdentityOf(mapping.sources), ...context });
    investigationAnchors.current = ({ principal }) => async (investigationId, sourceId) => {
      const { investigation } = await investigations.stored({ id: investigationId, principal });
      return investigation.sourceId !== sourceId || investigation.startingEntity === null ? undefined : { sourceId, ...investigation.startingEntity };
    };
    chatInvestigationLists.current = ({ principal }) => (ids) => investigations.named({ principal, ids });
    extensionCursors.current = ({ principal }) => {
      const bound = ({ version, ...binding }: ExtensionCursorBinding): CursorBinding => ({ ...binding, principal: principal.id, policyVersion: version, targetVersion: '1' });
      return { mint: (binding, position) => listCursors.mint(bound(binding), position), verify: (cursor, binding) => listCursors.verify(cursor, bound(binding)) };
    };
    listVersions.current = ({ principal }) => async () => (await access.list({ principal, sourceIds: [] })).version;
    investigationLabelLists.current = ({ principal }) => async (ids) => {
      if (ids.length > INVESTIGATION_LABEL_IDS_MAX) throw new AppError('INVALID_REQUEST');
      return investigations.labelled({ principal, ids });
    };
    investigationSources.current = ({ principal }) => async (investigationId) => (await investigations.stored({ id: investigationId, principal })).investigation.sourceId;
    aiNotesCapabilities.current = ({ principal, traceId }) => ({
      append: (call) => investigations.appendAiNotes({ traceId, id: call.investigationId, principal, expectedVersion: call.expectedVersion, entry: call.entry, maxRefs: call.maxRefs, beforeWrite: call.beforeWrite }),
      canWrite: (investigationId) => investigations.checkAiNotesWrite({ traceId, id: investigationId, principal }),
      read: (investigationId) => investigations.readAiNotes({ traceId, id: investigationId, principal }),
    });
    const saving = (sourceOf: (request: FastifyRequest) => Promise<string | undefined>): RouteCapability => ({
      needs: 'save',
      about: async (request) => {
        const sourceId = await sourceOf(request);
        return sourceId === undefined ? {} : { sourceId };
      },
    });
    const bodySource = async (request: FastifyRequest) => {
      const sourceId = openInvestigationRequestSchema.safeParse(request.body).data?.sourceId;
      return mapping.sources.find((source) => source.id === sourceId)?.id;
    };
    const savingInvestigation = saving(async (request) => {
      const params = z.object({ id: z.uuid() }).safeParse(request.params);
      return params.success ? options.store.readInvestigationSourceId(params.data.id, principalOf(request).id) : undefined;
    });
    /** Who saw a saved investigation: stored before anything of it is sent, as the event of a read is. */
    const recordOpened = async (request: FastifyRequest, investigation: { readonly id: string; readonly sourceId: string }): Promise<void> => {
      if (dispositionOf(options.persistedPayloads ?? PERSISTED_PAYLOADS, 'investigations.snapshot') !== 'delivery-event') return;
      const principal = principalOf(request);
      await recordDelivery(readAuditOf(options.seams ?? communitySeams()), { actorId: principal.id, actorRole: principal.role, action: 'investigation.open', result: 'success', sourceId: investigation.sourceId, investigationId: investigation.id, traceId: request.id }, request.log);
    };

    app.post('/v1/investigations', { config: { permission: 'principal', capability: saving(bodySource) } }, async (request, reply) => {
      const body = openInvestigationRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const read = 'value' in body.data.entity && body.data.entity.sourceId === body.data.sourceId ? await seenBy(request.id, principal, body.data.sourceId) : mapping;
      const answer = await investigations.open({ traceId: request.id, principal: principal, request: canonicalOpen(read, referenceKeys, body.data), signal: signalOf(request), beforeWrite: beforeWriteOf(request) });
      // a stored investigation of a source that changed is answered without reading it: no read's event says who saw it
      if (answer.body.investigation.sourceState !== 'available') await recordOpened(request, answer.body.investigation);
      return reply
        .code(answer.created ? 201 : 200)
        .header('etag', `"${answer.body.investigation.version}"`)
        .send(openInvestigationResponseSchema.parse(answer.body));
    });

    app.get('/v1/investigations', { config: { permission: 'principal' } }, async (request) => {
      const query = investigationListQuerySchema.safeParse(request.query);
      if (!query.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const { limit, cursor, status, deleted, oversight, source, q } = query.data;
      const asked = { principal: principal, limit, cursor, status, deleted: deleted === 'true', sourceId: source, text: q };
      if (oversight === 'true') return oversightListResponseSchema.parse(await listOversight({ ...asked, traceId: request.id }));
      const listed = await keepingDecisions(async () => {
        const found = await investigations.list(asked);
        return { ...found, items: found.items.map((item) => ({ ...item, ...answerTagsFor(principal, item.sourceId) })) };
      });
      return investigationListResponseSchema.parse(listed);
    });

    app.put('/v1/investigations/:id/draft', { bodyLimit: DRAFT_BODY_LIMIT, config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = draftWriteRequestSchema.safeParse(request.body);
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || !expected.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await investigations.saveDraft({ traceId: request.id, id: params.data.id, principal: principal, expectedVersion: expected.data, draft: body.data, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.version}"`).send(draftWriteResponseSchema.parse(answer));
    });

    app.put('/v1/investigations/:id', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = renameRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await investigations.rename({ traceId: request.id, id: params.data.id, principal: principal, expectedVersion: body.data.expectedVersion, title: body.data.title, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.investigation.version}"`).send(renameResponseSchema.parse(answer));
    });

    app.post('/v1/investigations/:id/status', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = statusChangeRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await investigations.changeStatus({ traceId: request.id, id: params.data.id, principal: principal, expectedVersion: body.data.expectedVersion, status: body.data.status, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.investigation.version}"`).send(statusChangeResponseSchema.parse(answer));
    });

    app.delete('/v1/investigations/:id', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !expected.success || (request.body !== undefined && request.body !== null)) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await investigations.delete({ traceId: request.id, id: params.data.id, principal: principal, expectedVersion: expected.data, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.version}"`).send(deleteInvestigationResponseSchema.parse(answer));
    });

    app.post('/v1/investigations/:id/restore', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = restoreInvestigationRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await withExtensionAnswer(await extensionFor(principal), await investigations.restore({ traceId: request.id, id: params.data.id, principal: principal, expectedVersion: body.data.expectedVersion, signal: signalOf(request), beforeWrite: beforeWriteOf(request) }), request.log);
      return reply.header('etag', `"${answer.investigation.version}"`).send(investigationResponseSchema.parse(answer));
    });

    const patternHistory: PatternHistory = options.patternHistory ?? { record: (event) => options.store.insertPatternEvent(event).catch(() => undefined) };
    const savedPatterns = createSavedPatternService({ retention: deletedRetention, store: options.store, mapping, access, references: storedReferences, audit: (options.seams ?? communitySeams()).audit, deliveryAudit: readAuditOf(options.seams ?? communitySeams()), logger: options.logger, history: patternHistory, cursors: listCursors });
    // the action is an `auditAction` property at each route, which the check of the audit inventory reads
    const patternWrite = (action: { readonly auditAction: string }, sourceOf: (request: FastifyRequest) => Promise<string | undefined>): RouteCapability => ({
      needs: 'save',
      ...action,
      refusal: 'pattern-not-allowed',
      about: async (request) => {
        const sourceId = await sourceOf(request);
        return sourceId === undefined ? {} : { sourceId };
      },
    });
    const savingPattern = patternWrite({ auditAction: 'pattern.save' }, async (request) => {
      const sourceId = z.object({ sourceId: z.string() }).safeParse(request.body).data?.sourceId;
      return mapping.sources.find((source) => source.id === sourceId)?.id;
    });
    // the source is named only for a pattern the person may see, so an event says nothing about another person's private one
    const changingPattern = (action: { readonly auditAction: string }): RouteCapability =>
      patternWrite(action, async (request) => {
        const params = z.object({ id: z.uuid() }).safeParse(request.params);
        return params.success ? (await options.store.readRunnablePattern(params.data.id, principalOf(request).id))?.sourceId : undefined;
      });
    app.get('/v1/patterns', { config: { permission: 'principal' } }, async (request) => {
      const query = patternListQuerySchema.safeParse(request.query);
      if (!query.success || (request.body !== undefined && request.body !== null)) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      return patternListResponseSchema.parse(await savedPatterns.list({ traceId: request.id, principal: principal, sourceId: query.data.sourceId, limit: query.data.limit, cursor: query.data.cursor }));
    });
    app.put('/v1/patterns/:id', { config: { permission: 'principal', capability: changingPattern({ auditAction: 'pattern.change' }) } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = changePatternRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const changed = savedPatternSchema.parse(await savedPatterns.change({ traceId: request.id, principal: principal, id: params.data.id, request: body.data, beforeWrite: beforeWriteOf(request) }));
      return reply.header('etag', `"${changed.version}"`).send(changed);
    });
    app.delete('/v1/patterns/:id', { config: { permission: 'principal', capability: changingPattern({ auditAction: 'pattern.delete' }) } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !expected.success || (request.body !== undefined && request.body !== null)) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await savedPatterns.delete({ traceId: request.id, principal: principal, id: params.data.id, expectedVersion: expected.data, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.version}"`).send(deletePatternResponseSchema.parse(answer));
    });
    app.post('/v1/patterns/:id/copy', { config: { permission: 'principal', capability: changingPattern({ auditAction: 'pattern.copy' }) } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !z.strictObject({}).nullish().safeParse(request.body).success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const copied = savedPatternSchema.parse(await savedPatterns.copy({ traceId: request.id, principal: principal, id: params.data.id, beforeWrite: beforeWriteOf(request) }));
      return reply.code(201).header('etag', `"${copied.version}"`).send(copied);
    });
    app.post('/v1/patterns', { config: { permission: 'principal', capability: savingPattern } }, async (request, reply) => {
      const body = savePatternRequestSchema.safeParse(request.body);
      if (!noQuerySchema.safeParse(request.query).success || !body.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const saved = savedPatternSchema.parse(await savedPatterns.save({ traceId: request.id, principal: principal, request: body.data, beforeWrite: beforeWriteOf(request) }));
      return reply.code(201).header('etag', `"${saved.version}"`).send(saved);
    });

    const savedRuns = createSavedPatternRunService({ store: options.store, mapping, access, references: storedReferences, patternRuns, templateRuns, logger: options.logger });
    app.post('/v1/patterns/:id/run', { config: { permission: 'principal' } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = savedPatternRunRequestSchema.safeParse(request.body);
      const key = idempotencyKeyOf(request.headers['idempotency-key']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || key === undefined) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const pattern = await savedRuns.find({ principal, id: params.data.id });
      const sourceId = pattern.sourceId;
      const answer = await keepingDecisions(() => runOnce(
        { store: options.store, policy: runSeams.policy, declaredTypesOf: options.declaredTypesOf },
        { principal, sourceId, key, traceId: request.id, fingerprint: fingerprintOf({ method: 'POST', path: request.url.split('?')[0] ?? '', query: '', body: replayedBodyOf(request), source: replayedSourceOf(mapping.sources, sourceId) }), sourceConfigured: () => Promise.resolve(mapping.sources.some((source) => source.id === sourceId)), shownUnderRestriction: (response, under) => storedRunShown({ traceId: request.id, principal, sourceId, signal: signalOf(request) }, under, response), ...keyedLooksOf(request), stillReadable: () => savedRuns.stillRunnable({ principal, id: pattern.id, sourceId }), onReplay: replayDelivery({ sink: auditSink, logger: options.logger, route: 'pattern.saved_run', traceId: request.id, principal, sourceId }), onRefused: replayRefusal({ sink: runSeams.audit, logger: options.logger, route: 'pattern.saved_run', traceId: request.id, principal, sourceId }) },
        async () => {
          const made = await savedRuns.run({ traceId: request.id, principal, pattern, anchor: body.data.anchor, limit: body.data.limit, mask: body.data.mask === true, continue: body.data.continue === true, cursor: body.data.cursor, signal: signalOf(request), confirmPerson: lookOf(request), beforeWrite: beforeWriteOf(request) });
          return { statusCode: 200, body: { ...savedPatternRunResponseSchema.parse(made), ...answerTagsFor(principal, sourceId) }, replayed: false };
        },
        (error) => (error instanceof AppError && error.code !== 'RATE_LIMITED' ? { statusCode: errorStatus(error.code), body: errorResponse(error.code, request.id, error.details) } : undefined),
      ));
      if (answer.replayed) reply.header(IDEMPOTENT_REPLAY_HEADER, 'true');
      return reply.code(answer.statusCode).send(answer.body);
    });

    const views = createViewService({ store: options.store, access, references: storedReferences, mapping, cursors: listCursors, visible, basis, audit: (options.seams ?? communitySeams()).audit, restoreAudit: privilegedAuditOf(options.seams ?? communitySeams()) });
    app.post('/v1/investigations/:id/views', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      const body = saveViewRequestSchema.safeParse(request.body);
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || !expected.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await views.save({ traceId: request.id, id: params.data.id, principal: principal, expectedDraftVersion: expected.data, request: body.data, beforeWrite: beforeWriteOf(request) });
      return reply.code(201).header('etag', `"${answer.draft.version}"`).send(saveViewResponseSchema.parse(answer));
    });

    const ownedViews = createOwnedViewService({ store: options.store, mapping, access, references: storedReferences, cursors: listCursors });
    app.get('/v1/views', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const query = viewListQuerySchema.safeParse(request.query);
      if (!query.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const listed = await keepingDecisions(async () => {
        const found = await ownedViews.list({ principal: principal, limit: query.data.limit, cursor: query.data.cursor });
        return { ...found, items: found.items.map((view) => ({ ...view, investigation: { ...view.investigation, ...answerTagsFor(principal, view.investigation.sourceId) } })) };
      });
      return ownedViewListResponseSchema.parse(listed);
    });

    app.get('/v1/investigations/:id/views', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const params = profileParamsSchema.safeParse(request.params);
      const query = viewListQuerySchema.safeParse(request.query);
      if (!params.success || !query.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await views.list({ traceId: request.id, id: params.data.id, principal: principal, limit: query.data.limit, cursor: query.data.cursor });
      return viewListResponseSchema.parse(answer);
    });

    const viewParamsSchema = z.strictObject({ id: z.string(), viewId: z.string() });
    app.put('/v1/investigations/:id/views/:viewId', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = viewParamsSchema.safeParse(request.params);
      const body = renameViewRequestSchema.safeParse(request.body);
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || !expected.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await views.rename({ traceId: request.id, id: params.data.id, viewId: params.data.viewId, principal: principal, expectedVersion: expected.data, name: body.data.name, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.version}"`).send(namedViewSchema.parse(answer));
    });

    app.post('/v1/investigations/:id/views/:viewId/delete', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = viewParamsSchema.safeParse(request.params);
      const body = deleteViewRequestSchema.safeParse(request.body ?? {});
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !body.success || !expected.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await views.delete({ traceId: request.id, id: params.data.id, viewId: params.data.viewId, principal: principal, expectedVersion: expected.data, note: body.data.note ?? null, beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.version}"`).send(deleteViewResponseSchema.parse(answer));
    });

    app.post('/v1/investigations/:id/views/:viewId/restore', { config: { permission: 'principal', capability: savingInvestigation } }, async (request, reply) => {
      const params = viewParamsSchema.safeParse(request.params);
      const expected = ifMatchSchema.safeParse(request.headers['if-match']);
      if (!noQuerySchema.safeParse(request.query).success || !params.success || !expected.success || (request.body !== undefined && request.body !== null)) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await views.restore({ traceId: request.id, id: params.data.id, viewId: params.data.viewId, principal: principal, expectedDraftVersion: expected.data, signal: signalOf(request), beforeWrite: beforeWriteOf(request) });
      return reply.header('etag', `"${answer.draft.version}"`).send(restoreViewResponseSchema.parse(answer));
    });

    app.get('/v1/investigations/:id', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request, reply) => {
      const params = profileParamsSchema.safeParse(request.params);
      if (!noQuerySchema.safeParse(request.query).success || !params.success) throw new AppError('INVALID_REQUEST');
      const principal = principalOf(request);
      const answer = await withExtensionAnswer(await extensionFor(principal), await investigations.read({ traceId: request.id, id: params.data.id, principal: principal, signal: signalOf(request) }), request.log);
      await recordOpened(request, answer.investigation);
      return reply.header('etag', `"${answer.investigation.version}"`).send(investigationResponseSchema.parse(answer));
    });

    app.get('/v1/investigations/:id/oversight', { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
      const params = profileParamsSchema.safeParse(request.params);
      if (!noQuerySchema.safeParse(request.query).success || !params.success) throw new AppError('INVALID_REQUEST');
      return openOversight({ traceId: request.id, id: params.data.id, principal: principalOf(request), signal: signalOf(request) });
    });
  }

  appSeams.set(app, options.seams ?? communitySeams());

  return app;
}
