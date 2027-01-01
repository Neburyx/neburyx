import { readTurnStream, type TurnStep } from './turn-stream.js';
import { linkCheckResponseSchema, type LinkCheckRequest, type LinkCheckResponse,
  canCarryInPath,
  coverageResponseSchema,
  draftWriteResponseSchema,
  readRefsResponseSchema,
  renameResponseSchema,
  statusChangeResponseSchema,
  deleteInvestigationResponseSchema,
  deleteViewResponseSchema,
  saveViewResponseSchema,
  namedViewSchema,
  viewListResponseSchema,
  restoreViewResponseSchema,
  degreePreviewSchema,
  edgeDetailSchema,
  edgeRefSegmentOf,
  errorBodySchema,
  errorResponseSchema,
  derivedNeighborsResponseSchema,
  expandResponseSchema,
  pathsResponseSchema,
  investigationListResponseSchema,
  oversightListResponseSchema,
  oversightOpenResponseSchema,
  ownedViewListResponseSchema,
  evidencePackListSchema,
  evidencePackStatusSchema,
  evidencePackSummarySchema,
  investigationResponseSchema,
  aiStatusResponseSchema,
  meResponseSchema,
  localLoginResponseSchema,
  ssoLoginResponseSchema,
  ERROR_TABLE,
  signInFactsSchema,
  openedLinkSchema,
  type OpenedLink,
  type RedeemLinkRequest,
  type LocalLoginRequest, type LocalLoginResponse, type LocalMfaRequest, type SignInFacts, type SsoLoginRequest, type SsoLoginResponse,
  preferencesResponseSchema,
  type PreferencesResponse,
  type PreferencesWriteRequest,
  entityReadResponseSchema,
  type EntityReadResponse,
  openInvestigationResponseSchema,
  pathSegmentOf,
  searchMoreAnswerSchema,
  searchResultSchema,
  sourceProfileSchema,
  adminSourcesResponseSchema, adminAuditResponseSchema, adminUsersResponseSchema, adminTeamMembersResponseSchema, adminTeamsResponseSchema, adminTeamSavedSchema, adminOverviewResponseSchema, adminUserGrantsResponseSchema, adminUserGrantsSavedSchema, adminInviteCreatedSchema,
  adminInvitesResponseSchema, adminAccountSavedSchema, adminRecoveryLinkSchema,
  type AdminInvitesResponse,
  adminLimitsResponseSchema,
  adminLimitsWriteResponseSchema,
  type AdminLimitsWriteRequest,
  type AdminLimitsWriteResponse,
  adminAiConnectionTestResponseSchema, adminAiDataResponseSchema, adminSettingsResponseSchema,
  auditRetentionSettingSchema,
  AUDIT_RETENTION_KEY,
  dayRetentionSettingSchema,
  threadRetentionSettingSchema,
  THREAD_RETENTION_KEY,
  type ThreadRetentionSetting,
  type ThreadRetentionWriteRequest,
  type DayRetentionKey,
  type DayRetentionSetting,
  type DayRetentionWriteRequest,
  type AuditRetentionSetting,
  type AuditRetentionWriteRequest,
  adminSettingSchema,
  type AdminSetting,
  type SettingKey,
  type SettingWriteRequest,
  sourcesResponseSchema,
  sourceTestReportSchema,
  templateListResponseSchema,
  templateRunResponseSchema,
  type TemplateRunRequest,
  type TemplateRunResponse,
  type CoverageRequest,
  type CoverageResponse,
  type DegreePreview,
  type DegreePreviewRequest,
  type PatternPreviewRequest,
  type PatternPreviewResponse,
  patternPreviewResponseSchema,
  type PatternRunRequest,
  type PatternRunResponse,
  patternRunResponseSchema,
  type PatternValidateRequest,
  type ChangePatternRequest,
  type PatternListResponse,
  type SavedPattern,
  type SavedPatternRunRequest,
  type AskAnswer,
  type ChangePasswordRequest,
  type AskContinueRequest,
  type AskQuestionRequest,
  askAnswerSchema,
  assistantTurnAnswerSchema,
  ASSISTANT_EPOCH_HEADER,
  assistantEpochHeaderSchema,
  ASSISTANT_CLEAR_OUTCOME_HEADER,
  ASSISTANT_CLEAR_OUTCOME_UNKNOWN,
  assistantThreadClearResponseSchema,
  assistantChatLookupResponseSchema,
  assistantThreadListResponseSchema,
  type AssistantChatLookupResponse,
  type AssistantThreadListResponse,
  assistantThreadResponseSchema,
  type AssistantTurnAnswer,
  type AssistantThreadClearResponse,
  type AssistantThreadResponse,
  type AssistantTurnRequest,
  type SummaryRequest,
  type SummaryResponse,
  summaryResponseSchema,
  type CopyToNotesRequest,
  type CopyToNotesResponse,
  copyToNotesResponseSchema,
  type AiNotesResponse,
  aiNotesResponseSchema,
  type ScreeningResponse,
  screeningResponseSchema,
  type SavedPatternRunResponse,
  type SavePatternRequest,
  type DeletePatternResponse,
  patternListResponseSchema,
  savedPatternSchema,
  savedPatternRunResponseSchema,
  deletePatternResponseSchema,
  type PatternValidateResponse,
  patternValidateResponseSchema,
  type DraftWriteRequest,
  type DraftWriteResponse,
  createExportResponseSchema,
  exportRecordSchema,
  evidencePackCreatedSchema,
  type EvidencePackCaptureRequest,
  type EvidencePackCreated,
  type CreateExportResponse,
  type ExportRecord,
  type ExportRequest,
  type ReadRefsRequest,
  type RenameResponse,
  type StatusChangeResponse,
  type DeleteInvestigationResponse,
  type DeleteViewResponse,
  type SaveViewRequest,
  type SaveViewResponse,
  type NamedView,
  type OwnedViewListResponse,
  type EvidencePackList,
  type EvidencePackStatus,
  type EvidencePackSummary,
  type ViewListResponse,
  type RestoreViewResponse,
  type ReadRefsResponse,
  type EdgeDetail,
  type EntityLookupRequest,
  type ElementRef,
  type ErrorResponse,
  type ExpandRequest,
  type PathsRequest,
  type PathsResponse,
  type DerivedNeighborsRequest,
  type DerivedNeighborsResponse,
  type ExpandResponse,
  type GraphNode,
  type Investigation,
  type InvestigationListResponse,
  type OversightListResponse,
  type OversightOpenResponse,
  type InvestigationResponse,
  type AiStatusResponse,
  type MeResponse,
  type OpenInvestigationRequest,
  type OpenInvestigationResponse,
  type SearchMoreRequest,
  type SearchMoreAnswer,
  type SearchRequest,
  type SearchResult,
  type SourceProfile,
  type TemplateListResponse,
  type AdminSourcesResponse, type AdminAuditExportRequest, type AdminAuditResponse, type AdminOverviewResponse, type AdminUsersResponse, type AdminTeamsResponse, type AdminTeamMembersResponse, type AdminTeamSaved, type AdminTeamCreateRequest, type AdminTeamRenameRequest, type AdminTeamMemberAddRequest, type AdminAccountSaved, type AdminRecoveryLink, AdminRoleRequest, type AdminStatusRequest, type AdminTransferRequest, AdminUserGrantsRequest, type AdminUserGrantsResponse, type AdminUserGrantsSaved, type AdminInviteRequest, type AdminInviteCreated,
  type AdminLimitsResponse,
  type AdminAiConnectionTestResponse, type AdminAiDataResponse, type AdminSettingsResponse,
  type SourcesResponse,
  type SourceTestReport,
  type EdgeReadRef,
} from '@neburyx/contracts';
import { agentPlanResponseSchema, agentRunCancelResponseSchema, agentRunStartResponseSchema, agentRunStatusResponseSchema, agentRunResultResponseSchema, agentCheckedListResponseSchema, type AgentCheckedListResponse, agentRunContinuationResponseSchema, agentRunDecisionResponseSchema, saveCheckedListResponseSchema, savedCheckedListResponseSchema, type SaveCheckedListResponse, type SavedCheckedListResponse, type AgentRunContinuationResponse, type AgentRunDecisionRequest, type AgentRunDecisionResponse, type AgentPlanResponse, type AgentRunResultResponse, type AgentRunCancelResponse, type AgentRunStartRequest, type AgentRunStartResponse, type AgentRunStatusResponse } from '@neburyx/contracts';
import { lookupDenyResponseSchema, lookupDestinationsResponseSchema, lookupPrepareResponseSchema, lookupSendResponseSchema, type LookupDenyResponse, type LookupDestinationsResponse, type LookupPrepareRequest, type LookupPrepareResponse, type LookupSendResponse } from '@neburyx/contracts';
import type { z } from 'zod';
import { sourcesOfEdge } from '../state/keys.js';
import { noticingMaskFloor } from './floor-notice.js';
import { revealing, type RequestSource, type RevealOf } from './reveal-requests.js';
import { noticingUnavailable } from './unavailable-notice.js';
import { boundedRead } from './read-wait.js';
import { PASSWORD_PATH, sessionGuard, type Holder, type SessionLoss } from './session-guard.js';
import { peopleSignIn } from '../session/identity-mode.js';

export interface FetchInit {
  readonly signal?: AbortSignal;
  readonly method?: 'POST' | 'PUT' | 'DELETE';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Lets the request finish after the page is left; the browser caps the body of such a request. */
  readonly keepalive?: boolean;
  /** The source a request reads, where nothing in it says so and it need not be the one shown; it is not sent. */
  readonly revealSource?: string;
  /** The marker of a reveal that is read ahead of the switch, for this request alone; it is not sent as it is. */
  readonly reveal?: string;
  readonly redirect?: 'error';
}

export type Fetcher = (input: string, init?: FetchInit) => Promise<Response>;

type ServerFailure = ErrorResponse['error'];

export interface ClientFailure {
  readonly code: 'NETWORK_UNAVAILABLE' | 'UNREADABLE_RESPONSE' | 'SCHEMA_MISMATCH' | 'ABORTED' | 'UNEXPECTED_FAILURE' | 'ACCESS_CHANGED' | 'SOURCE_UNCHECKED';
}

export type ApiFailure = ClientFailure | ServerFailure;

/** The page's own finding that a read was made under other access than the answer it belongs to. */
export const ACCESS_CHANGED: ApiFailure = { code: 'ACCESS_CHANGED' };

/** The page's own finding that the record lists the source with nothing to compare its access by. */
export const SOURCE_UNCHECKED: ApiFailure = { code: 'SOURCE_UNCHECKED' };

const CLIENT_FAILURE_CODES: ReadonlySet<string> = new Set<ClientFailure['code']>(['NETWORK_UNAVAILABLE', 'UNREADABLE_RESPONSE', 'SCHEMA_MISMATCH', 'ABORTED', 'UNEXPECTED_FAILURE', 'ACCESS_CHANGED', 'SOURCE_UNCHECKED']);

/** Whether the failure is an answer of the server, which says what it did, and not a failure of the client or the network, after which what the server did is not known. */
export const isServerFailure = (failure: ApiFailure): failure is ServerFailure => !CLIENT_FAILURE_CODES.has(failure.code);

export interface DownloadedFile {
  readonly blob: Blob;
  readonly filename: string;
}

export type ApiResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ApiFailure };

