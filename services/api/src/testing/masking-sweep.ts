import { readFileSync } from 'node:fs';
import { edgeRefSegmentOf, sourceLinkSegmentOf } from '@neburyx/contracts';
import { z } from 'zod';
import type { ExecuteOutcome } from '../gate/executor.js';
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
/** The same values by the class a mapping gives a `pii` field, for a mapping the sweep did not write. */
export const SENTINEL_BY_CLASS: Readonly<Record<string, string>> = Object.fromEntries(Object.values(SENTINELS).map((sentinel) => [sentinel.class, sentinel.value]));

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
export function sentinelsIn(where: string, text: string): string[] {
  const readings = readingsOf(text);
  return Object.values(SENTINELS)
    .filter(({ value }) => readings.some((reading) => reading.includes(value)))
    .map(({ value }) => `${where} holds ${value}`);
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

/** The reads of the source a person of either role may make, each sent with `mask` absent, false and true. A case added here joins every sweep of reads. */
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
