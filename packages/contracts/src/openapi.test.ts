import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_INVESTIGATION_LIST_LIMIT } from './investigations.js';
import { ASSISTANT_EPOCH_HEADER, assistantEpochHeaderSchema } from './assistant-turn.js';
import { ASSISTANT_CLEAR_OUTCOME_HEADER, ASSISTANT_CLEAR_OUTCOME_UNKNOWN } from './assistant-thread.js';
import { buildOpenApiDocument } from './openapi.js';
import { patternRunHeavySchema } from './pattern-run.js';

describe('the epoch header of the turn route of the document', () => {
  it('is declared on the 200 answer as a whole number, under the name the contract exports', () => {
    const post = (buildOpenApiDocument().paths['/v1/assistant/turns'] as { post: { responses: Record<string, { headers?: Record<string, { schema: unknown; description: string }> }> } }).post;
    expect(ASSISTANT_EPOCH_HEADER).toBe('x-assistant-epoch');
    for (const value of ['0', '7', '123456789012345']) expect(assistantEpochHeaderSchema.safeParse(value).success).toBe(true);
    for (const value of ['', '-1', '1.5', 'x', '1e3', ' 1', '1234567890123456', 3]) expect(assistantEpochHeaderSchema.safeParse(value).success).toBe(false);
    expect(post.responses['200']?.headers?.[ASSISTANT_EPOCH_HEADER]?.schema).toEqual({ type: 'integer', minimum: 0 });
    expect(post.responses['200']?.headers?.[ASSISTANT_EPOCH_HEADER]?.description).toMatch(/before the first line of a stream/);
    for (const status of ['400', '403', '404', '415', '429', '500']) expect(post.responses[status]?.headers).toBeUndefined();
  });
});

describe('the clearing route of the document', () => {
  it('is a POST with the strict empty body and the one-member answer, and says what it deletes and what it keeps', () => {
    const post = (buildOpenApiDocument().paths['/v1/assistant/investigations/{id}/thread/clear'] as { post: { requestBody: unknown; responses: Record<string, unknown>; description: string } }).post;
    expect(JSON.stringify(post.requestBody)).toContain('AssistantThreadClearRequest');
    expect(Object.keys(post.responses)).toEqual(['200', '400', '401', '403', '404', '415', '500']);
    expect(post.description).toMatch(/blanks the text sent to the model/);
    const schemas = buildOpenApiDocument().components.schemas as Record<string, { additionalProperties?: unknown; properties?: Record<string, unknown> }>;
    expect(Object.keys(schemas['AssistantThreadClearResponse']?.properties ?? {})).toEqual(['cleared']);
    expect(schemas['AssistantThreadClearRequest']?.additionalProperties).toBe(false);
  });
});