/** A call of the agent's routes: a refusal for an ended session (401) is told apart, since the run view then stops and claims nothing about the run. */
export type AgentCallResult<T> = ApiResult<T> | { readonly ok: false; readonly failure: ApiFailure; readonly sessionEnded: true };

export interface InvestigationPageQuery {
  readonly status?: Investigation['status'];
  /** The caller's deleted investigations that can still be restored; no `status` goes with it. */
  readonly deleted?: boolean;
  readonly sourceId?: string;
  readonly text?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

function investigationPageUrl(query: InvestigationPageQuery, oversight = false): string {
  const parts = [
    ['oversight', oversight ? 'true' : undefined],
    ['limit', query.limit === undefined ? undefined : String(query.limit)],
    ['cursor', query.cursor],
    ['status', query.status],
    ['deleted', query.deleted === true ? 'true' : undefined],
    ['source', query.sourceId],
    ['q', query.text],
  ].flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]));
  return `/v1/investigations${parts.length === 0 ? '' : `?${parts.join('&')}`}`;
}

/** What became of a sign-out: `no-session` and `refused` are the server's answers for a session that is gone and for a proof that is not this session's. */
export type SignOutAnswer = 'ended' | 'no-session' | 'refused' | 'failed';

/** What the audit log page asks for: the days, what narrows the events and where a page starts. */
export interface AdminAuditFilters {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly actorId?: string | undefined;
  readonly action?: string | undefined;
  readonly result?: string | undefined;
  readonly cursor?: string | undefined;
}

