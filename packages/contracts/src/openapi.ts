import { z } from 'zod';
import { DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY } from './day-retention.js';
import { errorResponseSchema } from './error-response.js';
import { aiStatusResponseSchema } from './ai.js';
import { evidencePackStatusSchema } from './evidence-store.js';
import { evidencePackCaptureRequestSchema, evidencePackCreatedSchema } from './evidence-capture.js';
import { evidencePackSummarySchema } from './evidence-pack-read.js';
import { evidencePackListSchema } from './evidence-pack-list.js';
import { askAnswerSchema, askContinueRequestSchema, askQuestionRequestSchema } from './ask-question.js';
import { ASSISTANT_CLEAR_OUTCOME_HEADER, ASSISTANT_CLEAR_OUTCOME_UNKNOWN } from './assistant-thread.js';
import { ASSISTANT_EPOCH_HEADER, assistantTurnAnswerSchema, assistantTurnRequestSchema, assistantTurnStreamEventSchema } from './assistant-turn.js';
import { agentCheckedListResponseSchema } from './agent-checked-list.js';
import { savedCheckedListResponseSchema, saveCheckedListRequestSchema, saveCheckedListResponseSchema } from './agent-saved-list.js';
import { agentRunResultResponseSchema } from './agent-run-result.js';
import { agentPlanResponseSchema, agentRunCancelRequestSchema, agentRunCancelResponseSchema, agentRunContinuationResponseSchema, agentRunDecisionRequestSchema, agentRunDecisionResponseSchema, agentRunStartRequestSchema, agentRunStartResponseSchema, agentRunStatusResponseSchema } from './agent-runs.js';
import { assistantChatLookupRequestSchema, assistantChatLookupResponseSchema } from './assistant-chats.js';
import { assistantThreadClearRequestSchema, assistantThreadClearResponseSchema, assistantThreadListResponseSchema, assistantThreadResponseSchema } from './assistant-thread.js';
import { aiNotesResponseSchema } from './ai-notes.js';
import { copyToNotesRequestSchema, copyToNotesResponseSchema, summaryRequestSchema, summaryResponseSchema } from './summary.js';
import { healthResponseSchema } from './health.js';
import { openedLinkSchema, redeemLinkRequestSchema } from './account-links.js';
import { changePasswordRequestSchema, localLoginRequestSchema, localLoginResponseSchema, localMfaRequestSchema } from './local-sign-in.js';
import { linkCheckRequestSchema, linkCheckResponseSchema } from './links.js';
import { signInFactsSchema, ssoLoginRequestSchema, ssoLoginResponseSchema } from './sign-in.js';
import { screeningResponseSchema } from './screenings.js';
import { lookupDenyRequestSchema, lookupDenyResponseSchema, lookupDestinationsResponseSchema, lookupPrepareRequestSchema, lookupPrepareResponseSchema, lookupSendRequestSchema, lookupSendResponseSchema } from './lookup-destinations.js';
import { watchlistsResponseSchema } from './watchlists.js';
import { entityReadResponseSchema, nodeSchema } from './graph.js';
import { pathsRequestSchema, pathsResponseSchema } from './paths.js';
import { MAX_READ_REFS, readRefsRequestSchema, readRefsResponseSchema } from './read-refs.js';
import { deleteInvestigationResponseSchema, restoreInvestigationRequestSchema, DEFAULT_INVESTIGATION_LIST_LIMIT, INVESTIGATION_STATUSES, MAX_LIST_TEXT_LENGTH, MIN_LIST_TEXT_LENGTH, draftWriteRequestSchema, draftWriteResponseSchema, MAX_DRAFT_DOCUMENT_BYTES, INVESTIGATION_LIST_SORTS, investigationListResponseSchema, oversightListResponseSchema, oversightOpenResponseSchema, investigationResponseSchema, MAX_INVESTIGATION_LIST_LIMIT, MAX_TITLE_LENGTH, openInvestigationRequestSchema, openInvestigationResponseSchema, renameRequestSchema, renameResponseSchema, statusChangeRequestSchema, statusChangeResponseSchema } from './investigations.js';
import { deleteViewRequestSchema, deleteViewResponseSchema, MAX_VIEW_PAGE, namedViewSchema, ownedViewListResponseSchema, renameViewRequestSchema, restoreViewResponseSchema, saveViewRequestSchema, saveViewResponseSchema, viewListResponseSchema } from './views.js';
import { IDEMPOTENCY_KEY_PATTERN, exportFileSchema, pngExportSchema, exportRequestSchema, exportSchema, exportRecordSchema } from './exports.js';
import { meResponseSchema } from './me.js';
import { preferencesResponseSchema, preferencesWriteRequestSchema } from './preferences.js';
import { readyResponseSchema } from './ready.js';
import { sourceProfileSchema } from './profile.js';
import { coverageRequestSchema, coverageResponseSchema } from './coverage.js';
import { degreePreviewRequestSchema, degreePreviewSchema } from './degree-preview.js';
import { derivedNeighborsRequestSchema, derivedNeighborsResponseSchema } from './derived-neighbors.js';
import { patternRunRequestSchema, patternRunResponseSchema } from './pattern-run.js';
import { savedPatternRunRequestSchema, savedPatternRunResponseSchema } from './saved-pattern-run.js';
import { changePatternRequestSchema, deletePatternResponseSchema, patternListResponseSchema, savedPatternSchema, savePatternRequestSchema } from './saved-pattern.js';
import { patternValidateRequestSchema, patternPreviewResponseSchema, patternValidateResponseSchema } from './pattern.js';
import { templateListResponseSchema } from './template-list.js';
import { templateRunRequestSchema, templateRunResponseSchema } from './template-run.js';
import { derivedEdgeDetailSchema, edgeDetailSchema } from './edge-detail.js';
import { fileQueryResultSchema } from './file-query.js';
import { entityLookupRequestSchema } from './entities.js';
import { expandRequestSchema, expandResponseSchema } from './expand.js';
import { searchMoreAnswerSchema, searchMoreRequestSchema, searchMoreResultSchema, searchRequestSchema, searchResultSchema } from './search.js';
import { sourceTestReportSchema } from './source-test.js';
import { adminAiConnectionTestResponseSchema, adminAiDataResponseSchema } from './admin-ai-data.js';
import { SETTING_KEYS, adminSettingSchema, adminSettingsResponseSchema, auditRetentionSettingSchema, auditRetentionWriteRequestSchema, dayRetentionSettingSchema, dayRetentionWriteRequestSchema, settingWriteRequestSchema, threadRetentionSettingSchema, threadRetentionWriteRequestSchema } from './admin-settings.js';
import { THREAD_RETENTION_KEY } from './thread-retention.js';
import { AUDIT_RETENTION_KEY } from './audit-retention.js';
import { adminSourcesResponseSchema } from './admin-sources.js';
import { adminAuditExportRequestSchema, adminAuditResponseSchema } from './admin-audit.js';
import { adminAccountSavedSchema, adminRecoveryLinkSchema, adminRecoveryRequestSchema, adminRoleRequestSchema, adminStatusRequestSchema, adminTransferRequestSchema } from './admin-accounts.js';
import { adminUserGrantsRequestSchema, adminUserGrantsResponseSchema, adminUserGrantsSavedSchema } from './admin-grants.js';
import { adminOverviewResponseSchema } from './admin-overview.js';
import { adminInviteCreatedSchema, adminInviteRequestSchema, adminInvitesResponseSchema } from './admin-invites.js';
import { adminUsersResponseSchema } from './admin-users.js';
import { adminTeamCreateRequestSchema, adminTeamMemberAddRequestSchema, adminTeamRenameRequestSchema, adminTeamSavedSchema, adminTeamMembersResponseSchema, adminTeamsResponseSchema } from './admin-teams.js';
import { adminLimitsResponseSchema, adminLimitsWriteRequestSchema, adminLimitsWriteResponseSchema } from './admin-limits.js';
import { sourcesResponseSchema } from './sources.js';

const API_TITLE = 'Neburyx API';
const API_VERSION = '0.0.0';

export interface OpenApiDocument {
  readonly openapi: string;
  readonly info: { readonly title: string; readonly version: string };
  readonly paths: Readonly<Record<string, unknown>>;
  readonly components: { readonly schemas: { readonly AiStatusResponse: Record<string, unknown>; readonly WatchlistsResponse: Record<string, unknown>; readonly LookupDestinationsResponse: Record<string, unknown>; readonly LookupPrepareRequest: Record<string, unknown>; readonly LookupPrepareResponse: Record<string, unknown>; readonly LookupSendRequest: Record<string, unknown>; readonly LookupSendResponse: Record<string, unknown>; readonly LookupDenyRequest: Record<string, unknown>; readonly LookupDenyResponse: Record<string, unknown>; readonly PreferencesResponse: Record<string, unknown>; readonly PreferencesWriteRequest: Record<string, unknown>; readonly AskQuestionRequest: Record<string, unknown>; readonly AskContinueRequest: Record<string, unknown>; readonly AskAnswer: Record<string, unknown>; readonly AssistantTurnRequest: Record<string, unknown>; readonly AssistantTurnAnswer: Record<string, unknown>; readonly AssistantTurnStreamEvent: Record<string, unknown>; readonly SummaryRequest: Record<string, unknown>; readonly SummaryResponse: Record<string, unknown>; readonly CopyToNotesRequest: Record<string, unknown>; readonly CopyToNotesResponse: Record<string, unknown>; readonly AiNotesResponse: Record<string, unknown>; readonly DerivedEdgeDetail: Record<string, unknown>; readonly FileQueryResult: Record<string, unknown>; readonly SavedPatternRunRequest: Record<string, unknown>; readonly SavedPatternRunResponse: Record<string, unknown>; readonly PatternRunRequest: Record<string, unknown>; readonly PatternRunResponse: Record<string, unknown>; readonly PatternValidateRequest: Record<string, unknown>; readonly PatternValidateResponse: Record<string, unknown>; readonly PatternPreviewRequest: Record<string, unknown>; readonly PatternPreviewResponse: Record<string, unknown>; readonly SavedPattern: Record<string, unknown>; readonly PatternListResponse: Record<string, unknown>; readonly ChangePatternRequest: Record<string, unknown>; readonly DeletePatternResponse: Record<string, unknown>; readonly SavePatternRequest: Record<string, unknown>; readonly CoverageRequest: Record<string, unknown>; readonly CoverageResponse: Record<string, unknown>; readonly DegreePreview: Record<string, unknown>; readonly DegreePreviewRequest: Record<string, unknown>; readonly DerivedNeighborsRequest: Record<string, unknown>; readonly DerivedNeighborsResponse: Record<string, unknown>; readonly TemplateListResponse: Record<string, unknown>; readonly TemplateRunRequest: Record<string, unknown>; readonly TemplateRunResponse: Record<string, unknown>; readonly DraftWriteRequest: Record<string, unknown>; readonly DraftWriteResponse: Record<string, unknown>; readonly EdgeDetail: Record<string, unknown>; readonly EntityLookupRequest: Record<string, unknown>; readonly ErrorResponse: Record<string, unknown>; readonly Export: Record<string, unknown>; readonly CreatedExport: Record<string, unknown>; readonly PngExport: Record<string, unknown>; readonly ExportFile: Record<string, unknown>; readonly ExportRequest: Record<string, unknown>; readonly ExpandRequest: Record<string, unknown>; readonly ExpandResponse: Record<string, unknown>; readonly GraphNode: Record<string, unknown>; readonly HealthResponse: Record<string, unknown>; readonly InvestigationListResponse: Record<string, unknown>; readonly InvestigationResponse: Record<string, unknown>; readonly MeResponse: Record<string, unknown>; readonly NamedView: Record<string, unknown>; readonly OpenInvestigationRequest: Record<string, unknown>; readonly OpenInvestigationResponse: Record<string, unknown>; readonly OversightListResponse: Record<string, unknown>; readonly OversightOpenResponse: Record<string, unknown>; readonly PathsRequest: Record<string, unknown>; readonly PathsResponse: Record<string, unknown>; readonly ReadRefsRequest: Record<string, unknown>; readonly ReadRefsResponse: Record<string, unknown>; readonly ReadyResponse: Record<string, unknown>; readonly RenameRequest: Record<string, unknown>; readonly RenameResponse: Record<string, unknown>; readonly RenameViewRequest: Record<string, unknown>; readonly RestoreViewResponse: Record<string, unknown>; readonly SaveViewRequest: Record<string, unknown>; readonly SaveViewResponse: Record<string, unknown>; readonly SignInFacts: Record<string, unknown>; readonly SsoLoginRequest: Record<string, unknown>; readonly SsoLoginResponse: Record<string, unknown>; readonly SearchMoreRequest: Record<string, unknown>; readonly SearchMoreAnswer: Record<string, unknown>; readonly SearchMoreResult: Record<string, unknown>; readonly SearchRequest: Record<string, unknown>; readonly SearchResult: Record<string, unknown>; readonly SourceProfile: Record<string, unknown>; readonly SourceTestReport: Record<string, unknown>; readonly AdminSourcesResponse: Record<string, unknown>; readonly AdminAuditResponse: Record<string, unknown>; readonly AdminUsersResponse: Record<string, unknown>; readonly AdminRoleRequest: Record<string, unknown>; readonly AdminStatusRequest: Record<string, unknown>; readonly AdminAccountSaved: Record<string, unknown>; readonly AdminRecoveryRequest: Record<string, unknown>; readonly AdminRecoveryLink: Record<string, unknown>; readonly AdminUserGrantsResponse: Record<string, unknown>; readonly AdminUserGrantsRequest: Record<string, unknown>; readonly AdminUserGrantsSaved: Record<string, unknown>; readonly AdminInviteRequest: Record<string, unknown>; readonly AdminInviteCreated: Record<string, unknown>; readonly AdminInvitesResponse: Record<string, unknown>; readonly SourcesResponse: Record<string, unknown>; readonly DeleteInvestigationResponse: Record<string, unknown>; readonly DeleteViewRequest: Record<string, unknown>; readonly DeleteViewResponse: Record<string, unknown>; readonly RestoreInvestigationRequest: Record<string, unknown>; readonly StatusChangeRequest: Record<string, unknown>; readonly StatusChangeResponse: Record<string, unknown>; readonly ViewListResponse: Record<string, unknown>; readonly OwnedViewListResponse: Record<string, unknown>; } };
}

const RETRY_AFTER_HEADER = { 'Retry-After': { description: 'Whole seconds to wait', schema: { type: 'integer', minimum: 1 } } };
const PRIVATE_HEADERS = { 'Cache-Control': { description: 'no-store', schema: { type: 'string' } }, 'X-Content-Type-Options': { description: 'nosniff', schema: { type: 'string' } } };

function schemaJson(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  return json;
}

/** A part of a component that is as long as this is worth a reference when it is another component. */
const SHARED_MIN_JSON_LENGTH = 200;

/** The keys under which a value is data, not a schema: a value there that equals a component is still a value. */
const VALUE_KEYS: ReadonlySet<string> = new Set(['const', 'enum', 'default', 'examples', 'example']);

/**
 * Each schema is converted on its own, so a component that holds another one (the answer of Ask holds the results of the templates) would carry a copy of it. This replaces every part of a component
 * that is, character for character, another component of the document by a reference to that component. What a reader resolves is the schema that was converted; only the size changes. A text that two
 * components share is never made a reference, since neither name is the right one, and a value under `const`, `enum`, `default` or `examples` is never replaced.
 */
export function shareSchemas<T extends Record<string, Record<string, unknown>>>(schemas: T): T {
  const nameOf = new Map<string, string | null>();
  for (const [name, schema] of Object.entries(schemas)) {
    const text = JSON.stringify(schema);
    if (text.length >= SHARED_MIN_JSON_LENGTH) nameOf.set(text, nameOf.has(text) ? null : name);
  }
  const share = (value: unknown, own: string, root: boolean): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    if (!root) {
      const name = nameOf.get(JSON.stringify(value));
      if (name !== undefined && name !== null && name !== own) return { $ref: `#/components/schemas/${name}` };
    }
    if (Array.isArray(value)) return value.map((item) => share(item, own, false));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, VALUE_KEYS.has(key) ? item : share(item, own, false)]));
  };
  return Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, share(schema, name, true)])) as T;
}

const jsonBody = (name: string): Record<string, unknown> => ({
  'application/json': { schema: { $ref: `#/components/schemas/${name}` } },
});

const PUBLIC_PATHS: ReadonlySet<string> = new Set(['/healthz', '/readyz', '/v1/auth/sign-in', '/v1/auth/oidc/login', '/v1/auth/oidc/callback', '/v1/auth/oidc/logout', '/v1/auth/local/links/redeem', '/v1/auth/local/login', '/v1/auth/local/mfa']);
const ROLELESS_PATHS: ReadonlySet<string> = new Set(['/v1/me', '/v1/auth/logout']);
const NO_ROLE_DENIAL = 'The person has no role (ACCESS_DENIED)';
/** The paths of AI features: a person whose role may not use them is refused before anything of the feature runs. */
const AI_PATHS: ReadonlySet<string> = new Set([
  '/v1/ask',
  '/v1/ask/continue',
  '/v1/summary',
  '/v1/investigations/{id}/draft/ai-notes',
  '/v1/assistant/turns',
  '/v1/assistant/investigations/{id}/thread',
  '/v1/assistant/investigations/{id}/thread/clear',
  '/v1/assistant/threads',
  '/v1/assistant/threads/lookup',
  '/v1/investigations/{id}/screenings/{screeningId}',
  '/v1/agent/plan',
  '/v1/agent/investigations/{id}/runs',
  '/v1/agent/investigations/{id}/runs/{runId}',
  '/v1/agent/investigations/{id}/runs/{runId}/result',
  '/v1/agent/investigations/{id}/runs/{runId}/checked-list',
  '/v1/agent/investigations/{id}/runs/{runId}/cancel',
  '/v1/agent/investigations/{id}/runs/{runId}/continuation',
  '/v1/investigations/{id}/checked-lists',
  '/v1/investigations/{id}/checked-list',
]);
const AI_ROLE_DENIAL = 'The person\'s role may not use AI features (ACCESS_DENIED with the reason role-not-allowed)';
const PROOF_DENIAL = 'With a sign-in mode, the connection may not carry a sign-in, or the request lacks the proof or origin it needs (ACCESS_DENIED)';
const SAVE_DENIAL = 'The person may not save, as a Viewer may not (ACCESS_DENIED)';
const PATTERN_DENIAL = 'The person may not save, as a Viewer may not: ACCESS_DENIED with the reason pattern-not-allowed, refused before anything of the request is done ("Viewers can run patterns but cannot edit or save them.")';
/** The operations that change an investigation or its views. */
const SAVING_OPERATIONS: ReadonlySet<string> = new Set([
  'post /v1/investigations',
  'put /v1/investigations/{id}',
  'delete /v1/investigations/{id}',
  'post /v1/investigations/{id}/status',
  'post /v1/investigations/{id}/restore',
  'put /v1/investigations/{id}/draft',
  'post /v1/investigations/{id}/views',
  'put /v1/investigations/{id}/views/{viewId}',
  'post /v1/investigations/{id}/views/{viewId}/restore',
  'post /v1/investigations/{id}/views/{viewId}/delete',
]);
/** The operations the record of the type rules of a source can refuse, where the answering process holds other rules than it or cannot read it. */
const TYPE_RULES_OPERATIONS: ReadonlySet<string> = new Set([
  'get /v1/sources/{id}/profile',
  'post /v1/sources/{id}/test',
  'get /v1/entities/{sourceId}/{entityType}/{stableId}',
  'post /v1/entities/lookup',
  'get /v1/edges/{ref}',
  'get /v1/source-links/{ref}',
  'post /v1/search/entities',
  'post /v1/search/entities/more',
  'post /v1/graph/preview-expansion',
  'post /v1/graph/expand',
  'post /v1/graph/derived-neighbors',
  'post /v1/graph/paths',
  'post /v1/graph/coverage',
  'post /v1/graph/read-refs',
  'get /v1/templates',
  'post /v1/templates/{id}/run',
  'get /v1/lookup/destinations',
  'post /v1/lookup/prepare',
  'get /v1/patterns',
  'post /v1/patterns',
  'put /v1/patterns/{id}',
  'delete /v1/patterns/{id}',
  'post /v1/patterns/validate',
  'post /v1/patterns/preview',
  'post /v1/patterns/run',
  'post /v1/patterns/{id}/run',
  'post /v1/investigations',
  'get /v1/investigations/{id}',
  'put /v1/investigations/{id}',
  'delete /v1/investigations/{id}',
  'put /v1/investigations/{id}/draft',
  'get /v1/investigations/{id}/draft/ai-notes',
  'post /v1/investigations/{id}/status',
  'get /v1/investigations/{id}/views',
  'post /v1/investigations/{id}/views',
  'put /v1/investigations/{id}/views/{viewId}',
  'post /v1/investigations/{id}/views/{viewId}/delete',
  'post /v1/investigations/{id}/exports',
  'get /v1/exports/{id}',
  'get /v1/exports/{id}/download',
  'post /v1/investigations/{id}/restore',
  'post /v1/investigations/{id}/views/{viewId}/restore',
  'get /v1/investigations/{id}/oversight',
  'post /v1/patterns/{id}/copy',
  'post /v1/agent/investigations/{id}/runs',
  'get /v1/agent/investigations/{id}/runs/{runId}',
  'get /v1/agent/investigations/{id}/runs/{runId}/result',
  'get /v1/agent/investigations/{id}/runs/{runId}/continuation',
  'post /v1/agent/investigations/{id}/runs/{runId}/continuation',
  'post /v1/assistant/turns',
  'get /v1/assistant/investigations/{id}/thread',
  'post /v1/summary',
  'post /v1/investigations/{id}/draft/ai-notes',
  'post /v1/investigations/{id}/evidence-packs',
  'get /v1/evidence-packs/{id}',
  'get /v1/evidence-packs/{id}/download',
]);
/** The lists over several sources: one whose rules differ, or whose own row cannot be read, keeps its rows, so only a record that cannot be read at all refuses them. */
const TYPE_RULES_LISTS: ReadonlySet<string> = new Set(['get /v1/admin/sources', 'get /v1/sources', 'get /v1/investigations', 'get /v1/views', 'get /v1/assistant/threads']);
const PROFILE_TAG_HEADERS = { ETag: { description: "A strong tag of the view served: the source's mapping hash for the whole source, and a hash of the profile as served for one that leaves something out, which changes with what it leaves out", schema: { type: 'string' } } };
const RULES_DIFFER = 'The recorded type rules of the source are not those of the answering process (SOURCE_UNAVAILABLE with the reason unreachable, retryable)';
const RULES_UNREAD = 'The recorded type rules of the source could not be read (INTERNAL_ERROR)';
const RECORD_UNREAD = 'The recorded type rules could not be read at all (INTERNAL_ERROR)';

const PROOF_HEADERS = { 'x-neburyx-proof': { description: 'With a sign-in mode: the proof of the cookie the browser holds, which it sends back in the header of the same name', schema: { type: 'string' } } };

/** What every operation of a `principal` route can answer before its own handler runs. */
function withRefusals(paths: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const operationSchema = z.looseObject({ responses: z.record(z.string(), z.unknown()) });
  const alsoDenied = (denial: unknown, reason: string): unknown => {
    if (denial === undefined) return { description: reason, content: jsonBody('ErrorResponse') };
    const { description, ...rest } = z.looseObject({ description: z.string() }).parse(denial);
    return { ...rest, description: `${description}; or ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` };
  };
  const refused = (method: string, path: string, operation: unknown): unknown => {
    const { responses: declared, ...rest } = operationSchema.parse(operation);
    const byRules = TYPE_RULES_OPERATIONS.has(`${method} ${path}`);
    const unread = byRules ? RULES_UNREAD : TYPE_RULES_LISTS.has(`${method} ${path}`) ? RECORD_UNREAD : undefined;
    const unreadable = unread === undefined ? declared : { ...declared, '500': alsoDenied(declared['500'], unread) };
    const ruled = byRules ? { ...unreadable, '503': alsoDenied(declared['503'], RULES_DIFFER) } : unreadable;
    const responses = SAVING_OPERATIONS.has(`${method} ${path}`) ? { ...ruled, '403': alsoDenied(ruled['403'], SAVE_DENIAL) } : ruled;
    const nobody = { description: 'The request names nobody (UNAUTHENTICATED)', content: jsonBody('ErrorResponse') };
    // an operation that says more about its 401 keeps its own words
    const own = AI_PATHS.has(path) ? alsoDenied(responses['403'], AI_ROLE_DENIAL) : responses['403'];
    return { ...rest, responses: { ...responses, '401': responses['401'] ?? nobody, '403': alsoDenied(ROLELESS_PATHS.has(path) ? own : alsoDenied(own, NO_ROLE_DENIAL), PROOF_DENIAL) } };
  };
  return Object.fromEntries(Object.entries(paths).map(([path, methods]) => [path, PUBLIC_PATHS.has(path) ? methods : Object.fromEntries(Object.entries(z.record(z.string(), z.unknown()).parse(methods)).map(([method, operation]) => [method, refused(method, path, operation)]))]));
}