describe('buildOpenApiDocument', () => {
  it('has info, the probes, the identity, source and source test paths and their components', () => {
    const document = buildOpenApiDocument();
    expect(document.openapi).toBe('3.1.0');
    expect(document.info.title).toBe('Neburyx API');
    expect(Object.keys(document.paths)).toEqual(['/healthz', '/readyz', '/v1/auth/sign-in', '/v1/auth/logout', '/v1/auth/links/verify', '/v1/auth/oidc/login', '/v1/auth/oidc/callback', '/v1/auth/oidc/logout', '/v1/auth/local/login', '/v1/auth/local/mfa', '/v1/auth/local/links/redeem', '/v1/me', '/v1/me/password', '/v1/me/preferences', '/v1/ai/status', '/v1/evidence-packs', '/v1/evidence-packs/status', '/v1/watchlists', '/v1/lookup/destinations', '/v1/lookup/prepare', '/v1/lookup/send', '/v1/lookup/deny', '/v1/ask', '/v1/ask/continue', '/v1/assistant/turns', '/v1/assistant/investigations/{id}/thread',
      '/v1/assistant/threads', '/v1/assistant/threads/lookup', '/v1/agent/investigations/{id}/runs', '/v1/agent/plan', '/v1/agent/investigations/{id}/runs/{runId}', '/v1/agent/investigations/{id}/runs/{runId}/result', '/v1/agent/investigations/{id}/runs/{runId}/checked-list', '/v1/investigations/{id}/checked-lists', '/v1/investigations/{id}/checked-list', '/v1/agent/investigations/{id}/runs/{runId}/cancel', '/v1/agent/investigations/{id}/runs/{runId}/continuation', '/v1/assistant/investigations/{id}/thread/clear', '/v1/summary', '/v1/investigations/{id}/screenings/{screeningId}', '/v1/investigations/{id}/draft/ai-notes',
      '/v1/admin/sources', '/v1/admin/audit', '/v1/admin/audit/exports', '/v1/admin/overview', '/v1/admin/teams', '/v1/admin/teams/{id}', '/v1/admin/teams/{id}/members', '/v1/admin/teams/{id}/members/{userId}', '/v1/admin/users', '/v1/admin/invites', '/v1/admin/invites/{id}', '/v1/admin/ai-data', '/v1/admin/ai-data/connection-test', '/v1/admin/settings', '/v1/admin/settings/{key}', '/v1/admin/users/{id}/role', '/v1/admin/users/{id}/reset-password', '/v1/admin/users/{id}/reset-mfa', '/v1/admin/users/{id}/disable', '/v1/admin/users/{id}/enable', '/v1/admin/users/{id}/transfer-investigations', '/v1/admin/users/{id}/grants', '/v1/sources/{id}/profile', '/v1/sources/{id}/test', '/v1/entities/{sourceId}/{entityType}/{stableId}', '/v1/entities/lookup', '/v1/investigations', '/v1/investigations/{id}/oversight', '/v1/investigations/{id}', '/v1/investigations/{id}/status', '/v1/investigations/{id}/exports', '/v1/investigations/{id}/evidence-packs', '/v1/evidence-packs/{id}', '/v1/evidence-packs/{id}/download', '/v1/exports/{id}', '/v1/exports/{id}/download', '/v1/investigations/{id}/restore', '/v1/investigations/{id}/draft', '/v1/views', '/v1/investigations/{id}/views', '/v1/investigations/{id}/views/{viewId}', '/v1/investigations/{id}/views/{viewId}/restore', '/v1/investigations/{id}/views/{viewId}/delete', '/v1/edges/{ref}', '/v1/source-links/{ref}', '/v1/search/entities', '/v1/search/entities/more', '/v1/graph/preview-expansion', '/v1/graph/derived-neighbors', '/v1/patterns/{id}', '/v1/patterns/{id}/copy', '/v1/patterns/validate', '/v1/patterns', '/v1/patterns/preview', '/v1/patterns/run', '/v1/patterns/{id}/run', '/v1/templates', '/v1/templates/{id}/run', '/v1/graph/coverage', '/v1/graph/paths', '/v1/graph/read-refs', '/v1/graph/expand', '/v1/sources', '/v1/admin/policies/limits']);
    expect(Object.keys(document.components.schemas)).toEqual(['AdminAuditExportRequest', 'AdminAuditExport', 'AgentRunStartRequest', 'AgentRunStartResponse', 'AgentRunStatusResponse', 'AgentRunResultResponse', 'AgentCheckedListResponse', 'SaveCheckedListRequest', 'SaveCheckedListResponse', 'SavedCheckedListResponse', 'AgentPlanResponse', 'AgentRunCancelRequest', 'AgentRunCancelResponse', 'AgentRunContinuationResponse', 'AgentRunDecisionRequest', 'AgentRunDecisionResponse', 'AiStatusResponse', 'EvidencePackStatus', 'EvidencePackCaptureRequest', 'EvidencePackCreated', 'EvidencePackList', 'EvidencePackSummary', 'WatchlistsResponse', 'LookupDestinationsResponse', 'LookupPrepareRequest', 'LookupPrepareResponse', 'LookupSendRequest', 'LookupSendResponse', 'LookupDenyRequest', 'LookupDenyResponse', 'ScreeningResponse', 'SignInFacts', 'SsoLoginRequest', 'SsoLoginResponse', 'LinkCheckRequest', 'LinkCheckResponse', 'RedeemLinkRequest', 'OpenedLink', 'LocalLoginRequest', 'LocalLoginResponse', 'LocalMfaRequest', 'ChangePasswordRequest', 'PreferencesResponse', 'PreferencesWriteRequest', 'AskQuestionRequest', 'AskContinueRequest', 'AskAnswer', 'AssistantTurnRequest', 'AssistantTurnAnswer', 'AssistantTurnStreamEvent', 'AssistantThreadResponse', 'AssistantThreadClearRequest', 'AssistantThreadClearResponse', 'AssistantThreadListResponse', 'AssistantChatLookupRequest', 'AssistantChatLookupResponse', 'SummaryRequest', 'SummaryResponse', 'CopyToNotesRequest', 'CopyToNotesResponse', 'AiNotesResponse', 'DerivedEdgeDetail', 'FileQueryResult', 'SavedPatternRunRequest', 'SavedPatternRunResponse', 'PatternRunRequest', 'PatternRunResponse', 'PatternValidateRequest', 'PatternValidateResponse', 'PatternPreviewRequest', 'PatternPreviewResponse', 'SavedPattern', 'PatternListResponse', 'ChangePatternRequest', 'DeletePatternResponse', 'SavePatternRequest', 'CoverageRequest', 'CoverageResponse', 'DegreePreview', 'DegreePreviewRequest', 'DerivedNeighborsRequest', 'DerivedNeighborsResponse', 'TemplateListResponse', 'TemplateRunRequest', 'TemplateRunResponse', 'DraftWriteRequest', 'DraftWriteResponse', 'EdgeDetail', 'EntityLookupRequest', 'ErrorResponse', 'Export', 'CreatedExport', 'PngExport', 'ExportFile', 'ExportRequest', 'ExpandRequest', 'ExpandResponse', 'GraphNode', 'EntityReadResponse', 'HealthResponse', 'InvestigationListResponse', 'InvestigationResponse', 'MeResponse', 'NamedView', 'OpenInvestigationRequest', 'OpenInvestigationResponse', 'OversightListResponse', 'OversightOpenResponse', 'PathsRequest', 'PathsResponse', 'ReadRefsRequest', 'ReadRefsResponse', 'ReadyResponse', 'RenameRequest', 'RenameResponse', 'RenameViewRequest', 'RestoreViewResponse', 'SaveViewRequest', 'SaveViewResponse', 'SearchMoreRequest', 'SearchMoreAnswer', 'SearchMoreResult', 'SearchRequest', 'SearchResult', 'SourceProfile', 'SourceTestReport', 'AdminSourcesResponse', 'AdminAuditResponse', 'AdminUsersResponse', 'AdminTeamsResponse', 'AdminTeamMembersResponse', 'AdminTeamCreateRequest', 'AdminTeamMemberAddRequest', 'AdminTeamRenameRequest', 'AdminTeamSaved', 'AdminOverviewResponse', 'AdminLimitsResponse', 'AdminLimitsWriteRequest', 'AdminLimitsWriteResponse','AdminAiDataResponse', 'AdminAiConnectionTestResponse', 'AdminSettingsResponse', 'AdminSetting', 'AuditRetentionSetting', 'AuditRetentionWriteRequest', 'DayRetentionSetting', 'DayRetentionWriteRequest', 'SettingWriteRequest', 'AdminRoleRequest', 'AdminStatusRequest', 'AdminAccountSaved', 'ThreadRetentionSetting', 'ThreadRetentionWriteRequest', 'AdminRecoveryRequest', 'AdminRecoveryLink', 'AdminTransferRequest', 'AdminUserGrantsResponse', 'AdminUserGrantsRequest', 'AdminUserGrantsSaved', 'AdminInviteRequest', 'AdminInviteCreated', 'AdminInvitesResponse', 'SourcesResponse', 'DeleteInvestigationResponse', 'DeleteViewRequest', 'DeleteViewResponse', 'RestoreInvestigationRequest', 'StatusChangeRequest', 'StatusChangeResponse', 'OwnedViewListResponse', 'ViewListResponse']);
    expect(document.components.schemas.ErrorResponse).not.toHaveProperty('$schema');
    expect(document.components.schemas.MeResponse).not.toHaveProperty('$schema');
  });

  it('lets only the draft and the restored view carry the size of the canvas a camera was taken at, and no export, picture, summary or Ask schema', () => {
    const properties = (node: unknown): boolean =>
      typeof node === 'object' && node !== null && ('properties' in node && typeof node.properties === 'object' && node.properties !== null && 'canvas' in node.properties ? true : Object.values(node).some(properties));
    const holding = Object.entries(buildOpenApiDocument().components.schemas).filter(([, schema]) => properties(schema)).map(([name]) => name);
    expect(holding).toEqual(['DraftWriteRequest', 'InvestigationResponse', 'OversightOpenResponse', 'RestoreViewResponse']);
  });

  it('takes three members for a password change, and says when the session is over', () => {
    const document = buildOpenApiDocument();
    const schema = (document.components.schemas as Record<string, unknown>)['ChangePasswordRequest'] as { readonly required: string[]; readonly additionalProperties: boolean };
    expect([schema.required, schema.additionalProperties]).toEqual([['currentPassword', 'code', 'newPassword'], false]);
    const operation = (document.paths['/v1/me/password'] as { readonly post: { readonly responses: Record<string, { readonly description: string }> } }).post;
    expect(operation.responses['401']?.description).toContain('ended before the change was made');
    const errors = JSON.stringify(document.components.schemas.ErrorResponse);
    expect(errors).toContain('"const":"password-not-correct"');
    expect(errors).toContain('"enum":["busy","locked","throttled"]},"retryAfterMs"');
    const me = (document.components.schemas as Record<string, unknown>)['MeResponse'] as { readonly properties: { readonly principal: { readonly properties: Record<string, unknown>; readonly required: string[] } } };
    expect(me.properties.principal.properties['localAccount']).toEqual({ type: 'boolean', const: true });
    expect(me.properties.principal.required).not.toContain('localAccount');
  });

  it('lists the reasons of CONFLICT with their detail keys in the error response', () => {
    const text = JSON.stringify(buildOpenApiDocument().components.schemas.ErrorResponse);
    expect(text).toContain('"status-change-not-allowed"');
    expect(text).toContain('"investigation-read-only"');
    expect(text).toContain('This investigation is closed or archived. Reopen it to make changes.');
    expect(text).toMatch(/"status":\{[^}]*"closed"[^}]*"archived"/);
  });

  it('lists the reasons of ACCESS_DENIED and INVALID_REQUEST, and the limit an export names', () => {
    const text = JSON.stringify(buildOpenApiDocument().components.schemas.ErrorResponse);
    expect(text).toContain('"access-changed"');
    expect(text).toContain('"export-too-large"');
    for (const key of ['maxEntities', 'maxRelationships', 'maxAggregates', 'exceeded']) expect(text).toContain(`"${key}"`);
    expect(text).toContain('Export again to get a file that matches your current access.');
  });

  it('lists the reason of a call to an AI route of a feature that is off, and answers the status route with its 200 only', () => {
    const document = buildOpenApiDocument();
    const text = JSON.stringify(document.components.schemas.ErrorResponse);
    expect(text).toContain('"ai-off"');
    expect(text).toContain('This AI feature is not available in this release yet: it is switched off, or no AI provider is configured.');
    const status = JSON.stringify(document.paths['/v1/ai/status']);
    expect(status).toContain('"200"');
    expect(status).not.toContain('ai-off');
    expect(status).not.toContain('"404"');
  });

  it('describes the two routes of a question and their schemas, and none of the old plan, run, edit and cancel routes', () => {
    const document = buildOpenApiDocument();
    expect(Object.keys(document.paths).filter((path) => path.startsWith('/v1/ask'))).toEqual(['/v1/ask', '/v1/ask/continue']);
    expect(Object.keys(document.components.schemas).filter((name) => name.startsWith('Ask'))).toEqual(['AskQuestionRequest', 'AskContinueRequest', 'AskAnswer']);
    expect(document.paths['/v1/ask']).toMatchObject({ post: { operationId: 'askQuestion', responses: { '200': expect.anything(), '400': expect.anything(), '403': expect.anything(), '404': expect.anything(), '422': expect.anything() } } });
    expect(document.paths['/v1/ask/continue']).toMatchObject({ post: { operationId: 'continueAsk', responses: { '200': expect.anything(), '400': expect.anything() } } });
  });

  it('describes the export routes, with the idempotency key required on creation', () => {
    const { paths } = buildOpenApiDocument();
    expect(paths['/v1/investigations/{id}/evidence-packs']).toMatchObject({ post: { operationId: 'createEvidencePack', parameters: expect.arrayContaining([expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true })]) } });
    expect(paths['/v1/investigations/{id}/exports']).toMatchObject({ post: { parameters: expect.arrayContaining([expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true })]) } });
    expect(paths['/v1/exports/{id}/download']).toMatchObject({ get: { responses: { '403': expect.anything(), '404': expect.anything() } } });
  });

  it('describes what a repeat and an export do for a caller a type is hidden from', () => {
    const { paths } = buildOpenApiDocument();
    const text = (path: string, method: 'get' | 'post', status?: string): string => {
      const operation = (paths as unknown as Record<string, Record<string, { description: string; responses: Record<string, { description: string }> }>>)[path]?.[method];
      return (status === undefined ? operation?.description : operation?.responses[status]?.description) ?? '';
    };
    expect(text('/v1/summary', 'post', '409')).toContain('not everything the request names can be checked');
    expect(text('/v1/summary', 'post', '409')).toContain('refused for the number of references alone read nothing');
    for (const path of ['/v1/patterns/run', '/v1/patterns/{id}/run', '/v1/templates/{id}/run']) expect(text(path, 'post', '409')).toContain('a figure over elements it does not list');
    expect(text('/v1/investigations/{id}/exports', 'post', '409')).toContain('not everything the file names can be checked');
    for (const path of ['/v1/exports/{id}', '/v1/exports/{id}/download']) {
      expect(text(path, 'get')).toContain('refused');
      expect(text(path, 'get', '409')).toContain('read-access-changed');
      expect(text(path, 'get', '429')).toContain('RATE_LIMITED');
      expect(text(path, 'get', '503')).toContain('AUDIT_UNAVAILABLE');
      expect(text(path, 'get', '504')).toContain('QUERY_TIMEOUT');
    }
    expect(text('/v1/exports/{id}/download', 'get')).toContain('the file is kept until it expires and export.download is recorded refused');
    expect(text('/v1/exports/{id}', 'get')).toContain('no name and no size');
  });

  it('describes the body of the open request from its schema, with the limits it enforces', () => {
    const document = buildOpenApiDocument();
    expect(document.paths['/v1/investigations']).toMatchObject({ post: { requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/OpenInvestigationRequest' } } } } } });
    const request = document.components.schemas.OpenInvestigationRequest;
    expect(request).toMatchObject({
      anyOf: [
        {
          required: ['sourceId', 'entity'],
          additionalProperties: false,
          properties: {
            caseRef: { type: 'string', minLength: 1, maxLength: 100 },
            entity: { properties: { stableId: { minLength: 1, maxLength: 266_691 } } },
            mask: { type: 'boolean' },
          },
        },
        { properties: { entity: { properties: { value: { minLength: 1, maxLength: 100_000 } } } } },
      ],
    });
    expect(JSON.stringify(request)).not.toContain('"title"');
  });

  it('gives byte-identical output on every run', () => {
    expect(JSON.stringify(buildOpenApiDocument())).toBe(JSON.stringify(buildOpenApiDocument()));
  });

  it('describes the body of the search request and its answer from their schemas, with the limits they enforce', () => {
    const document = buildOpenApiDocument();
    expect(document.paths['/v1/search/entities']).toMatchObject({ post: { operationId: 'searchEntities', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SearchRequest' } } } } } });
    expect(document.components.schemas.SearchRequest).toMatchObject({
      anyOf: [
        { required: ['sourceId', 'text'], additionalProperties: false, properties: { text: { type: 'string', minLength: 1, maxLength: 200 }, mask: { type: 'boolean' }, typeahead: { const: false } } },
        { required: ['sourceId', 'text', 'typeahead'], additionalProperties: false, properties: { text: { type: 'string', minLength: 2, maxLength: 200 }, typeahead: { const: true } } },
      ],
    });
    expect(document.components.schemas.SearchResult).toMatchObject({
      additionalProperties: false,
      properties: {
        exact: { type: 'array' },
        failures: { type: 'array', items: { properties: { group: { enum: ['exact', 'related', 'evidence', 'startsWith', 'facets', 'context'] } } } },
        evidence: { type: 'object', additionalProperties: false, properties: { hits: { type: 'array' }, searchable: { type: 'boolean' }, disabledRelationshipTypes: { type: 'array' } } },
        related: { type: 'object', additionalProperties: false, properties: { hits: { type: 'array' }, searchable: { type: 'boolean' }, disabledTypes: { type: 'array' } } },
        startsWith: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nodes: { type: 'array' },
            warnings: { type: 'array' },
            count: {
              anyOf: [
                { required: ['value', 'quality', 'scope'], properties: { quality: { enum: ['exact', 'lowerBound'] } } },
                { required: ['quality', 'scope'], properties: { quality: { const: 'unknown' } }, additionalProperties: false },
              ],
            },
          },
        },
      },
    });
  });

  it('gives the startsWith group a next cursor and the targets not paged, and names it in the request for a next page; Ask keeps the three-group page', () => {
    const document = buildOpenApiDocument();
    expect(Object.keys((document.components.schemas.SearchResult as { properties: { startsWith: { properties: object } } }).properties.startsWith.properties)).toEqual(expect.arrayContaining(['nextCursor', 'notPaged']));
    expect(document.components.schemas.SearchMoreRequest).toMatchObject({ properties: { group: { enum: ['exact', 'related', 'evidence', 'startsWith'] } } });
    expect(JSON.stringify(document.components.schemas.SearchMoreAnswer)).toContain('"const":"startsWith"');
    expect(JSON.stringify(document.components.schemas.SearchMoreResult)).not.toContain('"const":"startsWith"');
  });

  it('describes the facets of an answer, with the scope of each count, and the selection it was made for', () => {
    const document = buildOpenApiDocument();
    const schema = JSON.stringify(document.components.schemas.SearchResult);
    for (const scope of ['search:facet:entityType', 'search:facet:matchMode', 'search:facet:total']) expect(schema).toContain(scope);
    expect(document.components.schemas.SearchResult).toMatchObject({
      properties: {
        facets: { anyOf: [{ properties: { searchable: { const: false } } }, { required: ['searchable', 'total', 'entityType', 'matchMode'], properties: { searchable: { const: true } } }] },
        filters: { type: 'object', additionalProperties: false, required: ['entityTypes', 'matchModes'] },
      },
    });
  });

  it('describes a hit of the evidence group as a stored hit by the stored edge reference with its five fields, or an aggregate with its members by element ID, each with the rules of the hit', () => {
    const document = buildOpenApiDocument();
    const record = { anyOf: [{ additionalProperties: false, required: [expect.any(String)] }, { additionalProperties: false, required: ['property', 'unreadable'], properties: { unreadable: { type: 'boolean', const: true } } }] };
    expect(document.components.schemas.SearchResult).toMatchObject({
      properties: {
        evidence: {
          properties: {
            hits: {
              type: 'array',
              items: {
                anyOf: [
                  {
                    additionalProperties: false,
                    required: ['supports', 'records', 'rules'],
                    properties: {
                      supports: { additionalProperties: false, required: ['sourceId', 'type', 'from', 'to', 'stableId'], properties: { sourceId: { type: 'string' }, type: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, stableId: { type: 'string' } } },
                      records: { type: 'array', minItems: 1, items: record },
                      rules: { type: 'array' },
                    },
                  },
                  {
                    additionalProperties: false,
                    required: ['aggregate', 'members', 'memberCount', 'rules'],
                    properties: {
                      aggregate: { additionalProperties: false, required: ['type', 'from', 'to'] },
                      members: { type: 'array', minItems: 1, items: { additionalProperties: false, required: ['records'], properties: { records: { type: 'array', items: record } } } },
                      rules: { type: 'array' },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    });
  });

  it('declares the refusal of a person with no role on every operation that needs one', () => {
    const paths = buildOpenApiDocument().paths as Record<string, Record<string, { responses: Record<string, { description?: string }> }>>;
    for (const [path, methods] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(methods)) expect(/no role \(ACCESS_DENIED\)/.test(operation.responses['403']?.description ?? ''), `${method} ${path}`).toBe(!['/healthz', '/readyz', '/v1/auth/sign-in', '/v1/auth/oidc/login', '/v1/auth/oidc/callback', '/v1/auth/oidc/logout', '/v1/auth/local/links/redeem', '/v1/auth/local/login', '/v1/auth/local/mfa', '/v1/me', '/v1/auth/logout'].includes(path));
    }
  });

  it('declares the refusal of a role that may not use AI features on the operations of AI features alone', () => {
    const operation = z.looseObject({ responses: z.record(z.string(), z.looseObject({ description: z.string().optional() })) });
    const paths = z.record(z.string(), z.record(z.string(), operation)).parse(buildOpenApiDocument().paths);
    const declaring = Object.entries(paths).filter(([, methods]) => Object.values(methods).every((operation) => operation.responses['403']?.description?.includes('role-not-allowed') === true));
    // the role is read before the handler, and a policy that cannot be asked answers 500
    expect(declaring.flatMap(([path, methods]) => Object.entries(methods).filter(([, operation]) => operation.responses['500'] === undefined).map(([method]) => `${method} ${path}`))).toEqual([]);
    expect(declaring.map(([path]) => path).sort()).toEqual([
      '/v1/agent/investigations/{id}/runs',
      '/v1/agent/investigations/{id}/runs/{runId}',
      '/v1/agent/investigations/{id}/runs/{runId}/cancel',
      '/v1/agent/investigations/{id}/runs/{runId}/checked-list',
      '/v1/agent/investigations/{id}/runs/{runId}/continuation',
      '/v1/agent/investigations/{id}/runs/{runId}/result',
      '/v1/agent/plan',
      '/v1/ask',
      '/v1/ask/continue',
      '/v1/assistant/investigations/{id}/thread',
      '/v1/assistant/investigations/{id}/thread/clear',
      '/v1/assistant/threads',
      '/v1/assistant/threads/lookup',
      '/v1/assistant/turns',
      '/v1/investigations/{id}/checked-list',
      '/v1/investigations/{id}/checked-lists',
      '/v1/investigations/{id}/draft/ai-notes',
      '/v1/investigations/{id}/screenings/{screeningId}',
      '/v1/summary',
    ]);
  });

  it('declares the refusal of a person who may not save a pattern on the operations that save, change, delete and copy one alone', () => {
    const operation = z.looseObject({ responses: z.record(z.string(), z.looseObject({ description: z.string().optional() })) });
    const paths = z.record(z.string(), z.record(z.string(), operation)).parse(buildOpenApiDocument().paths);
    const declaring = Object.entries(paths).flatMap(([path, methods]) => Object.entries(methods).filter(([, entry]) => entry.responses['403']?.description?.includes('pattern-not-allowed') === true).map(([method]) => `${method} ${path}`));
    expect(declaring.sort()).toEqual(['delete /v1/patterns/{id}', 'post /v1/patterns', 'post /v1/patterns/{id}/copy', 'put /v1/patterns/{id}']);
  });

  it('declares the refusal of a request that names nobody on every operation but the probes and the sign-in facts', () => {
    const paths = buildOpenApiDocument().paths as Record<string, Record<string, { responses: Record<string, unknown> }>>;
    for (const [path, methods] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(methods)) expect('401' in operation.responses, `${method} ${path}`).toBe(!['/healthz', '/readyz', '/v1/auth/sign-in', '/v1/auth/oidc/login', '/v1/auth/oidc/callback', '/v1/auth/oidc/logout', '/v1/auth/local/links/redeem', '/v1/auth/local/login', '/v1/auth/local/mfa'].includes(path));
    }
  });

  it('describes the list of investigations with its query and answers, a 403 and a 503 for the oversight list only', () => {
    const document = buildOpenApiDocument();
    const { get: list } = z.object({ get: z.object({ parameters: z.array(z.object({ name: z.string(), schema: z.record(z.string(), z.unknown()) })), responses: z.record(z.string(), z.unknown()) }) }).parse(document.paths['/v1/investigations']);
    expect(list.parameters.map((parameter) => parameter.name)).toEqual(['limit', 'cursor', 'status', 'deleted', 'oversight', 'source', 'q', 'sort']);
    expect(Object.keys(list.responses)).toEqual(['200', '400', '401', '403', '409', '422', '500', '503']);
    const { minimum, maximum } = z.object({ minimum: z.number(), maximum: z.number() }).parse(list.parameters[0]?.schema);
    expect([minimum, maximum], 'the documented bounds are the ones the service enforces').toEqual([1, MAX_INVESTIGATION_LIST_LIMIT]);
    expect(MAX_INVESTIGATION_LIST_LIMIT).toBe(100);
    expect(document.components.schemas.InvestigationListResponse).toMatchObject({ required: ['items', 'nextCursor', 'counts', 'matching'], additionalProperties: false });
    expect(document.components.schemas.OversightListResponse).toMatchObject({ required: ['items', 'nextCursor', 'counts', 'matching'], additionalProperties: false });
  });

  it('describes the demo case of a source as a required member that is an object with the limits it enforces, or null', () => {
    const { SourcesResponse } = buildOpenApiDocument().components.schemas;
    expect(SourcesResponse).toMatchObject({
      properties: {
        items: {
          items: {
            required: expect.arrayContaining(['demoCase']),
            properties: {
              demoCase: {
                anyOf: [
                  { type: 'object', required: ['entityType', 'stableId', 'caseRef'], additionalProperties: false, properties: { stableId: { maxLength: 266_691 }, caseRef: { maxLength: 100 } } },
                  { type: 'null' },
                ],
              },
            },
          },
        },
      },
    });
  });

  it('lists AUDIT_UNAVAILABLE on the 503 of every operation that reads a source, so a client knows a read can be refused for want of its record', () => {
    const paths = buildOpenApiDocument().paths as Record<string, Record<string, { responses?: Record<string, { description?: string }> }>>;
    // the refusal of the recorded type rules is also made where nothing of the source is read
    const ofRules = /(; or t|^T)he recorded type rules of the source are not those of the answering process \([^)]*\)/;
    const reading = Object.entries(paths).flatMap(([path, methods]) => Object.entries(methods).filter(([, operation]) => /SOURCE_UNAVAILABLE|source is (not available|busy)/.test((operation.responses?.['503']?.description ?? '').replace(ofRules, ''))).map(([method, operation]) => ({ route: `${method.toUpperCase()} ${path}`, text: operation.responses?.['503']?.description ?? '' })));
    expect(reading.length).toBeGreaterThan(10);
    expect(reading.filter((operation) => !operation.text.includes('AUDIT_UNAVAILABLE')).map((operation) => operation.route)).toEqual([]);
  });

  it('describes the pattern run route: the idempotency key in the header, the two answers by status, and the refusals it can give', () => {
    const document = buildOpenApiDocument();
    const route = (document.paths as Record<string, { post: { parameters: { name: string; in: string; required: boolean }[]; responses: Record<string, unknown> } }>)['/v1/patterns/run']?.post;
    expect(route?.parameters).toEqual([expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true })]);
    expect(Object.keys(route?.responses ?? {})).toEqual(['200', '400', '401', '403', '404', '409', '415', '422', '429', '500', '503', '504']);
    const answers = (document.components.schemas.PatternRunResponse as { anyOf: { properties: { status: { const: string } } }[] }).anyOf;
    expect(answers.map((answer) => answer.properties.status.const)).toEqual(['ok', 'heavy']);
  });

  it('leaves the rule that a heavy answer is a lower bound at the threshold to the schema: the document lists the members, and the parse refuses an estimate that is not a lower bound at the threshold', () => {
    const document = buildOpenApiDocument();
    const heavy = (document.components.schemas.PatternRunResponse as { anyOf: { properties: Record<string, unknown> }[] }).anyOf[1];
    expect(Object.keys(heavy?.properties ?? {})).toEqual(['allowanceTag', 'sourceTag', 'reusable', 'status', 'templateVersion', 'estimate', 'threshold', 'continueLimit', 'notices', 'warnings']);
    const answer = { status: 'heavy', templateVersion: '1', estimate: { value: 500, quality: 'lowerBound', scope: 's' }, threshold: 500, continueLimit: 25, notices: [], warnings: [] };
    expect(patternRunHeavySchema.safeParse(answer).success).toBe(true);
    expect(patternRunHeavySchema.safeParse({ ...answer, estimate: { value: 500, quality: 'exact', scope: 's' } }).success).toBe(false);
  });
});

describe('the outcome header of the clear route of the document', () => {
  it('is declared on the 500 answer alone, under the name the contract exports, with the one value', () => {
    const post = (buildOpenApiDocument().paths['/v1/assistant/investigations/{id}/thread/clear'] as { post: { responses: Record<string, { headers?: Record<string, { schema: unknown; description: string }> }> } }).post;
    expect(ASSISTANT_CLEAR_OUTCOME_HEADER).toBe('x-assistant-clear-outcome');
    expect(post.responses['500']?.headers?.[ASSISTANT_CLEAR_OUTCOME_HEADER]?.schema).toEqual({ type: 'string', enum: [ASSISTANT_CLEAR_OUTCOME_UNKNOWN] });
    for (const status of ['200', '400', '403', '404', '415']) expect(post.responses[status]?.headers).toBeUndefined();
  });
});