export interface ApiClient {
  getMe(signal?: AbortSignal): Promise<ApiResult<MeResponse>>;
  getSignInFacts(signal?: AbortSignal): Promise<ApiResult<SignInFacts>>;
  /** The sign-in facts as the sign-in page asks for them: the answer also gives the proof that the two steps below carry. */
  openSignIn(signal?: AbortSignal): Promise<ApiResult<SignInFacts>>;
  signInWithPassword(body: LocalLoginRequest, signal?: AbortSignal): Promise<ApiResult<LocalLoginResponse>>;
  signInWithCode(body: LocalMfaRequest, signal?: AbortSignal): Promise<ApiResult<null>>;
  /** Asks where to go to sign in at the identity provider; sent with the proof `openSignIn` read. */
  startSingleSignOn(body: SsoLoginRequest, signal?: AbortSignal): Promise<ApiResult<SsoLoginResponse>>;
  /** Opens an invite or recovery link, which uses nothing up. Sent with the proof `openSignIn` read, as is the call that finishes it. */
  openLink(body: { readonly token: string }, signal?: AbortSignal): Promise<ApiResult<OpenedLink>>;
  finishLink(body: Exclude<RedeemLinkRequest, { readonly password?: never; readonly currentPassword?: never }>, signal?: AbortSignal): Promise<ApiResult<null>>;
  signOut(): Promise<SignOutAnswer>;
  /** Changes the password of the person signed in, which ends their other sessions and replaces this one; the proof of the new one is read before it answers. */
  changePassword(body: ChangePasswordRequest): Promise<ApiResult<null>>;
  /** Hears that the session this client signed in with is gone or is another person's. */
  sessionLost(listener: (loss: SessionLoss) => void): () => void;
  getPreferences(signal?: AbortSignal): Promise<ApiResult<PreferencesResponse>>;
  putPreferences(body: PreferencesWriteRequest, signal?: AbortSignal): Promise<ApiResult<PreferencesResponse>>;
  /** Which AI features can be used now; reads no source. */
  getAiStatus(signal?: AbortSignal): Promise<ApiResult<AiStatusResponse>>;
  getAdminSources(cursor: string | undefined, signal?: AbortSignal): Promise<ApiResult<AdminSourcesResponse>>;
  getAdminAudit(filters: AdminAuditFilters, signal?: AbortSignal): Promise<ApiResult<AdminAuditResponse>>;
  /** Has the server make a CSV file of the audit log; the file is read by `downloadExport` under the returned ID. */
  createAuditExport(request: AdminAuditExportRequest, key: string, signal?: AbortSignal): Promise<ApiResult<ExportRecord>>;
  /** The CSV file `createAuditExport` made, which holds events of the trail and nothing read from a source for this call. */
  downloadAuditExport(id: string, signal?: AbortSignal): Promise<ApiResult<DownloadedFile>>;
  getAdminOverview(signal?: AbortSignal): Promise<ApiResult<AdminOverviewResponse>>;
  getAdminUsers(cursor: string | undefined, signal?: AbortSignal): Promise<ApiResult<AdminUsersResponse>>;
  getAdminTeams(cursor: string | undefined, signal?: AbortSignal): Promise<ApiResult<AdminTeamsResponse>>;
  getAdminTeamMembers(teamId: string, cursor: string | undefined, signal?: AbortSignal): Promise<ApiResult<AdminTeamMembersResponse>>;
  postAdminTeam(body: AdminTeamCreateRequest, signal?: AbortSignal): Promise<ApiResult<AdminTeamSaved>>;
  putAdminTeam(teamId: string, body: AdminTeamRenameRequest, signal?: AbortSignal): Promise<ApiResult<AdminTeamSaved>>;
  deleteAdminTeam(teamId: string, version: number, signal?: AbortSignal): Promise<ApiResult<null>>;
  postAdminTeamMember(teamId: string, body: AdminTeamMemberAddRequest, signal?: AbortSignal): Promise<ApiResult<AdminTeamSaved>>;
  deleteAdminTeamMember(teamId: string, userId: string, version: number, signal?: AbortSignal): Promise<ApiResult<null>>;
  /** The limits in force for a source with the newest page of their saved versions; `cursor` asks for the older ones. The answer names the source asked for, or it is a `SCHEMA_MISMATCH`. */
  getAdminLimits(sourceId: string, signal?: AbortSignal, cursor?: string): Promise<ApiResult<AdminLimitsResponse>>;
  putAdminLimits(body: AdminLimitsWriteRequest, signal?: AbortSignal): Promise<ApiResult<AdminLimitsWriteResponse>>;
  getAdminAiData(signal?: AbortSignal): Promise<ApiResult<AdminAiDataResponse>>;
  getAdminSettings(signal?: AbortSignal): Promise<ApiResult<AdminSettingsResponse>>;
  /** Calls each configured model once, at the provider. */
  testAiConnection(signal?: AbortSignal): Promise<ApiResult<AdminAiConnectionTestResponse>>;
  putAdminSetting(key: SettingKey, body: SettingWriteRequest, signal?: AbortSignal): Promise<ApiResult<AdminSetting>>;
  getAdminUserGrants(userId: string, signal?: AbortSignal): Promise<ApiResult<AdminUserGrantsResponse>>;
  /** Makes one invite; the answer alone holds its link. */
  postAdminInvite(body: AdminInviteRequest, signal?: AbortSignal): Promise<ApiResult<AdminInviteCreated>>;
  /** With `issuedBy`, the page and the open count are of that account's invites. */
  getAdminInvites(cursor: string | undefined, signal?: AbortSignal, issuedBy?: string): Promise<ApiResult<AdminInvitesResponse>>;
  /** Takes back one open invite; a 204 says it was. */
  revokeAdminInvite(id: string, signal?: AbortSignal): Promise<ApiResult<null>>;
  putAdminUserGrants(userId: string, body: AdminUserGrantsRequest, signal?: AbortSignal): Promise<ApiResult<AdminUserGrantsSaved>>;
  putAdminUserRole(userId: string, body: AdminRoleRequest, signal?: AbortSignal): Promise<ApiResult<AdminAccountSaved>>;
  postAdminUserDisable(userId: string, body: AdminStatusRequest, signal?: AbortSignal): Promise<ApiResult<AdminAccountSaved>>;
  postAdminUserEnable(userId: string, body: AdminStatusRequest, signal?: AbortSignal): Promise<ApiResult<AdminAccountSaved>>;
  /** Moves the investigations of a disabled account to another; the answer says nothing of how many there were. */
  postAdminUserTransferInvestigations(userId: string, body: AdminTransferRequest, signal?: AbortSignal): Promise<ApiResult<AdminAccountSaved>>;
  /** Makes one recovery link; the answer is the only place it appears. */
  postAdminUserResetPassword(userId: string, signal?: AbortSignal): Promise<ApiResult<AdminRecoveryLink>>;
  postAdminUserResetMfa(userId: string, signal?: AbortSignal): Promise<ApiResult<AdminRecoveryLink>>;
  putAuditRetention(body: AuditRetentionWriteRequest, signal?: AbortSignal): Promise<ApiResult<AuditRetentionSetting>>;
  putDayRetention(key: DayRetentionKey, body: DayRetentionWriteRequest, signal?: AbortSignal): Promise<ApiResult<DayRetentionSetting>>;
  putThreadRetention(body: ThreadRetentionWriteRequest, signal?: AbortSignal): Promise<ApiResult<ThreadRetentionSetting>>;
  getSources(signal?: AbortSignal): Promise<ApiResult<SourcesResponse>>;
  getProfile(sourceId: string, signal?: AbortSignal): Promise<ApiResult<SourceProfile>>;
  /** The built-in templates and the presets of a source, with each template's parameter schema; reads no source. The answer names the source asked for, or it is a `SCHEMA_MISMATCH`. */
  listTemplates(sourceId: string, signal?: AbortSignal): Promise<ApiResult<TemplateListResponse>>;
  /**
   * Runs a preset or a built-in template of a source: the answer is the result (`status: 'ok'`) or the stop of a run that would match more than the source's threshold (`status: 'heavy'`, a typed answer and not an error).
   * `key` is the idempotency key: the same text for a retry of the same attempt, and a new one for a continue (`request.continue`), which is another request.
   */
  runTemplate(id: string, request: TemplateRunRequest, key: string, signal?: AbortSignal): Promise<ApiResult<TemplateRunResponse>>;
  /** Asks whether a pattern definition is acceptable for a source, or what is wrong with it and where; the route reads no source. */
  validatePattern(request: PatternValidateRequest, signal?: AbortSignal): Promise<ApiResult<PatternValidateResponse>>;
  /** A pattern definition in plain words, as the server writes it, or the problems with it; the route reads no source. */
  previewPattern(request: PatternPreviewRequest, signal?: AbortSignal): Promise<ApiResult<PatternPreviewResponse>>;
  /**
   * Runs a pattern definition from an entity: the answer is the result (`status: 'ok'`) or the stop of a run that would match more than the source's threshold (`status: 'heavy'`, a typed answer and not an error).
   * `key` is the idempotency key: a new one for each press, and for a continue (`request.continue`), which is another request.
   */
  runPattern(request: PatternRunRequest, key: string, signal?: AbortSignal): Promise<ApiResult<PatternRunResponse>>;
  /** One page of the saved patterns of a source: the caller's own and the shared ones of other people, each with its creator's name, whether it is the caller's and whether it can run against the current mapping; reads no source. */
  listPatterns(query: { readonly sourceId: string; readonly limit?: number; readonly cursor?: string }, signal?: AbortSignal): Promise<ApiResult<PatternListResponse>>;
  /** Saves a pattern; the answer is the pattern as stored (private, version 1). */
  savePattern(request: SavePatternRequest, signal?: AbortSignal): Promise<ApiResult<SavedPattern>>;
  /** Changes one saved pattern of the caller's own; `expectedVersion` is the version the caller holds, and `visibility` is sent alone. */
  changePattern(id: string, request: ChangePatternRequest, signal?: AbortSignal): Promise<ApiResult<SavedPattern>>;
  /** Deletes one saved pattern of the caller's own; the version is the `If-Match` header and there is no body. */
  deletePattern(id: string, version: number, signal?: AbortSignal): Promise<ApiResult<DeletePatternResponse>>;
  /** Copies a pattern the caller may see into a new private pattern of their own. */
  copyPattern(id: string, signal?: AbortSignal): Promise<ApiResult<SavedPattern>>;
  /** Runs a saved pattern the caller may see: a pattern answer, a template answer or that the pattern cannot run now; `key` is the idempotency key, new for each press and for a continue. */
  runSavedPattern(id: string, request: SavedPatternRunRequest, key: string, signal?: AbortSignal, sourceId?: string): Promise<ApiResult<SavedPatternRunResponse>>;
  /** Asks a question in the source: the server classifies it, runs it through the gate and answers with the result or a refusal. */
  ask(request: AskQuestionRequest, signal?: AbortSignal): Promise<ApiResult<AskAnswer>>;
  /** Reads the next page of an answer that stopped as heavy, with the token that answer carried; the model is not called. */
  askContinue(request: AskContinueRequest, signal?: AbortSignal): Promise<ApiResult<AskAnswer>>;
  /** One turn of the assistant. With `onStep` the client asks for a streamed turn: each step the server reports is handed over in order, then the result is the answer exactly as the JSON route gives it; a server that does not stream answers as before, with no step. */
  /** `onEpoch` hears the count the turn read from its thread (the response header), as soon as the response starts and before any line of a stream. */
  assistantTurn(request: AssistantTurnRequest, signal?: AbortSignal, onStep?: (step: TurnStep) => void, onEpoch?: (epoch: number) => void): Promise<ApiResult<AssistantTurnAnswer>>;
  /** The caller's own thread of an investigation as the kind and end of each turn (no text), and when their previous thread was cleared. */
  assistantThread(investigationId: string, mask: boolean, signal?: AbortSignal): Promise<ApiResult<AssistantThreadResponse>>;
  /** Deletes the caller's own thread of the investigation and the text of the model calls of their runs of it. */
  clearAssistantThread(investigationId: string, signal?: AbortSignal): Promise<ApiResult<AssistantThreadClearResponse>>;
  /** One page of the caller's own chats, newest last question first; `q` keeps the chats whose title or last question holds the text, and `cursor` is the `nextCursor` of the page before. */
  listAssistantThreads(query: { readonly limit?: number; readonly cursor?: string; readonly q?: string }, signal?: AbortSignal): Promise<ApiResult<AssistantThreadListResponse>>;
  /** Which of the investigations named (1 to 100, each once) the caller has a chat for, in the order named; ids only. */
  lookupAssistantChats(investigationIds: readonly string[], signal?: AbortSignal): Promise<ApiResult<AssistantChatLookupResponse>>;
  /** Drafts a cited summary of the elements named by reference; `key` is the idempotency key, the same text for a retry of the same attempt. */
  summarize(request: SummaryRequest, key: string, signal?: AbortSignal): Promise<ApiResult<SummaryResponse>>;
  /** Copies the storable sentences of a summary into the AI notes of the investigation's draft, with the draft's version the caller holds. */
  copyToNotes(investigationId: string, request: CopyToNotesRequest, signal?: AbortSignal): Promise<ApiResult<CopyToNotesResponse>>;
  /** The AI notes stored with the investigation's draft, rebuilt for the person through the gate; `mask` is the masking of the session. */
  readAiNotes(investigationId: string, mask: boolean, signal?: AbortSignal): Promise<ApiResult<AiNotesResponse>>;
  /** One screening result as the person who ran it may read it now: the server reads every element again for them and `mask` is the masking of the session. */
  readScreening(investigationId: string, screeningId: string, mask: boolean, signal?: AbortSignal): Promise<ApiResult<ScreeningResponse>>;
  testSource(sourceId: string, signal?: AbortSignal): Promise<ApiResult<SourceTestReport>>;
  /** One entity of a source, without its neighbors; `mask` asks for the personal-data fields to be masked. */
  /** `access` is what a signed-in person's read was made under, beside the node. */
  getEntity(ref: ElementRef, options?: { readonly mask?: boolean }, signal?: AbortSignal): Promise<ApiResult<GraphNode> & { readonly access?: string }>;
  /** One stored edge of a source with its evidence, by the reference the client holds; `mask` asks for the end titles to be masked. The answer names the edge asked for, or it is refused. */
  getEdge(ref: EdgeReadRef, options?: { readonly mask?: boolean }, signal?: AbortSignal): Promise<ApiResult<EdgeDetail>>;
  /** One entity of a source by a reference or a raw value in a request body, for an ID that a path cannot carry; a raw value of a keyed type is accepted only unmasked. */
  lookupEntity(request: EntityLookupRequest, signal?: AbortSignal): Promise<ApiResult<GraphNode>>;
  /** Opens an entity as an investigation: creates one, or resumes the caller's own for the same case reference. */
  openInvestigation(request: OpenInvestigationRequest, signal?: AbortSignal): Promise<ApiResult<OpenInvestigationResponse>>;
  /** Asks whether a deep link may be opened, before anything is read for it. Only where a sign-in mode is set. */
  verifyLink(request: LinkCheckRequest, signal?: AbortSignal): Promise<ApiResult<LinkCheckResponse>>;
  getInvestigation(id: string, signal?: AbortSignal): Promise<ApiResult<InvestigationResponse>>;
  /** Another person's investigation as an Administrator is shown it, read-only; the server records each call, and answers `NOT_FOUND` for one's own. */
  readOversight(id: string, signal?: AbortSignal): Promise<ApiResult<OversightOpenResponse>>;
  /** Replaces the caller's draft of an investigation when `version` is the draft's version; a stale one is refused as `CONFLICTED_VIEW_VERSION`. */
  saveDraft(id: string, version: number, draft: DraftWriteRequest, options?: { readonly signal?: AbortSignal; readonly keepalive?: boolean }): Promise<ApiResult<DraftWriteResponse>>;
  /** Closes, archives or reopens the caller's investigation when `expectedVersion` is its version; the answer names the investigation asked for. */
  changeInvestigationStatus(id: string, status: Investigation['status'], expectedVersion: number, signal?: AbortSignal): Promise<ApiResult<StatusChangeResponse>>;
  /** Stores a new title for the caller's investigation when `expectedVersion` is its version; the answer names the investigation asked for. */
  renameInvestigation(id: string, title: string, expectedVersion: number, signal?: AbortSignal): Promise<ApiResult<RenameResponse>>;
  /** Asks the server to build an export of the references given; `key` is the idempotency key, the same text for a retry of the same attempt. */
  createExport(investigationId: string, request: ExportRequest, key: string, signal?: AbortSignal): Promise<ApiResult<CreateExportResponse>>;
  /** Asks the server to capture an evidence pack of the references given; `key` is the idempotency key, the same text for a retry of the same attempt. */
  createEvidencePack(investigationId: string, request: EvidencePackCaptureRequest, key: string, signal?: AbortSignal): Promise<ApiResult<EvidencePackCreated>>;
  /** The outside lookup destinations the operator authorized, as the caller's view of one source allows, and whether any is configured. */
  lookupDestinations(sourceId: string, signal?: AbortSignal): Promise<ApiResult<LookupDestinationsResponse>>;
  /** Prepares one outside lookup: what would be sent and where, with the approval that lets one confirmation send exactly that. Nothing leaves. */
  lookupPrepare(request: LookupPrepareRequest, signal?: AbortSignal): Promise<ApiResult<LookupPrepareResponse>>;
  /** Sends one prepared lookup after the person confirmed it. The approval is used up once the server has claimed it, which a refusal before that (running, changed, expired) does not do. */
  lookupSend(approvalToken: string, mask: boolean, signal?: AbortSignal, sourceId?: string): Promise<ApiResult<LookupSendResponse>>;
  /** Declines one prepared lookup, so its approval can no longer send. */
  lookupDeny(approvalToken: string, signal?: AbortSignal): Promise<ApiResult<LookupDenyResponse>>;
  /** The agent's fixed plan: its version, its steps in order and the run limits; absent (404) where the agent is not available. */
  getAgentPlan(signal?: AbortSignal): Promise<AgentCallResult<AgentPlanResponse>>;
  /** Starts a run of the agent on the investigation; `key` is the idempotency key, new for each activation and the same only for a retry of a request whose answer was not kept. */
  startAgentRun(investigationId: string, request: AgentRunStartRequest, key: string, signal?: AbortSignal): Promise<AgentCallResult<AgentRunStartResponse>>;
  /** The status of the caller's own run; every way it is not theirs to see is one NOT_FOUND. */
  getAgentRunStatus(investigationId: string, runId: string, signal?: AbortSignal): Promise<AgentCallResult<AgentRunStatusResponse>>;
  /** The result of the caller's own ended run, every reference authorized again for the viewer now; references and codes, no value and no title. */
  getAgentRunResult(investigationId: string, runId: string, signal?: AbortSignal): Promise<AgentCallResult<AgentRunResultResponse>>;
  /** What the caller's own ended run checked, its figures read again for the viewer now; a run with no record kept answers from its audit events, with no counts. */
  getAgentRunCheckedList(investigationId: string, runId: string, signal?: AbortSignal): Promise<AgentCallResult<AgentCheckedListResponse>>;
  /** Keeps the caller's own ended run's checked list with the investigation, in place of the caller's earlier saved list of it; only the caller's press sends it. */
  saveCheckedList(investigationId: string, runId: string, signal?: AbortSignal): Promise<AgentCallResult<SaveCheckedListResponse>>;
  /** The caller's own saved checked list of the investigation, its figures read again for the viewer now under `mask`. */
  getSavedCheckedList(investigationId: string, mask: boolean, signal?: AbortSignal): Promise<AgentCallResult<SavedCheckedListResponse>>;
  /** Asks the caller's own run to stop. */
  cancelAgentRun(investigationId: string, runId: string, signal?: AbortSignal): Promise<AgentCallResult<AgentRunCancelResponse>>;
  /** The step the caller's own run waits on: the wait's ID, the step, the pattern's label where the pack gives it, its declared cost, the reads and the time left. */
  getAgentRunContinuation(investigationId: string, runId: string, signal?: AbortSignal): Promise<AgentCallResult<AgentRunContinuationResponse>>;
  /** Confirms or declines the wait the description named; accepted means the decision was written, and the status shows the run go on. */
  decideAgentRun(investigationId: string, runId: string, request: AgentRunDecisionRequest, signal?: AbortSignal): Promise<AgentCallResult<AgentRunDecisionResponse>>;
  /** The file of an export, with the name the server gave it. A refusal is the server's own failure. */
  downloadExport(id: string, signal?: AbortSignal, sourceId?: string): Promise<ApiResult<DownloadedFile>>;
  /** Deletes the caller's investigation when `version` is its version; the answer names the investigation asked for and the date until which it can be restored. */
  deleteInvestigation(id: string, version: number, signal?: AbortSignal): Promise<ApiResult<DeleteInvestigationResponse>>;
  /** Restores a deleted investigation of the caller when `expectedVersion` is its version, and answers it as `getInvestigation` does. */
  restoreInvestigation(id: string, expectedVersion: number, signal?: AbortSignal): Promise<ApiResult<InvestigationResponse>>;
  /** Deletes a named view when `version` is the view's version, with a note that is kept with it; a stale version is refused as `CONFLICTED_VIEW_VERSION`. The view cannot be restored. */
  deleteView(id: string, viewId: string, version: number, note: string | null, signal?: AbortSignal): Promise<ApiResult<DeleteViewResponse>>;
  /** Saves the caller's draft as a named view when `draftVersion` is the draft's version; a stale one is refused as `CONFLICTED_VIEW_VERSION`, and a title read at another version of the investigation as `CONFLICT`. */
  saveView(id: string, draftVersion: number, view: SaveViewRequest, signal?: AbortSignal): Promise<ApiResult<SaveViewResponse>>;
  /** One page of the investigation's named views, newest first, from the first page or from a cursor; `count` is the exact number of all of them. */
  listViews(id: string, page: { readonly cursor?: string; readonly limit?: number }, signal?: AbortSignal): Promise<ApiResult<ViewListResponse>>;
  /** Changes the name of a named view when `version` is the view's version; a stale one is refused as `CONFLICTED_VIEW_VERSION`. */
  renameView(id: string, viewId: string, version: number, name: string, signal?: AbortSignal): Promise<ApiResult<NamedView>>;
  /** Copies a named view over the caller's draft when `draftVersion` is the draft's version; a stale one is refused as `CONFLICTED_VIEW_VERSION`. The answer is the draft as it is now. */
  restoreView(id: string, viewId: string, draftVersion: number, signal?: AbortSignal): Promise<ApiResult<RestoreViewResponse>>;
  /** Reads again the items a stored draft names, by reference; the answer names the source asked for and holds nothing of another, or it is refused. */
  /** `reveal` reads with the values under that marker while the switch still says masked. */
  readRefs(request: ReadRefsRequest, signal?: AbortSignal, reveal?: string): Promise<ApiResult<ReadRefsResponse>>;
  /** The caller's most recently edited open investigations, across every source they may read; Postgres only. */
  listInvestigations(limit: number, signal?: AbortSignal): Promise<ApiResult<InvestigationListResponse>>;
  /** One page of the caller's investigations of one status, from the first page or from a cursor; `matching` is the exact number the filters select. */
  listInvestigationPage(query: InvestigationPageQuery, signal?: AbortSignal): Promise<ApiResult<InvestigationListResponse>>;
  /** One page of everyone's investigations on the sources an Administrator holds a grant on; the server records the page. */
  listOversightPage(query: Omit<InvestigationPageQuery, 'deleted'>, signal?: AbortSignal): Promise<ApiResult<OversightListResponse>>;
  /** One page of the named views of all the caller's investigations, newest first; `count` is the exact number of all of them. */
  /** Whether evidence packs can be used now, and the reason when they cannot. */
  evidencePackStatus(signal?: AbortSignal): Promise<ApiResult<EvidencePackStatus>>;
  /** What one stored pack captured and does not hold, after the server checked the caller's access again and the stored file. */
  evidencePackSummary(packId: string, signal?: AbortSignal, sourceId?: string): Promise<ApiResult<EvidencePackSummary>>;
  /** The stored pack file, handed out after the same checks. `sourceId` is the pack's source, where it need not be the one shown. */
  downloadEvidencePack(packId: string, signal?: AbortSignal, sourceId?: string): Promise<ApiResult<DownloadedFile>>;
  /** One page of the evidence packs the caller made, newest first; the first page carries the labelled count. */
  listEvidencePacks(page: { readonly cursor?: string; readonly limit?: number }, signal?: AbortSignal): Promise<ApiResult<EvidencePackList>>;
  listOwnedViews(page: { readonly cursor?: string; readonly limit?: number }, signal?: AbortSignal): Promise<ApiResult<OwnedViewListResponse>>;
  /** The exact matches of a text in one source, and with `typeahead` the entities that start with it; every hit and the answer name the source that was asked, or the answer is refused. */
  searchEntities(request: SearchRequest, signal?: AbortSignal): Promise<ApiResult<SearchResult>>;
  /** The next page of one group of a search, from that group's cursor; the page names the source and the group that were asked, or it is refused. */
  searchMore(request: SearchMoreRequest, signal?: AbortSignal): Promise<ApiResult<SearchMoreAnswer>>;
  /** How many relationships a node has by type and direction, each count with its quality, before anything is loaded; the answer names the node asked for, or it is refused. */
  previewExpansion(request: DegreePreviewRequest, signal?: AbortSignal): Promise<ApiResult<DegreePreview>>;
  /** How many relationships of the loaded entities are not yet retrieved, from the previews the server already holds; it reads no source. */
  graphCoverage(request: CoverageRequest, signal?: AbortSignal): Promise<ApiResult<CoverageResponse>>;
  /** One page of the neighbors of a node for each asked neighbor type; the answer names the node and the source asked for and holds nothing of another source, or it is refused. */
  expandNeighbors(request: ExpandRequest, signal?: AbortSignal): Promise<ApiResult<ExpandResponse>>;
  /** The rule-derived neighbors of a node, one result for each rule of the source whose first type is the node's; the answer names the node and the source asked for and holds nothing of another source, or it is refused. */
  derivedNeighbors(request: DerivedNeighborsRequest, signal?: AbortSignal): Promise<ApiResult<DerivedNeighborsResponse>>;
  /** The shortest paths between two entities of a source, or the stop of a search that would expand more than the source's threshold (`status: 'heavy'`, a typed answer); the answer holds nothing of another source, or it is a `SCHEMA_MISMATCH`. */
  findPaths(request: PathsRequest, signal?: AbortSignal): Promise<ApiResult<PathsResponse>>;
}

