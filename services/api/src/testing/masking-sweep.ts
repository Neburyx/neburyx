import { readFileSync } from 'node:fs';
import { edgeRefSegmentOf, sourceLinkSegmentOf, type PiiClass } from '@neburyx/contracts';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { registeredRoutesOf } from '../app.js';
import type { ExecuteOutcome } from '../gate/executor.js';
import { MASKED_ROUTES } from '../masking/floor.js';
import { FUZZ_SOURCE, FUZZ_TEXT } from './fuzz-rig.js';

/** The values that stand for personal data in the sweep, one for each property the mapping of the sweep marks `pii`, by its class. */
const SENTINELS = {
  ownerName: { class: 'name', value: 'Zqxname Sentinelsurname' },
  ownerPhone: { class: 'phone', value: '+1 202 555 0177' },
  ownerEmail: { class: 'email', value: 'zqxmail.sentinel@sweep.example.test' },
  born: { class: 'date', value: '1917-03-29' },
  ownerAddress: { class: 'text', value: 'Zqxstreet Sentinelway' },
} as const;

export const SENTINEL_VALUES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(SENTINELS).map(([property, sentinel]) => [property, sentinel.value]));
export const SENTINEL_PII = Object.entries(SENTINELS).map(([property, sentinel]) => ({ property, class: sentinel.class }));
/** A value of its own for one marked field of a mapping the sweep did not write, in the shape its class is masked by. `n` is from 0 to 89 and tells the fields apart. */
export function sentinelOf(piiClass: PiiClass, n: number): string {
  const serial = String(10 + n);
  switch (piiClass) {
    case 'name':
      return `Zqxname${serial} Sentinelsurname${serial}`;
    case 'phone':
      return `+1 202 555 01${serial}`;
    case 'email':
      return `zqxmail.sentinel${serial}@sweep.example.test`;
    case 'date':
      return `19${serial}-03-29`;
    default:
      return `Zqxstreet${serial} Sentinelway`;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A source answer with the sentinel values on every node of the label, whatever read returned it. */
export function withSentinels(answer: ExecuteOutcome, label = 'Widget'): ExecuteOutcome {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!isObject(value)) return value;
    const copy = visitEntries(value);
    const labels = copy['labels'];
    if (Array.isArray(labels) && labels.includes(label) && isObject(copy['properties'])) copy['properties'] = { ...copy['properties'], ...SENTINEL_VALUES };
    return copy;
  };
  const visitEntries = (value: Readonly<Record<string, unknown>>): Record<string, unknown> => Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
  return answer.status === 'rows' ? { ...answer, rows: answer.rows.map(visitEntries) } : answer;
}

/** The text and what its base64 runs decode to, which is how a cursor or a token holds what it holds. */
const readingsOf = (text: string): readonly string[] => [text, ...(text.match(/[A-Za-z0-9_-]{16,}/g) ?? []).map((run) => Buffer.from(run, 'base64url').toString('utf8'))];

/** The sentinel values a text holds, each named by where it was found. */
export function sentinelsIn(where: string, text: string, values: readonly string[] = Object.values(SENTINEL_VALUES)): string[] {
  const readings = readingsOf(text);
  return values.filter((value) => readings.some((reading) => reading.includes(value))).map((value) => `${where} holds ${value}`);
}

/** The route of the application that answers a request, as `METHOD /v1/path/:parameter`. */
export function routeOfRequest(routes: ReturnType<typeof registeredRoutesOf>, options: InjectOptions): string {
  const method = String(options.method ?? 'GET');
  const path = String(options.url).split('?')[0] ?? '';
  const found = routes.find((route) => route.method === method && new RegExp(`^${route.url.replace(/:[A-Za-z]+/g, '[^/]+')}$`).test(path));
  return `${method} ${found?.url ?? path}`;
}

