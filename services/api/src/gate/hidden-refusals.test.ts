import { edgeRefSegmentOf, errorResponseSchema, sourceLinkSegmentOf } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { makeToken } from '../reference/token.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { DECLARED, hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

/** The type a test hides is keyed by a personal value, so how a value or a token of it is taken is compared too. */
const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id' },
    { type: 'member', label: 'Person', stable_id: 'memberId' },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id', pii: [{ property: 'id', class: 'phone' }], link: 'https://records.invalid/vault/{id}', link_carries_value: true },
  ],
  style_rules: [],
  demo_case: undefined,
});

const HIDDEN = 'vault';
const UNDECLARED = 'unheard_of';
const VALUE = '+1-212-555-0100';
const TOKEN = makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: HIDDEN }, VALUE);

interface Request {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: object;
}

const end = (entityType: string) => ({ sourceId: 'demo', entityType, stableId: entityType === 'person' ? 'p1' : 'v1' });
const person = end('person');
/** An end of a path, which names no source of its own. */
const pathEnd = (entityType: string) => ({ entityType, stableId: entityType === 'person' ? 'p1' : 'v1' });
const segment = (value: string): string => encodeURIComponent(value);
const get = (url: string): Request => ({ method: 'GET', url });
const post = (url: string, payload: object): Request => ({ method: 'POST', url, payload });

const requests: readonly (readonly [string, (type: string) => Request])[] = [
  ['an entity read by a token', (type) => get(`/v1/entities/demo/${type}/${segment(TOKEN)}`)],
  ['an entity read by text that is no token', (type) => get(`/v1/entities/demo/${type}/v1?mask=true`)],
  ['a lookup by value', (type) => post('/v1/entities/lookup', { sourceId: 'demo', value: { entityType: type, value: VALUE } })],
  ['a masked lookup by value', (type) => post('/v1/entities/lookup', { sourceId: 'demo', mask: true, value: { entityType: type, value: VALUE } })],
  ['an open by token', (type) => post('/v1/investigations', { sourceId: 'demo', entity: { sourceId: 'demo', entityType: type, stableId: TOKEN } })],
  ['an open by text that is no token', (type) => post('/v1/investigations', { sourceId: 'demo', entity: { sourceId: 'demo', entityType: type, stableId: 'v1' } })],
  ['an open by value', (type) => post('/v1/investigations', { sourceId: 'demo', entity: { sourceId: 'demo', entityType: type, value: VALUE } })],
  ['a masked open by value', (type) => post('/v1/investigations', { sourceId: 'demo', mask: true, entity: { sourceId: 'demo', entityType: type, value: VALUE } })],
  ['a path to an end of the type', (type) => post('/v1/graph/paths', { sourceId: 'demo', from: pathEnd('person'), to: pathEnd(type), relTypes: ['KNOWS'], maxHops: 2, limit: 5 })],
  ['a stored edge', (type) => get(`/v1/edges/${segment(edgeRefSegmentOf({ sourceId: 'demo', type: 'OWNS', from: 'person', to: type, stableId: 'o1' }))}`)],
  ['an aggregate edge', (type) => get(`/v1/edges/${segment(edgeRefSegmentOf({ sourceId: 'demo', aggregate: { type: 'OPENS', from: person, to: end(type) } }))}`)],
  ['a source link of an entity', (type) => get(`/v1/source-links/${segment(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: 'demo', entityType: type, stableId: TOKEN } }))}`)],
];

async function answerTo(request: Request, restriction: Parameters<typeof restrictingPolicy>[0] = { [LOCAL_IDENTITY.principal.id]: { entityTypes: [HIDDEN] } }) {
  const started = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy(restriction), respond: () => Promise.resolve({ status: 'rows', rows: [] }) });
  const response = await started.app.inject({ method: request.method, url: request.url, headers: { accept: 'application/json' }, ...(request.payload === undefined ? {} : { payload: request.payload }) });
  const { code, details } = errorResponseSchema.parse(response.json()).error;
  const answer = { status: response.statusCode, code, details, location: response.headers['location'], statements: started.executor.calls.map((call) => call.cypher), events: started.events.map((event) => [event.action, event.result]) };
  await started.app.close();
  return answer;
}

describe('a person a type is hidden from asks for something of it', () => {
  it.each(requests)('is answered %s as for a type the source does not declare', async (_name, request) => {
    const hidden = await answerTo(request(HIDDEN));
    expect(hidden).toEqual(await answerTo(request(UNDECLARED)));
    expect([hidden.status, hidden.statements, hidden.location]).toEqual([404, [], undefined]);
    expect(hidden.events.map(([, result]) => result)).toEqual(['denied']);
  });

  it('records a type the source does not declare as before for a person nothing is hidden from', async () => {
    const unrestricted = await answerTo(get(`/v1/entities/demo/${UNDECLARED}/v1`), {});
    expect([unrestricted.status, unrestricted.events.map(([, result]) => result)]).toEqual([400, ['refused']]);
  });
});