/** Whether the reference an answer carries is the one that was asked for: the same text in the path segment, whichever form. */
function sameEdgeRef(left: EdgeReadRef, right: EdgeReadRef): boolean {
  return edgeRefSegmentOf(left) === edgeRefSegmentOf(right);
}

function sameRef(left: ElementRef, right: ElementRef): boolean {
  return left.sourceId === right.sourceId && left.entityType === right.entityType && left.stableId === right.stableId;
}

const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

function wasAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function failed(code: ClientFailure['code']): { readonly ok: false; readonly failure: ClientFailure } {
  return { ok: false, failure: { code } };
}

/** A streamed turn as the client's result: the answer, the failure of the last line (read as the API's own error body is), a broken stream, or a read that was stopped. */
async function settledTurn(response: Response, onStep: (step: TurnStep) => void, signal: AbortSignal | undefined): Promise<ApiResult<AssistantTurnAnswer>> {
  const outcome = await readTurnStream(response.body, onStep, signal);
  if (outcome.kind === 'answer') return { ok: true, value: outcome.answer };
  if (outcome.kind === 'stopped' || wasAborted(signal)) return failed('ABORTED');
  if (outcome.kind === 'error') {
    const typed = errorBodySchema.safeParse({ error: outcome.error });
    return typed.success ? { ok: false, failure: typed.data.error } : failed('SCHEMA_MISMATCH');
  }
  return failed('UNREADABLE_RESPONSE');
}

/** The count of the response header of a turn, when it is a whole number. */
function epochOfHeaders(headers: Headers, onEpoch: (epoch: number) => void): void {
  const value = headers.get(ASSISTANT_EPOCH_HEADER);
  const parsed = value === null ? undefined : assistantEpochHeaderSchema.safeParse(value);
  if (parsed?.success === true) onEpoch(Number(parsed.data));
}

function parseJson(text: string): { readonly parsed: true; readonly value: unknown } | { readonly parsed: false } {
  try {
    return { parsed: true, value: JSON.parse(text) };
  } catch {
    return { parsed: false };
  }
}

/** A body with an `error` key is the API's error envelope, whatever the status it came with. */
function isEnvelope(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'error' in value;
}

/**
 * The failure of an answer with an error status: the server's own error when the body is one the contract types, the API being unreachable for a gateway status or an empty body,
 * a body that could not be read when it is not JSON, and otherwise a request that failed: JSON the contract does not type says nothing more about what went wrong.
 */
function refusalOf(status: number, text: string): { readonly ok: false; readonly failure: ApiFailure } {
  const parsedBody = parseJson(text);
  if (parsedBody.parsed && isEnvelope(parsedBody.value)) {
    const strict = errorResponseSchema.safeParse(parsedBody.value);
    const typed = errorBodySchema.safeParse(parsedBody.value);
    return strict.success && typed.success ? { ok: false, failure: typed.data.error } : failed('UNEXPECTED_FAILURE');
  }
  if (GATEWAY_STATUSES.has(status) || text === '') return failed('NETWORK_UNAVAILABLE');
  return failed(parsedBody.parsed ? 'UNEXPECTED_FAILURE' : 'UNREADABLE_RESPONSE');
}

interface RequestExtras {
  readonly headers?: Readonly<Record<string, string>>;
  readonly keepalive?: boolean;
  /** The browser's cache is not used, so each read reaches the server's checks. */
  readonly noStore?: boolean;
  /** Reads the body of a response that is a stream, in place of reading it as one JSON text. */
  readonly readStream?: (response: Response) => Promise<unknown>;
  /** Hears the headers of a response that came back, before its body is read. */
  readonly onHeaders?: (headers: Headers) => void;
  /** Hears the headers of an answer that is an error, before its body is read. */
  readonly onErrorHeaders?: (headers: Headers) => void;
  readonly revealSource?: string;
  readonly reveal?: string;
}

async function request<T>(fetcher: Fetcher, path: string, schema: z.ZodType<T>, signal: AbortSignal | undefined, method?: 'POST' | 'PUT' | 'DELETE', body?: unknown, extras: RequestExtras = {}): Promise<ApiResult<T>> {
  if (wasAborted(signal)) return failed('ABORTED');
  let text: string;
  let response: Response;
  try {
    response = await fetcher(path, signal === undefined && method === undefined && extras.noStore !== true && extras.headers === undefined && extras.revealSource === undefined && extras.reveal === undefined ? undefined : { ...(extras.revealSource === undefined ? {} : { revealSource: extras.revealSource }), ...(extras.reveal === undefined ? {} : { reveal: extras.reveal }), ...(signal === undefined ? {} : { signal }), ...(extras.noStore === true ? { cache: 'no-store' as const } : {}), ...(method === undefined ? {} : { method }), ...(extras.keepalive === true ? { keepalive: true } : {}), ...(body === undefined ? (extras.headers === undefined ? {} : { headers: extras.headers }) : { headers: { 'content-type': 'application/json', ...extras.headers }, body: JSON.stringify(body) }) });
    if (response.ok) extras.onHeaders?.(response.headers);
    else extras.onErrorHeaders?.(response.headers);
    if (extras.readStream !== undefined && response.ok && (response.headers.get('content-type') ?? '').toLowerCase().startsWith('application/x-ndjson')) return (await extras.readStream(response)) as ApiResult<T>;
    text = await response.text();
  } catch {
    return failed(wasAborted(signal) ? 'ABORTED' : 'NETWORK_UNAVAILABLE');
  }
  if (wasAborted(signal)) return failed('ABORTED');
  if (!response.ok) return refusalOf(response.status, text);
  const parsedBody = parseJson(text);
  if (!parsedBody.parsed) return failed('UNREADABLE_RESPONSE');
  const parsed = schema.safeParse(parsedBody.value);
  return parsed.success ? { ok: true, value: parsed.data } : failed('SCHEMA_MISMATCH');
}