/** The request with `mask` as given, or with none, in the body or in the query as its route takes it. */
function askedWith(routes: ReturnType<typeof registeredRoutesOf>, options: InjectOptions, mask: boolean | undefined): InjectOptions {
  const where = MASKED_ROUTES[routeOfRequest(routes, options)];
  if (where === 'body') return { ...options, payload: JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(JSON.parse(String(options.payload))), mask }) };
  if (where !== 'query') return options;
  const url = new URL(String(options.url), 'http://sweep.invalid');
  if (mask === undefined) url.searchParams.delete('mask');
  else url.searchParams.set('mask', String(mask));
  return { ...options, url: `${url.pathname}${url.search}` };
}

/** Sends every request of the application that takes `mask` with the given one. */
export function askingWith(app: FastifyInstance, mask: boolean | undefined): void {
  const inject: (options: InjectOptions) => Promise<LightMyRequestResponse> = app.inject.bind(app);
  const routes = registeredRoutesOf(app);
  Reflect.set(app, 'inject', (options: InjectOptions) => inject(askedWith(routes, options, mask)));
}

const API_DOCUMENT = z.object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) });

/** Every operation of the API document, as `METHOD /v1/path/:parameter`. */
export function documentedOperations(): readonly string[] {
  const document = API_DOCUMENT.parse(JSON.parse(readFileSync(new URL('../../../../packages/contracts/openapi.json', import.meta.url), 'utf8')));
  return Object.entries(document.paths).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`));
}

const REF = { entityType: 'widget', stableId: 'W-1' };
const FULL_REF = { sourceId: FUZZ_SOURCE, ...REF };
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['USES'], direction: 'out', arrivesAt: 'phone', fan: { atLeast: 3 } }] };
const DERIVED_REF = { sourceId: FUZZ_SOURCE, derived: { ruleId: 'shared-gadget', from: FULL_REF, to: { ...FULL_REF, stableId: 'W-2' } } };

/** The reads of the source, each sent with `mask` absent, false and true; a Viewer is refused the one that opens an investigation. A case added here joins every sweep of reads. */
export const READ_CASES: readonly { readonly name: string; readonly method: 'GET' | 'POST'; readonly url: string; readonly body?: Readonly<Record<string, unknown>>; readonly shows: boolean }[] = [
  { name: 'entity by path', method: 'GET', url: `/v1/entities/${FUZZ_SOURCE}/widget/W-1`, shows: true },
  { name: 'entity by reference', method: 'POST', url: '/v1/entities/lookup', body: { sourceId: FUZZ_SOURCE, ref: REF }, shows: true },
  { name: 'entity by value', method: 'POST', url: '/v1/entities/lookup', body: { sourceId: FUZZ_SOURCE, value: { entityType: 'widget', value: 'W-1' } }, shows: true },
  { name: 'search', method: 'POST', url: '/v1/search/entities', body: { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT }, shows: true },
  { name: 'type-ahead search', method: 'POST', url: '/v1/search/entities', body: { sourceId: FUZZ_SOURCE, text: 'ne', typeahead: true }, shows: true },
  { name: 'degree preview', method: 'POST', url: '/v1/graph/preview-expansion', body: { sourceId: FUZZ_SOURCE, ref: REF }, shows: false },
  { name: 'derived neighbors', method: 'POST', url: '/v1/graph/derived-neighbors', body: { sourceId: FUZZ_SOURCE, ref: REF }, shows: true },
  { name: 'coverage', method: 'POST', url: '/v1/graph/coverage', body: { sourceId: FUZZ_SOURCE, entities: [{ ref: FULL_REF, loadedRelationships: 1, loadedQuality: 'exact' }] }, shows: false },
  { name: 'expand', method: 'POST', url: '/v1/graph/expand', body: { sourceId: FUZZ_SOURCE, ref: REF, neighborTypes: ['gadget'] }, shows: true },
  { name: 'read by references', method: 'POST', url: '/v1/graph/read-refs', body: { sourceId: FUZZ_SOURCE, entities: [FULL_REF], edges: [] }, shows: true },
  { name: 'shortest paths', method: 'POST', url: '/v1/graph/paths', body: { sourceId: FUZZ_SOURCE, from: REF, to: { entityType: 'gadget', stableId: 'GD-P' }, relTypes: ['MADE_FROM'], maxHops: 2, limit: 25 }, shows: true },
  { name: 'derived edge', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(DERIVED_REF)}`, shows: false },
  { name: 'source link', method: 'GET', url: `/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: FULL_REF })}`, shows: false },
  { name: 'validate a pattern', method: 'POST', url: '/v1/patterns/validate', body: { sourceId: FUZZ_SOURCE, definition: DEFINITION }, shows: false },
  { name: 'preview a pattern', method: 'POST', url: '/v1/patterns/preview', body: { sourceId: FUZZ_SOURCE, definition: DEFINITION }, shows: false },
  { name: 'open an investigation', method: 'POST', url: '/v1/investigations', body: { sourceId: FUZZ_SOURCE, entity: FULL_REF }, shows: true },
];