export function buildOpenApiDocument(
  errorResponse: z.ZodType = errorResponseSchema,
  meResponse: z.ZodType = meResponseSchema,
  healthResponse: z.ZodType = healthResponseSchema,
  readyResponse: z.ZodType = readyResponseSchema,
  sourcesResponse: z.ZodType = sourcesResponseSchema,
  sourceProfile: z.ZodType = sourceProfileSchema,
  sourceTestReport: z.ZodType = sourceTestReportSchema,
  graphNode: z.ZodType = nodeSchema,
  investigationResponse: z.ZodType = investigationResponseSchema,
  openInvestigationResponse: z.ZodType = openInvestigationResponseSchema,
  openInvestigationRequest: z.ZodType = openInvestigationRequestSchema,
  searchRequest: z.ZodType = searchRequestSchema,
  searchResult: z.ZodType = searchResultSchema,
  investigationList: z.ZodType = investigationListResponseSchema,
  degreePreviewRequest: z.ZodType = degreePreviewRequestSchema,
  degreePreview: z.ZodType = degreePreviewSchema,
  derivedNeighborsRequest: z.ZodType = derivedNeighborsRequestSchema,
  derivedNeighborsResponse: z.ZodType = derivedNeighborsResponseSchema,
  templateListResponse: z.ZodType = templateListResponseSchema,
  templateRunRequest: z.ZodType = templateRunRequestSchema,
  templateRunResponse: z.ZodType = templateRunResponseSchema,
  entityLookupRequest: z.ZodType = entityLookupRequestSchema,
  expandRequest: z.ZodType = expandRequestSchema,
  expandResponse: z.ZodType = expandResponseSchema,
  coverageRequest: z.ZodType = coverageRequestSchema,
  coverageResponse: z.ZodType = coverageResponseSchema,
  searchMoreRequest: z.ZodType = searchMoreRequestSchema,
  searchMoreResult: z.ZodType = searchMoreResultSchema,
  searchMoreAnswer: z.ZodType = searchMoreAnswerSchema,
  edgeDetail: z.ZodType = edgeDetailSchema,
): OpenApiDocument {
  return {
    openapi: '3.1.0',
    info: { title: API_TITLE, version: API_VERSION },
    paths: withRefusals({
      '/healthz': {
        get: {
          operationId: 'getHealth',
          summary: 'Liveness: the process is running',
          responses: { '200': { description: 'The process is alive', content: jsonBody('HealthResponse') } },
        },
      },
      '/readyz': {
        get: {
          operationId: 'getReady',
          summary: 'Readiness: the app can serve',
          description:
            'The status is 200 and status is ready exactly when Postgres is reachable, every migration is applied and the audit store takes events (the checks; auditAppend is rejecting when the clock is not after the latest seal or the current month has no partition, and unknown when the database could not say). The auditPartitions member counts the usable monthly partitions of the audit table and says low when fewer than two are usable; it is information and never changes the status. The auditRetention member says what the daily removal of old audit months last did: ok, blocked with the number of months past the retention that it could not remove, off where no sign-in mode is set, or unknown when there is no result of the last two days; it never changes the status. The sources member holds counts of the configured sources by what the last ping found: reachable, unreachable or unknown. It names no source, and a source that is down does not change the status; GET /v1/sources has the state of each source.',
          responses: {
            '200': { description: 'Every check is ok', content: jsonBody('ReadyResponse') },
            '503': { description: 'A check is not ok', content: jsonBody('ReadyResponse') },
          },
        },
      },
      '/v1/auth/sign-in': {
        get: {
          operationId: 'getSignInFacts',
          summary: 'What a browser with no session learns before signing in',
          description: 'Public. Says how people sign in (none, sso or user_based) and the organization name the operator set, and nothing else. With identity mode none both say there is no sign-in: none and null. It reads no database and no source, and is answered with Cache-Control: no-store.',
          parameters: [{ name: 'x-neburyx-proof-request', in: 'header', required: false, description: 'With a sign-in mode: the application\'s own page sends 1 to be given the pre-session cookie and its proof', schema: { type: 'string', enum: ['1'] } }],
          responses: {
            '200': { description: 'The identity mode and the organization name', headers: PROOF_HEADERS, content: jsonBody('SignInFacts') },
            '403': { description: 'With a sign-in mode, the connection may not carry a sign-in (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/logout': {
        post: {
          operationId: 'signOut',
          summary: 'End the session of the request',
          description: 'Registered only where a sign-in mode is set. Ends this session alone and clears the sign-in cookies; a person with no role may call it. It takes no body, or an empty JSON object.',
          responses: {
            '204': { description: 'The session has ended and the cookies are cleared' },
            '400': { description: 'A body other than an empty JSON object: INVALID_REQUEST. The session lives', content: jsonBody('ErrorResponse') },
            '500': { description: 'The session could not be ended; it lives, and the cookies stay', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/links/verify': {
        post: {
          operationId: 'verifyDeepLink',
          summary: 'Check a deep link before it is opened',
          description: 'Registered only where a sign-in mode is set. For a signed link the request holds its parts, decoded, with expires and signature; for a link with neither it is an empty object. It says whether the link is authentic and current. It reads no source and gives no access: the open that follows is checked as every open is. The body is at most 8 KiB.',
          parameters: [{ name: 'x-neburyx-proof', in: 'header', required: true, description: 'The proof of the session the browser holds', schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('LinkCheckRequest') },
          responses: {
            '200': { description: 'accepted, expired (only for a genuine signature) or not-valid', content: jsonBody('LinkCheckResponse') },
            '400': { description: 'A body outside the request or over the limit: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '415': { description: 'The media type of the body is not supported (UNSUPPORTED_MEDIA_TYPE)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/oidc/login': {
        post: {
          operationId: 'startSingleSignOn',
          summary: 'Start a sign-in at the identity provider',
          description: 'Public. Registered only in the sso mode. The request carries the pre-session cookie, its proof and the public origin. The answer gives the provider\'s address for the code flow with PKCE and sets the cookie that binds the sign-in to this browser for 10 minutes, or says why there is none, with the reference support finds it by.',
          parameters: [{ name: 'x-neburyx-proof', in: 'header', required: true, description: 'The proof given with the pre-session cookie', schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('SsoLoginRequest') },
          responses: {
            '200': { description: 'The address to go to (redirect), or failed, timeout or busy with a trace ID', content: jsonBody('SsoLoginResponse') },
            '400': { description: 'A body that is not the request: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The pre-session cookie, its proof or the origin is missing or wrong, or the connection may not carry a sign-in (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The media type of the body is not supported (UNSUPPORTED_MEDIA_TYPE)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Refused by a limit on attempts, before anything is asked of the identity provider: of this address (RATE_LIMITED), or of everybody (reason busy). retryAfterMs and Retry-After say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/oidc/callback': {
        get: {
          operationId: 'completeSingleSignOn',
          summary: 'The return from the identity provider',
          description: 'Public. Registered only in the sso mode. The provider sends the browser here, so no proof is asked for: the state and the cookie of the sign-in are what is checked. It takes whatever parameters the provider adds and always answers with a redirect: into the app with the session cookie, or to the sign-in page with the outcome (failed or timeout) and a trace ID.',
          parameters: ['state', 'code', 'iss', 'session_state', 'error'].map((name) => ({ name, in: 'query', required: false, schema: { type: 'string' } })),
          responses: {
            '303': { description: 'Signed in, or not signed in; the Location header says which', headers: { Location: { description: 'The page of the app, or the sign-in page with the outcome and the trace ID', schema: { type: 'string' } } } },
            '403': { description: 'The connection may not carry a sign-in (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/oidc/logout': {
        get: {
          operationId: 'signOutAtProvider',
          summary: 'Go on to sign out at the identity provider',
          description: 'Public. Registered only in the sso mode. The application goes here after its own sign-out, which gave the browser a value good once and for one minute. With that value the browser is sent to the provider to end its session there, and comes back to the sign-in page. Without it, with a used or old one, from another site, or where the provider offers no such address or cannot be asked, it is sent to the sign-in page.',
          responses: {
            '303': { description: 'The Location header says where', headers: { Location: { description: 'The sign-out address of the provider, or the sign-in page', schema: { type: 'string' } } } },
            '403': { description: 'The connection may not carry a sign-in (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/local/login': {
        post: {
          operationId: 'signInWithPassword',
          summary: 'The password step of a sign-in with a local account',
          description: 'Registered only where a sign-in mode is set. Public, with the pre-session cookie and its proof. Answers a challenge for the code step the same way whether or not the name and the password are right, after one password verification. It starts no session. With single sign-on only the break-glass account signs in here. The name is at most 254 code points and the password at most 128 code points after NFC normalization; the body is at most 8 KiB. The request needs the Origin of the public address.',
          parameters: [{ name: 'x-neburyx-proof', in: 'header', required: true, description: 'The proof of the pre-session cookie the browser holds', schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('LocalLoginRequest') },
          responses: {
            '200': { description: 'The challenge of the code step, good for five minutes and one call', content: jsonBody('LocalLoginResponse') },
            '400': { description: 'A body that is not a name and a password within their limits: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The connection may not carry a sign-in, or the request lacks the pre-session proof or origin; with single sign-on also an address outside auth.break_glass.allowed_cidrs, or one that cannot be told, refused before the body is read (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
            '404': { description: 'Local accounts are not used to sign in here (NOT_FOUND)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The media type of the body is not supported (UNSUPPORTED_MEDIA_TYPE)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Refused by a limit on attempts, before the name is looked up: of this name or this address, or with single sign-on of this address alone, one in ten seconds (RATE_LIMITED), or of everybody (reason busy); or too many passwords are being hashed (reason busy). retryAfterMs and Retry-After say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'Nothing was written', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/local/mfa': {
        post: {
          operationId: 'signInWithCode',
          summary: 'The code step of a sign-in with a local account',
          description: 'Registered only where a sign-in mode is set. Public, with the pre-session cookie and its proof. A call from an admitted address that passes the connection, origin and proof checks, with a challenge and a code of at most 32 characters, uses the challenge up; the challenge works only in the browser that asked for it. With single sign-on only the break-glass account signs in here. The body is at most 8 KiB. The request needs the Origin of the public address.',
          parameters: [{ name: 'x-neburyx-proof', in: 'header', required: true, description: 'The proof of the pre-session cookie the browser holds', schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('LocalMfaRequest') },
          responses: {
            '204': { description: 'Signed in: the session cookie is set and the pre-session cookie cleared' },
            '415': { description: 'The media type of the body is not supported (UNSUPPORTED_MEDIA_TYPE)', content: jsonBody('ErrorResponse') },
            '400': { description: 'The sign-in failed, for whatever reason (INVALID_REQUEST, reason sign-in-failed), or the body is not a challenge and a code (INVALID_REQUEST)', content: jsonBody('ErrorResponse') },
            '403': { description: 'The connection may not carry a sign-in, or the request lacks the pre-session proof or origin; with single sign-on also an address outside auth.break_glass.allowed_cidrs, or one that cannot be told, refused before the body is read (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
            '404': { description: 'Local accounts are not used to sign in here (NOT_FOUND)', content: jsonBody('ErrorResponse') },
            '500': { description: 'No session was made', content: jsonBody('ErrorResponse') },
            '503': { description: 'The sign-in could not be recorded, so no session was made (AUDIT_UNAVAILABLE)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/auth/local/links/redeem': {
        post: {
          operationId: 'redeemLink',
          summary: 'Open a link, or finish it',
          description: 'Registered only where a sign-in mode is set. Public, with the pre-session cookie and its proof. The token alone opens an invite or recovery link and uses nothing up; the answer says which it is. An invite is finished with a password, a code and the ticket of an opening, a password reset with the new password and a code, and an authenticator reset with the current password, a code of the new authenticator and the ticket. The current password is at most 128 code points after NFC normalization; the body is at most 8 KiB. A link that cannot be used, for whatever reason, and a form of another purpose than the link\'s are answered NOT_FOUND. No session is started.',
          parameters: [{ name: 'x-neburyx-proof', in: 'header', required: true, description: 'The proof of the pre-session cookie the browser holds', schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('RedeemLinkRequest') },
          responses: {
            '200': { description: 'The link is live: what it is for and, where it sets up an authenticator, the new key and the ticket that finishes with it', content: jsonBody('OpenedLink') },
            '204': { description: 'Done: the account is made, or its password or authenticator replaced. No session is started' },
            '400': { description: 'A body that is none of the forms, or a finishing call that is refused, with the reason: INVALID_REQUEST. The link stays usable', content: jsonBody('ErrorResponse') },
            '403': { description: 'The connection may not carry a sign-in, or the request lacks the pre-session proof or origin (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The link is unknown, used, expired or revoked (NOT_FOUND)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many passwords are being hashed; try again (RATE_LIMITED)', content: jsonBody('ErrorResponse') },
            '500': { description: 'Nothing was made and the link stays usable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The change could not be recorded, so it was not made (AUDIT_UNAVAILABLE)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/me': {
        get: {
          operationId: 'getMe',
          summary: 'The calling principal, the edition and the permitted sources',
          description: 'A permitted source has no `access`, `allowanceTag` or `sourceTag`, and `reusable` is false, where the server cannot confirm its type rules for it: the recorded rules differ from those of the answering process, or cannot be read. The source stays listed and the answer is still a 200.',
          responses: {
            '200': { description: 'The principal', headers: { ...PROOF_HEADERS, 'Cache-Control': PRIVATE_HEADERS['Cache-Control'] }, content: jsonBody('MeResponse') },
            '500': { description: 'The identity could not be read', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/me/password': {
        post: {
          operationId: 'changePassword',
          summary: 'A person with a local account changes their password',
          description: 'Registered only where a sign-in mode is set. A session, with its proof and the Origin of the public address. Takes the current password (at most 128 characters, counted as code points after NFC normalization), a code of the authenticator (6 digits) and the new password; the body is at most 8 KiB. A change ends every session of the account, this one included, and the answer sets the cookie of a new one that ends no later than the one it replaces. A wrong current password or code counts toward a lock of the account; the break-glass account is never locked and is admitted one change in ten seconds. Only a change that is made uses the code up.',
          parameters: [{ name: 'x-neburyx-proof', in: 'header', required: true, description: 'The proof of the session', schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('ChangePasswordRequest') },
          responses: {
            '204': { description: 'The password is changed and the cookie of the new session is set' },
            '400': { description: 'A body that does not fit, or a refusal with its reason: a password rule, password-not-correct or code-not-correct (INVALID_REQUEST)', content: jsonBody('ErrorResponse') },
            '401': { description: 'The request names nobody, or its session or account ended before the change was made (UNAUTHENTICATED). Nothing is changed', content: jsonBody('ErrorResponse') },
            '403': { description: 'The person has no password here, the request lacks the session proof or origin, or the connection may not carry a session (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
            '404': { description: 'Sign-in is not used here (NOT_FOUND)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The media type of the body is not supported (UNSUPPORTED_MEDIA_TYPE)', content: jsonBody('ErrorResponse') },
            '429': { description: 'The account is locked (reason locked), or the break-glass account changed or tried to change within ten seconds (reason throttled), or too many passwords are being hashed (reason busy) (RATE_LIMITED). retryAfterMs and Retry-After say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'Nothing was changed, unless the database\'s answer to the commit was lost: then the server cannot tell whether the change was made. If it was, the new password holds and every session has ended (INTERNAL_ERROR)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The change could not be recorded, so it was not made (AUDIT_UNAVAILABLE)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/me/preferences': {
        get: {
          operationId: 'getPreferences',
          summary: 'The calling user\'s preferences',
          description: 'Small per-user display settings that carry no security weight. A user who has stored nothing gets an empty map. The user is the principal of the request.',
          responses: {
            '200': { description: 'The stored preferences', content: jsonBody('PreferencesResponse') },
            '500': { description: 'The preferences could not be read', content: jsonBody('ErrorResponse') },
          },
        },
        put: {
          operationId: 'putPreferences',
          summary: 'Store preferences of the calling user',
          description: 'Stores the keys named in the body and leaves every other key as it was. The closed list of keys holds `tour` only (`completed` or `skipped`).',
          requestBody: { required: true, content: jsonBody('PreferencesWriteRequest') },
          responses: {
            '200': { description: 'The whole stored map after the write', content: jsonBody('PreferencesResponse') },
            '400': { description: 'The body is not valid (an unknown key, a value that is not allowed, an extra field, no body) or the request has a query string: INVALID_REQUEST. Nothing is stored', content: jsonBody('ErrorResponse') },
            '500': { description: 'The preferences could not be stored', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/ai/status': {
        get: {
          operationId: 'getAiStatus',
          summary: 'Which AI features can be used now',
          description: 'Always present. Each feature (Ask, the AI case summary, the assistant) is available when an AI provider is configured, the feature is on and what it needs is in place; with no provider configured none is.',
          responses: {
            '200': { description: 'Whether each feature is available', content: jsonBody('AiStatusResponse') },
          },
        },
      },
      '/v1/evidence-packs': {
        get: {
          operationId: 'listEvidencePacks',
          summary: 'The evidence packs the caller made, newest first',
          description: 'Reads the record of stored packs and the caller\'s own investigations only; no source is read and no audit event is written. Lists only the caller\'s packs of investigations the caller can still read; a viewer gets an empty page. A page may hold fewer items than asked for, even none, while nextCursor is not null.',
          parameters: [
            { name: 'limit', in: 'query', required: false, description: 'How many packs, 1 to 100; 25 when absent', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', required: false, description: 'The nextCursor of the previous page, unchanged', schema: { type: 'string', minLength: 1 } },
          ],
          responses: {
            '200': { description: 'A page of the caller\'s packs, newest first, and the cursor of the next page or null; the first page also carries a labelled count', content: jsonBody('EvidencePackList') },
            '400': { description: 'INVALID_REQUEST: a limit that is not a positive integer, or a query member this route does not take', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller (the investigation list only)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CURSOR_INVALIDATED: the cursor was changed, expired, or made for another caller, route or filter', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED: a limit above 100 (details.maxPage)', content: jsonBody('ErrorResponse') },
            '503': { description: 'EVIDENCE_UNAVAILABLE (details.reason says why)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/evidence-packs/status': {
        get: {
          operationId: 'getEvidencePackStatus',
          summary: 'Whether evidence packs can be used now',
          description: 'Always present. Packs are available when a signing key and a store are configured; otherwise the answer says why not (not-in-this-edition, not-configured, key-not-configured or store-not-configured).',
          responses: {
            '200': { description: 'Whether evidence packs are available, and the reason when they are not', content: jsonBody('EvidencePackStatus') },
          },
        },
      },
      '/v1/watchlists': {
        get: {
          operationId: 'listWatchlists',
          summary: 'The watchlists the operator approved',
          description:
            'Returns each approved list with its list ID, version, provenance, the SHA-256 of its file and its entry count (always exact: the loader counted it), and never an entry, name or identifier. The operator\'s own files are read once at start, so the answer is the same until the next start. A deployment with no watchlists folder, or with no approved list, answers an empty list.',
          responses: {
            '200': { description: 'The approved lists', content: jsonBody('WatchlistsResponse') },
            '400': { description: 'A query parameter was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/lookup/destinations': {
        get: {
          operationId: 'listLookupDestinations',
          summary: 'The outside lookup destinations the operator authorized, for one source',
          description:
            'Returns whether the operator configured outside lookup and, for each destination, its ID, label, host, kind, whether it is on the internal network, the entity types it takes and the parameter names it receives; never a URL path, query, credential or property name. The entity types and parameter names are those of the fields the caller’s view of the source declares; a destination with no such field is not listed. With no configuration it returns configured false and no destination: nothing can be sent.',
          parameters: [{ name: 'sourceId', in: 'query', required: true, schema: { type: 'string', minLength: 1 } }],
          responses: {
            '200': { description: 'The authorized destinations', content: jsonBody('LookupDestinationsResponse') },
            '400': { description: 'sourceId is missing or empty, or another query parameter was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or the caller may not read it: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/lookup/prepare': {
        post: {
          operationId: 'prepareLookup',
          summary: 'Prepare one outside lookup for confirmation',
          requestBody: { required: true, content: jsonBody('LookupPrepareRequest') },
          description:
            'Reads one entity of the investigation, as the caller may see it, and answers exactly what would be sent to which destination: the destination, the entity label, the parameter names and values as they would be sent, the fields not sent (one reason for a value that is masked, unreadable or empty) and a signed approval that holds no value, is single-use and expires after approvalMinutes. Nothing is sent: no network call is made. An entity the caller may not read, one outside the investigation and one that does not exist are one answer (NOT_FOUND). The response is never cached. Values appear only in this response.',
          responses: {
            '200': { description: 'The payload as it would be sent, and the approval', content: jsonBody('LookupPrepareResponse') },
            '400': { description: 'The body is not valid, the destination does not take this kind of entity (lookup-entity-not-taken), or no field is sendable (lookup-nothing-to-send)', content: jsonBody('ErrorResponse') },
            '403': { description: 'The caller may not look up outside, a Viewer: ACCESS_DENIED with the reason lookup-not-allowed, before anything is read or sent', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation, destination or entity, or the entity may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '409': { description: 'The investigation is closed or archived, its source changed, or another lookup of the caller is running (lookup-running)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/lookup/send': {
        post: {
          operationId: 'sendLookup',
          summary: 'Send one prepared outside lookup, after the person confirmed it',
          requestBody: { required: true, content: jsonBody('LookupSendRequest') },
          description:
            'Reads the entity again for the current person, rebuilds the payload and sends it only when it is exactly the one that was prepared, to the destination as it was configured then. Nothing leaves otherwise, and the refusal never says which of a changed value, mask, access, configuration or investigation status it was (lookup-changed). The approval is used up before any request: one approval makes at most one request. The first audit event is stored before the request leaves and the second before the answer is returned; when either cannot be stored the answer is AUDIT_UNAVAILABLE with sent false (nothing left; the approval is used up, prepare again) or sent true (the request left and its result is withheld; prepare again); neither is retryable. The answer is outside material as plain text, never evidence; it is never cached and never stored.',
          responses: {
            '200': { description: 'How the lookup ended and, for a found one, every item as plain text', content: jsonBody('LookupSendResponse') },
            '400': { description: 'The body is not valid, or the approval is not one this person was given (lookup-approval-invalid)', content: jsonBody('ErrorResponse') },
            '403': { description: 'The caller may not look up outside, a Viewer: ACCESS_DENIED with the reason lookup-not-allowed, before anything is read or sent', content: jsonBody('ErrorResponse') },
            '409': { description: 'The approval expired (lookup-approval-expired, with approvalMinutes), was used (lookup-approval-used), something changed (lookup-changed), or another lookup of the caller is running (lookup-running)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE, with details.sent), or the source is not available', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/lookup/deny': {
        post: {
          operationId: 'denyLookup',
          summary: 'Decline one prepared outside lookup',
          requestBody: { required: true, content: jsonBody('LookupDenyRequest') },
          description: 'Uses the approval up so it can never be sent; nothing leaves. A metadata-only event is queued. A cancel of a request already sent is not this route.',
          responses: {
            '200': { description: 'The approval was used up', content: jsonBody('LookupDenyResponse') },
            '400': { description: 'The body is not valid, or the approval is not one this person was given', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/ask': {
        post: {
          operationId: 'askQuestion',
          summary: 'Ask a question of one source',
          description:
            'Present only when the deployment has switched the AI preview on; otherwise this path answers 404. Classifies the typed question into an intent of the source\'s Ask folder and its entities, runs the intent through the gate (read-only and bounded, as the person\'s own reads), and answers the result with a cited summary, or a refusal with a fixed sentence and its cause. A result that would read more than the source allows without being asked stops with an estimate, no rows and a continue token. Every question is audited, with the intent and the cause or a keyed hash of the parameters and never a value.',
          requestBody: { required: true, content: jsonBody('AskQuestionRequest') },
          responses: {
            '200': { description: 'The answered question, or the refusal of it with its cause', content: jsonBody('AskAnswer') },
            '400': { description: 'The body is not valid (the question is blank or too long, or a field is unknown), or the gate refused the file query: INVALID_REQUEST with a file-query-* reason', content: jsonBody('ErrorResponse') },
            '403': { description: 'The feature of the route group is switched off: ACCESS_DENIED with the reason ai-off', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or not the caller\'s: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '422': { description: 'Ask is not available here (ASK_UNSUPPORTED with the reason not-in-this-edition), a value the template accepts is refused by the source\'s own checks (ASK_INTENT_INVALID), or the read would exceed its budget (QUERY_BUDGET_EXCEEDED)', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), the source is not available, or is busy (SOURCE_UNAVAILABLE or SOURCE_BUSY)', content: jsonBody('ErrorResponse') },
            '504': { description: 'The read timed out: QUERY_TIMEOUT', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/ask/continue': {
        post: {
          operationId: 'continueAsk',
          summary: 'Continue a question that stopped as heavy',
          description:
            'Present only when the deployment has switched the AI preview on; otherwise this path answers 404. Takes the intent and entities of an answer that stopped as heavy with its continue token, verifies the token, and runs the same intent for one more bounded page without calling a model. The token expires 15 minutes after the answer and may be used again.',
          requestBody: { required: true, content: jsonBody('AskContinueRequest') },
          responses: {
            '200': { description: 'The page that was read, summarized', content: jsonBody('AskAnswer') },
            '400': { description: 'The body is not valid, or the token is not valid for this person, source, intent, entities and mask, has expired, or is for an intent the folder no longer holds or has changed: INVALID_REQUEST with the reason continue-invalid', content: jsonBody('ErrorResponse') },
            '403': { description: 'The feature of the route group is switched off: ACCESS_DENIED with the reason ai-off', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or not the caller\'s: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '422': { description: 'Ask is not available here (ASK_UNSUPPORTED with the reason not-in-this-edition), a value the template accepts is refused by the source\'s own checks (ASK_INTENT_INVALID), or the read would exceed its budget (QUERY_BUDGET_EXCEEDED)', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available or is busy (SOURCE_UNAVAILABLE or SOURCE_BUSY)', content: jsonBody('ErrorResponse') },
            '504': { description: 'The read timed out: QUERY_TIMEOUT', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/assistant/turns': {
        post: {
          operationId: 'assistantTurn',
          summary: 'Send one message to the investigation assistant',
          description:
            'With no AI provider, with every AI feature off or with the assistant off this path answers 403 with the reason ai-off. A client that sends `Accept: application/x-ndjson` gets the turn as a stream of lines (application/x-ndjson): `step` events that say which step is about to run (`routing`, `reading-view`, `reading` with the tool, its label and subject, `answering`), then one `answer` line that is exactly the JSON answer, or an `error` line for a failure that has no turn answer after the first line; a request refused before the handler runs is answered with its HTTP status as for any client, and a stream is never idempotent. No line holds anything a model wrote before the answer. Takes a message as typed and the keys of the elements in view, checks that the investigation is the caller\'s and belongs to the source, and answers in exactly one route (view, ask or refuse). A refusal carries a fixed sentence chosen by the server; no word of the model is returned.',
          requestBody: { required: true, content: jsonBody('AssistantTurnRequest') },
          responses: {
            '200': { headers: { [ASSISTANT_EPOCH_HEADER]: { description: 'The count the turn read from its thread before it did any work: it rises when the caller clears their thread and when the investigation is closed, archived or deleted, whether or not the close keeps the chat. Sent with the answer and before the first line of a stream; absent when the turn was refused before it started or the count could not be read.', schema: { type: 'integer', minimum: 0 } } }, description: 'The turn: a refusal with its cause and fixed sentence; the not-answered turn of the view route; the answer of the ask route (Ask\'s answer, with a step and a coverage line for a result that was read); unavailable, too-large, too-long or continue-invalid, each with nothing sent or read as it says', content: { ...jsonBody('AssistantTurnAnswer'), 'application/x-ndjson': { schema: { $ref: '#/components/schemas/AssistantTurnStreamEvent' } } } },
            '400': { description: 'The body is not one of the two forms (a message, or a continue), or a message holds white space only: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The assistant is switched off or no AI provider is configured (ACCESS_DENIED with the reason ai-off)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source or the investigation is not configured or not the caller\'s: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the turn was being made, so nothing is answered or kept in the thread; send the message again. A stream that has started ends with an `error` line of the same code', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/assistant/investigations/{id}/thread': {
        get: {
          operationId: 'readAssistantThread',
          summary: 'The caller\'s own thread of an investigation: each turn with its question and answer, as the mask allows',
          description:
            'With no AI provider, with every AI feature off or with the assistant off this path answers 403 with the reason ai-off. Answers the caller\'s own thread of one of their investigations: for each turn its order, time, route, outcome, cause, intent, the number of things it cited and the number of reads. A turn made under another access to the source than the person holds now keeps its id, order, time, route, outcome and question, with accessChanged true, and has no answer and neither of the two numbers. For a person the policy masks, a turn not stored with the mask on keeps its question, and has no answer and neither of the two numbers. No answer is sent of a source since removed or re-pointed, nor, for a signed-in person to whom a type is hidden, of a turn whose elements do not all read again from the source: such a turn keeps its question with unchecked true, and the newest one whose source could not be reached also has retry true (reading the thread again checks them all). A drawn answer of such a person has no coverage, count of rows or lines, or further or dropped rows, and no sentence or table row that states a number, no sentence that cites no element and no card item or table title that no reference names; leftOut is true where part of the answer was taken out. The fixed sentences of the application stay. The elements are read as one request. It holds the question as the person typed it and the answer item by item (the text, segments that name an element and a property in place of a value the mask may hide, or a marker that the item is withheld), and no hash, token or run id; the query mask says whether the mask is on for the caller, the policy turns it on for a person it masks, and under it an item that may hold a sensitive value is withheld; a thread is cleared when the investigation is deleted and, unless the deployment or an administrator keeps chats, when it is closed or archived, and is never used for training; the field retention says which of the two holds and is left out while that cannot be read. The answer holds the most recent turns of the thread (100 by default, a setting) and earlierTurns, how many older ones there are (nothing stored is trimmed; the bound only limits what one answer and the panel hold). previousThreadClearedAt says when the caller\'s previous thread was cleared, when they have no thread since; it is null otherwise. epoch is the count a turn of the caller reads before it starts: it rises when the caller clears their thread and when the investigation is closed, archived or deleted, so a window can tell that a turn it holds began before one of them.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'mask', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] } }],
          responses: {
            '200': { description: 'The caller\'s turns in order, and when their previous thread was cleared', content: jsonBody('AssistantThreadResponse') },
            '403': { description: 'The assistant is switched off or no AI provider is configured (ACCESS_DENIED with the reason ai-off)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The investigation does not exist, is not the caller\'s, or is on a source the caller may no longer read: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with the reason read-access-changed: the caller\'s access changed while the thread was checked', content: jsonBody('ErrorResponse') },
            '429': { description: 'RATE_LIMITED: the read of the elements of the answers is one request against the caller\'s rate on the source', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the thread cannot be read (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: a read or the delivery cannot be audited', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/assistant/threads': {
        get: {
          operationId: 'listAssistantThreads',
          summary: 'The caller\'s own chats, newest last question first',
          description:
            'With no AI provider, with every AI feature off or with the assistant off this path answers 403 with the reason ai-off. Lists the caller\'s own threads, one for each open investigation the caller\'s investigations list shows, with the title and the source state that list shows, the date of the last question, the number of turns and the newest stored question cut to at most its first 200 code points at the last whole word, or at the 200th when it has no space (null when no turn kept one). `q` (2 to 200 characters) keeps the chats whose shown title or whose full stored question holds the text, as plain text. A request reads at most 1,000 threads: a page that reaches that before it is full is returned short, possibly empty, with a `nextCursor`, and a client asks again with it until it is null. The cursor is signed and made for the caller and the search text. Nothing of the source is read.',
          parameters: [
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'q', in: 'query', required: false, schema: { type: 'string', minLength: 2, maxLength: 200 } },
          ],
          responses: {
            '200': { description: 'A page of the caller\'s chats and the cursor of the next page, or null at the end', content: jsonBody('AssistantThreadListResponse') },
            '400': { description: 'The limit is 0, or the search text or the query is not accepted: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The assistant is switched off or no AI provider is configured (ACCESS_DENIED with the reason ai-off)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The path does not exist where the assistant is not part of the edition: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The cursor was not made for this caller and this search, or was changed: CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '422': { description: 'The limit is above 100: QUERY_BUDGET_EXCEEDED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the chats cannot be listed (no text of the failure)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/assistant/threads/lookup': {
        post: {
          operationId: 'lookupAssistantChats',
          summary: 'Which of the named investigations the caller has a chat for',
          description:
            'With no AI provider, with every AI feature off or with the assistant off this path answers 403 with the reason ai-off. Takes 1 to 100 distinct investigation ids and answers, of those the caller\'s investigations list would show (open, not deleted, the caller\'s own, on a source the caller may read), the ones for which the caller has a chat, each once and in the order asked. An investigation whose source was removed or repointed is reported like any other. Answers ids only: no title, question, count of turns or date. Reads the application\'s own tables and nothing of any source.',
          requestBody: { required: true, content: jsonBody('AssistantChatLookupRequest') },
          responses: {
            '200': { description: 'The ids, of those asked about, that have a chat of the caller', content: jsonBody('AssistantChatLookupResponse') },
            '400': { description: 'The body is absent, holds no id, more than 100, a repeated id, an id that is not a UUID or a member that is not allowed: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The assistant is switched off or no AI provider is configured (ACCESS_DENIED with the reason ai-off)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The path does not exist where the assistant is not part of the edition: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the chats cannot be read (no text of the failure)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/investigations/{id}/runs': {
        post: {
          operationId: 'startAgentRun',
          summary: 'Start an agent run on the caller\'s selection',
          description:
            'Starts a run of the fixed plan on the investigation, over the elements the body selects (the keys of the view, at most 25), and answers the run\'s ID at once; the run goes on after the answer, reads only through the gate and makes no model call, and its status and Cancel are the two paths below. `sourceId` must be the source of the investigation (INVALID_REQUEST with the reason agent-source-mismatch otherwise, before anything starts); a limit, a plan, a prompt, a tool or any other member is refused. Requires an `Idempotency-Key` header: a retry with the same key and body answers the first answer with `Idempotent-Replay: true` and starts nothing; once a run was accepted a retry answers its ID, unless the answer could not be stored, in which case the caller got INTERNAL_ERROR and a retry after the first run has ended may start another run (the first run\'s audit says its answer was not kept). One run per person at a time.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } },
          ],
          requestBody: { required: true, content: jsonBody('AgentRunStartRequest') },
          responses: {
            '200': { description: 'The run started; with `Idempotent-Replay: true`, the answer of the first call with this key', content: jsonBody('AgentRunStartResponse') },
            '400': { description: 'The id is not a UUID, the key is missing or malformed, the body holds a member that is not allowed, an empty selection, more than 25 keys or a key that is not of the source, or the source is not the investigation\'s (reason agent-source-mismatch): INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'A retry with the key after the caller lost the source: ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'The investigation is deleted, unknown or not the caller\'s: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The investigation is closed or archived (reason investigation-read-only, no details beyond it); the caller has a run in progress or waiting (reason run-in-progress, with that run\'s ID as `details.runId` and nothing else); or the key was used with another body, is still running, or the policy changed since: CONFLICT, not retryable', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be stored or its answer cannot be kept (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The source cannot be read for this run, whether it is unreachable or the caller may no longer read it (SOURCE_UNAVAILABLE with the reason run-source-unavailable, the same body for both, not retryable); or the run\'s start could not be recorded (AUDIT_UNAVAILABLE, retryable)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/plan': {
        get: {
          operationId: 'getAgentPlan',
          summary: 'The agent\'s fixed plan',
          description:
            'Mounted only where the agent is available: in a build that includes it and where it can be configured; elsewhere this path is NOT_FOUND, as any path that does not exist. Answers, before any start, the plan\'s version, its steps in order, each with its key and whether it is the one step that produces the leads, and the limits of a run as the run settings give them (gate reads, time, steps, rows and element references kept). The same steps are what a start hands its run. It holds no reference, no value and no title, and it reads no source.',
          responses: {
            '200': { description: 'The plan', content: jsonBody('AgentPlanResponse') },
            '400': { description: 'A query parameter was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The agent is not available here: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when what the person may do cannot be read', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/investigations/{id}/runs/{runId}': {
        get: {
          operationId: 'getAgentRunStatus',
          summary: 'The status of one agent run of the caller',
          description:
            'Answers the state and cause of a run the caller started on the investigation, its active time (the time it waited for a decision is not counted), its usage against its limits, the steps and refused steps it took, the model calls it made and one entry for each step of its plan in the plan\'s order, with the step\'s state and, where it has one, a count with its quality, and the calls of the step that did not run (each a pattern\'s position, the reason: declined, confirmation-expired or over-allowance, and the pattern\'s label, given only while the pack\'s pattern list is at the run\'s version) while the step\'s state stays that of all its calls. It holds no reference, no value and no title, and it makes no read of the source. A run of another person, on another investigation, unknown or past its expiry is NOT_FOUND, all the same.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'runId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'mask', in: 'query', required: false, description: 'false asks for what a run that read without the mask holds; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The status of the run', content: jsonBody('AgentRunStatusResponse') },
            '400': { description: 'An id is not a UUID, or a query parameter other than mask was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The run is not the caller\'s, is on another investigation, is unknown or has expired, or the path does not exist where the assistant is not part of the edition: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be read (no text of the failure)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/investigations/{id}/runs/{runId}/result': {
        get: {
          operationId: 'getAgentRunResult',
          summary: 'The result of one agent run of the caller',
          description:
            'A read: no Idempotency-Key. Answers the result of a run the caller started on the investigation that ended finished, found-nothing, or limit-reached after a completed step: the ranked leads, each with its reason, the sentence of it, the pattern\'s label and position where a pattern produced it, its partial flag and the codes of what was not done, the references the caller may read now and its subject (the first of them), and a count that is never exact (a lower bound of the references shown); the plan\'s version and the configured bounds of its widening; each step\'s state, count, outcomes and coverage labels; each pattern\'s outcome by its position; the read units the run used. Every reference is read again through the gate for the caller, with the mask the run was bound to; one the caller may not read now is left out, and a count whose references are not all readable is unknown. When more leads were found than shown it says so, with no number. No value and no title. A run of another person, on another investigation, unknown, past its expiry or with no result is NOT_FOUND, all the same.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'runId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'mask', in: 'query', required: false, description: 'false asks for what a run that read without the mask holds; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The result of the run', content: jsonBody('AgentRunResultResponse') },
            '400': { description: 'An id is not a UUID, or a query parameter other than mask was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The run is not the caller\'s, is on another investigation, is unknown, has expired or has no result: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The access rules, the mapping, the pack\'s patterns or the plan changed since the run: CONFLICT with the reason record-no-longer-valid', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be read (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The source cannot be read now or is busy (SOURCE_UNAVAILABLE or SOURCE_BUSY), or the audit record of the read cannot be written (AUDIT_UNAVAILABLE); nothing is returned', content: jsonBody('ErrorResponse') },
            '504': { description: 'The references could not all be read again in time: QUERY_TIMEOUT, retryable; nothing is returned', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/investigations/{id}/runs/{runId}/checked-list': {
        get: {
          operationId: 'getAgentRunCheckedList',
          summary: 'The checked list of one agent run of the caller',
          description:
            'A read: no Idempotency-Key. Answers the checked list of a run the caller started on the investigation, once the run has ended: one item per check of the plan, in the plan\'s order, each with its ID, its version, the pattern\'s label where the pack\'s pattern list is still the run\'s, its state (completed, partial, failed or not-run) and, for a check that did not run, its reason from a closed list and the reason\'s class (plan or execution). A check that did not run never reads as checked and found nothing. Built from the run\'s record each time it is read (from its audit events alone, with no count, for a run whose record was not kept), stored nowhere and with no model call. No value and no title. A run of another person, on another investigation, unknown or past its expiry, or on a source the caller holds no grant on, is NOT_FOUND, all the same. Where a type of the source is hidden from the caller no source, finding or work figure is shown, and for a source removed or re-pointed since the run only the fixed figures are (with no sign-in that is NOT_FOUND).',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'runId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'mask', in: 'query', required: false, description: 'false asks for what a run that read without the mask holds; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The checked list of the run', content: jsonBody('AgentCheckedListResponse') },
            '400': { description: 'An id is not a UUID, or a query parameter other than mask was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The caller has no grant on the source, or the run is not the caller\'s, is on another investigation, is unknown or has expired: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with the reason run-not-ended (still in progress or waiting) or read-access-changed (the caller\'s access changed while the list was being read)', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be read (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The references cannot be read again through the gate now, or the scope cannot be resolved (SOURCE_UNAVAILABLE), or the audit events of a run whose record was not kept cannot be read, or name no plan version when the record kept none either (AUDIT_UNAVAILABLE); no list is returned', content: jsonBody('ErrorResponse') },
            '504': { description: 'The references cannot be checked in time: QUERY_TIMEOUT; no list is returned', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/checked-lists': {
        post: {
          operationId: 'saveCheckedList',
          summary: 'Save the checked list of one of the caller\'s runs to their investigation',
          description:
            'The body names the run and nothing else, and the caller must hold the grant of the source. The server builds the list from the run\'s record at the click, reads its references again through the gate for the caller and stores it with the versions it is bound to and its references, never a value. A person keeps one saved list per investigation, and a save of another run replaces it. The list and its audit event are stored in one transaction: when the event cannot be written nothing is stored.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('SaveCheckedListRequest') },
          responses: {
            '201': { description: 'The list was saved: its ID, when it was saved and the run\'s short ID', content: jsonBody('SaveCheckedListResponse') },
            '400': { description: 'An id is not a UUID, or the body carries anything but the run\'s ID: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The caller has no grant on the source, or the investigation, the run or its record is not the caller\'s, is unknown or has expired, or the run has no result: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with the reason investigation-read-only (closed or archived), source-changed, run-not-ended, record-no-longer-valid (a binding changed since the run, or a reference can no longer be read), already-saved (with the saved list\'s ID and time) or read-access-changed (the caller\'s access changed while the references were being read)', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The source cannot be read now (SOURCE_UNAVAILABLE), or the audit record of the save or of a read cannot be written (AUDIT_UNAVAILABLE); nothing is stored', content: jsonBody('ErrorResponse') },
            '504': { description: 'The references cannot be checked in time: QUERY_TIMEOUT; nothing is stored', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/checked-list': {
        get: {
          operationId: 'getSavedCheckedList',
          summary: 'The saved checked list of an investigation the caller may open: their own, else its newest',
          description:
            'A read: no Idempotency-Key. Addressed by the investigation, never by a list\'s ID; whoever may open the investigation and holds the grant of its source may read it. Built from the stored document alone, so it is shown after the run\'s record has expired, while the investigation is closed or archived, and after the plan changed (planChanged). Its references are read again through the gate for the caller under the mask the query asks for (when it asks for none, the saved mask for the saver and masked for any other reader), and its figures follow what the caller may read now; where a type of the source is hidden from them no source, finding or work figure is shown. When the policy or the mapping changed since the save, or the source was re-pointed or removed (before or during the read), only the states, the reasons and the fixed figures are shown, with nothing that says so; a changed source is never read. A reader who is not the saver is shown less: a check that did not run carries no reason; a check with a figure withheld from them, or whose state or code tells of the saver\'s access or data, is left out; the counts are over the checks listed; and the limit of a partial result is named only when it is time or steps. No value and no title.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'mask', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The saved list, when it was saved, the saver\'s name and the run\'s short ID', content: jsonBody('SavedCheckedListResponse') },
            '400': { description: 'The id is not a UUID, or a query parameter other than mask was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The caller has no grant on the source, or the investigation has no saved list, or the caller may not open it, or it is deleted or unknown, or the caller lost it during the read: NOT_FOUND, all the same', content: jsonBody('ErrorResponse') },
            '409': { description: 'The caller\'s access changed while the list was being read: CONFLICT with the reason read-access-changed', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED; nothing is read again', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The references cannot be read again through the gate now, after one more try of the part that failed (SOURCE_UNAVAILABLE, with the gate\'s reason), or the audit record of a read cannot be written (AUDIT_UNAVAILABLE, never tried again); no part of the list is returned', content: jsonBody('ErrorResponse') },
            '504': { description: 'The references cannot be checked in time: QUERY_TIMEOUT; no part of the list is returned', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/investigations/{id}/runs/{runId}/cancel': {
        post: {
          operationId: 'cancelAgentRun',
          summary: 'Cancel one agent run of the caller',
          description:
            'Takes no member in its body (the body is `{}`). A run the caller started that is still in progress is stopped: when this copy of the application owns it the run ends at once as cancelled with the cause cancelled-by-user (outcome cancelled); when another copy owns it the cancel is recorded and the owner ends the run within a heartbeat (outcome cancelling). A run that has ended answers its own state and outcome already-ended, and the state stands. A run of another person, on another investigation, unknown or past its expiry is NOT_FOUND, all the same, and nothing is stopped. The answer holds no result, no count and no reference.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'runId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: { required: true, content: jsonBody('AgentRunCancelRequest') },
          responses: {
            '200': { description: 'What the cancel came to', content: jsonBody('AgentRunCancelResponse') },
            '400': { description: 'An id is not a UUID, or the body is absent, is not an object or holds a member: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The run is not the caller\'s, is on another investigation, is unknown or has expired: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be read or the cancel cannot be recorded (no text of the failure)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/agent/investigations/{id}/runs/{runId}/continuation': {
        get: {
          operationId: 'getAgentRunContinuation',
          summary: 'The waiting step of one agent run of the caller',
          description:
            'A read: no Idempotency-Key. Answers the step a run the caller started is waiting on, from the run\'s own record, the same on every copy of the application: the wait\'s ID (sent back with the decision), the step\'s key, the pattern\'s position and its label (from the pack\'s list only while its version is the one the run was bound to), the most the call may read (quality maximum; absent when the call declares none), the reads left at the wait, the run\'s time left (paused while it waits), the time left to decide and whether a decision is already written. It makes no source read and changes nothing. A run of another person, on another investigation, unknown or past its expiry is NOT_FOUND, all the same. When the caller may no longer read the source the answer is SOURCE_UNAVAILABLE; when the access rules, the mapping, the pack\'s patterns, the mask or the source changed since the run, or the run is not waiting (running, ended, past the wait\'s window, cancelled, or the copy running it stopped), it is CONTINUATION_UNAVAILABLE, the same body for each. No value and no title.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'runId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'mask', in: 'query', required: false, description: 'false asks for what a run that read without the mask holds; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The waiting step of the run', content: jsonBody('AgentRunContinuationResponse') },
            '400': { description: 'An id is not a UUID, or a query parameter other than mask was sent: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The run is not the caller\'s, is on another investigation, is unknown or has expired: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The run is not waiting for a decision now, or what it was bound to changed: CONTINUATION_UNAVAILABLE', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be read (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The caller may no longer read the source: SOURCE_UNAVAILABLE with the reason run-source-unavailable. The route reads no source and records nothing, so it never answers AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'decideAgentRunContinuation',
          summary: 'Confirm or decline the waiting step of one agent run of the caller',
          description:
            'No Idempotency-Key: a decision is single-use, and a repeat is refused. Takes the wait ID the description gave and confirm or decline, nothing else. The checks run in order and nothing changes before the last: a run of another person, on another investigation, unknown or past its expiry is NOT_FOUND, all the same, with no side effect; a source the caller may no longer read is SOURCE_UNAVAILABLE and what the run was bound to changed (the access rules, the mapping, the pack\'s patterns, the mask or the source) is CONTINUATION_UNAVAILABLE, both recorded (agent.run.decision-refused) and both ending the run as access-lost; a run that is not waiting on that wait now (another wait, a decision already written, past the window, cancelled, ended, or the copy running it stopped) is CONTINUATION_UNAVAILABLE, recorded. A decision that wins is written to the run with its event (agent.run.decision) in one transaction and answers 202 { accepted: true }, the same on every copy of the application; the owner applies it within a heartbeat: a confirm runs the step once on what is left of the run\'s reads, a decline leaves it not run (declined). When an event cannot be recorded the answer is AUDIT_UNAVAILABLE and nothing is decided.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'runId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: { required: true, content: jsonBody('AgentRunDecisionRequest') },
          responses: {
            '202': { description: 'The decision won and was recorded', content: jsonBody('AgentRunDecisionResponse') },
            '400': { description: 'An id is not a UUID, or the body is absent, is not an object, holds another member or another decision: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '404': { description: 'The run is not the caller\'s, is on another investigation, is unknown or has expired: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The run is not waiting on that wait now, or what it was bound to changed: CONTINUATION_UNAVAILABLE', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also when the run cannot be read or written (no text of the failure)', content: jsonBody('ErrorResponse') },
            '503': { description: 'The caller may no longer read the source (SOURCE_UNAVAILABLE with the reason run-source-unavailable), or the decision or the refusal could not be recorded (AUDIT_UNAVAILABLE, retryable; nothing was decided)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/assistant/investigations/{id}/thread/clear': {
        post: {
          operationId: 'clearAssistantThread',
          summary: 'Clear the caller\'s own thread of an investigation',
          description:
            'With no AI provider, with every AI feature off or with the assistant off this path answers 403 with the reason ai-off. Takes no member in its body (the body is `{}`; an absent body, a body that is not an object or an object with a member is INVALID_REQUEST and nothing is deleted). Checks that the investigation is the caller\'s and that they may still read its source (one since removed from the configuration included), then in one transaction deletes the caller\'s own thread of it with every turn, and blanks the text sent to the model and the reply of every model call of the caller\'s runs of that investigation (the rows, counts, tokens and statuses stay); no other person\'s thread and no other investigation is touched, and nothing is read from or written to the source, the graph, the notes or the views. `cleared` is true when a thread was deleted and false when the caller had none; both are success, so the call is safe to repeat. The answer holds no text and no count of turns.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('AssistantThreadClearRequest') },
          responses: {
            '200': { description: 'Whether a thread of the caller was deleted', content: jsonBody('AssistantThreadClearResponse') },
            '400': { description: 'The body is absent, is not an object or holds a member: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The assistant is switched off or no AI provider is configured (ACCESS_DENIED with the reason ai-off)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The investigation does not exist, is not the caller\'s, or is on a source the caller may no longer read: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '500': { headers: { [ASSISTANT_CLEAR_OUTCOME_HEADER]: { description: 'Present, with the value unknown, when the commit of the clearing failed or was cut off, so that the thread may or may not have been deleted. Absent on any other error of the clearing: the transaction was rolled back and nothing was deleted.', schema: { type: 'string', enum: [ASSISTANT_CLEAR_OUTCOME_UNKNOWN] } } }, description: 'INTERNAL_ERROR, also when the thread cannot be cleared (no text of the failure; nothing is deleted unless the header says the outcome is unknown)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/summary': {
        post: {
          operationId: 'summarizeView',
          summary: 'Draft a cited summary of the view on screen',
          description:
            'Present only when the deployment has switched the AI preview on; otherwise this path answers 404. Takes the references of the elements in view, never their content, checks that the investigation is the caller\'s and for the source, reads the elements again through the gate for the signed-in person, and drafts a short neutral summary in which every sentence cites the elements it rests on. Administrators and investigators only. Requires an Idempotency-Key: a repeat with the same key, person and request answers the first answer again with the header Idempotent-Replay: true, after the person\'s access has been checked again; a provider failure or a time limit is not kept, so a retry runs again. The request takes no query string. The draft is not stored or exported unless the person copies it to notes or includes it in an export.',
          parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } }],
          requestBody: { required: true, content: jsonBody('SummaryRequest') },
          responses: {
            '200': { description: 'The draft (status ok, with the sentences, the text sent, the model, the calls made and a sealed summaryToken), a view over the element cap or the size guard (tooLarge), the time limit reached (timeLimit), or a failure to draft with a fixed kind (failed). With the header Idempotent-Replay: true when it is the first answer again', content: jsonBody('SummaryResponse') },
            '400': { description: 'The body is not valid, the request has a query string, or the idempotency key is missing or malformed: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The feature of the route group is switched off (ACCESS_DENIED with the reason ai-off), the person is a viewer, or a replay is no longer authorized (ACCESS_DENIED)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source or the investigation is not configured or not the caller\'s: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The idempotency key was used with another request, the first call is still running, the policy changed since the first call, or a caller a type is hidden from repeats the call and not everything the request names can be checked to still come back to them (CONFLICT; a summary refused for the number of references alone read nothing and is sent again without a read); or the source was re-pointed or removed since the investigation was made (CONFLICT with the reason source-changed)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '422': { description: 'The summary is not available here (ASK_UNSUPPORTED with the reason not-in-this-edition), or the re-read of the elements went over a budget of the source (QUERY_BUDGET_EXCEEDED)', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available or is busy (SOURCE_UNAVAILABLE or SOURCE_BUSY)', content: jsonBody('ErrorResponse') },
            '504': { description: 'The re-read of the elements timed out: QUERY_TIMEOUT', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/screenings/{screeningId}': {
        get: {
          operationId: 'readScreening',
          summary: 'One screening against the operator\'s watchlists, as the person who ran it may read it now',
          description:
            'Present only when the assistant is mounted in this build; otherwise this path answers 404 (not mounted). Returns the screening the caller ran in this investigation: the lists used (list ID, version, provenance, SHA-256, load time, entry count), the possible matches (element reference, list ID, version, provenance, entry ID, reasons, explanation, score), the elements screened in part, skipped or not reached with their reasons, the elements with no match, and the size and coverage with count labels and the cap on matches with how many were not shown. A screening is kept only for a short time and only in memory, so a restart ends it. Every element is read again through the gate for the caller with the mask of the request (query mask, default off); an element that no longer resolves, or whose screened properties are masked for the caller, is returned as skipped (unavailable or masked), never as a match or as no match. A screening of another person, of another investigation or source, an expired one and one that does not exist are all answered NOT_FOUND alike, and so is one made under another version of the person’s access, one made with the mask off and asked masked, and one of a source since removed or re-pointed; none of these reads the source. A person with no grant on the source is answered NOT_FOUND. Where the person’s access hides a type, every element the screening holds is read again, one that does not come back is left out, and coverage holds complete and no figure; a check that cannot finish is refused and the screening is kept. The response holds no name or identifier value of a list or of an element.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'screeningId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'mask', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] } }],
          responses: {
            '200': { description: 'The screening as the caller may read it now', content: jsonBody('ScreeningResponse') },
            '400': { description: 'A path or query parameter is not valid: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The feature of the route group is switched off (ACCESS_DENIED with the reason ai-off)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The route is not mounted, the investigation is not the caller\'s, the caller has no grant on its source, or the screening is not the caller\'s, is expired, was made under other access or does not exist: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The caller\'s access changed while the screening was being read: CONFLICT with the reason read-access-changed', content: jsonBody('ErrorResponse') },
            '422': { description: 'Screening is not available here (ASK_UNSUPPORTED with the reason not-in-this-edition), or the re-read of the elements went over a budget of the source (QUERY_BUDGET_EXCEEDED)', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit of the re-read could not be written (AUDIT_UNAVAILABLE), or the source is not available or is busy (SOURCE_UNAVAILABLE or SOURCE_BUSY)', content: jsonBody('ErrorResponse') },
            '504': { description: 'The re-read of the elements timed out: QUERY_TIMEOUT', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/draft/ai-notes': {
        post: {
          operationId: 'copySummaryToNotes',
          summary: 'Copy the storable sentences of a summary into the notes of a view',
          description:
            'Present only when an AI provider is configured (or the deployment has switched the AI preview on); otherwise this path answers 404 (not mounted), or 403 (ACCESS_DENIED with the reason ai-off) when the feature is switched off. Takes the sealed summaryToken of a draft and the version of the draft the caller read, and appends to the AI notes of the caller\'s own draft the sentences the token says are storable (listed words and placeholders only, never a name, an id or a number), once for each token: a token already copied stores nothing and answers alreadyCopied. The token must be the caller\'s, for this investigation, within 30 minutes, from the policy version and the word list version in force; any other is ACCESS_DENIED, as is an investigation the caller may not write. A draft made without the mask is copied for a person the policy masks only with mask: false, when that person may turn masking off on the source. A stale version is CONFLICTED_VIEW_VERSION; a full list or an entry over its bounds is INVALID_REQUEST with the reason ai-notes-full or ai-notes-entry-too-large. The audit event holds the run and counts, never a sentence.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('CopyToNotesRequest') },
          responses: {
            '200': { description: 'How many sentences were copied and how many were not, whether the token had been copied before, and the draft\'s current version and save state', content: jsonBody('CopyToNotesResponse') },
            '400': { description: 'The body is not valid, a list or an entry is over its bounds (INVALID_REQUEST with the reason ai-notes-full or ai-notes-entry-too-large)', content: jsonBody('ErrorResponse') },
            '403': { description: 'The feature is switched off, the token is not valid for this person, investigation and moment, or the caller may not write the investigation: ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'The route is not mounted in this build: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The version is not the draft\'s: CONFLICTED_VIEW_VERSION', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON: UNSUPPORTED_MEDIA_TYPE', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written: AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        get: {
          operationId: 'readAiNotes',
          summary: 'The AI notes of a view, rebuilt from the viewer\'s own access',
          description:
            'Present only when an AI provider is configured (or the deployment has switched the AI preview on); otherwise this path answers 404 (not mounted), or 403 (ACCESS_DENIED with the reason ai-off) when the feature is switched off. Reads the AI notes stored with the caller\'s own draft and rebuilds each entry through the gate for the signed-in person, in one batch: names and titles as they are shown to them (with their masking, the mask query parameter), member counts with their own quality label, times as they read them; a sentence that cites or names something the person cannot see, or whose count is not known to them, is left out without a message. The coverage line is built for the person and never stored. For a person to whom a type is hidden there is no coverage line, and a sentence that states a member count is left out. An entry over the bounds of an entry is not read and is named in skipped.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'mask', in: 'query', required: true, schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The entries, rebuilt, and any entry that was not read', content: jsonBody('AiNotesResponse') },
            '400': { description: 'The mask is not true or false: INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '403': { description: 'The feature is switched off: ACCESS_DENIED with the reason ai-off', content: jsonBody('ErrorResponse') },
            '404': { description: 'The investigation is not the caller\'s, the source is not configured or not readable by the caller, or the route is not mounted in this build: NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'The investigation\'s source was re-pointed or removed since the investigation was made: CONFLICT with the reason source-changed', content: jsonBody('ErrorResponse') },
            '422': { description: 'The notes are not available in this build: ASK_UNSUPPORTED, or the re-read went over a budget of the source: QUERY_BUDGET_EXCEEDED', content: jsonBody('ErrorResponse') },
            '429': { description: 'The person has asked too often: RATE_LIMITED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available or is busy (SOURCE_UNAVAILABLE or SOURCE_BUSY)', content: jsonBody('ErrorResponse') },
            '504': { description: 'The re-read timed out: QUERY_TIMEOUT', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/sources': {
        get: {
          operationId: 'listAdminSources',
          summary: 'The sources a signed-in Administrator may read',
          description: 'Ordered by id, at most 25 sources per page. A continuation is valid only for this person and their current source access. An empty grant set gives an empty list.',
          parameters: [{ name: 'cursor', in: 'query', required: false, description: 'The previous page’s nextCursor.', schema: { type: 'string', minLength: 1, maxLength: 2048 } }],
          responses: {
            '200': { description: 'A page of granted sources', content: jsonBody('AdminSourcesResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed, or CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/audit': {
        get: {
          operationId: 'listAdminAuditEvents',
          summary: 'The audit events a signed-in Administrator may see',
          description:
            'Newest first, for whole UTC days, today unless `from` and `to` say otherwise, at most 31 days in one request. Events of a source the person holds no grant on, or of an investigation they cannot see, are left out without a count. A continuation is valid for 30 minutes, for this person, this range, this limit and these filters, while their access stays as it was.',
          parameters: [
            { name: 'from', in: 'query', required: false, description: 'The first UTC day.', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
            { name: 'to', in: 'query', required: false, description: 'The last UTC day, included.', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
            { name: 'cursor', in: 'query', required: false, description: 'The previous page’s nextCursor.', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
            { name: 'actorId', in: 'query', required: false, description: 'Only events of this actor.', schema: { type: 'string', format: 'uuid' } },
            { name: 'action', in: 'query', required: false, description: 'Only events of this action.', schema: { type: 'string', minLength: 1, maxLength: 100 } },
            { name: 'result', in: 'query', required: false, description: 'Only events that ended this way.', schema: { type: 'string', enum: ['success', 'denied', 'partial', 'refused', 'failed'] } },
          ],
          responses: {
            '200': { description: 'A page of events, with the people and actions the range can be narrowed to', content: jsonBody('AdminAuditResponse') },
            '400': { description: 'INVALID_REQUEST: an unreadable date, a range that ends before it starts or is longer than 31 days, or a limit that is not a positive whole number', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed, or CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '422': { description: 'The limit is above 100: QUERY_BUDGET_EXCEEDED', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/audit/exports': {
        post: {
          operationId: 'createAdminAuditExport',
          summary: 'Make a CSV file of audit events',
          description:
            'For a signed-in Administrator. The file holds the events the list shows them for the same days and filters, with the metadata the list shows and no recorded measures. It is kept on the server until it expires and is downloaded with the export’s ID by the person who made it. A selection of more than 10,000 events is refused and never cut.',
          parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } }],
          requestBody: { required: true, content: jsonBody('AdminAuditExportRequest') },
          responses: {
            '201': { description: 'The file is ready', content: jsonBody('AdminAuditExport') },
            '400': { description: 'INVALID_REQUEST: the body or key is not valid, a range the list refuses, or too many events (details.reason export-too-large, details.maxEvents)', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: this server keeps no export files', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the person or their access changed while the file was made; or the key was used with another request, its first call is still running, or the file it made may no longer be downloaded', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR or EXPORT_FAILED', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE; RETENTION_UNAVAILABLE when the saved export retention cannot be read, so no file was made', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/overview': {
        get: {
          operationId: 'getAdminOverview',
          summary: 'The console overview, for a signed-in Administrator',
          description: 'Reads the application’s database only. A part that could not be read is null, never zero. The answer is recorded in the audit log before it is given.',
          responses: {
            '200': { description: 'The overview', content: jsonBody('AdminOverviewResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/teams': {
        get: {
          operationId: 'listAdminTeams',
          summary: 'The teams of this deployment, for a signed-in Administrator',
          description: 'In user-based mode the teams made in the application, in single sign-on mode the copies of the provider’s groups, ordered by name and then id. A continuation is valid only for this person and their current access, and until the last team it showed is renamed. A team gives no access.',
          parameters: [
            { name: 'limit', in: 'query', required: false, description: 'At most this many teams, 25 when absent. Above 100 is QUERY_BUDGET_EXCEEDED.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', required: false, description: 'The previous page’s nextCursor.', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
          ],
          responses: {
            '200': { description: 'A page of teams', content: jsonBody('AdminTeamsResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed, or CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'postAdminTeam',
          summary: 'Make a team, for a signed-in Administrator of a user-based deployment',
          description: 'The name is trimmed; two teams may not have the same name, ignoring case. The team and its audit event are stored in one transaction. A team gives no access.',
          requestBody: { required: true, content: jsonBody('AdminTeamCreateRequest') },
          responses: {
            '200': { description: 'The team made and its version', content: jsonBody('AdminTeamSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: people sign in through the identity provider, where teams are read-only', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: team-name-in-use, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/teams/{id}': {
        put: {
          operationId: 'putAdminTeam',
          summary: 'Rename one team, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the team is at `expectedVersion`. The same name changes nothing and writes no event.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminTeamRenameRequest') },
          responses: {
            '200': { description: 'The version of the team after the change', content: jsonBody('AdminTeamSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: people sign in through the identity provider, where teams are read-only, or no team has the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, team-name-in-use, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        delete: {
          operationId: 'deleteAdminTeam',
          summary: 'Delete one team and its memberships, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the team is at the version in `If-Match`. No person and no grant changes.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, { name: 'If-Match', in: 'header', required: true, description: 'The version of the team, quoted.', schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' } }],
          responses: {
            '204': { description: 'The team is deleted' },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: people sign in through the identity provider, where teams are read-only, or no team has the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/teams/{id}/members': {
        get: {
          operationId: 'listAdminTeamMembers',
          summary: 'The people in one team, for a signed-in Administrator',
          description: 'The accounts the Users page lists that are in the team, disabled ones included, in the order of that page. A continuation is valid only for this person and their current access, for this team, and until the last person it showed is renamed or leaves the team.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'limit', in: 'query', required: false, description: 'At most this many people, 25 when absent. Above 100 is QUERY_BUDGET_EXCEEDED.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', required: false, description: 'The previous page’s nextCursor.', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
          ],
          responses: {
            '200': { description: 'A page of the team’s people', content: jsonBody('AdminTeamMembersResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: this identity mode has no team with the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed, or CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'postAdminTeamMember',
          summary: 'Add one person to a team, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the team is at `expectedVersion`. Only an active account of the directory can be added; a member added again changes nothing and writes no event.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminTeamMemberAddRequest') },
          responses: {
            '200': { description: 'The version of the team after the change', content: jsonBody('AdminTeamSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: people sign in through the identity provider, where teams are read-only, or no team or person has the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, person-not-eligible, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/teams/{id}/members/{userId}': {
        delete: {
          operationId: 'deleteAdminTeamMember',
          summary: 'Take one person out of a team, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the team is at the version in `If-Match`. Removing a person who is not a member changes nothing and writes no event.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, { name: 'userId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, { name: 'If-Match', in: 'header', required: true, description: 'The version of the team, quoted.', schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' } }],
          responses: {
            '204': { description: 'The person is not a member' },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: people sign in through the identity provider, where teams are read-only, or no team or person has the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users': {
        get: {
          operationId: 'listAdminUsers',
          summary: 'The accounts of this deployment, for a signed-in Administrator',
          description: 'Ordered by name and then id, with the emergency account last. A continuation is valid only for this person and their current access, and until the last account it showed is renamed. The total is the exact number of accounts of the identity mode.',
          parameters: [
            { name: 'limit', in: 'query', required: false, description: 'At most this many accounts, 25 when absent. Above 100 is QUERY_BUDGET_EXCEEDED.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', required: false, description: 'The previous page’s nextCursor.', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
          ],
          responses: {
            '200': { description: 'A page of accounts', content: jsonBody('AdminUsersResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed, or CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'inviteAdminUser',
          summary: 'Invite a person to a user-based deployment, for a signed-in Administrator',
          description: 'Stores one invite for a free sign-in name with its audit event and answers its one-time link, which works once for 24 hours. The answer is never stored and no later request gives the link again, so the route takes no Idempotency-Key: a retry is refused while the invite is open.',
          requestBody: { required: true, content: jsonBody('AdminInviteRequest') },
          responses: {
            '200': { description: 'The invite and its link', content: jsonBody('AdminInviteCreated') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: this deployment keeps no accounts of its own', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: sign-in-name-in-use or invite-open, or the caller’s access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: no invite was stored', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/invites': {
        get: {
          operationId: 'listAdminInvites',
          summary: 'The invites of the last 30 days, newest first, for a signed-in Administrator of a user-based deployment',
          description: 'Invites taken back before their end are left out. With issuedBy, the page and the open count are of the invites that account issued, and openRecoveryLinks counts the recovery links it issued that can still be used. No answer holds a link, a token or a hash. Each page is recorded in the audit log before it is answered.',
          parameters: [
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string', maxLength: 2048 } },
            { name: 'issuedBy', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: {
            '200': { description: 'One page and the exact number of open invites', content: jsonBody('AdminInvitesResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: this deployment keeps no accounts of its own', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the caller’s access changed, or CURSOR_INVALIDATED', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was released', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/invites/{id}': {
        delete: {
          operationId: 'revokeAdminInvite',
          summary: 'Takes back one open invite, for a signed-in Administrator of a user-based deployment',
          description: 'The link stops working. The invite and its audit event are written together; a refused request changes nothing.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '204': { description: 'The invite is taken back' },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no invite has this id, or this deployment keeps no accounts of its own', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the invite was already used (invite-used) or is no longer open (invite-closed), or the caller’s access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/ai-data': {
        get: {
          operationId: 'getAdminAiData',
          summary: 'Where the data of the AI features goes, for a signed-in Administrator',
          description: 'The model provider and its host, the model and state of each AI feature, and whether the tracing of the assistant sends data anywhere else, as the running configuration has them. `policy` is null when no AI feature is part of this deployment. No key, path or address beyond a host. No source is read and no model is called. Takes no query parameters.',
          responses: {
            '200': { description: 'The facts', content: jsonBody('AdminAiDataResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/ai-data/connection-test': {
        post: {
          operationId: 'testAdminAiConnection',
          summary: 'Test whether the configured models answer, for a signed-in Administrator',
          description: 'Calls each distinct model of the configured AI features once with a short fixed text, with no retry, and says how each call ended. Nothing of the reply is kept or answered. The attempt is stored in the audit log before anything is sent, and the result before the answer. The provider may charge for the calls. No source is read. Takes no query parameters and no body.',
          responses: {
            '200': { description: 'One outcome for each configured model, a model whose name cannot be recorded being marked and not called; none where no AI feature is configured', content: jsonBody('AdminAiConnectionTestResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: a test is already running (connection-test-running) or one has just run (connection-test-too-soon, with retryAfterMs), or the person or their access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/settings': {
        get: {
          operationId: 'getAdminSettings',
          summary: 'The console settings, for a signed-in Administrator',
          description: 'Each AI feature switch with whether it is on, whether the feature is available and why not, where the value comes from (the default, the console or the deployment), whether the console may change it, its version and the saved value; with the 10 latest changes of all settings, newest first. A feature the environment turns off cannot be turned on here. Takes no query parameters. `retention` is the audit retention in force, where it comes from, the saved value and whether it can be changed; `exportRetention` and `deletedRetention` are the same for the days export files and deleted items are kept, with `days` null while the saved value cannot be read.',
          responses: {
            '200': { description: 'The settings', content: jsonBody('AdminSettingsResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/settings/{key}': {
        put: {
          operationId: 'putAdminSetting',
          summary: 'Change one console setting, for a signed-in Administrator',
          description: 'Saves the value as the next version of the setting and records the change; the two commit together. The version the change was made from goes in the body: 1 while nothing is saved. Asking for the value in force changes nothing. A setting that the deployment pins, or whose feature has no provider or is not configured, cannot be changed. The key `retention.assistant_threads` takes `clear` or `keep`, answers the chat retention and is not found where the assistant keeps no chats; saving `clear` also deletes, in the same change, the chats kept for closed and archived investigations. The key `retention.audit_days` takes a whole number of days from 90, and answers the audit retention; the keys `retention.exports_days` and `retention.deleted_investigations_days` take a whole number of days from 1 to 365 and answer that retention; every other key takes `true` or `false` and answers the setting.',
          parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string', enum: [...SETTING_KEYS, AUDIT_RETENTION_KEY, EXPORT_RETENTION_KEY, DELETED_RETENTION_KEY, THREAD_RETENTION_KEY] } }],
          requestBody: { required: true, content: { 'application/json': { schema: { anyOf: [{ $ref: '#/components/schemas/SettingWriteRequest' }, { $ref: '#/components/schemas/AuditRetentionWriteRequest' }, { $ref: '#/components/schemas/DayRetentionWriteRequest' }, { $ref: '#/components/schemas/ThreadRetentionWriteRequest' }] } } } },
          responses: {
            '200': { description: 'The setting as it is now', content: { 'application/json': { schema: { oneOf: [{ $ref: '#/components/schemas/AdminSetting' }, { $ref: '#/components/schemas/AuditRetentionSetting' }, { $ref: '#/components/schemas/DayRetentionSetting' }, { $ref: '#/components/schemas/ThreadRetentionSetting' }] } } } },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no such setting', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the setting has another version by now, or with a reason it cannot be changed here (setting-pinned, setting-no-provider, setting-not-configured); or the person or their access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: the change was not recorded, so it was not made', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/role': {
        put: {
          operationId: 'putAdminUserRole',
          summary: 'Change the role of one local account, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the account is at `expectedVersion`. A change ends the person’s sessions and is stored with one audit event; asking for the role they already have changes nothing. At least one active Administrator always remains.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminRoleRequest') },
          responses: {
            '200': { description: 'The version of the account after the change', content: jsonBody('AdminAccountSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no local account has the id, or people sign in through the identity provider', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, account-disabled, last-administrator, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/reset-password': {
        post: {
          operationId: 'postAdminUserResetPassword',
          summary: 'Make one password-reset link for a local account, for a signed-in Administrator of a user-based deployment',
          description: 'The link works once, for 72 hours, and asks for the current authenticator code. Earlier recovery links of the account, its sessions and its lockout end with it, in one transaction with the audit event. The answer is the only place the link appears.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminRecoveryRequest') },
          responses: {
            '200': { description: 'The link and when it expires', content: jsonBody('AdminRecoveryLink') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no local account has the id, or people sign in through the identity provider', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: not-editable for the caller’s own account, account-disabled, key-mismatch, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/reset-mfa': {
        post: {
          operationId: 'postAdminUserResetMfa',
          summary: 'Make one authenticator-reset link for a local account, for a signed-in Administrator of a user-based deployment',
          description: 'The link works once, for 72 hours, and asks for the current password. Earlier recovery links of the account, its sessions and its lockout end with it, in one transaction with the audit event. The answer is the only place the link appears.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminRecoveryRequest') },
          responses: {
            '200': { description: 'The link and when it expires', content: jsonBody('AdminRecoveryLink') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no local account has the id, or people sign in through the identity provider', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: not-editable for the caller’s own account, account-disabled, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/disable': {
        post: {
          operationId: 'postAdminUserDisable',
          summary: 'Disable one local account, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the account is at `expectedVersion`. Ends the person’s sessions, their open links and the invites they issued, with the audit events of each, in one transaction; disabling a disabled account changes nothing. At least one active Administrator always remains.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminStatusRequest') },
          responses: {
            '200': { description: 'The version of the account after the change', content: jsonBody('AdminAccountSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no local account has the id, or people sign in through the identity provider', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, last-administrator, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/enable': {
        post: {
          operationId: 'postAdminUserEnable',
          summary: 'Enable one local account, for a signed-in Administrator of a user-based deployment',
          description: 'Applied only while the account is at `expectedVersion`. The person signs in afresh with the role they had; nothing that the disable ended comes back. Enabling an active account changes nothing.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminStatusRequest') },
          responses: {
            '200': { description: 'The version of the account after the change', content: jsonBody('AdminAccountSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no local account has the id, or people sign in through the identity provider', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: stale-version, sign-in-name-in-use, invite-open, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/transfer-investigations': {
        post: {
          operationId: 'postAdminUserTransferInvestigations',
          summary: 'Move the investigations of a disabled local account to another, for a signed-in Administrator of a user-based deployment',
          description: 'Every investigation of the account moves to `toUserId`, an active Administrator or Investigator, while the account is at `expectedVersion`. The answer is the same whatever the account owns: it holds no count, name or ID.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminTransferRequest') },
          responses: {
            '200': { description: 'The version of the account after the transfer', content: jsonBody('AdminAccountSaved') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no local account has the id, or people sign in through the identity provider', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: account-active, stale-version, recipient-not-eligible, or read-access-changed where the caller’s own access changed while saving', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR: nothing was changed', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/users/{id}/grants': {
        get: {
          operationId: 'getAdminUserGrants',
          summary: 'What one account holds on each configured source, for a signed-in Administrator',
          description: 'The one place where an Administrator is told of a source they hold no grant for, so that they can assign it: its id and alias, whether the person holds it and with the sensitive-properties grant, and nothing else.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': { description: 'The grants and the version they are at', content: jsonBody('AdminUserGrantsResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no account of this identity mode has the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: not-editable for the emergency account, or the caller’s access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        put: {
          operationId: 'putAdminUserGrants',
          summary: 'Change which sources one account may read, for a signed-in Administrator',
          description: 'Only the sources named are changed; every other grant stays as stored. It is applied only while the grants are at `expectedVersion`, and is stored with one audit event for each source that changed. It applies from the person’s next request.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: jsonBody('AdminUserGrantsRequest') },
          responses: {
            '200': { description: 'The version of the grants after the change', content: jsonBody('AdminUserGrantsSaved') },
            '400': { description: 'INVALID_REQUEST: no change, a source named twice, a sensitive grant for a source not held, or an unknown field', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: no account of this identity mode has the id', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: grants-changed, source-not-configured, person-disabled, sensitive-not-allowed, not-editable, or read-access-changed where the caller’s own access changed while saving, so the change may or may not be stored', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: nothing was changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/sources/{id}/profile': {
        get: {
          operationId: 'getSourceProfile',
          summary: "A source's display model, built from its validated mapping",
          description:
            'Holds the entity and relationship types, icons, titles, key properties, searchable, filterable and personal-data properties, derived rules, pattern presets, the vocabulary and a read-only mapping excerpt. It never holds the address, the database, credentials, budgets or link templates. A profile that leaves something out for the person is another view of the source, with its own ETag. Send the ETag back in If-None-Match to get 304 while what is served is unchanged: whether the person may read the source, and whether its type rules are the recorded ones, is decided first.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-None-Match', in: 'header', required: false, description: 'Entity tags from an earlier ETag, or *', schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'The profile',
              headers: PROFILE_TAG_HEADERS,
              content: jsonBody('SourceProfile'),
            },
            '304': {
              description: 'The profile has not changed since the tag in If-None-Match. Whether the person may read the source is decided first: a person who may not gets 404, whatever tag they send',
              headers: PROFILE_TAG_HEADERS,
            },
            '400': { description: 'A query parameter was sent, or the URL is malformed', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, or the person may not read it (one answer for both)', content: jsonBody('ErrorResponse') },
            '500': { description: 'Whether the person may read the source could not be decided', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/sources/{id}/test': {
        post: {
          operationId: 'testSource',
          summary: 'Test a configured source and report what it answered',
          description:
            'Reads the capabilities of the server, the privileges of the login and the schema the mapping depends on (labels, relationship types, indexes, stable ids) and, for each entity type that has a mapped relationship, how the server answers a count of neighbors (the degree probe) through the gate as the calling principal, and returns the report. The request takes no body and no query parameters, so it cannot ask for the write probe, which only the command line runs. A source that does not answer is still a 200: the report says outcome fail and gives a fixed, plain reason that holds no address, credential or query text. A source that stops answering during the schema reads or the degree probes gives an error, not a report.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'The report of the run', content: jsonBody('SourceTestReport') },
            '400': { description: 'A body or a query parameter was sent', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, or the person may not read it (one answer for both)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The run could not be completed', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is busy, or stopped answering during the schema reads; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer a schema read in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/entities/{sourceId}/{entityType}/{stableId}': {
        get: {
          operationId: 'getEntity',
          summary: 'Load one entity of a source, without its neighbors',
          description:
            'Reads the node of one entity type with one stable ID through the gate, as the calling principal. The reference travels as three percent-encoded path segments. A browser removes a segment of dots, however it is written, so an entity type or a stable ID made only of dots and tildes is sent with a tilde in front, and the server takes one tilde off such a segment; every other value is sent as it is. A segment that is a lone tilde stands for no value and is refused with INVALID_REQUEST. The node, the audit record and the stored investigation all hold the real value, never the form on the wire. The stable ID is matched as text and, when the text is a canonical 64-bit integer, as that integer too, so a source whose IDs are integers is found. mask=true masks the personal-data fields of the node and any title built from them. The node carries the quality flag duplicate-stable-id when the source holds more than one node with the ID; the node shown is then the first by element ID. The answer says nothing about whether the entity exists in another source.',
          parameters: [
            { name: 'sourceId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'entityType', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'stableId', in: 'path', required: true, description: 'At most 200 characters', schema: { type: 'string', minLength: 1 } },
            { name: 'mask', in: 'query', required: false, description: 'true to mask the personal-data fields', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The entity; for a signed-in person, with the access it was read under', content: jsonBody('EntityReadResponse') },
            '400': { description: 'A query parameter other than mask was sent, the stable ID is too long, or the entity type is not in the mapping', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, the person may not read it (one answer for these), or the source holds no such entity', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The read could not be completed', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/entities/lookup': {
        post: {
          operationId: 'lookupEntity',
          summary: 'One entity of a source by a reference in the request body',
          requestBody: { required: true, content: jsonBody('EntityLookupRequest') },
          description:
            'Answers the same node as the GET of an entity, for a reference that a path cannot carry (a reference or a value of any length up to the limit of a body, with any characters). ref is a reference as the API returned it: for an entity type whose stable ID is also personal data (a keyed type) a token that is valid only for the source and entity type it was made for, for any other type the ID as it is. value is a raw value to resolve: for a keyed type it is accepted only when the request is not masked (mask true is INVALID_REQUEST), and the node answered carries the token as its reference; for any other type it is the ID. A token of another source or entity type, a malformed token and a masked raw value of a keyed type are INVALID_REQUEST, one answer for all. No value or token is logged.',
          responses: {
            '200': { description: 'The entity, with its reference; for a signed-in person, with the access it was read under', content: jsonBody('EntityReadResponse') },
            '400': { description: 'The body is not valid, or the reference or the masked value is refused (one answer for all)', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such entity, or the source is not configured or may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The entity could not be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations': {
        get: {
          operationId: 'listInvestigations',
          summary: 'The caller\'s investigations, a page at a time, across every source the caller may read',
          description:
            'Reads Postgres only; no source is read. Lists the caller\'s own undeleted investigations of one status (open when status is left out), the most recently edited first and, between equal times, the larger id first. Investigations of a configured source the policy does not let the caller read are left out without a record; investigations of a source no longer in the configuration are listed with sourceState removed. limit is a whole number from 1 to 100 (25 when left out); a larger one is QUERY_BUDGET_EXCEEDED with the maximum in details.maxPage, and 0 is INVALID_REQUEST. nextCursor is a signed, expiring string that is null on the last page; it is valid for the same caller, status, source and q, and anything else is CURSOR_INVALIDATED. A row edited or added between two calls is never repeated, and may be missing from the later pages. status, source (a source id) and q (2 to 200 characters, a fragment of the title or of the case reference, matched without regard to case) narrow the list; an unknown source or one the caller may not read gives an empty list. sort is lastEdited, the only order; any other query parameter is refused. sourceAlias is the alias the product stored for the source. save is saved, with the time of the named view, when the caller\'s draft equals the named view it was last saved as, and unsaved otherwise. nodeCount and edgeCount are the loaded-item counts of the caller\'s draft at its last save, null when they were made under another policy version. matching is the exact number of investigations the filters select. counts describes the library whatever the filters: the open investigations that could be listed, the sources they are on and the named views of the caller\'s investigations of any status with the newest time any of them was updated (null when there is none), all exact; the rows, matching and counts are read at one snapshot. With oversight=true a signed-in Administrator is instead listed every undeleted investigation on the sources they hold a grant for, whoever owns it, each with its owner and access (owner for their own, oversight for another person\'s) and no nodeCount or edgeCount; another person\'s row has no save and no version. There counts.investigations and counts.sources are of that list, counts.savedViews and counts.all stay the caller\'s own, a cursor of the other list is CURSOR_INVALIDATED, and each page is recorded before it is answered. Anyone else is ACCESS_DENIED; with no sign-in, or with deleted=true, it is INVALID_REQUEST.',
          parameters: [
            { name: 'limit', in: 'query', required: false, description: 'A whole number; 25 when left out', schema: { type: 'integer', minimum: 1, maximum: MAX_INVESTIGATION_LIST_LIMIT, default: DEFAULT_INVESTIGATION_LIST_LIMIT } },
            { name: 'cursor', in: 'query', required: false, description: 'The nextCursor of the previous page, unchanged', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
            { name: 'status', in: 'query', required: false, description: 'open when left out', schema: { type: 'string', enum: [...INVESTIGATION_STATUSES], default: 'open' } },
            { name: 'deleted', in: 'query', required: false, description: 'true lists the caller\'s deleted investigations of any status that can still be restored (the status parameter is then refused), newest deletion first, each with deletedAt and purgeAfter; false or left out lists the others', schema: { type: 'string', enum: ['true', 'false'], default: 'false' } },
            { name: 'oversight', in: 'query', required: false, description: 'true lists, for an Administrator, the investigations of everyone on their granted sources', schema: { type: 'string', enum: ['true', 'false'], default: 'false' } },
            { name: 'source', in: 'query', required: false, description: 'A source id', schema: { type: 'string', minLength: 1 } },
            { name: 'q', in: 'query', required: false, description: 'A fragment of the title or of the case reference', schema: { type: 'string', minLength: MIN_LIST_TEXT_LENGTH, maxLength: MAX_LIST_TEXT_LENGTH } },
            { name: 'sort', in: 'query', required: false, description: 'lastEdited, the only order', schema: { type: 'string', enum: [...INVESTIGATION_LIST_SORTS] } },
          ],
          responses: {
            '200': { description: 'The investigations; with oversight=true, the oversight list', content: { 'application/json': { schema: { anyOf: [{ $ref: '#/components/schemas/InvestigationListResponse' }, { $ref: '#/components/schemas/OversightListResponse' }] } } } },
            '403': { description: 'ACCESS_DENIED: oversight=true from a person who is not an Administrator', content: jsonBody('ErrorResponse') },
            '400': { description: 'A query parameter is not one of those above, a value is not valid, or limit is 0 (INVALID_REQUEST)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CURSOR_INVALIDATED: start the list again', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED: the limit is above the maximum page', content: jsonBody('ErrorResponse') },
            '500': { description: 'The investigations could not be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: the page of the oversight list could not be recorded, so nothing of it is answered', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'openInvestigation',
          summary: 'Open an entity as an investigation',
          requestBody: { required: true, content: jsonBody('OpenInvestigationRequest') },
          description:
            'Reads the starting entity through the gate, so an entity the source does not hold creates nothing, and creates an open investigation with its draft in one step. The body names the source twice, as sourceId and in the entity reference, and a reference to another source is refused before anything is read or written. The title is the display name of the entity type and the stable ID, never built from a personal-data property, and is cut at 200 characters with a final ellipsis when longer. With a caseRef, the caller\'s own open, undeleted investigation with the same source, case reference and starting entity is returned instead (200, created false); without one, every call creates an investigation. An investigation whose source now points at another database is returned without reading the source: sourceState is repointed and there is no entity. mask asks for the personal-data fields of the returned entity to be masked.',
          responses: {
            '200': { description: 'An existing investigation was resumed', headers: { ETag: { description: "The investigation's version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('OpenInvestigationResponse') },
            '201': { description: 'A new investigation and its draft', headers: { ETag: { description: "The investigation's version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('OpenInvestigationResponse') },
            '400': { description: 'The body or the query is not valid, the entity type is not in the mapping, or the entity names another source than the request', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, the person may not read it (one answer for these), or the source holds no such entity', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The investigation could not be written', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/oversight': {
        get: {
          operationId: 'getInvestigationForOversight',
          summary: 'Another person\'s investigation, read-only, for an Administrator',
          description:
            'For a signed-in Administrator who holds the grant on the investigation\'s source. Answers the investigation with its owner\'s name and access oversight, and the layout and filters of its newest named view that is not deleted, or of the owner\'s draft where it has none, under the Administrator\'s own access and never the owner\'s: what is hidden from them is left out with no sign of it, a filter on personal data is left out, and no version, save state, note, view name or stored count is answered. Each open is recorded before anything is sent, and nothing stored about the investigation changes. An investigation that does not exist, is deleted, is the caller\'s own or is on a source without a grant answers NOT_FOUND.',
          parameters: [{ name: 'id', in: 'path', required: true, description: 'The investigation', schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': { description: 'The investigation as the Administrator may see it', content: jsonBody('OversightOpenResponse') },
            '400': { description: 'The request is not valid, or no one signs in (INVALID_REQUEST)', content: jsonBody('ErrorResponse') },
            '401': { description: 'Not signed in', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED: the caller is not an Administrator', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT read-access-changed: the access of the caller changed while the answer was made', content: jsonBody('ErrorResponse') },
            '500': { description: 'The investigation could not be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: the open could not be recorded, so nothing of the investigation is answered', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}': {
        get: {
          operationId: 'getInvestigation',
          summary: 'An investigation of the caller and the caller\'s draft of it',
          description:
            'Reads Postgres only; no source is read, and the open is recorded before anything is sent. sourceState says whether the source is available as it was, is no longer in the configuration (removed) or now points at another database (repointed). An identifier that does not exist, is not a UUID, belongs to another user or is deleted gives the same 404.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'The investigation and its draft', headers: { ETag: { description: "The investigation's version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('InvestigationResponse') },
            '400': { description: 'A query parameter was sent', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller', content: jsonBody('ErrorResponse') },
            '500': { description: 'The investigation could not be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'Who opened the investigation could not be recorded (AUDIT_UNAVAILABLE), so nothing of it is sent', content: jsonBody('ErrorResponse') },
          },
        },
        put: {
          operationId: 'renameInvestigation',
          summary: 'Change the title of an investigation of the caller',
          description: `Writes Postgres only; no source is read. The body is { title, expectedVersion }: the title is stored as typed (not empty or only whitespace, at most ${MAX_TITLE_LENGTH} code points, no NUL and no unpaired surrogate) and expectedVersion is the investigation's version, which the answer's ETag carries. The version goes up by one and last_edited_at does not change; the title the investigation already has changes nothing and answers the same version. A closed or archived investigation is refused with CONFLICT and details.reason investigation-read-only (this check comes before the version check); a stale expectedVersion is CONFLICT without a reason. An identifier that does not exist, is not a UUID, belongs to another user or is deleted gives the same 404.`,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('RenameRequest') },
          responses: {
            '200': { description: 'The investigation with its new title', headers: { ETag: { description: "The investigation's version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('RenameResponse') },
            '400': { description: 'The title or expectedVersion is not valid, or a field is not known', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with details.reason investigation-read-only and details.status (closed or archived), or details.reason source-changed with details.sourceState (repointed or removed), or CONFLICT without a reason when expectedVersion is stale', content: jsonBody('ErrorResponse') },
            '500': { description: 'The title could not be written', content: jsonBody('ErrorResponse') },
          },
        },
        delete: {
          operationId: 'deleteInvestigation',
          summary: 'Delete an investigation of the caller, restorable until its purge date',
          description:
            "Writes Postgres only; no source is read. If-Match carries the investigation's version as a quoted whole number. The investigation leaves every ordinary list and every route except restore and the deleted list: deleted_at is the database time, purge_after is that time plus the days in force (retention.deleted_investigations_days of the mapping file, else the value an Administrator saved, else 30) and the version goes up by one. The status, the draft, the named views and the last-edited time are not touched. It works whatever the status. An investigation that is already deleted, another user's or unknown is NOT_FOUND.",
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, description: "The investigation's version as a quoted whole number", schema: { type: 'string', pattern: '^\"[1-9][0-9]{0,9}\"$' } },
          ],
          responses: {
            '200': { description: 'When it was deleted and the last moment it can be restored', headers: { ETag: { description: "The investigation's new version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('DeleteInvestigationResponse') },
            '400': { description: 'If-Match is missing or is not a quoted whole number of 1 or more, or a body or a query parameter was sent', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller that is not already deleted', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the version sent is stale', content: jsonBody('ErrorResponse') },
            '500': { description: 'The investigation could not be deleted', content: jsonBody('ErrorResponse') },
            '503': { description: 'The delete could not be recorded (AUDIT_UNAVAILABLE), or the saved retention could not be read (RETENTION_UNAVAILABLE); nothing was deleted', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/status': {
        post: {
          operationId: 'changeInvestigationStatus',
          summary: 'Close, archive or reopen an investigation of the caller',
          description:
            'Writes Postgres only; no source is read. The body is { status, expectedVersion } with status open, closed or archived. Allowed changes: open to closed, open to archived, closed to open, closed to archived and archived to open; archived to closed is CONFLICT with details.reason status-change-not-allowed. Closing sets closedAt; archiving sets archivedAt and keeps an earlier closedAt; reopening clears both. The version goes up by one and last_edited_at does not change. A request for the status the investigation already has answers 200 with the same version and writes nothing, whatever expectedVersion it carries. A stale expectedVersion is CONFLICT without a reason. Closing, archiving and reopening are audited as investigation.close, investigation.archive and investigation.reopen, with the success event stored in the same transaction as the change (a failed write records a failed event instead); if the success event cannot be stored the change is not made and the answer is AUDIT_UNAVAILABLE. An identifier that does not exist, is not a UUID, belongs to another user or is deleted gives the same 404.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('StatusChangeRequest') },
          responses: {
            '200': { description: 'The investigation with its status, closedAt and archivedAt', headers: { ETag: { description: "The investigation's version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('StatusChangeResponse') },
            '400': { description: 'The status or expectedVersion is not valid, or a field is not known', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with details.reason status-change-not-allowed, or details.reason source-changed with details.sourceState (repointed or removed), or CONFLICT without a reason when expectedVersion is stale', content: jsonBody('ErrorResponse') },
            '500': { description: 'The status could not be written', content: jsonBody('ErrorResponse') },
            '503': { description: 'The change could not be recorded (AUDIT_UNAVAILABLE), or the saved chat retention could not be read for a close or an archive (RETENTION_UNAVAILABLE); the status was not changed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/exports': {
        post: {
          operationId: 'createExport',
          summary: 'Export what the person is showing as JSON, CSV or a picture, or the listed table as CSV',
          description:
            'Reads the referenced entities and relationships through the gate (never the browser\'s copy). For json and csv it builds one file and keeps it on the server\'s disk until it expires. For png it builds and keeps nothing: it audits the export and answers the header and the file name, and the browser draws the picture (the picture is drawn from the view as the browser holds it, or from data it read with the same flag); a view in which something was left out because the person may not read or export it, or it no longer resolves, is refused with details.reason export-view-changed, so the picture never shows more than a file would. JSON is one file; CSV is one zip holding entities.csv and relationships.csv. mask: true (any format; absent means false) masks the fields marked pii in the file while the server builds it, so the stored file is the masked one, and the header and the audit state how many fields are masked; a policy can mask more, never less. The same Idempotency-Key with another mask, or with the flag present in one and absent in the other, is CONFLICT. Every file begins with a header that states the source, the time, that the file is a partial view, how many items are shown and how many are not yet retrieved (with the count quality), and the masking state. Items the person may not export are left out without a count. `Idempotency-Key` is required (16 to 64 letters, digits, _ and -); a retry with the same key returns the first answer with `Idempotent-Replay: true`. A closed or archived investigation can be exported. kind table-csv exports the listed table instead: format csv only, the tab, the shown column ids and the rows\' references, each in the order shown, and nothing else (no value, no count; an extra field is INVALID_REQUEST). The server reads every row through the gate and writes one CSV file in that order, its cells from that read alone: the header lines, a table line naming the tab and how many rows the file lists, the shown headings, then the rows; text that a spreadsheet could run as a formula is neutralised. On the Entities tab, supporting names the loaded stored and aggregate relationships that Neighbors (loaded) and Last observed (UTC) are computed from, and, in loaded, which of their ends are loaded entities (Neighbors (loaded) counts only those, each must be an end of one of them); each relationship is read through the gate, counts against the limits and must touch a listed entity, and none of its values is written. On the Relationships tab, ends names the entities at the ends of the listed relationships, read through the gate for From and To and counted against the entity limit; the ends only batch the read and are checked against it: an end left out, one no listed relationship has, one named twice, or a listed stored relationship named against the direction the mapping gives it is INVALID_REQUEST with no detail, and the refusal is audited. A row twice, a column twice, a column the tab does not have, a property column the listed types do not map, no row, another format or a summary token is INVALID_REQUEST before anything is read; a listed row or a reference the read does not give back refuses the export whole with details.reason export-view-changed. A person who may not export (a Viewer) is refused every export, of a view or a table, with ACCESS_DENIED and details.reason export-not-allowed before anything is read. The download of a table export is text/csv.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } },
          ],
          requestBody: { required: true, content: jsonBody('ExportRequest') },
          responses: {
            '201': { description: 'The export is ready (a record of a stored file), or, for png, the header and the file name of the picture', headers: { 'Idempotent-Replay': { description: 'true when this is the first answer returned again', schema: { type: 'string' } } }, content: { 'application/json': { schema: { oneOf: [{ $ref: '#/components/schemas/CreatedExport' }, { $ref: '#/components/schemas/PngExport' }] } } } },
            '400': { description: 'The body is not valid, the key is missing or malformed, a reference of a keyed type is not a token, or the view holds more than one export can (details.reason export-too-large with details.maxEntities, maxRelationships, maxAggregates and exceeded); SOURCE_MISMATCH when a reference names another source', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED when a replayed key meets access that was revoked, or the person may not export (details.reason export-not-allowed)', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller, or the source is not readable', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the same key with another request or while the first call runs, the policy changed, or, for a caller a type is hidden from, a repeated picture request, or a repeated file request when not everything the file names can be checked to still come back to them; or the source changed (reason source-changed); or what the person may see on the source changed while the file was read (reason read-access-changed)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'EXPORT_FAILED: the file could not be written', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; AUDIT_UNAVAILABLE also when the record of the export could not be kept (a view, a PNG or a table), so no file was made; RETENTION_UNAVAILABLE when the saved export retention cannot be read, so no file was made', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time (QUERY_TIMEOUT)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/evidence-packs': {
        get: {
          operationId: 'listInvestigationEvidencePacks',
          summary: 'The evidence packs the caller made of one investigation, newest first',
          description: 'As the list of all packs, for one investigation of the caller.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, ...[
            { name: 'limit', in: 'query', required: false, description: 'How many packs, 1 to 100; 25 when absent', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', required: false, description: 'The nextCursor of the previous page, unchanged', schema: { type: 'string', minLength: 1 } },
          ]],
          responses: {
            '200': { description: 'A page of the caller\'s packs, newest first, and the cursor of the next page or null; the first page also carries a labelled count', content: jsonBody('EvidencePackList') },
            '400': { description: 'INVALID_REQUEST: a limit that is not a positive integer, or a query member this route does not take', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller (the investigation list only)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CURSOR_INVALIDATED: the cursor was changed, expired, or made for another caller, route or filter', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED: a limit above 100 (details.maxPage)', content: jsonBody('ErrorResponse') },
            '503': { description: 'EVIDENCE_UNAVAILABLE (details.reason says why)', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'createEvidencePack',
          summary: 'Capture what the person is showing as one signed evidence pack',
          description:
            'Reads the referenced entities and relationships through the gate (never the browser\'s copy), builds one signed pack of what the person may export, with the reads that made it, and stores it. The pack is stored with its audit event in one transaction: if the event cannot be written, no pack is kept. Nothing is returned of the pack but its id, hash, size and time.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } },
          ],
          requestBody: { required: true, content: jsonBody('EvidencePackCaptureRequest') },
          responses: {
            '201': { description: 'The pack is stored', headers: { 'Idempotent-Replay': { description: 'true when this is the first answer returned again', schema: { type: 'string' } } }, content: jsonBody('EvidencePackCreated') },
            '400': { description: 'The body is not valid, the key is missing or malformed, the view holds more than one pack can (details.reason pack-too-large with details.maxEntities, maxRelationships, maxAggregates and exceeded), or an item no longer resolves or may not be exported (details.reason export-view-changed)', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED: a Viewer, or a replayed key that meets access that was revoked', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller, or the source is not readable', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the same key with another request or while the first call runs, the source was re-pointed or removed before the read (reason source-changed), the source or its policy changed while the pack was being read (reason pack-binding-changed, nothing kept; make the pack again with a new Idempotency-Key, since the same key replays this answer only when the access check of a replay passes and the policy version equals the stored one: a failed check is ACCESS_DENIED and a different policy version is a general CONFLICT), or the pack id was taken (reason pack-id-taken)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR: the pack could not be built or stored; nothing was kept', content: jsonBody('ErrorResponse') },
            '503': { description: 'EVIDENCE_UNAVAILABLE (details.reason says why), the audit could not be written (AUDIT_UNAVAILABLE), or the source is not available or is busy', content: jsonBody('ErrorResponse') },
            '504': { description: 'The source did not answer in time (QUERY_TIMEOUT)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/evidence-packs/{id}': {
        get: {
          operationId: 'getEvidencePack',
          summary: 'What a stored evidence pack is',
          description:
            'Checks again, at this moment, that the caller still owns the investigation, may still read its source, may still read packs (not a Viewer), and that the source has the identity and the policy version text it had when the pack was captured; then reads the stored file once, proves it whole (size, hash of the whole file, checksums, signature when the key is the current one, manifest naming the same pack, investigation and source) and answers its record and the part of its manifest that describes the capture. A pack captured with values is answered to a person the policy masks only with mask=false, when that person may turn masking off there, after a sensitive.access event stored for that call alone; otherwise the answer is pack-access-changed and the pack is kept. The event of the read is stored before the answer. For a caller a type is hidden from, everything the proved pack names is read again first and it is answered only while all of it comes back and it states no count of what it does not list, else pack-access-changed with the pack kept; for anyone else no source is read. A pack of an investigation that is not the caller\'s, a deleted one, and an unknown id are one answer: NOT_FOUND. A refusal never says which check failed.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'mask', in: 'query', required: false, description: 'false asks for a pack that was captured with values; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } }],
          responses: {
            '200': { description: 'The pack is stored and whole', headers: PRIVATE_HEADERS, content: jsonBody('EvidencePackSummary') },
            '400': { description: 'The id is not a pack id (status is reserved) or another query was sent', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED with details.reason pack-access-changed (the grant, the role or the policy version changed, or the pack cannot be proved whole for this host) or pack-source-changed (the source is not the one the pack was captured from)', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such pack of this caller', content: jsonBody('ErrorResponse') },
            '500': { description: 'EVIDENCE_PACK_DAMAGED: the stored file no longer matches what was stored; nothing of it was returned', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with details.reason read-access-changed: what the caller may see changed while the pack was being checked', content: jsonBody('ErrorResponse') },
            '429': { description: 'RATE_LIMITED: the check of a caller a type is hidden from is one request against their rate on the source', content: jsonBody('ErrorResponse') },
            '503': { description: 'EVIDENCE_UNAVAILABLE (details.reason says why), AUDIT_UNAVAILABLE: an event could not be stored, or SOURCE_UNAVAILABLE or SOURCE_BUSY: the source gave no answer to the check; nothing was returned', content: jsonBody('ErrorResponse') },
            '504': { description: 'QUERY_TIMEOUT: the check did not finish in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/evidence-packs/{id}/download': {
        get: {
          operationId: 'downloadEvidencePack',
          summary: 'The file of a stored evidence pack',
          description:
            'The same checks as the read of the pack, in the same order, then the stored zip exactly as it was stored: a refusal sends no byte of it. The event of the download is stored before the first byte. A pack captured with values needs mask=false and its own sensitive.access event, as at the read. The address grants nothing: each call is checked again, and the answer is not cached. The zip passes verify-pack with the public key of the signer. A downloaded pack is a signed record of what was captured, not a legal archive.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'mask', in: 'query', required: false, description: 'false asks for a pack that was captured with values; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } }],
          responses: {
            '200': { description: 'The zip', headers: { ...PRIVATE_HEADERS, 'Content-Disposition': { description: 'attachment, with a name built from the pack id', schema: { type: 'string' } } }, content: { 'application/zip': { schema: { type: 'string', description: 'The bytes of the stored pack zip' } } } },
            '400': { description: 'The id is not a pack id (status is reserved) or another query was sent', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED with details.reason pack-access-changed or pack-source-changed', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such pack of this caller', content: jsonBody('ErrorResponse') },
            '500': { description: 'EVIDENCE_PACK_DAMAGED: the stored file no longer matches what was stored; no byte of it was sent', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with details.reason read-access-changed: what the caller may see changed while the pack was being checked', content: jsonBody('ErrorResponse') },
            '429': { description: 'RATE_LIMITED: the check of a caller a type is hidden from is one request against their rate on the source', content: jsonBody('ErrorResponse') },
            '503': { description: 'EVIDENCE_UNAVAILABLE (details.reason says why), AUDIT_UNAVAILABLE: an event could not be stored, or SOURCE_UNAVAILABLE or SOURCE_BUSY: the source gave no answer to the check; no byte was sent', content: jsonBody('ErrorResponse') },
            '504': { description: 'QUERY_TIMEOUT: the check did not finish in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/exports/{id}': {
        get: {
          operationId: 'getExport',
          summary: 'The state of an export the caller requested',
          description: 'Answers the export whatever its status (pending, ready, failed, expired), without its storage key or hash; an export of the audit log is judged as its download is. Another person\'s export, an unknown ID and an export of a deleted investigation are one answer: NOT_FOUND. An export that is not ready (pending, failed, expired) has no file to download and is answered with no name and no size. A ready export whose file the caller would be refused at download (without mask=false) is refused the same way, with no name and no size; nothing is deleted or expired, and the refusal is recorded as export.download denied, or refused where what the file holds could not be checked. A check that ends without an answer is that check\'s own error, recorded as export.download refused.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'The export', content: jsonBody('Export') },
            '403': { description: 'ACCESS_DENIED with details.reason access-changed, export-source-changed or export-not-allowed', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such export of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with details.reason read-access-changed: what the caller may see changed while the file was being checked', content: jsonBody('ErrorResponse') },
            '429': { description: 'RATE_LIMITED: the check of a caller a type is hidden from is one request against their rate on the source', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '500': { description: 'INTERNAL_ERROR: what the person may do could not be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: an event could not be stored; or, for the check, SOURCE_UNAVAILABLE or SOURCE_BUSY: the source gave no answer', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'QUERY_TIMEOUT: the check did not finish in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/exports/{id}/download': {
        get: {
          operationId: 'downloadExport',
          summary: 'The file of an export the caller requested',
          description: 'Re-checks, at this moment, that the caller still owns the investigation, may still read its source, may still export and is under the policy version the file was made under. If any of that changed, the answer is ACCESS_DENIED with details.reason access-changed, or export-not-allowed for a caller who may no longer export, the file is deleted and the export is expired. The same answer, with details.reason export-source-changed, is given when the source of the export is no longer configured or no longer has the identity it had when the export was made, and for every export made before the identity was recorded. Under a policy that masks, a file made with values is handed out only to a request with mask=false from a person who may still read without the mask, after a sensitive.access event stored for that download alone. Without mask=false such a person gets ACCESS_DENIED with details.reason access-changed, and the export and its file are kept. For a caller a type is hidden from, everything the file names is read again first: an element that no longer comes back is ACCESS_DENIED access-changed and the file is deleted. Where what the file holds cannot be checked (a file made before its references were kept, references that cannot be read or name another source, or more of them than one check reads) the answer is the same ACCESS_DENIED, but the file is kept until it expires and export.download is recorded refused, not denied. A source that gives no answer is that read\'s own retryable error and the file is kept. An export of the audit log has no investigation and no source: it is handed to the Administrator who made it only while their role, their grants, the sources they can read, what is hidden or masked in those and the investigations its events point to are as when it was made, and is otherwise ACCESS_DENIED access-changed. An export at or after its expiry, or whose file is gone, is NOT_FOUND. The file is sent as an attachment with Cache-Control no-store.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'mask', in: 'query', required: false, description: 'Under a policy that masks: false asks for a file that was made with values; true, or nothing, asks for no value.', schema: { type: 'string', enum: ['true', 'false'] } }],
          responses: {
            '200': { description: 'The file: application/json, application/zip, or text/csv for a table export or an export of the audit log', content: { 'application/json': { schema: { $ref: '#/components/schemas/ExportFile' } }, 'application/zip': { schema: { type: 'string', description: 'The bytes of a zip holding entities.csv and relationships.csv' } }, 'text/csv': { schema: { type: 'string', description: 'The one CSV file of a table export: the header lines, the shown headings, then the listed rows in order' } } } },
            '403': { description: 'ACCESS_DENIED with details.reason access-changed, export-source-changed or export-not-allowed', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such export of this caller, or it has expired', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR: the stored file no longer matches its hash, or what the person may do could not be read', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT with details.reason read-access-changed: what the caller may see changed while the file was being checked', content: jsonBody('ErrorResponse') },
            '429': { description: 'RATE_LIMITED: the check of a caller a type is hidden from is one request against their rate on the source', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '503': { description: 'AUDIT_UNAVAILABLE: an event could not be stored; or, for the check, SOURCE_UNAVAILABLE or SOURCE_BUSY: the source gave no answer. No byte of the file is handed out and the file stays for a retry', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'QUERY_TIMEOUT: the check did not finish in time; the file stays for a retry', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/restore': {
        post: {
          operationId: 'restoreInvestigation',
          summary: 'Restore a deleted investigation of the caller',
          description:
            'Writes Postgres only; no source is read. The body is { expectedVersion } with the investigation\'s version. In one statement deleted_at, purge_after and deleted_by are cleared and the version goes up by one; the status, the last-edited time, the draft and the named views are not touched. A view deleted before the investigation was deleted stays deleted. At or after purge_after the investigation can no longer be restored, whether or not the purge task has run, and the answer is NOT_FOUND, as it is for an investigation that is not deleted.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('RestoreInvestigationRequest') },
          responses: {
            '200': { description: 'The investigation as GET /v1/investigations/{id} answers it', headers: { ETag: { description: "The investigation's new version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('InvestigationResponse') },
            '400': { description: 'expectedVersion is missing or not valid, or a field is not known', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such deleted investigation of this caller that can still be restored', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: expectedVersion is stale', content: jsonBody('ErrorResponse') },
            '500': { description: 'The investigation could not be restored', content: jsonBody('ErrorResponse') },
            '503': { description: 'The restore could not be recorded, so nothing was restored (AUDIT_UNAVAILABLE)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/draft': {
        put: {
          operationId: 'saveDraft',
          summary: 'Replace the caller\'s draft of an investigation',
          description: `Writes Postgres only. No source is read, except for a signed-in person something is hidden from: the stored and the sent items are then read again through the gate first, under a deadline of 30 seconds, and nothing is stored when that check does not finish (the failure of the source, or INVALID_REQUEST with details.reason draft-over-read-limit). If-Match carries the draft's version as a quoted whole number (the version of the draft, which is not the ETag of the investigation); a write with another version is refused with CONFLICTED_VIEW_VERSION and changes nothing. Each document sent is at most ${MAX_DRAFT_DOCUMENT_BYTES} bytes of JSON. Where the stored document is already longer and nothing is hidden from the person, that document may be up to twice that, so that they can save back all they are shown. For a person something is hidden from, only what a read would show them of what they send is stored; a save of exactly what they were shown, under the same mapping, stores nothing new; what is kept of the stored draft beside it does not count towards their limit and is held to that size on its own. The answer's save, as every save state answered to that person, compares the draft with its named view without what is withheld from them by type in either. A reference of a keyed entity type must be a token of this deployment for this source and type. Filters on personal-data properties are not stored. notes is required (a string of at most 10,000 characters with no NUL and no unpaired surrogate, or null): a client writes back the note it last received. The note is part of the content, and every draft answer carries it. A write whose content equals the stored draft changes nothing and answers the same version. The investigation's last_edited_at moves only when the content changed, and for a person something is hidden from only when what they are shown of it changed. An identifier that does not exist, is not a UUID, belongs to another user or is deleted gives the same 404; an investigation whose source is not available as it was gives CONFLICT.`,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, description: 'The draft\'s version as a quoted whole number', schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' } },
          ],
          requestBody: { required: true, content: jsonBody('DraftWriteRequest') },
          responses: {
            '200': { description: 'The draft was written, or the content was the one stored', headers: { ETag: { description: "The draft's version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('DraftWriteResponse') },
            '400': { description: 'If-Match is missing or not a quoted whole number, the body is not a draft, a document is over the limit, or a reference of a keyed type is not a token', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICTED_VIEW_VERSION: the draft changed since the version sent; CONFLICT: with details.reason investigation-read-only and details.status (closed or archived) when the investigation is closed or archived, or details.reason source-changed with details.sourceState (repointed or removed) when its source is re-pointed or no longer configured (checked after the closed or archived refusal and before the version)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The draft could not be written', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/views': {
        get: {
          operationId: 'listOwnedViews',
          summary: 'The named views of every investigation of the caller, newest first',
          description: `Reads Postgres only; no source is read. Lists the named views of the caller's undeleted investigations of any status, on every source the caller may read, each with the investigation it belongs to and without its layout, query context or notes. Paged by keyset on the time the view was made and its id, 25 rows by default and at most ${MAX_VIEW_PAGE}; a limit above that is QUERY_BUDGET_EXCEEDED with details.maxPage, a limit below 1 is INVALID_REQUEST, and a cursor that was not made for this caller is CURSOR_INVALIDATED. count is the exact number of views the list holds, read with the page.`,
          parameters: [
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: MAX_VIEW_PAGE } },
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'A page of named views', content: jsonBody('OwnedViewListResponse') },
            '400': { description: 'A limit that is not a whole number of at least 1, or an unknown query parameter', content: jsonBody('ErrorResponse') },
            '409': { description: 'CURSOR_INVALIDATED: start the list again', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED: the limit is above the maximum page', content: jsonBody('ErrorResponse') },
            '500': { description: 'The views could not be read', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/views': {
        get: {
          operationId: 'listViews',
          summary: 'The named views of an investigation of the caller, newest first',
          description: `Reads Postgres only; no source is read. Summaries only: the layout and query context of a view are not returned. Paged by keyset on the time the view was made and its id, 25 rows by default and at most ${MAX_VIEW_PAGE}; a limit above that is QUERY_BUDGET_EXCEEDED with details.maxPage, a limit below 1 is INVALID_REQUEST, and a cursor that is altered, expired or was made for another user, investigation or route is CURSOR_INVALIDATED. count is the exact number of named views and is the same on every page. draft names the view the draft is based on (null when none, or when that view is gone).`,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: MAX_VIEW_PAGE } },
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'A page of named views', content: jsonBody('ViewListResponse') },
            '400': { description: 'A limit that is not a whole number of at least 1, or an unknown query parameter', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CURSOR_INVALIDATED: start the list again', content: jsonBody('ErrorResponse') },
            '422': { description: 'QUERY_BUDGET_EXCEEDED: the limit is above the maximum page', content: jsonBody('ErrorResponse') },
            '500': { description: 'The views could not be read', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'saveView',
          summary: 'Save the caller\'s draft of an investigation as a named view',
          description:
            'Writes Postgres only; no source is read. In one transaction it copies the draft (layout, query context, AI notes, mapping hash, counts) into a new named view with the name and the note given, sets the draft\'s note to that note, points the draft at the view, raises the draft\'s version by one and moves the investigation\'s last-edited time. If-Match carries the draft\'s version as a quoted whole number; another version is refused with CONFLICTED_VIEW_VERSION and nothing is stored. title and expectedInvestigationVersion come together: when the version matches the investigation\'s, the title changes in the same transaction, and when it does not, CONFLICT is answered and nothing is stored. Saving again with nothing changed creates another view. The answer is saved, with the time of the view.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, description: 'The draft\'s version as a quoted whole number', schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' } },
          ],
          requestBody: { required: true, content: jsonBody('SaveViewRequest') },
          responses: {
            '201': { description: 'The view was saved', headers: { ETag: { description: "The draft's new version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('SaveViewResponse') },
            '400': { description: 'If-Match is missing or not a quoted whole number, or the body is not a view save: a name or title of the wrong length, a note over the limit, text with a NUL or an unpaired surrogate, only one of title and expectedInvestigationVersion, or an unknown field', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICTED_VIEW_VERSION: the draft changed since the version sent; CONFLICT: the investigation changed since expectedInvestigationVersion, or it is closed or archived (details.reason investigation-read-only), or its source is re-pointed or no longer configured (details.reason source-changed, details.sourceState)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The view could not be saved', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/views/{viewId}': {
        put: {
          operationId: 'renameView',
          summary: 'Rename a named view',
          description: "Writes Postgres only. Only the name changes: the view's documents, note and time stay, and so does the investigation's last-edited time. If-Match carries the view's version as a quoted whole number; another version is refused with CONFLICTED_VIEW_VERSION and changes nothing.",
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'viewId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, description: "The view's version as a quoted whole number", schema: { type: 'string', pattern: '^\"[1-9][0-9]{0,9}\"$' } },
          ],
          requestBody: { required: true, content: jsonBody('RenameViewRequest') },
          responses: {
            '200': { description: 'The view, renamed', headers: { ETag: { description: "The view's new version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('NamedView') },
            '400': { description: 'If-Match is missing or not a quoted whole number, or the name is not 1 to 120 characters without a NUL or an unpaired surrogate, or the body holds another field', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such view of an investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICTED_VIEW_VERSION: the view changed since the version sent; CONFLICT: the investigation is closed or archived (details.reason investigation-read-only), or its source is re-pointed or no longer configured (details.reason source-changed, details.sourceState)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The view could not be renamed', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/views/{viewId}/restore': {
        post: {
          operationId: 'restoreView',
          summary: 'Copy a named view over the caller\'s draft',
          description:
            "Writes Postgres only; no source is read. In one transaction the view's documents, note, AI notes, mapping hash and counts replace the draft's, the draft is based on the view, and its version goes up by one; the draft then equals the view, so the answer's save is saved, with the view's time. The view itself is not changed. The investigation's last-edited time moves only when the draft's content changed, and for a person something is hidden from only when what they are shown of it changed. If-Match carries the draft's version as a quoted whole number; another version is refused with CONFLICTED_VIEW_VERSION and changes nothing. The body is empty.",
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'viewId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, description: "The draft's version as a quoted whole number", schema: { type: 'string', pattern: '^\"[1-9][0-9]{0,9}\"$' } },
          ],
          responses: {
            '200': { description: 'The draft as it is now', headers: { ETag: { description: "The draft's new version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('RestoreViewResponse') },
            '400': { description: 'If-Match is missing or not a quoted whole number, or a body was sent', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such view of an investigation of this caller', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICTED_VIEW_VERSION: the draft changed since the version sent; CONFLICT: the investigation is closed or archived (details.reason investigation-read-only), or its source is re-pointed or no longer configured (details.reason source-changed, details.sourceState)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The view could not be restored', content: jsonBody('ErrorResponse') },
            '503': { description: 'The restore could not be recorded, so the draft was not changed (AUDIT_UNAVAILABLE)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/investigations/{id}/views/{viewId}/delete': {
        post: {
          operationId: 'deleteView',
          summary: 'Delete a named view, with an optional note',
          description:
            "Writes Postgres only; no source is read. The view is not removed: deleted_at, deleted_by and the optional note are set and the version goes up by one, and from then on every read leaves it out (it is not listed or counted, and rename and restore into the draft answer NOT_FOUND). It cannot be restored, and it is removed for good only with its investigation's purge. The note is stored and never returned or logged. The draft is not changed: if it was based on this view it now reads unsaved. This is a POST and not a DELETE because it carries a body. If-Match carries the view's version as a quoted whole number.",
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'viewId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, description: "The view's version as a quoted whole number", schema: { type: 'string', pattern: '^\"[1-9][0-9]{0,9}\"$' } },
          ],
          requestBody: { required: false, content: jsonBody('DeleteViewRequest') },
          responses: {
            '200': { description: 'The deleted view, the draft, the save state and the number of views left', headers: { ETag: { description: "The view's new version as a strong tag", schema: { type: 'string' } } }, content: jsonBody('DeleteViewResponse') },
            '400': { description: 'If-Match is missing or not a quoted whole number, or the note is more than 10,000 characters, holds a NUL or an unpaired surrogate, or the body holds another field', content: jsonBody('ErrorResponse') },
            '404': { description: 'No such view of an investigation of this caller, or the view is already deleted', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICTED_VIEW_VERSION: the view changed since the version sent; CONFLICT: the investigation is closed or archived (details.reason investigation-read-only), or its source is re-pointed or no longer configured (details.reason source-changed, details.sourceState)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The view could not be deleted', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/edges/{ref}': {
        get: {
          operationId: 'getEdge',
          summary: 'Read one stored relationship of a source with its evidence',
          description:
            'Reads one stored relationship by its reference through the gate, as the calling principal, in one fixed read of at most two rows. {ref} is one percent-encoded path segment of at most 2048 characters: the unpadded base64url text of the JSON of the stored relationship reference { sourceId, type, from, to, stableId } (the keys in that order, no whitespace; any key order is accepted). The source is the one the reference names. The answer holds the type, the two ends (their reference, title and entity type), the time the mapping\'s observed_at gives, the mapped properties the relationship holds other than its stable ID and observed time, which have their own fields, its quality flags and evidence. evidence is { status: available, records } with each record { sourceRecordId, linkable } or { property, unreadable: true }, or { status: not-available, code: EVIDENCE_NOT_AVAILABLE } when the source kept no record for the relationship; that is a state of an ordinary answer and never an error response. linkable is true only when the mapping gives the evidence a link; no URL is ever sent. mask asks for the personal-data fields to be masked, and the end titles with them. There is no confidence or score. For an aggregate reference { sourceId, aggregate: { type, from, to } } (all relationships of one type between two entities that have no usable stable ID; the keys in that order) the answer has semantics aggregate: the member count (exact over every member, or unknown with no number when the count could not be read in time, with a warning saying why), the earliest and latest observed time, and a sample of at most the smaller of 25 and the source max_page members, each as its observed time and mapped properties only, in order observed-newest (the row maps an observed time) or source-order (the first members the source returns, in its own order). more is the members not shown. There is no paging, and no element ID, member reference, record ID or URL is ever sent.',
          parameters: [
            { name: 'ref', in: 'path', required: true, description: 'At most 2048 characters', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
            { name: 'mask', in: 'query', required: false, description: 'true to mask the personal-data fields', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            '200': { description: 'The relationship and its evidence', content: jsonBody('EdgeDetail') },
            '400': { description: 'A query parameter other than mask was sent, the segment is not the base64url text of a stored relationship reference, or is longer than the bound, the reference is of another form, or the mapping has no such relationship type between those entity types with a stable ID', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has the reference\'s id, the person may not read it (one answer for these), or the source holds no such relationship', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The read could not be completed', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/source-links/{ref}': {
        get: {
          operationId: 'openSourceLink',
          summary: 'Open the source record of an entity, or one record of a stored relationship, in the organization\'s own system',
          description:
            'Re-checks the person\'s access by reading the entity (or the stored relationship) through the gate, audits the click under the action source.link before it answers, and redirects to the mapping\'s link template with the ID percent-encoded. {ref} is one percent-encoded path segment of at most 2048 characters: the unpadded base64url text of the JSON of { sourceId, entityType, stableId } for an entity (a keyed type\'s stableId is its token), or of the stored relationship reference for a relationship, in which case record names the record to open. The address is never in a body: it is the Location of the redirect, which has an empty body, Cache-Control: no-store and Referrer-Policy: no-referrer. Every refusal after the segment parses is the same 404: a source that is not configured or not readable, a type or row with no link template, a keyed type while masked or without the opt-in, an entity or relationship the source does not have, a record the relationship does not carry in the property the template names, an address that cannot be built, and a request that another site started (Sec-Fetch-Site neither same-origin nor none) or that is a prefetch (Sec-Purpose or Purpose). An aggregate or derived reference is a 400. If the audit write fails no redirect is sent.',
          parameters: [
            { name: 'ref', in: 'path', required: true, description: 'At most 2048 characters', schema: { type: 'string', minLength: 1, maxLength: 2048 } },
            { name: 'mask', in: 'query', required: false, description: 'true for a masked request: a keyed type then has no link', schema: { type: 'string', enum: ['true', 'false'] } },
            { name: 'record', in: 'query', required: false, description: 'For a stored relationship only (and required then): the source record ID to open; at most 100000 characters', schema: { type: 'string', minLength: 1, maxLength: 100000 } },
          ],
          responses: {
            '302': { description: 'The address of the source record in Location; no body', headers: { Location: { description: 'The address, the only place it appears', schema: { type: 'string' } }, 'Cache-Control': { description: 'no-store', schema: { type: 'string' } }, 'Referrer-Policy': { description: 'no-referrer', schema: { type: 'string' } } } },
            '400': { description: 'A query parameter other than mask and record was sent, record is missing for a stored relationship or sent for an entity, record is empty or too long, or the segment is too long, is not base64url JSON, or is not an entity or stored relationship reference (an aggregate or derived reference included)', content: jsonBody('ErrorResponse') },
            '404': { description: 'One answer for every refusal: no link for this element, or no such element, source or record, or the person may not read it. A request that does not ask for JSON alone gets a short page (text/html, the same words for every reason, with the trace ID, a Content-Security-Policy that allows no script, Cache-Control: no-store); one with Accept: application/json and no text/html gets the JSON error', content: { ...jsonBody('ErrorResponse'), 'text/html': { schema: { type: 'string' } } } },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The read could not be completed, or the audit event could not be written', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/search/entities': {
        post: {
          operationId: 'searchEntities',
          summary: 'Search a source for the entities whose search properties equal a text',
          requestBody: { required: true, content: jsonBody('SearchRequest') },
          description:
            'Matches the whole text, as stored and case-sensitive, against every configured, indexed search property of the source in one read through the gate, and as the integer too when the text is a canonical 64-bit integer. The answer holds at most cap entities in exact (25, or the source\'s max_page when lower); counts.exact is exact when the group has no next page and a lowerBound of the hits held (cap, or fewer when normalization left rows out of a capped read) when the read found more, and exactNextCursor is then the cursor of the next page of the group (POST /v1/search/entities/more); each of related and evidence holds its own nextCursor the same way; searchable is false when no property was left to search. The text is 1 to 200 characters. entityTypes and matchModes (a non-empty list of different names each, absent when the search is not narrowed, refused with typeahead true) narrow the search to those entity types of the mapping of the source (the exact and the related group; the evidence group is not narrowed by entity type) and to the groups of those match modes (exact, related, evidence; a group that is not chosen is not read and is not searchable in the answer); a name the mapping does not know is INVALID_REQUEST. mask asks for the personal-data fields of the entities to be masked, and a personal-data property is then not searched. dropped and warnings are the normalize stage\'s: rows left out, by reason, and one sentence for each. disabledTypes names each search property that was not searched, with its entity type and why (index-unavailable: no online index; index-building: its index is populating; index-failed: its index failed), and typeSearched false when none of the properties of the type was searched; the other properties of the type are searched. related is the second group: the records whose reference properties (named by the mapping) hold the text, from one read of their own with its own limit, capped and counted like exact (counts in related.count, scope search:related); the related read adds nothing to exact or to its count: an entity is in exact only through its own exact match, and one that is both appears in both groups. related.searchable is false when no reference property was left to read (none configured, only personal-data ones while masked, or every type left out) and related.disabledTypes names each reference property left out the same way. evidence is the third group: the relationships whose evidence properties (named by the mapping) hold the text, from one read of their own with its own limit, capped and counted like exact (counts in evidence.count, scope search:evidence, in supporting relationships: a stored hit is one, an aggregate hit its members). A hit on a relationship row that has a stable_id is { supports, records, rules }: supports is the stored reference { sourceId, type, from, to, stableId } of the relationship. A hit on a row with no stable_id is { aggregate, members, memberCount, rules }: aggregate is { type, from, to } with the references of both ends, members are its relationships on this page, each { records, observedAt? } (a member has no ID: the element ID of the source never leaves the server, and the next page continues from a position the signed cursor holds), and memberCount is the members listed, a lowerBound when another page may hold more. records are the values of all the evidence properties of a relationship, each { sourceRecordId } or, for a value that is neither text nor a number, { property, unreadable: true }; rules are the configured rules of the mapping that use its relationship type. evidence.searchable is false when no relationship row was left to read, and evidence.disabledRelationshipTypes names each evidence property not searched with its row and the same reasons. With typeahead true the text is 2 to 200 characters and the answer also holds startsWith: the entities whose search property starts with the text, apart from the entities in exact, with its own count (exact up to and including cap, a lowerBound above it, never counted as exact matches), dropped and warnings; it is one more read that shares the one schema read. For a type-ahead request it is capped at cap and not paged (no nextCursor, so a common prefix never makes the source read every match). A full request carries it only with startsWith true (unmasked, text of 2 or more characters, not narrowed to one property, an exact target present): the group is then paged by the matched value, then the element ID, and has a nextCursor of the next page (POST /v1/search/entities/more, group startsWith) when the read was cut; its count is a lowerBound while a cursor exists, and notPaged names the targets held by a TEXT index alone, which are read on the first page only. A type-ahead request reads neither the related nor the evidence group: their searchable is false in its answer. A group whose read failed with a code of its own (QUERY_TIMEOUT with timeoutMs, SOURCE_BUSY, RATE_LIMITED or INTERNAL_ERROR) while another group answered is empty, has a count of quality unknown with no value, and is named in failures (always present, empty when every read answered); a retry repeats the whole search. When every group that was read fails, or an error means the same for every group, the search fails as a whole with the status and error of the read. facets (every answer that is not a type-ahead answer; a type-ahead answer holds neither facets nor filters) is the size of the whole match set, whatever is selected, from one read of its own: searchable is false when no target was left to count; otherwise entityType holds an entry for each entity type that has an eligible search or reference target (the entities of that type matched by either, each counted once), matchMode an entry for each match mode with an eligible target (exact, related, evidence; evidence in supporting relationships) and total the entities matched by any target; every count is exact up to and including the source\'s count cap (heavy_op_threshold, 500 by default) and a lowerBound of the cap above it, and an exact count is never lower than the hits its group holds (scopes search:facet:entityType, search:facet:matchMode, search:facet:total), and none is the sum of others. With startsWith true the entityType and total facets also count the starts-with hits, each entity once, whichever group holds it: exact only when the exact, related and starts-with groups each hold everything they found (no next page, no property that is not paged, no selection that left types out, no failed read), otherwise a lowerBound that is never below the distinct entities held and never a sum with the facet\'s own read. A facet counts the matches in the source, a group shows what the normalize stage can name, so a facet can be higher than its group by the records normalization dropped. The facet read is one more read and is not a result group: when it fails with a code of its own it is named in failures with the group facets, facets is then searchable with an unknown total and no entry, and every group is kept; it is never counted among the groups that failed. filters is the selection the answer was made for (entity types and match modes, each empty when the request did not narrow). The text is never logged and never part of an error.',
          responses: {
            '200': { description: 'The exact matches and their count', content: jsonBody('SearchResult') },
            '400': { description: 'The body or the query is not valid, or the text is not 1 to 200 characters (2 to 200 with typeahead)', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, or the person may not read it (one answer for both)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The search could not run', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/search/entities/more': {
        post: {
          operationId: 'searchEntitiesMore',
          summary: 'The next page of one group of a search',
          requestBody: { required: true, content: jsonBody('SearchMoreRequest') },
          description:
            'Reads the page after cursor of one group (exact, related or evidence) of the search the cursor came from, and only that group, through the gate, with the same masking, the same searched properties and the same index plan as the first page (the schema is read again for this request). text, mask and entityTypes are those of that search; entityTypes narrow exact and related as there. The startsWith group of a full answer pages here with the cursor of that answer (SearchMoreAnswer holds its page): it is refused with INVALID_REQUEST for a masked request or a text under 2 characters; entityTypes must be those of the first page; its pages follow the matched value, then the element ID, and the rows the exact group holds are left out of the first page only; an entity matched through two properties can come on two pages, so the count of a startsWith page is always a lowerBound (the larger of the hits held so far and the distinct entities of this page, never a sum), and a client that wants a number to show counts the distinct entities it holds. A type-ahead answer carries no cursor. For the other groups pages follow the element ID order of the source, so no hit is on two pages and none is skipped. The answer is the group\'s next hits in that group\'s shape (nodes for exact, hits for related and evidence), count (the hits of this page: a lowerBound when nextCursor is present, exact when this is the last page; the group\'s count is the hits held before plus these), nextCursor, dropped and warnings. A cursor of another group, text, selection, source or person, an expired cursor or one with a changed byte is CURSOR_INVALIDATED. A read that fails with a code of its group (QUERY_TIMEOUT with timeoutMs, SOURCE_BUSY, RATE_LIMITED or INTERNAL_ERROR) is answered with 200 and failure, no hit and an unknown count, and the cursor that was sent can be sent again; any other failure fails the request with its own status and error. The text is never logged and never part of an error.',
          responses: {
            '200': { description: 'The next page of the group, or the failure of its read', content: jsonBody('SearchMoreAnswer') },
            '400': { description: 'The body or the query is not valid', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, or the person may not read it (one answer for both)', content: jsonBody('ErrorResponse') },
            '409': { description: 'The cursor is not valid for this request (CURSOR_INVALIDATED): search again. Or CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The page could not be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
          },
        },
      },
      '/v1/graph/preview-expansion': {
        post: {
          operationId: 'previewExpansion',
          summary: 'The degree of a node by relationship type and direction, before anything is loaded',
          requestBody: { required: true, content: jsonBody('DegreePreviewRequest') },
          description:
            'Counts the mapped relationships of one node, one count for each (relationship type, direction) pair of its entity type, in one read through the gate. A count read from the degree of the node (an entity type whose checks showed the server to answer that way) is exact whatever its size; a count read by the bounded read is exact up to and including the source\'s heavy_op_threshold and a lowerBound of that value above it, with one counts-capped warning for each pair read that way; byNeighborType gives the count by the entity type at the other end only where the pair has one mapped neighbor type, and unknown where it has several. total is the sum with the weakest quality of its parts, counted over the mapped relationship ends at the node, and is unknown when a sum would pass the largest safe integer. A pair whose count stopped at the cap (a lowerBound) takes the number of a degree property the mapping declares for that entity type and pair, as an estimated count, when the property holds a whole number above the cap; the count then carries observedAt when the mapping names a date property for it and the date can be read (the time the customer computed the number, never the time of the read). An exact count is never replaced, the cheap read never reads the property, and a value that cannot be taken leaves the lowerBound. A sum with a lowerBound part stays a lowerBound that adds the cap, not the estimate, for an estimated part; a count made from a single pair is the count of that pair with its observedAt, and a sum of two or more parts carries no observedAt. warnings name a capped count (counts-capped), a degree property whose value was not used (degree-property-ignored, once for a relationship type, with a fixed reason that names neither the value nor the property) and a second node with the same stable ID (duplicate-stable-id). A node that is not in the source, is of another entity type, or is in a source that is not configured or that the person may not read is NOT_FOUND, one answer for all. mask is part of the request because the answer is cached per mask setting; no property value is in it. heavyOpThreshold is the source\'s heavy_op_threshold, which the client judges an expansion by; it is a setting and not a count. No stable ID or count is logged.',
          responses: {
            '200': { description: 'The degree of the node', content: jsonBody('DegreePreview') },
            '400': { description: 'The body is not valid', content: jsonBody('ErrorResponse') },
            '404': { description: 'The node is not in the source, or the source is not configured or may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The preview could not run, or the source answered with something unreadable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/graph/derived-neighbors': {
        post: {
          operationId: 'derivedNeighbors',
          summary: 'The rule-derived neighbors of an entity, counted and returned in one bounded read',
          requestBody: { required: true, content: jsonBody('DerivedNeighborsRequest') },
          description:
            'Runs each derived rule of the mapping whose from type is the entity type of the node, in mapping order, in one read through the gate (one read for each rule, under one read slot): the other ends the rule finds, at most 25 (fewer when the source lowered max_page below 25), each with the first chain of nodes and relationships that supports it. The answer holds one result for each rule: the rule ID and version from the mapping, the count, and the other ends, the middle entities, the derived relationships and the supporting relationships of the derived relationships that were counted. The count is exact when the run read every other end the rule gives, and a lowerBound (the number that remained) when it stopped at the cap (25, or the lower max_page of the source); a derived relationship whose end or whose supporting relationship the person may not see is neither counted nor returned, and a count that stopped at the cap is never exact after such a relationship was dropped. A relationship type of the chain with no stable ID supports as an aggregate relationship whose member count is a lowerBound. An entity type with no rule gives an empty list of results and reads nothing. When no rule finds anything, the answer is confirmed by one entity read through the gate (with its own audit event, and under its own read slot after the first is released), so that an exact zero for an entity that exists is told apart from a node that is not there. A node that is not in the source, is of another entity type, or is in a source that is not configured or that the person may not read is NOT_FOUND, one answer for all. mask is part of the request because the nodes follow it; while it is true a rule whose stop-list property is personal data is INVALID_REQUEST. No stable ID or count is logged.',
          responses: {
            '200': { description: 'The results of the rules', content: jsonBody('DerivedNeighborsResponse') },
            '400': { description: 'The body is not valid, or a rule uses a personal property while masking is asked', content: jsonBody('ErrorResponse') },
            '404': { description: 'The node is not in the source, or the source is not configured or may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The read could not run, or the source answered with something unreadable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns/{id}': {
        put: {
          operationId: 'changePattern',
          summary: 'Rename a pattern or change what it holds',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: jsonBody('ChangePatternRequest') },
          description:
            'Changes the caller\'s own pattern: its `name`, its `definition` (a pattern built in the app), its `params` (a built-in run), its held starting entity (`anchor`, or `null` to clear it) or its `visibility` (`shared`: visible to everyone on its source, `private`: its creator only; sent alone, one request being one concern and one event); `expectedVersion` is required. Only the creator may do any of this: a shared pattern of another person is `ACCESS_DENIED`, and a private or deleted one of another person is `NOT_FOUND`. Sharing a pattern whose conditions hold what the mapping now marks as personal data is refused. A stale version is `CONFLICT`, and a body that changes nothing, names a field of the other kind, or holds a definition, parameters or entity that save would refuse is `INVALID_REQUEST`. A name equal to the stored one with the current version is a change like any other. Another person\'s pattern, a deleted one and an identifier that is not a pattern\'s answer `NOT_FOUND`. The event of the change is recorded in the same transaction. Reads no source. A person who may not save, as a Viewer may not, is refused every change.',
          responses: {
            '200': { description: 'The pattern at its new version, with `ETag: "<version>"`', content: jsonBody('SavedPattern') },
            '400': { description: 'The body is not a valid change, or what it holds is refused (see `details.reason`)', content: jsonBody('ErrorResponse') },
            '403': { description: `${PATTERN_DENIAL}; or the pattern is another person's shared pattern, which only its creator may change, share or unshare`, content: jsonBody('ErrorResponse') },
            '404': { description: 'No such pattern the caller may see, or its source is not configured or may not be read', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the pattern was changed elsewhere; reload it', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
            '503': { description: 'The change could not be recorded, so nothing was changed (`AUDIT_UNAVAILABLE`)', content: jsonBody('ErrorResponse') },
          },
        },
        delete: {
          operationId: 'deletePattern',
          summary: 'Delete a pattern',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' }, description: 'The pattern\'s version, as `"<version>"`' },
          ],
          description:
            'Deletes the caller\'s own pattern: it is no longer listed or readable, and it is removed for good after the days in force at the delete (`retention.deleted_investigations_days`, 30 by default). The pattern\'s version is the `If-Match` header; a stale one is `CONFLICT`. Only the creator may delete it: another person\'s shared pattern is `ACCESS_DENIED`; a deleted pattern, another person\'s private pattern and an identifier that is not a pattern\'s answer `NOT_FOUND`. The event of the delete is recorded in the same transaction. Reads no source.',
          responses: {
            '200': { description: 'The pattern\'s id, its version after the delete, and when it is removed for good; with `ETag`', content: jsonBody('DeletePatternResponse') },
            '400': { description: 'A missing or malformed `If-Match`, a body or a query string', content: jsonBody('ErrorResponse') },
            '403': { description: `${PATTERN_DENIAL}; or the pattern is another person's shared pattern, which only its creator may delete`, content: jsonBody('ErrorResponse') },
            '404': { description: 'No such pattern the caller may see', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the pattern was changed elsewhere; reload it', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
            '503': { description: 'The delete could not be recorded (`AUDIT_UNAVAILABLE`), or the saved retention could not be read (`RETENTION_UNAVAILABLE`); nothing was deleted', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns/{id}/copy': {
        post: {
          operationId: 'copyPattern',
          summary: 'Copy a pattern into the caller\'s own patterns',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          description:
            'Copies a pattern the caller may see (their own, or another person\'s shared pattern) into a new private pattern of theirs on the same source, named as the original with ` (copy)` (the original\'s name is cut to keep the name within its limit), with the same definition or parameters and the same held starting entity, at version 1. The copy has no link to the original: a later change, unshare or delete of the original does not touch it. A pattern whose conditions hold what the mapping now marks as personal data is not copied. The copy counts toward the caller\'s patterns on the source. One `copied` event is written for the copy and one for the original, in the same transaction. No body (an empty object is accepted) and no query. Reads no source.',
          responses: {
            '201': { description: 'The copy, with `ETag: "1"`', content: jsonBody('SavedPattern') },
            '400': { description: 'A body with a key, a query string, a pattern with a condition on personal data, or the limit of patterns on the source reached (see `details.reason`)', content: jsonBody('ErrorResponse') },
            '403': { description: PATTERN_DENIAL, content: jsonBody('ErrorResponse') },
            '404': { description: 'No such pattern the caller may see (another person\'s private pattern and a deleted one included), or its source is not configured or may not be read', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
            '503': { description: 'The copy could not be recorded, so nothing was copied (`AUDIT_UNAVAILABLE`)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns/validate': {
        post: {
          operationId: 'validatePattern',
          summary: 'Whether a pattern is acceptable for a source',
          requestBody: { required: true, content: jsonBody('PatternValidateRequest') },
          description:
            'Checks a pattern definition (a start type and one to four steps, each over one or several relationship types in a direction, with conditions and a window) against the source\'s mapping and the limits of a pattern. It answers `ok`, or `invalid` with a list of problems, each a `code` and a `path` to the element at fault; a problem holds no value of the definition, and no name of it but one: a `personal-data-masked` problem has `property`, the masked property as `<EntityType>.<property>`. A definition that is not well formed is answered with the problems of its shape alone. It reads nothing from the source: the answer comes from the mapping and the definition. `mask` makes a condition on a personal-data property a problem, as in Expand.',
          responses: {
            '200': { description: 'The pattern is acceptable, or the problems with it', content: jsonBody('PatternValidateResponse') },
            '400': { description: 'The body is not an envelope of `sourceId`, a `definition` object and an optional `mask`', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or may not be read (one answer for both)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns': {
        get: {
          operationId: 'listPatterns',
          summary: 'The saved patterns on a source: the caller\'s own and the shared ones of other people',
          description:
            'Lists the caller\'s own saved patterns on a source (`sourceId`, required) and the shared patterns of other people on it, newest changed first, then by id, with the keyset paging of the list conventions (`limit` default 25, at most 100; `cursor`). Each item has `owner.name` (its creator\'s display name) and `ownedByYou`; no id of another person is shown. A deleted pattern and another person\'s private pattern are never listed, an unshared one is gone from the next list, and a shared pattern whose conditions hold what the mapping now marks as personal data is left out for everyone but its creator, so a page may hold fewer items than `limit` while `nextCursor` is set. Reads no source.',
          parameters: [
            { name: 'sourceId', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'A page of patterns, each with its creator\'s name', content: jsonBody('PatternListResponse') },
            '400': { description: 'A missing `sourceId`, an unknown query key or a `limit` that is not a positive integer', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or may not be read (one answer for both)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CURSOR_INVALIDATED: start the list again', content: jsonBody('ErrorResponse') },
            '422': { description: 'The limit is above the maximum (`details.maxPage`)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
            '503': { description: 'The list could not be recorded as delivered (`AUDIT_UNAVAILABLE`); nothing is returned', content: jsonBody('ErrorResponse') },
          },
        },
        post: {
          operationId: 'savePattern',
          summary: 'Save a pattern on a source',
          requestBody: { required: true, content: jsonBody('SavePatternRequest') },
          description:
            'Saves a pattern for the caller on a source, privately: either a pattern built in the app (`kind` `definition`, a declarative structure that the source\'s mapping and the limits of a pattern allow, never query text) or a built-in run (`kind` `preset-run`, a preset of the source and its parameters without the starting entity). The starting entity is held only when `anchor` is sent, and then of the type the pattern starts at; otherwise `askForStartingEntity` is true. The name is stored trimmed. A refused definition or parameters, a condition on personal data, or a held entity of the wrong type is `INVALID_REQUEST`; `details.reason` `pattern-limit` says the caller already holds the most patterns allowed on the source, and `pattern-personal-condition` that a condition on personal data cannot be saved (`details.property` names it). The event of the save is recorded in the same transaction: if it cannot be, nothing is saved and the answer is `AUDIT_UNAVAILABLE`. Reads no source.',
          responses: {
            '201': { description: 'The saved pattern, with `ETag: "<version>"`', content: jsonBody('SavedPattern') },
            '400': { description: 'The body is not a valid save request, the definition or parameters are refused, or a limit is reached (see `details.reason`)', content: jsonBody('ErrorResponse') },
            '403': { description: PATTERN_DENIAL, content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or may not be read (one answer for both)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
            '503': { description: 'The save could not be recorded, so nothing was saved (`AUDIT_UNAVAILABLE`)', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns/preview': {
        post: {
          operationId: 'previewPattern',
          summary: 'What a pattern will read, in plain words',
          requestBody: { required: true, content: jsonBody('PatternPreviewRequest') },
          description:
            'Answers, for a pattern definition that is acceptable for the source, what it will read: the display names of the types it starts from and arrives at, the relationship types and the direction of each step, each condition with its operator and typed values, each window (the relationship types that carry no date are named apart, as the window does not filter them), and the limits of the source a run holds to (`max_hops`, `max_page` and the count the source stops at), each as a number and as words the client joins. While masking is asked, a condition on personal data answers `personal-data-masked` and no preview, so no such value is shown. A definition that is not acceptable answers the problems of `POST /v1/patterns/validate`, and no preview. It answers from the mapping and the definition alone and reads nothing from the source; like the validation it counts against the source\'s request rate and is audited as `pattern.preview`.',
          responses: {
            '200': { description: 'The preview of the pattern as typed parts with their words and the source\'s own limits, or the problems with it (the same problems as the validation, and no preview)', content: jsonBody('PatternPreviewResponse') },
            '400': { description: 'The body is not an envelope of `sourceId`, a `definition` object and an optional `mask`', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or may not be read (one answer for both)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse') },
            '500': { description: 'The answer could not be built', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns/run': {
        post: {
          operationId: 'runPattern',
          summary: 'Run a pattern definition from one starting entity, in one bounded read',
          parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } }],
          requestBody: { required: true, content: jsonBody('PatternRunRequest') },
          description:
            'Validates the definition against the source (as the validation route does), then runs it through the gate from the entity in `anchor`, whose type is the definition\'s anchor type: one bounded read that follows each step over the listed relationship types, each step cut at the source\'s count cap, an entity with more relationships than the cap or on a stop-list not traversed. Answers the matches (the entity the last step reaches, with one path to it: the entities between and the relationship of each hop), the nodes and relationships that are shown, the notices and the count with its quality: exact only when nothing cut or skipped the read, a lower bound otherwise. A definition with a problem is refused (the validation route says which). A definition whose only problems are conditions on masked properties is refused with `details.reason` `pattern-masked-condition` and `details.property`, the first such property as `<EntityType>.<property>`, before any estimate or read; more steps than the source\'s `max_hops` is refused with `details.maxHops`. An estimate is read first, in the same request, through the gate: a count of the entities the last step reaches, read with the run\'s own bounds and stopped at the source\'s count cap plus one. When it read more than the threshold the run does not start and the answer is `status: "heavy"` with `estimate` (a `lowerBound` whose value is the threshold, scope `template:pattern:estimate`), `threshold`, `continueLimit` and no rows; an estimate that fails, is cancelled or runs out of time ends the request with that error. `continue` continues a run that stopped as heavy: it skips the estimate and returns a first page of at most 25. A run is idempotent by its key, as a template run is.',
          responses: {
            '200': { description: 'The matches with a path for each, the nodes, the relationships, the notices and the count, or the stop of a heavy run', content: jsonBody('PatternRunResponse') },
            '400': { description: 'The body is not valid, the anchor is not of the definition\'s anchor type, the definition has a problem for the source, or the idempotency key is missing or malformed', content: jsonBody('ErrorResponse') },
            '404': { description: 'The starting entity, or the source (not configured or may not be read: one answer for both), is not found', content: jsonBody('ErrorResponse') },
            '403': { description: 'A replay of a call whose key was used before, after the access of the person to the source was withdrawn', content: jsonBody('ErrorResponse') },
            '409': { description: 'The idempotency key was used with another request, the first call is still running, the policy changed since the first call, or the caller, a type being hidden from them, repeats a run whose answer states a figure over elements it does not list (a count of the matches it lists is not one) or names something that cannot be checked to still come back to them. Or CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '422': { description: 'The definition has more steps than the max_hops of the source (details.maxHops names it), or the limit is above the max_page of the source (details.maxPage names it)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '500': { description: 'The read could not run, or the source answered with something unreadable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/patterns/{id}/run': {
        post: {
          operationId: 'runSavedPattern',
          summary: 'Run a saved pattern, or learn that it can no longer run',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', minLength: 1 } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } },
          ],
          requestBody: { required: true, content: jsonBody('SavedPatternRunRequest') },
          description:
            'Runs a pattern the caller may run (their own, or one shared with them) with the source\'s budgets and the caller\'s own access and masking. The starting entity is `anchor` of the request, else the one the pattern holds; a pattern that holds none needs it. A pattern built in the app answers what `POST /v1/patterns/run` answers for the same definition; a saved run of a preset answers what `POST /v1/templates/{id}/run` answers. A pattern the current mapping no longer supports (a type, a relationship type, a join or a property it names is gone or no longer filterable, a preset is gone or names another template, or its stored parameters no longer pass) answers `unavailable` with the reasons, and nothing is read from the source. The creator\'s run that ran sets the pattern\'s `last_run_at`; another person\'s run of a shared pattern writes nothing to it. A run is idempotent by its key, as a template run is.',
          responses: {
            '200': { description: 'The run\'s answer, or that the pattern is unavailable', content: jsonBody('SavedPatternRunResponse') },
            '400': { description: 'The body is not valid, no starting entity is given or held, the entity is not of the type the pattern starts at, the pattern holds a condition on a masked property (`details.reason` `pattern-masked-condition`, `details.property`), or the idempotency key is missing or malformed', content: jsonBody('ErrorResponse') },
            '403': { description: 'A replay of a call whose key was used before, after the access of the person to the source was withdrawn', content: jsonBody('ErrorResponse') },
            '404': { description: 'The pattern, the starting entity or the source is not found, or the pattern is another person\'s and private (one answer for all)', content: jsonBody('ErrorResponse') },
            '409': { description: 'The idempotency key was used with another request, the first call is still running, the policy changed since the first call, or the caller, a type being hidden from them, repeats a run whose answer states a figure over elements it does not list (a count of the matches it lists is not one) or names something that cannot be checked to still come back to them. Or CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '422': { description: 'The pattern has more steps than the max_hops of the source (details.maxHops names it), or the limit is above the max_page of the source (details.maxPage names it)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '500': { description: 'The read could not run, or the source answered with something unreadable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/templates': {
        get: {
          operationId: 'listTemplates',
          summary: 'The built-in templates and the presets of a source',
          parameters: [{ name: 'sourceId', in: 'query', required: true, schema: { type: 'string', minLength: 1 } }],
          description:
            'Lists the built-in templates a pattern can bind, in a fixed order, each enabled for the source: its id, version, a generic name, the description that tells the template from the others, and `paramsSchema`, a JSON Schema generated from the contract schema of the parameters a caller sends. The schema states the shape: every input the run route accepts passes it, and the route also refuses inputs it accepts (a date that is not on the calendar, a range in the wrong order or too wide, a stable ID longer than the bound counted in UTF-16 units, the members a preset fixes, a name the mapping does not have, a limit or a hop count above the source budget). Lists the presets of the source as its profile gives them, in mapping order, and nothing else; a source with no presets lists none. Reads no source. An unknown source, and one the person may not read, is NOT_FOUND; a missing, empty or repeated sourceId, or another query member, is INVALID_REQUEST.',
          responses: {
            '200': { description: 'The templates and the presets of the source', content: jsonBody('TemplateListResponse') },
            '400': { description: 'The query is not valid', content: jsonBody('ErrorResponse') },
            '404': { description: 'No configured source has this id, or the person may not read it (one answer for both)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The list could not be built', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/templates/{id}/run': {
        post: {
          operationId: 'runTemplate',
          summary: 'Run a built-in template or one preset of a source, from one starting entity, in one bounded read',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', minLength: 1 } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN.source } },
          ],
          requestBody: { required: true, content: jsonBody('TemplateRunRequest') },
          description:
            'Runs the template named by the path, or the preset of the source that the path names, through the gate. `params` is checked by the template\'s own schema; for the shared-attribute template it holds `ref` (the entity type and stable ID of the starting entity), `attributeType` and `via` (given by a preset, and refused when a preset also receives them), an optional `window` (`{days}` or `{from, to}`), `minShared` and `limit`. The answer holds the other entities that share an attribute node with the starting entity (`matchIds`, never the starting entity), the starting entity, the shared attribute nodes and the evidence relationships, in the nodes and in the relationships of the answer, a `count` of the matches that is exact when the run was not cut and a lowerBound when it was cut or a bound of the read was hit, and `notices` (stopListSkipped, noStopList, undatedExcluded, readBounded, evidenceCut). For the linked-entities template `params` holds `ref`, `targetType` and `via` (a list of relationship types; given by a preset, which names one, and refused when a preset also receives them), an optional `direction` (out, in or both; omitted, the stored direction read from the starting entity), `maxHops` (1 by default; a number above the lower of 2 and the source\'s `max_hops` is QUERY_BUDGET_EXCEEDED with the cap in `details.maxHops`), `window` and `limit`; the answer holds the entities of the target type reached in one or two hops (`matchIds`, never the starting entity), `links` (how each match was reached: its hop count and, at two hops, the entity in between), the nodes and the relationships, a `count` exact when the run was not cut and a lowerBound when it was cut, a bound was hit or a supernode or a stop-listed entity was not traversed, and `notices` that also include windowNotApplied (the relationship types a window could not apply to) and supernodesSkipped (the entities that were not traversed). `Idempotency-Key` is required (16 to 64 letters, digits, _ and -); a retry with the same key returns the first answer with `Idempotent-Replay: true`. An id that is neither a preset of the source nor a built-in template, an entity type the source does not map, or a source that is not configured or that the person may not read is NOT_FOUND. `mask` is part of the request because the nodes follow it.',
          responses: {
            '200': { description: 'The matches, their evidence and the count', content: jsonBody('TemplateRunResponse') },
            '400': { description: 'The body or the parameters are not valid, the idempotency key is missing or malformed, or the request names an attribute or relationship type the mapping does not join', content: jsonBody('ErrorResponse') },
            '404': { description: 'The id, the entity type, the node or the source is not found (one answer for all)', content: jsonBody('ErrorResponse') },
            '403': { description: 'A replay of a call whose key was used before, after the access of the person to the source was withdrawn', content: jsonBody('ErrorResponse') },
            '409': { description: 'The idempotency key was used with another request, the first call is still running, the policy changed since the first call, or the caller, a type being hidden from them, repeats a run whose answer states a figure over elements it does not list (a count of the matches it lists is not one) or names something that cannot be checked to still come back to them. Or CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '422': { description: 'The limit is above the max_page of the source; details.maxPage names it', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '500': { description: 'The read could not run, or the source answered with something unreadable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/graph/coverage': {
        post: {
          operationId: 'graphCoverage',
          summary: 'How many relationships of the loaded entities are not yet retrieved, from the degree previews already fetched',
          requestBody: { required: true, content: jsonBody('CoverageRequest') },
          description:
            'Reads only the degree previews the server holds for the named entities (under the same person, source, mapping, mask setting and degree verdicts) and never reads the source. The count is of relationships, not entities, and is never better than the weakest quality of its parts; when some named entity has no cached preview the answer is a lower bound from the others, and unknown, with no value, when they give none.',
          responses: {
            '200': { description: 'The count of relationships not yet retrieved', content: jsonBody('CoverageResponse') },
            '400': { description: 'The body is not valid, or names an entity of another source', content: jsonBody('ErrorResponse') },
            '404': { description: 'An entity type is not in the mapping, or the source is not configured or may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
          },
        },
      },
      '/v1/graph/paths': {
        post: {
          operationId: 'findPaths',
          summary: 'Find the shortest paths between two entities of one source',
          requestBody: { required: true, content: jsonBody('PathsRequest') },
          description: `Reads through the gate, as the calling principal, the paths of minimal length between two entities of one source over the listed relationship types, at most the limit of them, with the nodes and relationships the steps name. The hop count is checked against the source's \`max_hops\` (product ceiling 4) and the limit against its \`path_results_cap\` (product ceiling 25) before anything is read; more is \`QUERY_BUDGET_EXCEEDED\`.`,
          responses: {
            '200': { description: 'The paths found, possibly none', content: jsonBody('PathsResponse') },
            '400': { description: 'The body is not valid, or names a relationship type or entity type the mapping does not have', content: jsonBody('ErrorResponse') },
            '404': { description: 'An end is not in the source, or the source is not configured or may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '422': { description: 'The hop count or the limit is above what the source allows (QUERY_BUDGET_EXCEEDED)', content: jsonBody('ErrorResponse') },
            '500': { description: 'The read could not be completed', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy', content: jsonBody('ErrorResponse') },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/graph/read-refs': {
        post: {
          operationId: 'readRefs',
          summary: 'Read again the entities and relationships a stored draft names, by reference',
          requestBody: { required: true, content: jsonBody('ReadRefsRequest') },
          description: `Reads through the gate, as the calling principal, the items of one source that a stored draft names: entities, stored relationships, aggregate relationships and derived relationships, each list at most ${MAX_READ_REFS} references. A draft holds references and never property values, so a reopened investigation gets its items back here. The call counts as one request; every item is read by the template the matching single read uses, so the masking, the count labels and the limits are those of the single reads. An item that no longer resolves is listed under missing, once, whatever the cause (gone from the source, a type or rule no longer mapped, or not readable by the person); nothing says which. The relationships come without their ends: the entities are asked for in the same or an earlier call. A derived relationship is returned only when its rule still finds it and every one of its ends and supports is readable. A reference of another source is SOURCE_MISMATCH; a reference of a keyed entity type that is not a token of this deployment for this source and type is INVALID_REQUEST. If a read fails, nothing is returned.`,
          responses: {
            '200': { description: 'The items that resolved, and the references that did not', content: jsonBody('ReadRefsResponse') },
            '400': { description: 'The body is not valid, a list is over the limit, a reference of a keyed type is not a token (INVALID_REQUEST), or a reference names another source (SOURCE_MISMATCH)', content: jsonBody('ErrorResponse') },
            '404': { description: 'The source is not configured or the person may not read it (one answer for both)', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The read could not be completed', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/graph/expand': {
        post: {
          operationId: 'expandNeighbors',
          summary: 'One page of the neighbors of a node for each asked neighbor type',
          requestBody: { required: true, content: jsonBody('ExpandRequest') },
          description:
            'Reads one page of at most `limit` relationships (the source default page when absent; above the source maximum the answer is QUERY_BUDGET_EXCEEDED) for each asked neighbor type, newest first by the observed time of the mapping row and undated last, with the neighbor nodes. The types are read one after another under one read lease and the answer holds a page and a cursor for each; a failure in any of them answers the failure and no page. A cursor continues one type and is refused with CURSOR_INVALIDATED when altered, expired or minted for another source, person, policy version, sort, neighbor type, relationship types, direction or node. Relationships of a type with no stable ID are returned as aggregate relationships with their member count. A `window` (`{days}` or `{from, to}`; absent, all time) keeps only the relationships whose own observed time is in it: each relationship type is windowed by its own `observed_at`, a relationship with no usable time is not in it and a type with no `observed_at` is not filtered. `{days: n}` is read as whole UTC days (from 00:00 UTC of the day n days before today up to 00:00 UTC of tomorrow), so a cursor lives until the UTC day changes. The answer then holds `window` (the two instants) and, for each page, `window` (`applied` full, partial or none, `notAppliedTo`, and `undatedLeftOut` when counted); counts from a windowed read have the scope `expand:window` and are not the degree of the entity.',
          responses: {
            '200': { description: 'The pages of the neighbor types', content: jsonBody('ExpandResponse') },
            '400': { description: 'The body is not valid, or names a neighbor type or relationship type that is not mapped for the node, or a page size below 1', content: jsonBody('ErrorResponse') },
            '404': { description: 'The node is not in the source, or the source is not configured or may not be read (one answer for all)', content: jsonBody('ErrorResponse') },
            '409': { description: 'A cursor is altered, expired or for another request (CURSOR_INVALIDATED). Or CONFLICT, reason read-access-changed: what the person may see on this source changed while the answer was being made, so nothing is answered; send the request again', content: jsonBody('ErrorResponse') },
            '415': { description: 'The body is not JSON', content: jsonBody('ErrorResponse') },
            '422': { description: 'The page size is over the source maximum (QUERY_BUDGET_EXCEEDED)', content: jsonBody('ErrorResponse') },
            '429': { description: 'Too many requests from this person to this source in the last minute: nothing was read; details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', headers: RETRY_AFTER_HEADER, content: jsonBody('ErrorResponse') },
            '500': { description: 'The expansion could not run, or the source answered with something unreadable', content: jsonBody('ErrorResponse') },
            '503': { description: 'The audit could not be written (AUDIT_UNAVAILABLE), or the source is not available, or is busy; after repeated timeouts details.retryAfterMs and the Retry-After header (whole seconds) say how long to wait', content: jsonBody('ErrorResponse'), headers: RETRY_AFTER_HEADER },
            '504': { description: 'The source did not answer in time', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/sources': {
        get: {
          operationId: 'listSources',
          summary: 'The sources the person may read, with their state and a summary of their mapping',
          description:
            'Returns every configured source the person may read in one response (none when they may read none), ordered by id, with nextCursor always null: the configuration file defines the list and it is small, so it is not paged (an exception to the pagination convention). mappingSummary holds exact counts of configured definitions, not of graph data. A source whose recorded type rules are not those the answering process holds, or whose own row of the record cannot be read, is listed as unavailable with mappingSummary, lastTest and demoCase null and no timeoutMs or maxHops; its stateReason tells an administrator that the rules differ and anyone else that the source could not be reached; neither is written to the stored state of the source. lastTest summarizes the newest stored test made for the current connection and mapping of the source (null when there is none): when it ran, its outcome, the server product and version, the read-only check, and the degree status and warnings; it holds no address, credential or query text. It is read from the stored record of the product, not from the source. timeoutMs, when present, is the server-side transaction timeout in milliseconds, which the app shows a running request against. maxHops, when present, is the most steps a pattern may have on the source (its max_hops budget, default and ceiling 4). The list takes no query parameters.',
          responses: {
            '200': { description: 'The sources the person may read', content: jsonBody('SourcesResponse') },
            '400': { description: 'A query parameter was sent', content: jsonBody('ErrorResponse') },
            '500': { description: 'The sources could not be read, or whether the person may read them could not be decided', content: jsonBody('ErrorResponse') },
            '503': { description: 'A stored check of a listed source was to be recorded as delivered and could not be (AUDIT_UNAVAILABLE); nothing is returned', content: jsonBody('ErrorResponse') },
          },
        },
      },
      '/v1/admin/policies/limits': {
        get: {
          operationId: 'getAdminLimits',
          summary: 'The limits in force for one source a signed-in Administrator may read',
          description: 'For each limit: the value in force, where it comes from, the product ceiling (null where there is none) and the ceiling the mapping file sets (null where it sets none). A default the file does not set is a starting value and never a ceiling. Nothing of the source is read. With saved limits the value is the lowest of the product ceiling, the file\'s value and the newest saved version, and the answer holds the saved versions of the source, newest first, 10 at a time.',
          parameters: [{ name: 'sourceId', in: 'query', required: true, description: 'One source the person may read.', schema: { type: 'string', minLength: 1, maxLength: 128 } }, { name: 'cursor', in: 'query', required: false, description: 'history.nextCursor of the answer before, for the older versions; good for 30 minutes and only for the same person, source and access.', schema: { type: 'string', minLength: 1, maxLength: 4096 } }],
          responses: {
            '200': { description: 'The limits of the source', content: jsonBody('AdminLimitsResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: the source is not configured or the person may not read it', content: jsonBody('ErrorResponse') },
            '409': { description: 'The person or their access changed, or CURSOR_INVALIDATED: the history cursor is altered, expired or for another request', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also where the saved limits cannot be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE', content: jsonBody('ErrorResponse') },
          },
        },
        put: {
          operationId: 'putAdminLimits',
          summary: 'Save the limits of one source, for a signed-in Administrator who may read it',
          description: 'Saves the next version of the limits of the source and records the change; the two commit together. The body names only the limits the person changed, and the version they were read at: 0 while nothing is saved. A limit not named keeps what the newest version holds, or the value in force. A value may not be above the product ceiling or the mapping file’s value, the warning threshold not above the bound of a count, and the reads per user in force not above those per source. A save that changes nothing adds no version.',
          requestBody: { required: true, content: jsonBody('AdminLimitsWriteRequest') },
          responses: {
            '200': { description: 'The version in force after the save', content: jsonBody('AdminLimitsWriteResponse') },
            '400': { description: 'INVALID_REQUEST', content: jsonBody('ErrorResponse') },
            '401': { description: 'UNAUTHENTICATED', content: jsonBody('ErrorResponse') },
            '403': { description: 'ACCESS_DENIED', content: jsonBody('ErrorResponse') },
            '404': { description: 'NOT_FOUND: the source is not configured or the person may not read it', content: jsonBody('ErrorResponse') },
            '409': { description: 'CONFLICT: the source has another version by now; or the person or their access changed', content: jsonBody('ErrorResponse') },
            '500': { description: 'INTERNAL_ERROR, also where the saved limits cannot be read', content: jsonBody('ErrorResponse') },
            '503': { description: 'AUDIT_UNAVAILABLE: the change was not recorded, so it was not made', content: jsonBody('ErrorResponse') },
          },
        },
      },
    }),
    components: {
      schemas: shareSchemas({ AdminAuditExportRequest: schemaJson(adminAuditExportRequestSchema), AdminAuditExport: schemaJson(exportRecordSchema), AgentRunStartRequest: schemaJson(agentRunStartRequestSchema), AgentRunStartResponse: schemaJson(agentRunStartResponseSchema), AgentRunStatusResponse: schemaJson(agentRunStatusResponseSchema), AgentRunResultResponse: schemaJson(agentRunResultResponseSchema), AgentCheckedListResponse: schemaJson(agentCheckedListResponseSchema), SaveCheckedListRequest: schemaJson(saveCheckedListRequestSchema), SaveCheckedListResponse: schemaJson(saveCheckedListResponseSchema), SavedCheckedListResponse: schemaJson(savedCheckedListResponseSchema), AgentPlanResponse: schemaJson(agentPlanResponseSchema), AgentRunCancelRequest: schemaJson(agentRunCancelRequestSchema), AgentRunCancelResponse: schemaJson(agentRunCancelResponseSchema), AgentRunContinuationResponse: schemaJson(agentRunContinuationResponseSchema), AgentRunDecisionRequest: schemaJson(agentRunDecisionRequestSchema), AgentRunDecisionResponse: schemaJson(agentRunDecisionResponseSchema), AiStatusResponse: schemaJson(aiStatusResponseSchema), EvidencePackStatus: schemaJson(evidencePackStatusSchema), EvidencePackCaptureRequest: schemaJson(evidencePackCaptureRequestSchema), EvidencePackCreated: schemaJson(evidencePackCreatedSchema), EvidencePackList: schemaJson(evidencePackListSchema), EvidencePackSummary: schemaJson(evidencePackSummarySchema), WatchlistsResponse: schemaJson(watchlistsResponseSchema), LookupDestinationsResponse: schemaJson(lookupDestinationsResponseSchema), LookupPrepareRequest: schemaJson(lookupPrepareRequestSchema), LookupPrepareResponse: schemaJson(lookupPrepareResponseSchema), LookupSendRequest: schemaJson(lookupSendRequestSchema), LookupSendResponse: schemaJson(lookupSendResponseSchema), LookupDenyRequest: schemaJson(lookupDenyRequestSchema), LookupDenyResponse: schemaJson(lookupDenyResponseSchema), ScreeningResponse: schemaJson(screeningResponseSchema), SignInFacts: schemaJson(signInFactsSchema), SsoLoginRequest: schemaJson(ssoLoginRequestSchema), SsoLoginResponse: schemaJson(ssoLoginResponseSchema), LinkCheckRequest: schemaJson(linkCheckRequestSchema), LinkCheckResponse: schemaJson(linkCheckResponseSchema), RedeemLinkRequest: schemaJson(redeemLinkRequestSchema), OpenedLink: schemaJson(openedLinkSchema), LocalLoginRequest: schemaJson(localLoginRequestSchema), LocalLoginResponse: schemaJson(localLoginResponseSchema), LocalMfaRequest: schemaJson(localMfaRequestSchema), ChangePasswordRequest: schemaJson(changePasswordRequestSchema), PreferencesResponse: schemaJson(preferencesResponseSchema), PreferencesWriteRequest: schemaJson(preferencesWriteRequestSchema), AskQuestionRequest: schemaJson(askQuestionRequestSchema), AskContinueRequest: schemaJson(askContinueRequestSchema), AskAnswer: schemaJson(askAnswerSchema), AssistantTurnRequest: schemaJson(assistantTurnRequestSchema), AssistantTurnAnswer: schemaJson(assistantTurnAnswerSchema), AssistantTurnStreamEvent: schemaJson(assistantTurnStreamEventSchema), AssistantThreadResponse: schemaJson(assistantThreadResponseSchema), AssistantThreadClearRequest: schemaJson(assistantThreadClearRequestSchema), AssistantThreadClearResponse: schemaJson(assistantThreadClearResponseSchema), AssistantThreadListResponse: schemaJson(assistantThreadListResponseSchema), AssistantChatLookupRequest: schemaJson(assistantChatLookupRequestSchema), AssistantChatLookupResponse: schemaJson(assistantChatLookupResponseSchema), SummaryRequest: schemaJson(summaryRequestSchema), SummaryResponse: schemaJson(summaryResponseSchema), CopyToNotesRequest: schemaJson(copyToNotesRequestSchema), CopyToNotesResponse: schemaJson(copyToNotesResponseSchema), AiNotesResponse: schemaJson(aiNotesResponseSchema), DerivedEdgeDetail: schemaJson(derivedEdgeDetailSchema), FileQueryResult: schemaJson(fileQueryResultSchema), SavedPatternRunRequest: schemaJson(savedPatternRunRequestSchema), SavedPatternRunResponse: schemaJson(savedPatternRunResponseSchema), PatternRunRequest: schemaJson(patternRunRequestSchema), PatternRunResponse: schemaJson(patternRunResponseSchema), PatternValidateRequest: schemaJson(patternValidateRequestSchema), PatternValidateResponse: schemaJson(patternValidateResponseSchema), PatternPreviewRequest: schemaJson(patternValidateRequestSchema), PatternPreviewResponse: schemaJson(patternPreviewResponseSchema), SavedPattern: schemaJson(savedPatternSchema), PatternListResponse: schemaJson(patternListResponseSchema), ChangePatternRequest: schemaJson(changePatternRequestSchema), DeletePatternResponse: schemaJson(deletePatternResponseSchema), SavePatternRequest: schemaJson(savePatternRequestSchema), CoverageRequest: schemaJson(coverageRequest), CoverageResponse: schemaJson(coverageResponse), DegreePreview: schemaJson(degreePreview), DegreePreviewRequest: schemaJson(degreePreviewRequest), DerivedNeighborsRequest: schemaJson(derivedNeighborsRequest), DerivedNeighborsResponse: schemaJson(derivedNeighborsResponse), TemplateListResponse: schemaJson(templateListResponse), TemplateRunRequest: schemaJson(templateRunRequest), TemplateRunResponse: schemaJson(templateRunResponse), DraftWriteRequest: schemaJson(draftWriteRequestSchema), DraftWriteResponse: schemaJson(draftWriteResponseSchema), EdgeDetail: schemaJson(edgeDetail), EntityLookupRequest: schemaJson(entityLookupRequest), ErrorResponse: schemaJson(errorResponse), Export: schemaJson(exportRecordSchema), CreatedExport: schemaJson(exportSchema), PngExport: schemaJson(pngExportSchema), ExportFile: schemaJson(exportFileSchema), ExportRequest: schemaJson(exportRequestSchema), ExpandRequest: schemaJson(expandRequest), ExpandResponse: schemaJson(expandResponse), GraphNode: schemaJson(graphNode), EntityReadResponse: schemaJson(entityReadResponseSchema), HealthResponse: schemaJson(healthResponse), InvestigationListResponse: schemaJson(investigationList), InvestigationResponse: schemaJson(investigationResponse), MeResponse: schemaJson(meResponse), NamedView: schemaJson(namedViewSchema), OpenInvestigationRequest: schemaJson(openInvestigationRequest), OpenInvestigationResponse: schemaJson(openInvestigationResponse), OversightListResponse: schemaJson(oversightListResponseSchema), OversightOpenResponse: schemaJson(oversightOpenResponseSchema), PathsRequest: schemaJson(pathsRequestSchema), PathsResponse: schemaJson(pathsResponseSchema), ReadRefsRequest: schemaJson(readRefsRequestSchema), ReadRefsResponse: schemaJson(readRefsResponseSchema), ReadyResponse: schemaJson(readyResponse), RenameRequest: schemaJson(renameRequestSchema), RenameResponse: schemaJson(renameResponseSchema), RenameViewRequest: schemaJson(renameViewRequestSchema), RestoreViewResponse: schemaJson(restoreViewResponseSchema), SaveViewRequest: schemaJson(saveViewRequestSchema), SaveViewResponse: schemaJson(saveViewResponseSchema), SearchMoreRequest: schemaJson(searchMoreRequest), SearchMoreAnswer: schemaJson(searchMoreAnswer), SearchMoreResult: schemaJson(searchMoreResult), SearchRequest: schemaJson(searchRequest), SearchResult: schemaJson(searchResult), SourceProfile: schemaJson(sourceProfile), SourceTestReport: schemaJson(sourceTestReport), AdminSourcesResponse: schemaJson(adminSourcesResponseSchema), AdminAuditResponse: schemaJson(adminAuditResponseSchema), AdminUsersResponse: schemaJson(adminUsersResponseSchema), AdminTeamsResponse: schemaJson(adminTeamsResponseSchema), AdminTeamMembersResponse: schemaJson(adminTeamMembersResponseSchema), AdminTeamCreateRequest: schemaJson(adminTeamCreateRequestSchema), AdminTeamMemberAddRequest: schemaJson(adminTeamMemberAddRequestSchema), AdminTeamRenameRequest: schemaJson(adminTeamRenameRequestSchema), AdminTeamSaved: schemaJson(adminTeamSavedSchema), AdminOverviewResponse: schemaJson(adminOverviewResponseSchema), AdminLimitsResponse: schemaJson(adminLimitsResponseSchema), AdminLimitsWriteRequest: schemaJson(adminLimitsWriteRequestSchema), AdminLimitsWriteResponse: schemaJson(adminLimitsWriteResponseSchema),AdminAiDataResponse: schemaJson(adminAiDataResponseSchema), AdminAiConnectionTestResponse: schemaJson(adminAiConnectionTestResponseSchema), AdminSettingsResponse: schemaJson(adminSettingsResponseSchema), AdminSetting: schemaJson(adminSettingSchema), AuditRetentionSetting: schemaJson(auditRetentionSettingSchema), AuditRetentionWriteRequest: schemaJson(auditRetentionWriteRequestSchema), DayRetentionSetting: schemaJson(dayRetentionSettingSchema), DayRetentionWriteRequest: schemaJson(dayRetentionWriteRequestSchema), SettingWriteRequest: schemaJson(settingWriteRequestSchema), AdminRoleRequest: schemaJson(adminRoleRequestSchema), AdminStatusRequest: schemaJson(adminStatusRequestSchema), AdminAccountSaved: schemaJson(adminAccountSavedSchema), ThreadRetentionSetting: schemaJson(threadRetentionSettingSchema), ThreadRetentionWriteRequest: schemaJson(threadRetentionWriteRequestSchema), AdminRecoveryRequest: schemaJson(adminRecoveryRequestSchema), AdminRecoveryLink: schemaJson(adminRecoveryLinkSchema), AdminTransferRequest: schemaJson(adminTransferRequestSchema), AdminUserGrantsResponse: schemaJson(adminUserGrantsResponseSchema), AdminUserGrantsRequest: schemaJson(adminUserGrantsRequestSchema), AdminUserGrantsSaved: schemaJson(adminUserGrantsSavedSchema), AdminInviteRequest: schemaJson(adminInviteRequestSchema), AdminInviteCreated: schemaJson(adminInviteCreatedSchema), AdminInvitesResponse: schemaJson(adminInvitesResponseSchema), SourcesResponse: schemaJson(sourcesResponse), DeleteInvestigationResponse: schemaJson(deleteInvestigationResponseSchema), DeleteViewRequest: schemaJson(deleteViewRequestSchema), DeleteViewResponse: schemaJson(deleteViewResponseSchema), RestoreInvestigationRequest: schemaJson(restoreInvestigationRequestSchema), StatusChangeRequest: schemaJson(statusChangeRequestSchema), StatusChangeResponse: schemaJson(statusChangeResponseSchema), OwnedViewListResponse: schemaJson(ownedViewListResponseSchema), ViewListResponse: schemaJson(viewListResponseSchema) }),
    },
  };
}