/** A removal made from the version that was shown. Success has no body. */
async function removal(fetcher: Fetcher, path: string, version: number, signal: AbortSignal | undefined): Promise<ApiResult<null>> {
  if (wasAborted(signal)) return failed('ABORTED');
  try {
    const response = await fetcher(path, { method: 'DELETE', redirect: 'error', headers: { 'if-match': `"${version}"` }, ...(signal === undefined ? {} : { signal }) });
    return response.status === 204 ? { ok: true, value: null } : refusalOf(response.status, await response.text());
  } catch {
    return failed(wasAborted(signal) ? 'ABORTED' : 'NETWORK_UNAVAILABLE');
  }
}

const FILENAME = /filename="([^"\\]+)"/;

/** A download is bytes, not JSON, so a refusal is read from the envelope the server sent and a success is the file itself. */
async function download(fetcher: Fetcher, path: string, signal: AbortSignal | undefined, revealSource?: string): Promise<ApiResult<DownloadedFile>> {
  if (wasAborted(signal)) return failed('ABORTED');
  let response: Response;
  let bytes: ArrayBuffer;
  try {
    response = await fetcher(path, signal === undefined && revealSource === undefined ? undefined : { ...(signal === undefined ? {} : { signal }), ...(revealSource === undefined ? {} : { revealSource }) });
    bytes = await response.arrayBuffer();
  } catch {
    return failed(wasAborted(signal) ? 'ABORTED' : 'NETWORK_UNAVAILABLE');
  }
  if (wasAborted(signal)) return failed('ABORTED');
  if (!response.ok) return refusalOf(response.status, new TextDecoder().decode(bytes));
  const filename = FILENAME.exec(response.headers.get('content-disposition') ?? '')?.[1];
  if (filename === undefined) return failed('UNREADABLE_RESPONSE');
  return { ok: true, value: { blob: new Blob([bytes], { type: response.headers.get('content-type') ?? 'application/octet-stream' }), filename } };
}

const PROOF_HEADER = 'x-neburyx-proof';

/** Every request of the client goes through here. The server asks for the proof on whatever changes something and on a few reads, so it is sent on all. */
function proofKeeper(transport: Fetcher) {
  let proof: string | undefined;
  let person: string | undefined;
  let asked = 0;
  let kept = 0;
  return {
    // a request with the proof is not followed elsewhere: the header would go with it
    send: ((input, init) => transport(input, proof === undefined ? init : { ...init, redirect: 'error', headers: { [PROOF_HEADER]: proof, ...init?.headers } })) satisfies Fetcher,
    holder: (): Holder => ({ person, proof }),
    /** Call before asking /v1/me; what it returns keeps that answer's proof and person, unless a later ask was answered first. */
    asking(): (given: string | null, me: MeResponse) => void {
      const turn = ++asked;
      return (given, me) => {
        if (turn < kept) return;
        kept = turn;
        proof = given ?? undefined;
        person = peopleSignIn(me.identityMode) ? me.principal.id : undefined;
      };
    },
  };
}

/** The routes that answer before anyone is known. */
const ASKED_BY_ANYONE = /^\/v1\/(me$|auth\/(?!links\/verify$))/;

/** The requests that wait for the first decision. A request that is stopped while it waits is let go of at once and never goes out. */
function waitingRoom() {
  const waiting = new Set<() => void>();
  let open = false;
  return {
    opened: (): boolean => open,
    openAll(): void {
      open = true;
      for (const go of waiting) go();
      waiting.clear();
    },
    wait(signal: AbortSignal | null | undefined): Promise<void> {
      return new Promise((resolve, reject) => {
        const stopped = (): void => {
          waiting.delete(go);
          reject(new DOMException('the request was stopped', 'AbortError'));
        };
        const go = (): void => {
          signal?.removeEventListener('abort', stopped);
          resolve();
        };
        if (signal?.aborted === true) return stopped();
        signal?.addEventListener('abort', stopped, { once: true });
        waiting.add(go);
      });
    },
  };
}

/** The directory of accounts, and the grants and role of one of them: administration, not a read of any source. */
const ADMIN_USERS_REQUEST = /^\/v1\/admin\/users(?:\/[^/]+\/(?:grants|role|disable|enable|reset-password|reset-mfa))?$/u;

/**
 * When sign-in is required, a current role and source normally release requests held during sign-in. A confirmed Administrator with no grants can also read the empty Administrator source list and the settings.
 * The ordinary routes wait for a role and a source:
 * a signed-out browser, and a person who has not both, ask for no saved work and no data. Where that read is refused, what was kept back is answered with the same refusal. A read that says neither,
 * one that did not arrive among them, releases nothing. Once a person has been found, nothing is kept back again: what ends a session is the server's to say.
 */
function admission(send: Fetcher) {
  const room = waitingRoom();
  /** Why nothing is sent: what the server answered the read of `/v1/me` with. */
  let refusal: 'UNAUTHENTICATED' | 'ACCESS_DENIED' | undefined;
  let someone = false;
  let emptyAdministrator = false;
  /** A person with a role and a source has been found: a grant that goes afterwards is the server's to say. */
  let atWork = false;
  let asked = 0;
  let kept = 0;
  const refused = (code: 'UNAUTHENTICATED' | 'ACCESS_DENIED'): Response => {
    const { status, message, retryable } = ERROR_TABLE[code];
    return new Response(JSON.stringify({ error: { code, message, retryable, traceId: 'not-sent' } }), { status });
  };
  const decided = (turn: number): void => {
    kept = turn;
    room.openAll();
  };
  const fetcher: Fetcher = async (path, init) => {
    if (ASKED_BY_ANYONE.test(path)) return send(path, init);
    if (!room.opened()) await room.wait(init?.signal);
    if (emptyAdministrator && (path === '/v1/admin/overview' || path === '/v1/admin/sources' || path.split('?')[0] === '/v1/admin/audit' || path === '/v1/admin/audit/exports' || (path.startsWith('/v1/exports/') && path.endsWith('/download')) || ADMIN_USERS_REQUEST.test(path.split('?')[0] ?? '') || /^\/v1\/admin\/invites(?:\/[^/]+)?$/u.test(path.split('?')[0] ?? '') || path === '/v1/admin/ai-data' || path === '/v1/admin/ai-data/connection-test' || path === '/v1/admin/settings' || path.startsWith('/v1/admin/settings/'))) return send(path, init);
    return refusal === undefined ? send(path, init) : refused(refusal);
  };
  return {
    fetcher,
    /** Takes note of a read of `/v1/me`; an answer to an older read than one already taken says nothing. */
    hear(read: Promise<ApiResult<MeResponse>>): Promise<ApiResult<MeResponse>> {
      const turn = ++asked;
      void read.then(
        (result) => {
          if (turn < kept) return;
          if (result.ok) {
            someone = true;
            const { principal, identityMode, sources } = result.value;
            const noSource = !atWork && peopleSignIn(identityMode) && sources.length === 0;
            emptyAdministrator = noSource && principal.role === 'administrator';
            refusal = principal.role === null || noSource ? 'ACCESS_DENIED' : undefined;
            atWork ||= refusal === undefined;
            decided(turn);
          } else if (!someone && (result.failure.code === 'UNAUTHENTICATED' || result.failure.code === 'ACCESS_DENIED')) {
            refusal = result.failure.code;
            decided(turn);
          }
        },
        () => undefined,
      );
      return read;
    },
  };
}

/** Where nobody signs in, or the page does not say that somebody does, every request goes out as it is made. */
const openToAll = (send: Fetcher) => ({ fetcher: send, hear: (read: Promise<ApiResult<MeResponse>>): Promise<ApiResult<MeResponse>> => read });

async function meRequest(fetcher: Fetcher, keep: (given: string | null, me: MeResponse) => void, signal: AbortSignal | undefined): Promise<ApiResult<MeResponse>> {
  let given: string | null = null;
  const result = await request(fetcher, '/v1/me', meResponseSchema, signal, undefined, undefined, { onHeaders: (headers) => (given = headers.get(PROOF_HEADER)) });
  // an answer that was cancelled or could not be read says nothing about the session
  if (result.ok) keep(given, result.value);
  return result;
}

const SESSION_ENDED_STATUS = 401;

/** `keepalive`: the page is being left as this is sent. */
async function signOutRequest(fetcher: Fetcher, keepalive = false): Promise<SignOutAnswer> {
  try {
    const response = await fetcher('/v1/auth/logout', { method: 'POST', ...(keepalive ? { keepalive } : {}) });
    if (response.status === 204) return 'ended';
    const { failure } = refusalOf(response.status, await response.text());
    return failure.code === 'UNAUTHENTICATED' ? 'no-session' : failure.code === 'ACCESS_DENIED' ? 'refused' : 'failed';
  } catch {
    return 'failed';
  }
}

/** A change waits for a place to hash, then checks one password and hashes another. */
const PASSWORD_WAIT_MS = 30_000;