/** The operations that return no value of the source, by why. */
export const NO_VALUE: Readonly<Record<string, readonly string[]>> = {
  'health, sign-in and the account of a person': ['GET /healthz', 'GET /readyz', 'GET /v1/auth/sign-in', 'POST /v1/auth/logout', 'POST /v1/auth/links/verify', 'POST /v1/auth/oidc/login', 'GET /v1/auth/oidc/callback', 'GET /v1/auth/oidc/logout', 'POST /v1/auth/local/login', 'POST /v1/auth/local/mfa', 'POST /v1/auth/local/links/redeem', 'GET /v1/me', 'POST /v1/me/password', 'GET /v1/me/preferences', 'PUT /v1/me/preferences'],
  'what is configured, from the mapping and the settings': ['GET /v1/admin/ai-data', 'POST /v1/admin/ai-data/connection-test', 'GET /v1/admin/settings', 'PUT /v1/admin/settings/:key', 'GET /v1/admin/policies/limits', 'PUT /v1/admin/policies/limits', 'GET /v1/ai/status', 'GET /v1/sources', 'GET /v1/admin/sources', 'GET /v1/sources/:id/profile', 'POST /v1/sources/:id/test', 'GET /v1/watchlists', 'GET /v1/lookup/destinations', 'GET /v1/evidence-packs/status', 'GET /v1/agent/plan'],
  'a change of what the application keeps, answered with what the person sent or with nothing': ['PUT /v1/investigations/:id', 'DELETE /v1/investigations/:id', 'POST /v1/investigations/:id/restore', 'POST /v1/investigations/:id/status', 'PUT /v1/investigations/:id/draft', 'POST /v1/investigations/:id/views', 'PUT /v1/investigations/:id/views/:viewId', 'POST /v1/investigations/:id/views/:viewId/restore', 'POST /v1/investigations/:id/views/:viewId/delete', 'DELETE /v1/patterns/:id', 'POST /v1/patterns/:id/copy', 'POST /v1/lookup/deny', 'POST /v1/assistant/investigations/:id/thread/clear', 'POST /v1/agent/investigations/:id/runs/:runId/cancel'],
  'a list of records by their names, counts and dates': ['GET /v1/admin/audit', 'POST /v1/admin/audit/exports', 'GET /v1/admin/overview', 'GET /v1/admin/users', 'GET /v1/admin/teams', 'GET /v1/admin/teams/:id/members', 'POST /v1/admin/teams', 'PUT /v1/admin/teams/:id', 'DELETE /v1/admin/teams/:id', 'POST /v1/admin/teams/:id/members', 'DELETE /v1/admin/teams/:id/members/:userId', 'GET /v1/admin/invites', 'DELETE /v1/admin/invites/:id', 'GET /v1/admin/users/:id/grants', 'PUT /v1/admin/users/:id/grants', 'PUT /v1/admin/users/:id/role', 'POST /v1/admin/users/:id/disable', 'POST /v1/admin/users/:id/enable', 'POST /v1/admin/users/:id/reset-password', 'POST /v1/admin/users/:id/reset-mfa', 'POST /v1/admin/users/:id/transfer-investigations', 'POST /v1/admin/users', 'GET /v1/evidence-packs', 'GET /v1/investigations/:id/evidence-packs', 'POST /v1/assistant/threads/lookup'],
};