async function passwordRequest(fetcher: Fetcher, body: ChangePasswordRequest, signal: AbortSignal): Promise<ApiResult<null>> {
  try {
    const response = await fetcher(PASSWORD_PATH, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    return response.status === 204 ? { ok: true, value: null } : refusalOf(response.status, await response.text());
  } catch {
    return failed(wasAborted(signal) ? 'ABORTED' : 'NETWORK_UNAVAILABLE');
  }
}

const ACCOUNT_LINK = '/v1/auth/local/links/redeem';

/**
 * The requests made before there is a session: the facts give the proof of the browser's pre-session cookie, which both steps send back. None of them is
 * followed elsewhere, since the two steps carry what a person typed, and none waits without end.
 */
function preSessionRequests(send: Fetcher) {
  const fetcher: Fetcher = (path, init) => send(path, { ...init, redirect: 'error' });
  let proof: string | undefined;
  let asked = 0;
  let kept = 0;
  const proved = (): RequestExtras => ({ headers: proof === undefined ? {} : { [PROOF_HEADER]: proof } });
  /** A step that answers 204 where it did what was asked. */
  const done = (path: string, body: unknown, signal: AbortSignal | undefined): Promise<ApiResult<null>> =>
    boundedRead(async (own) => {
      try {
        const response = await fetcher(path, { method: 'POST', headers: { 'content-type': 'application/json', ...proved().headers }, body: JSON.stringify(body), signal: own });
        return response.status === 204 ? { ok: true, value: null } : refusalOf(response.status, await response.text());
      } catch {
        return failed(wasAborted(own) ? 'ABORTED' : 'NETWORK_UNAVAILABLE');
      }
    }, signal);
  return {
    open: async (signal: AbortSignal | undefined): Promise<ApiResult<SignInFacts>> => {
      const turn = ++asked;
      let given: string | null = null;
      const result = await boundedRead((own) => request(fetcher, '/v1/auth/sign-in', signInFactsSchema, own, undefined, undefined, { headers: { 'x-neburyx-proof-request': '1' }, onHeaders: (headers) => (given = headers.get(PROOF_HEADER)) }), signal);
      if (result.ok && turn > kept) {
        kept = turn;
        proof = given ?? undefined;
      }
      // without the proof neither step could be answered, so nothing typed is sent
      return result.ok && peopleSignIn(result.value.identityMode) && given === null ? failed('UNEXPECTED_FAILURE') : result;
    },
    password: (body: LocalLoginRequest, signal: AbortSignal | undefined): Promise<ApiResult<LocalLoginResponse>> => boundedRead((own) => request(fetcher, '/v1/auth/local/login', localLoginResponseSchema, own, 'POST', body, proved()), signal),
    provider: (body: SsoLoginRequest, signal: AbortSignal | undefined): Promise<ApiResult<SsoLoginResponse>> => boundedRead((own) => request(fetcher, '/v1/auth/oidc/login', ssoLoginResponseSchema, own, 'POST', body, proved()), signal),
    code: (body: LocalMfaRequest, signal: AbortSignal | undefined): Promise<ApiResult<null>> => done('/v1/auth/local/mfa', body, signal),
    openLink: (body: { readonly token: string }, signal: AbortSignal | undefined): Promise<ApiResult<OpenedLink>> => boundedRead((own) => request(fetcher, ACCOUNT_LINK, openedLinkSchema, own, 'POST', body, proved()), signal),
    finishLink: (body: Exclude<RedeemLinkRequest, { readonly password?: never; readonly currentPassword?: never }>, signal: AbortSignal | undefined): Promise<ApiResult<null>> => done(ACCOUNT_LINK, body, signal),
  };
}

const agentRunsPath = (investigationId: string): string => `/v1/agent/investigations/${encodeURIComponent(investigationId)}/runs`;

/** Runs one call of the agent's routes and tells a 401 apart, which the shared reading of a refusal does not. */
async function agentCall<T>(fetcher: Fetcher, call: (tracked: Fetcher) => Promise<ApiResult<T>>): Promise<AgentCallResult<T>> {
  let status: number | undefined;
  const result = await call(async (input, init) => {
    const response = await fetcher(input, init);
    status = response.status;
    return response;
  });
  return !result.ok && status === SESSION_ENDED_STATUS ? { ok: false, failure: result.failure, sessionEnded: true } : result;
}

export interface ApiClientOptions {
  /** The page says that people sign in here, so the client keeps everything back until it knows who is there. */
  readonly signInRequired?: boolean;
  /** Told the source when the server answers under the policy's masking floor for one. */
  readonly onMaskFloor?: (sourceId: string) => void;
  /** Told what a request reads when it is answered that the source is unavailable. */
  readonly onSourceUnavailable?: (source: RequestSource | undefined) => void;
  /** Says which sources the person turned masking off on. */
  readonly reveal?: RevealOf;
}

/** The node of an entity answer without the access it was read under, which is no part of the node and is never sent back. */
function nodeOnly(result: ApiResult<EntityReadResponse>): ApiResult<GraphNode> & { readonly access?: string } {
  if (!result.ok) return result;
  const { access, ...node } = result.value;
  return { ...result, value: node, ...(access === undefined ? {} : { access }) };
}

export function createApiClient(transport: Fetcher = (input, init) => fetch(input, init), { signInRequired = false, onMaskFloor, onSourceUnavailable, reveal }: ApiClientOptions = {}): ApiClient {
  const proof = proofKeeper(noticingUnavailable(noticingMaskFloor(revealing(transport, reveal, signInRequired), onMaskFloor), onSourceUnavailable));
  // the guard is inside the hold: who the person is, is read when a request is sent, not while it waits
  const readMe = async (): Promise<'ok' | 'none' | 'unknown'> => {
    const keep = proof.asking();
    const me = await boundedRead((own) => meRequest(proof.send, keep, own), undefined);
    return me.ok ? 'ok' : me.failure.code === 'UNAUTHENTICATED' ? 'none' : 'unknown';
  };
  const guard = sessionGuard({
    send: proof.send,
    holder: proof.holder,
    readMe,
    signOut: () => signOutRequest(proof.send, true),
  });
  const gate = signInRequired ? admission(guard.fetcher) : openToAll(guard.fetcher);
  const fetcher = gate.fetcher;
  const preSession = preSessionRequests(fetcher);
  return {
    getMe: (signal) => {
      const keep = proof.asking();
      return gate.hear(boundedRead((own) => meRequest(fetcher, keep, own), signal));
    },
    getSignInFacts: (signal) => request(fetcher, '/v1/auth/sign-in', signInFactsSchema, signal),
    signOut: () => guard.signingOut(() => signOutRequest(fetcher), (answer) => answer === 'ended'),
    changePassword: (body) =>
      guard.replacing(async () => {
        const result = await boundedRead((own) => passwordRequest(fetcher, body, own), undefined, PASSWORD_WAIT_MS);
        // the proof of the session that replaced this one, before anything else needs it
        if (result.ok) await readMe();
        return result;
      }),
    openSignIn: preSession.open,
    signInWithPassword: preSession.password,
    signInWithCode: preSession.code,
    startSingleSignOn: preSession.provider,
    openLink: preSession.openLink,
    finishLink: preSession.finishLink,
    sessionLost: guard.lost,
    getPreferences: (signal) => request(fetcher, '/v1/me/preferences', preferencesResponseSchema, signal),
    putPreferences: (body, signal) => request(fetcher, '/v1/me/preferences', preferencesResponseSchema, signal, 'PUT', body),
    getAiStatus: (signal) => request(fetcher, '/v1/ai/status', aiStatusResponseSchema, signal),
    getAdminSources: (cursor, signal) => request(fetcher, cursor === undefined ? '/v1/admin/sources' : `/v1/admin/sources?cursor=${encodeURIComponent(cursor)}`, adminSourcesResponseSchema, signal),
    getAdminTeams: (cursor, signal) => request(fetcher, cursor === undefined ? '/v1/admin/teams' : `/v1/admin/teams?cursor=${encodeURIComponent(cursor)}`, adminTeamsResponseSchema, signal),
    getAdminTeamMembers: (teamId, cursor, signal) => request(fetcher, `/v1/admin/teams/${encodeURIComponent(teamId)}/members${cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`}`, adminTeamMembersResponseSchema, signal, undefined, undefined, { noStore: true }),
    postAdminTeam: (body, signal) => request(fetcher, '/v1/admin/teams', adminTeamSavedSchema, signal, 'POST', body),
    putAdminTeam: (teamId, body, signal) => request(fetcher, `/v1/admin/teams/${encodeURIComponent(teamId)}`, adminTeamSavedSchema, signal, 'PUT', body),
    deleteAdminTeam: (teamId, version, signal) => removal(fetcher, `/v1/admin/teams/${encodeURIComponent(teamId)}`, version, signal),
    postAdminTeamMember: (teamId, body, signal) => request(fetcher, `/v1/admin/teams/${encodeURIComponent(teamId)}/members`, adminTeamSavedSchema, signal, 'POST', body),
    deleteAdminTeamMember: (teamId, userId, version, signal) => removal(fetcher, `/v1/admin/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`, version, signal),
    getAdminUsers: (cursor, signal) => request(fetcher, cursor === undefined ? '/v1/admin/users' : `/v1/admin/users?cursor=${encodeURIComponent(cursor)}`, adminUsersResponseSchema, signal),
    postAdminInvite: (body, signal) => request(fetcher, '/v1/admin/users', adminInviteCreatedSchema, signal, 'POST', body, { noStore: true }),
    getAdminInvites: (cursor, signal, issuedBy) => {
      const query = new URLSearchParams({ ...(cursor === undefined ? {} : { cursor }), ...(issuedBy === undefined ? {} : { issuedBy }) }).toString();
      return request(fetcher, query === '' ? '/v1/admin/invites' : `/v1/admin/invites?${query}`, adminInvitesResponseSchema, signal, undefined, undefined, { noStore: true });
    },
    revokeAdminInvite: async (id, signal) => {
      try {
        const response = await fetcher(`/v1/admin/invites/${encodeURIComponent(id)}`, { method: 'DELETE', redirect: 'error', ...(signal === undefined ? {} : { signal }) });
        return response.status === 204 ? { ok: true, value: null } : refusalOf(response.status, await response.text());
      } catch {
        return failed(wasAborted(signal) ? 'ABORTED' : 'NETWORK_UNAVAILABLE');
      }
    },
    getAdminUserGrants: (userId, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/grants`, adminUserGrantsResponseSchema, signal, undefined, undefined, { noStore: true }),
    putAdminUserGrants: (userId, body, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/grants`, adminUserGrantsSavedSchema, signal, 'PUT', body),
    putAdminUserRole: (userId, body, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/role`, adminAccountSavedSchema, signal, 'PUT', body),
    postAdminUserDisable: (userId, body, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/disable`, adminAccountSavedSchema, signal, 'POST', body),
    postAdminUserEnable: (userId, body, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/enable`, adminAccountSavedSchema, signal, 'POST', body),
    postAdminUserTransferInvestigations: (userId, body, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/transfer-investigations`, adminAccountSavedSchema, signal, 'POST', body),
    postAdminUserResetPassword: (userId, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/reset-password`, adminRecoveryLinkSchema, signal, 'POST', {}, { noStore: true }),
    postAdminUserResetMfa: (userId, signal) => request(fetcher, `/v1/admin/users/${encodeURIComponent(userId)}/reset-mfa`, adminRecoveryLinkSchema, signal, 'POST', {}, { noStore: true }),
    getAdminAudit: (filters, signal) => {
      const asked = Object.entries(filters).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]));
      return request(fetcher, asked.length === 0 ? '/v1/admin/audit' : `/v1/admin/audit?${asked.join('&')}`, adminAuditResponseSchema, signal);
    },
    getAdminLimits: async (sourceId, signal, cursor) => {
      const older = cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const result = await request(fetcher, `/v1/admin/policies/limits?sourceId=${encodeURIComponent(sourceId)}${older}`, adminLimitsResponseSchema, signal);
      return result.ok && result.value.sourceId !== sourceId ? failed('SCHEMA_MISMATCH') : result;
    },
    putAdminLimits: async (body, signal) => {
      const result = await request(fetcher, '/v1/admin/policies/limits', adminLimitsWriteResponseSchema, signal, 'PUT', body);
      return result.ok && result.value.sourceId !== body.sourceId ? failed('SCHEMA_MISMATCH') : result;
    },
    getAdminAiData: (signal) => request(fetcher, '/v1/admin/ai-data', adminAiDataResponseSchema, signal),
    testAiConnection: (signal) => request(fetcher, '/v1/admin/ai-data/connection-test', adminAiConnectionTestResponseSchema, signal, 'POST'),
    getAdminOverview: (signal) => request(fetcher, '/v1/admin/overview', adminOverviewResponseSchema, signal),
    getAdminSettings: (signal) => request(fetcher, '/v1/admin/settings', adminSettingsResponseSchema, signal),
    putAdminSetting: (key, body, signal) => request(fetcher, `/v1/admin/settings/${encodeURIComponent(key)}`, adminSettingSchema, signal, 'PUT', body),
    putAuditRetention: (body, signal) => request(fetcher, `/v1/admin/settings/${AUDIT_RETENTION_KEY}`, auditRetentionSettingSchema, signal, 'PUT', body),
    putDayRetention: (key, body, signal) => request(fetcher, `/v1/admin/settings/${key}`, dayRetentionSettingSchema, signal, 'PUT', body),
    putThreadRetention: (body, signal) => request(fetcher, `/v1/admin/settings/${THREAD_RETENTION_KEY}`, threadRetentionSettingSchema, signal, 'PUT', body),
    getSources: (signal) => request(fetcher, '/v1/sources', sourcesResponseSchema, signal),
    getProfile: (sourceId, signal) => request(fetcher, `/v1/sources/${encodeURIComponent(sourceId)}/profile`, sourceProfileSchema, signal),
    listTemplates: async (sourceId, signal) => {
      const result = await request(fetcher, `/v1/templates?sourceId=${encodeURIComponent(sourceId)}`, templateListResponseSchema, signal);
      return result.ok && result.value.sourceId !== sourceId ? failed('SCHEMA_MISMATCH') : result;
    },
    previewPattern: (body, signal) => request(fetcher, '/v1/patterns/preview', patternPreviewResponseSchema, signal, 'POST', body),
    runPattern: (body, key, signal) => request(fetcher, '/v1/patterns/run', patternRunResponseSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } }),
    validatePattern: (body, signal) => request(fetcher, '/v1/patterns/validate', patternValidateResponseSchema, signal, 'POST', body),
    listPatterns: (query, signal) => {
      const parts = [['sourceId', query.sourceId], ['limit', query.limit === undefined ? undefined : String(query.limit)], ['cursor', query.cursor]].flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]));
      return request(fetcher, `/v1/patterns?${parts.join('&')}`, patternListResponseSchema, signal);
    },
    savePattern: (body, signal) => request(fetcher, '/v1/patterns', savedPatternSchema, signal, 'POST', body),
    changePattern: (id, body, signal) => request(fetcher, `/v1/patterns/${encodeURIComponent(id)}`, savedPatternSchema, signal, 'PUT', body),
    deletePattern: (id, version, signal) => request(fetcher, `/v1/patterns/${encodeURIComponent(id)}`, deletePatternResponseSchema, signal, 'DELETE', undefined, { headers: { 'if-match': `"${version}"` } }),
    copyPattern: (id, signal) => request(fetcher, `/v1/patterns/${encodeURIComponent(id)}/copy`, savedPatternSchema, signal, 'POST'),
    ask: (body, signal) => request(fetcher, '/v1/ask', askAnswerSchema, signal, 'POST', body),
    askContinue: (body, signal) => request(fetcher, '/v1/ask/continue', askAnswerSchema, signal, 'POST', body),
    assistantTurn: (body, signal, onStep, onEpoch) =>
      request(fetcher, '/v1/assistant/turns', assistantTurnAnswerSchema, signal, 'POST', body, {
        ...(onStep === undefined ? {} : { headers: { accept: 'application/x-ndjson' }, readStream: (response: Response) => settledTurn(response, onStep, signal) }),
        ...(onEpoch === undefined ? {} : { onHeaders: (headers: Headers) => epochOfHeaders(headers, onEpoch) }),
      }),
    clearAssistantThread: async (investigationId, signal) => {
      let unknown = false;
      const result = await request(fetcher, `/v1/assistant/investigations/${encodeURIComponent(investigationId)}/thread/clear`, assistantThreadClearResponseSchema, signal, 'POST', {}, { onErrorHeaders: (headers) => void (unknown = headers.get(ASSISTANT_CLEAR_OUTCOME_HEADER) === ASSISTANT_CLEAR_OUTCOME_UNKNOWN) });
      // an error that says the commit may have happened is a failure after which what the server did is not known, like a lost response
      return !result.ok && unknown ? failed('UNEXPECTED_FAILURE') : result;
    },
    listAssistantThreads: (query, signal) => {
      const parameters = new URLSearchParams();
      if (query.limit !== undefined) parameters.set('limit', String(query.limit));
      if (query.cursor !== undefined) parameters.set('cursor', query.cursor);
      if (query.q !== undefined) parameters.set('q', query.q);
      const text = parameters.toString();
      return request(fetcher, `/v1/assistant/threads${text === '' ? '' : `?${text}`}`, assistantThreadListResponseSchema, signal);
    },
    lookupAssistantChats: (investigationIds, signal) => request(fetcher, '/v1/assistant/threads/lookup', assistantChatLookupResponseSchema, signal, 'POST', { investigationIds }),
    assistantThread: (investigationId, mask, signal) => request(fetcher, `/v1/assistant/investigations/${encodeURIComponent(investigationId)}/thread${mask ? '?mask=true' : ''}`, assistantThreadResponseSchema, signal),
    copyToNotes: (investigationId, body, signal) => request(fetcher, `/v1/investigations/${encodeURIComponent(investigationId)}/draft/ai-notes`, copyToNotesResponseSchema, signal, 'POST', body),
    readAiNotes: (investigationId, mask, signal) => request(fetcher, `/v1/investigations/${encodeURIComponent(investigationId)}/draft/ai-notes?mask=${mask ? 'true' : 'false'}`, aiNotesResponseSchema, signal),
    readScreening: (investigationId, screeningId, mask, signal) => request(fetcher, `/v1/investigations/${encodeURIComponent(investigationId)}/screenings/${encodeURIComponent(screeningId)}${mask ? '?mask=true' : ''}`, screeningResponseSchema, signal, undefined, undefined, { noStore: true }),
    summarize: (body, key, signal) => request(fetcher, '/v1/summary', summaryResponseSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } }),
    runSavedPattern: (id, body, key, signal, sourceId) => request(fetcher, `/v1/patterns/${encodeURIComponent(id)}/run`, savedPatternRunResponseSchema, signal, 'POST', body, { headers: { 'idempotency-key': key }, ...(sourceId === undefined ? {} : { revealSource: sourceId }) }),
    runTemplate: (id, body, key, signal) => request(fetcher, `/v1/templates/${encodeURIComponent(id)}/run`, templateRunResponseSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } }),
    testSource: async (sourceId, signal) => {
      const result = await request(fetcher, `/v1/sources/${encodeURIComponent(sourceId)}/test`, sourceTestReportSchema, signal, 'POST');
      return result.ok && result.value.sourceId !== sourceId ? failed('SCHEMA_MISMATCH') : result;
    },
    getEdge: async (ref, options, signal) => {
      const result = await request(fetcher, `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(ref))}${options?.mask === true ? '?mask=true' : ''}`, edgeDetailSchema, signal);
      return result.ok && !sameEdgeRef(result.value.ref, ref) ? failed('SCHEMA_MISMATCH') : result;
    },
    lookupEntity: async (lookup, signal) => {
      const result = nodeOnly(await request(fetcher, '/v1/entities/lookup', entityReadResponseSchema, signal, 'POST', lookup));
      if (!result.ok) return result;
      const asked = 'ref' in lookup ? lookup.ref : lookup.value;
      const exact = 'ref' in lookup ? result.value.ref.stableId === lookup.ref.stableId : true;
      return result.value.ref.sourceId !== lookup.sourceId || result.value.ref.entityType !== asked.entityType || !exact ? failed('SCHEMA_MISMATCH') : result;
    },
    getEntity: async (ref, options, signal) => {
      if (!canCarryInPath(ref.stableId) || !canCarryInPath(ref.entityType)) {
        const result = nodeOnly(await request(fetcher, '/v1/entities/lookup', entityReadResponseSchema, signal, 'POST', { sourceId: ref.sourceId, ...(options?.mask === true ? { mask: true } : {}), ref: { entityType: ref.entityType, stableId: ref.stableId } }));
        return result.ok && !sameRef(result.value.ref, ref) ? failed('SCHEMA_MISMATCH') : result;
      }
      const path = `/v1/entities/${encodeURIComponent(ref.sourceId)}/${encodeURIComponent(pathSegmentOf(ref.entityType))}/${encodeURIComponent(pathSegmentOf(ref.stableId))}${options?.mask === true ? '?mask=true' : ''}`;
      const result = nodeOnly(await request(fetcher, path, entityReadResponseSchema, signal));
      return result.ok && !sameRef(result.value.ref, ref) ? failed('SCHEMA_MISMATCH') : result;
    },
    verifyLink: (body, signal) => request(fetcher, '/v1/auth/links/verify', linkCheckResponseSchema, signal, 'POST', body),
    openInvestigation: async (open, signal) => {
      const result = await request(fetcher, '/v1/investigations', openInvestigationResponseSchema, signal, 'POST', open);
      if (!result.ok) return result;
      const { investigation } = result.value;
      const startsAt = investigation.startingEntity;
      // a request that named the entity by a reference is answered with that same reference; one that named it by a raw value is answered with the canonical reference of the same source and entity type
      // none is answered only where no node is either: a person something is hidden from, reusing an investigation whose source changed
      const named = startsAt === null ? !('entity' in result.value) : startsAt.entityType === open.entity.entityType && ('stableId' in open.entity ? startsAt.stableId === open.entity.stableId : true);
      const sameEntity = (node: ElementRef): boolean => node.sourceId === open.entity.sourceId && node.entityType === open.entity.entityType && ('stableId' in open.entity ? node.stableId === open.entity.stableId : startsAt !== null && node.stableId === startsAt.stableId);
      return investigation.sourceId !== open.sourceId || !named || ('entity' in result.value && !sameEntity(result.value.entity.ref)) ? failed('SCHEMA_MISMATCH') : result;
    },
    searchEntities: async (search, signal) => {
      const result = await request(fetcher, '/v1/search/entities', searchResultSchema, signal, 'POST', search);
      if (!result.ok) return result;
      const hits = [...result.value.exact, ...(result.value.startsWith?.nodes ?? [])];
      return result.value.sourceId !== search.sourceId || hits.some((node) => node.ref.sourceId !== search.sourceId) ? failed('SCHEMA_MISMATCH') : result;
    },
    searchMore: async (more, signal) => {
      const result = await request(fetcher, '/v1/search/entities/more', searchMoreAnswerSchema, signal, 'POST', more);
      if (!result.ok) return result;
      const page = result.value;
      const refs = page.group === 'exact' || page.group === 'startsWith' ? page.nodes.map((node) => node.ref.sourceId) : page.group === 'related' ? page.hits.map((hit) => hit.node.ref.sourceId) : page.hits.flatMap((hit) => ('supports' in hit ? [hit.supports.sourceId] : [hit.aggregate.from.sourceId, hit.aggregate.to.sourceId]));
      return page.sourceId !== more.sourceId || page.group !== more.group || refs.some((sourceId) => sourceId !== more.sourceId) ? failed('SCHEMA_MISMATCH') : result;
    },
    previewExpansion: async (preview, signal) => {
      const result = await request(fetcher, '/v1/graph/preview-expansion', degreePreviewSchema, signal, 'POST', preview);
      return result.ok && !sameRef(result.value.ref, { sourceId: preview.sourceId, ...preview.ref }) ? failed('SCHEMA_MISMATCH') : result;
    },
    graphCoverage: (coverage, signal) => request(fetcher, '/v1/graph/coverage', coverageResponseSchema, signal, 'POST', coverage),
    expandNeighbors: async (expansion, signal) => {
      const result = await request(fetcher, '/v1/graph/expand', expandResponseSchema, signal, 'POST', expansion);
      if (!result.ok) return result;
      const answer = result.value;
      const named = [...answer.nodes.flatMap((node) => [node.ref.sourceId]), ...answer.edges.flatMap((edge) => sourcesOfEdge(edge))];
      const asked = expansion.neighborTypes;
      const sameTypes = answer.pages.length === asked.length && answer.pages.every((page, index) => page.neighborType === asked[index]);
      return !sameRef(answer.ref, { sourceId: expansion.sourceId, ...expansion.ref }) || named.some((sourceId) => sourceId !== expansion.sourceId) || !sameTypes ? failed('SCHEMA_MISMATCH') : result;
    },
    findPaths: async (search, signal) => {
      const result = await request(fetcher, '/v1/graph/paths', pathsResponseSchema, signal, 'POST', search);
      if (!result.ok || result.value.status === 'heavy') return result;
      const answer = result.value;
      const named = [...answer.nodes.map((node) => node.ref.sourceId), ...answer.edges.flatMap((edge) => sourcesOfEdge(edge)), ...answer.paths.flatMap((path) => path.steps.flatMap((step) => [step.from.sourceId, step.to.sourceId]))];
      return named.some((sourceId) => sourceId !== search.sourceId) ? failed('SCHEMA_MISMATCH') : result;
    },
    derivedNeighbors: async (derived, signal) => {
      const result = await request(fetcher, '/v1/graph/derived-neighbors', derivedNeighborsResponseSchema, signal, 'POST', derived);
      if (!result.ok) return result;
      const answer = result.value;
      const named = answer.results.flatMap((entry) => [...entry.nodes.map((node) => node.ref.sourceId), ...entry.edges.flatMap((edge) => sourcesOfEdge(edge))]);
      return !sameRef(answer.ref, { sourceId: derived.sourceId, ...derived.ref }) || named.some((sourceId) => sourceId !== derived.sourceId) ? failed('SCHEMA_MISMATCH') : result;
    },
    listInvestigationPage: (query, signal) => request(fetcher, investigationPageUrl(query), investigationListResponseSchema, signal),
    listOversightPage: (query, signal) => request(fetcher, investigationPageUrl(query, true), oversightListResponseSchema, signal),
    evidencePackStatus: (signal) => request(fetcher, '/v1/evidence-packs/status', evidencePackStatusSchema, signal),
    evidencePackSummary: (packId, signal, sourceId) => request(fetcher, `/v1/evidence-packs/${encodeURIComponent(packId)}`, evidencePackSummarySchema, signal, undefined, undefined, sourceId === undefined ? {} : { revealSource: sourceId }),
    downloadEvidencePack: (packId, signal, sourceId) => download(fetcher, `/v1/evidence-packs/${encodeURIComponent(packId)}/download`, signal, sourceId),
    listEvidencePacks: (page, signal) => {
      const query = [...(page.limit === undefined ? [] : [`limit=${page.limit}`]), ...(page.cursor === undefined ? [] : [`cursor=${encodeURIComponent(page.cursor)}`])].join('&');
      return request(fetcher, `/v1/evidence-packs${query === '' ? '' : `?${query}`}`, evidencePackListSchema, signal);
    },
    listOwnedViews: (page, signal) => {
      const query = [...(page.limit === undefined ? [] : [`limit=${page.limit}`]), ...(page.cursor === undefined ? [] : [`cursor=${encodeURIComponent(page.cursor)}`])].join('&');
      return request(fetcher, `/v1/views${query === '' ? '' : `?${query}`}`, ownedViewListResponseSchema, signal);
    },
    listInvestigations: (limit, signal) => request(fetcher, `/v1/investigations?limit=${limit}&sort=lastEdited`, investigationListResponseSchema, signal),
    saveDraft: async (id, version, draft, options) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/draft`, draftWriteResponseSchema, options?.signal, 'PUT', draft, { headers: { 'if-match': `"${version}"` }, ...(options?.keepalive === true ? { keepalive: true } : {}) });
      return result.ok && result.value.notes !== draft.notes ? failed('SCHEMA_MISMATCH') : result;
    },
    changeInvestigationStatus: async (id, status, expectedVersion, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/status`, statusChangeResponseSchema, signal, 'POST', { status, expectedVersion });
      return result.ok && (result.value.investigation.id !== id || result.value.investigation.status !== status) ? failed('SCHEMA_MISMATCH') : result;
    },
    renameInvestigation: async (id, title, expectedVersion, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}`, renameResponseSchema, signal, 'PUT', { title, expectedVersion });
      return result.ok && result.value.investigation.id !== id ? failed('SCHEMA_MISMATCH') : result;
    },
    createAuditExport: async (body, key, signal) => {
      const result = await request(fetcher, '/v1/admin/audit/exports', exportRecordSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } });
      return result.ok && result.value.status !== 'ready' ? failed('SCHEMA_MISMATCH') : result;
    },
    downloadAuditExport: (id, signal) => download(fetcher, `/v1/exports/${encodeURIComponent(id)}/download`, signal),
    createExport: async (investigationId, body, key, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(investigationId)}/exports`, createExportResponseSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } });
      return result.ok && 'status' in result.value && result.value.status !== 'ready' ? failed('SCHEMA_MISMATCH') : result;
    },
    createEvidencePack: (investigationId, body, key, signal) => request(fetcher, `/v1/investigations/${encodeURIComponent(investigationId)}/evidence-packs`, evidencePackCreatedSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } }),
    lookupDestinations: (sourceId, signal) => request(fetcher, `/v1/lookup/destinations?sourceId=${encodeURIComponent(sourceId)}`, lookupDestinationsResponseSchema, signal),
    lookupPrepare: (body, signal) => request(fetcher, '/v1/lookup/prepare', lookupPrepareResponseSchema, signal, 'POST', body),
    lookupSend: (approvalToken, mask, signal, sourceId) => request(fetcher, '/v1/lookup/send', lookupSendResponseSchema, signal, 'POST', { approvalToken, mask }, sourceId === undefined ? {} : { revealSource: sourceId }),
    lookupDeny: (approvalToken, signal) => request(fetcher, '/v1/lookup/deny', lookupDenyResponseSchema, signal, 'POST', { approvalToken }),
    getAgentPlan: (signal) => agentCall(fetcher, (tracked) => request(tracked, '/v1/agent/plan', agentPlanResponseSchema, signal, undefined, undefined, { noStore: true })),
    startAgentRun: (investigationId, body, key, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}`, agentRunStartResponseSchema, signal, 'POST', body, { headers: { 'idempotency-key': key } })),
    getAgentRunStatus: (investigationId, runId, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}/${encodeURIComponent(runId)}`, agentRunStatusResponseSchema, signal, undefined, undefined, { noStore: true })),
    getAgentRunResult: (investigationId, runId, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}/${encodeURIComponent(runId)}/result`, agentRunResultResponseSchema, signal, undefined, undefined, { noStore: true })),
    getAgentRunCheckedList: (investigationId, runId, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}/${encodeURIComponent(runId)}/checked-list`, agentCheckedListResponseSchema, signal, undefined, undefined, { noStore: true })),
    saveCheckedList: (investigationId, runId, signal) => agentCall(fetcher, (tracked) => request(tracked, `/v1/investigations/${encodeURIComponent(investigationId)}/checked-lists`, saveCheckedListResponseSchema, signal, 'POST', { runId })),
    getSavedCheckedList: (investigationId, mask, signal) => agentCall(fetcher, (tracked) => request(tracked, `/v1/investigations/${encodeURIComponent(investigationId)}/checked-list?mask=${String(mask)}`, savedCheckedListResponseSchema, signal, undefined, undefined, { noStore: true })),
    cancelAgentRun: (investigationId, runId, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}/${encodeURIComponent(runId)}/cancel`, agentRunCancelResponseSchema, signal, 'POST', {})),
    getAgentRunContinuation: (investigationId, runId, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}/${encodeURIComponent(runId)}/continuation`, agentRunContinuationResponseSchema, signal, undefined, undefined, { noStore: true })),
    decideAgentRun: (investigationId, runId, body, signal) => agentCall(fetcher, (tracked) => request(tracked, `${agentRunsPath(investigationId)}/${encodeURIComponent(runId)}/continuation`, agentRunDecisionResponseSchema, signal, 'POST', body)),
    downloadExport: (id, signal, sourceId) => download(fetcher, `/v1/exports/${encodeURIComponent(id)}/download`, signal, sourceId),
    deleteInvestigation: async (id, version, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}`, deleteInvestigationResponseSchema, signal, 'DELETE', undefined, { headers: { 'if-match': `"${version}"` } });
      return result.ok && (result.value.id !== id || result.value.version !== version + 1) ? failed('SCHEMA_MISMATCH') : result;
    },
    restoreInvestigation: async (id, expectedVersion, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/restore`, investigationResponseSchema, signal, 'POST', { expectedVersion });
      return result.ok && (result.value.investigation.id !== id || result.value.investigation.version !== expectedVersion + 1) ? failed('SCHEMA_MISMATCH') : result;
    },
    deleteView: async (id, viewId, version, note, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/views/${encodeURIComponent(viewId)}/delete`, deleteViewResponseSchema, signal, 'POST', note === null ? {} : { note }, { headers: { 'if-match': `"${version}"` } });
      return result.ok && (result.value.id !== viewId || result.value.version !== version + 1) ? failed('SCHEMA_MISMATCH') : result;
    },
    saveView: async (id, draftVersion, view, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/views`, saveViewResponseSchema, signal, 'POST', view, { headers: { 'if-match': `"${draftVersion}"` } });
      if (!result.ok) return result;
      const { value } = result;
      const echoed = value.view.name === view.name && value.view.notes === view.notes && value.draft.notes === view.notes && value.draft.version === draftVersion + 1;
      const retitled = view.title === undefined ? value.investigation === undefined : value.investigation?.title === view.title && value.investigation.version === (view.expectedInvestigationVersion ?? 0) + 1;
      return echoed && retitled ? result : failed('SCHEMA_MISMATCH');
    },
    listViews: async (id, page, signal) => {
      const query = [...(page.limit === undefined ? [] : [`limit=${page.limit}`]), ...(page.cursor === undefined ? [] : [`cursor=${encodeURIComponent(page.cursor)}`])].join('&');
      return request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/views${query === '' ? '' : `?${query}`}`, viewListResponseSchema, signal);
    },
    renameView: async (id, viewId, version, name, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/views/${encodeURIComponent(viewId)}`, namedViewSchema, signal, 'PUT', { name }, { headers: { 'if-match': `"${version}"` } });
      return result.ok && (result.value.id !== viewId || result.value.name !== name || result.value.version !== version + 1) ? failed('SCHEMA_MISMATCH') : result;
    },
    restoreView: async (id, viewId, draftVersion, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/views/${encodeURIComponent(viewId)}/restore`, restoreViewResponseSchema, signal, 'POST', undefined, { headers: { 'if-match': `"${draftVersion}"` } });
      return result.ok && (result.value.draft.basedOnViewId !== viewId || result.value.draft.version !== draftVersion + 1) ? failed('SCHEMA_MISMATCH') : result;
    },
    readRefs: async (refs, signal, reveal) => {
      const result = await request(fetcher, '/v1/graph/read-refs', readRefsResponseSchema, signal, 'POST', refs, reveal === undefined ? {} : { reveal });
      if (!result.ok) return result;
      const named = [...result.value.nodes.map((node) => node.ref.sourceId), ...result.value.edges.flatMap((edge) => sourcesOfEdge(edge)), ...result.value.missing.entities.map((ref) => ref.sourceId)];
      return named.some((sourceId) => sourceId !== refs.sourceId) ? failed('SCHEMA_MISMATCH') : result;
    },
    readOversight: async (id, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}/oversight`, oversightOpenResponseSchema, signal);
      return result.ok && result.value.investigation.id !== id ? failed('SCHEMA_MISMATCH') : result;
    },
    getInvestigation: async (id, signal) => {
      const result = await request(fetcher, `/v1/investigations/${encodeURIComponent(id)}`, investigationResponseSchema, signal);
      return result.ok && result.value.investigation.id !== id ? failed('SCHEMA_MISMATCH') : result;
    },
  };
}
