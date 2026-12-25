import { restrictionKeyOf, type Restriction } from '../mapping/narrow.js';
import { sourceViewOf } from '../gate/source-view.js';
import type { SourceAllowlist } from '../gate/types.js';
import { hiddenMapping } from './hidden-types-fixtures.js';

/** The label of the one type the person of these cases may not see. */
export const HIDDEN_LABEL = 'Secret';

/** A source with a node or relationship for every branch of every statement: timed and untimed rows, rows with and without a stable ID, and derived rules with stop lists. */
const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['id', 'code'], reference: ['batchRef'], filterable: ['code'] },
    { type: 'item', label: 'Item', stable_id: 'id', search: ['id'], reference: ['batchRef'], filterable: ['code'], sortable: ['code'] },
    { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] },
    { type: 'secret', label: HIDDEN_LABEL, stable_id: 'id', search: ['id'] },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person', observed_at: 'seenAt', evidence: ['caseRef'] },
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId', evidence: ['caseRef'], filterable: ['weight'], sortable: ['weight'] },
    { type: 'OWNS', from: 'person', to: 'vault' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
    { type: 'OPENS', from: 'person', to: 'vault', observed_at: 'openedAt' },
    { type: 'HOLDS', from: 'person', to: 'secret' },
  ],
  derived: [
    { id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'shared' },
    { id: 'through-vault', from: 'person', to: 'person', via: ['OWNS', 'item', 'KEPT_IN', 'vault', 'OPENS'], rule_version: 1 },
    { id: 'shares-vault', from: 'person', to: 'person', via: ['OPENS', 'vault', 'OPENS'], rule_version: 1, stop_list_property: 'shared' },
    { id: 'through-person', from: 'person', to: 'person', via: ['KNOWS', 'person', 'KNOWS'], rule_version: 1, stop_list_property: 'shared' },
  ],
});

/** The source as the person the type is hidden from reads it. */
export function restrictedAllowlist(restriction: Restriction = { entityTypes: ['secret'], relationshipTypes: [] }): SourceAllowlist {
  const [source] = mapping.sources;
  if (source === undefined || restrictionKeyOf(restriction) === '') throw new Error('the register source is not restricted');
  return sourceViewOf(source, restriction).allowlist;
}

const person = (stableId: string) => ({ sourceId: 'demo', entityType: 'person', stableId });
const anchor = { entityType: 'person', stableId: 'p1' };
const window = { windowFrom: '2026-01-01T00:00:00Z', windowTo: '2026-02-01T00:00:00Z' };
const ends = [person('p1'), person('p2')];

const exact = (match: 'value' | 'text') => ({ text: 'needle', targets: [{ entityType: 'person', property: 'id', match }, { entityType: 'item', property: 'id', match }] });
const referenced = (match: 'value' | 'text') => ({ text: 'needle', targets: [{ entityType: 'person', property: 'batchRef', match }] });
const evidenced = (match: 'value' | 'text') => ({ text: 'needle', targets: [{ relationshipType: 'KNOWS', from: 'person', to: 'person', property: 'caseRef', match }] });
const entityProbe = (match: 'value' | 'text') => ({ text: 'needle', probes: [{ targets: [{ kind: 'search', entityType: 'person', property: 'id', match }, { kind: 'reference', entityType: 'item', property: 'batchRef', match }] }] });
const evidenceProbe = (match: 'value' | 'text') => ({ text: 'needle', probes: [{ targets: [{ kind: 'evidence', relationshipType: 'OWNS', from: 'person', to: 'item', property: 'caseRef', match }] }] });

const expand = (neighborType: string, more: object = {}) => ({ ...anchor, neighborType, direction: 'both', sort: 'observed', ...more });
/** The count takes what a page takes but for its order. */
const counted = (neighborType: string, more: object) => ({ ...anchor, neighborType, direction: 'both', ...more });
const weight = { on: 'relationship', property: 'weight', op: 'eq', value: { kind: 'number', value: 1 } };
const code = { on: 'neighbor', property: 'code', op: 'eq', value: { kind: 'text', value: 'x' } };

const linked = (more: object) => ({ ...anchor, targetType: 'item', via: ['KNOWS', 'OWNS'], direction: 'out', maxHops: 1, ...more });
const shares = (via: string, more: object = {}) => ({ ...anchor, attributeType: 'vault', via, minShared: 1, ...more });
const paths = (direction: string) => ({ ends, via: ['KNOWS', 'OWNS'], direction, maxHops: 3 });

const owns = { relationshipTypes: ['OWNS'], direction: 'out', arrivesAt: 'item' };
const knows = { relationshipTypes: ['KNOWS'], direction: 'out', arrivesAt: 'person' };
const run = (...steps: readonly object[]) => ({ anchorType: 'person', stableId: 'p1', steps });
const PATTERNS = {
  'one step': run(owns),
  'fanned steps': run({ ...knows, fan: { atLeast: 2 } }, { ...owns, fan: { atLeast: 2 } }),
  'a cycle of three steps': run(knows, knows, { ...knows, closesAtAnchor: true }),
  'a windowed and delayed step': run({ ...knows, ...window }, { ...knows, after: 'previous', withinMinutes: 60 }),
  'a step against the direction': run({ ...knows, direction: 'in' }),
  'steps either way': run({ ...knows, direction: 'both' }, { ...owns, direction: 'both' }),
};

/** A case renders one branch of a template for the restricted person: the input, and how many times its statement refuses the hidden label. */
type ReadCase = readonly [params: object, refusals: number];

export interface Proof {
  readonly file: string;
  readonly title: string;
}

export type ReadRow =
  | { readonly kind: 'user'; readonly cases: Readonly<Record<string, ReadCase>>; readonly answer: readonly Proof[] }
  | { readonly kind: 'refused'; readonly params: object; readonly answer: readonly Proof[] }
  /** A read no person asks for by name. `answer` is there when a person's own read causes it, so that what it answers depends on who asks. */
  | { readonly kind: 'system'; readonly reason: string; readonly answer?: readonly Proof[] };

const failsClosed: Proof = { file: 'gate/hidden-types.test.ts', title: 'fails the whole read, with nothing made from its rows, when a hidden record comes back %s' };
const searched: Proof = { file: 'search/search-hidden-types.test.ts', title: 'answers %o as the source without the hidden records would, when one of them sorts before a full page' };
const nextPage: Proof = { file: 'search/search-hidden-types.test.ts', title: 'answers the next page of %s as the source without the hidden records would' };
const expanded: Proof = { file: 'graph/expand-hidden-types.test.ts', title: 'refuses a hidden label on the anchor and on every neighbor of %s, before its order and limit' };
const derivedAnswer: Proof = { file: 'graph/derived-hidden-types.test.ts', title: 'answer as if the mapping did not declare a rule that goes through a restricted type' };
const listedAsAnyone: Proof = { file: 'graph/derived-hidden-types.test.ts', title: 'are listed by the statement of anyone, with the hidden label refused on every node, so the cap counts only what they can see' };
const readAsAnyone: Proof = { file: 'graph/derived-hidden-types.test.ts', title: 'are read by the statement of anyone, with the hidden label refused on every node' };
const chainsOnServer: Proof = { file: 'gate/hidden-types.container.test.ts', title: 'read a derived pair from the chains that can be seen alone, below, at and past the cap, whatever the order the server finds them in' };
const routesOnServer: Proof = { file: 'gate/hidden-types.container.test.ts', title: 'answer the derived routes and a saved derived link of a restricted person as a graph without the hidden records is answered' };
const edgeAnswer: Proof = { file: 'edges/edge-hidden-types.test.ts', title: 'answers %s with NOT_FOUND, records the refusal and reads nothing' };
const linkedAnswer: Proof = { file: 'graph/template-hidden-types.test.ts', title: 'refuses a hidden label on every node of a linked-entities run and its count, the heavy-node checks included' };
const sharedAnswer: Proof = { file: 'graph/template-hidden-types.test.ts', title: 'refuses a hidden label on every node of a shared-attribute run and its count, the stop-list check included' };
const pathsAnswer: Proof = { file: 'graph/paths-hidden-types.test.ts', title: 'refuses a hidden label on each end before the choice among duplicates and on every node of the search' };
const patternAnswer: Proof = { file: 'patterns/run-hidden-types.test.ts', title: 'refuse a hidden label on the anchor and on every node read by %s' };

/** The same reads asked of the application as it starts, with a rule of the mapping file and the shipped policy. */
export const RULE_FILE_SUITE = 'identity/type-rules-reads.test.ts';
const ruledShown: Proof = { file: RULE_FILE_SUITE, title: 'holds nothing hidden in $name' };
const ruledNamed: Proof = { file: RULE_FILE_SUITE, title: 'answers $name as one that does not exist' };

const system = (reason: string, answer?: readonly Proof[]): ReadRow => ({ kind: 'system', reason, ...(answer === undefined ? {} : { answer }) });
const user = (answer: readonly Proof[], cases: Readonly<Record<string, ReadCase>>): ReadRow => ({ kind: 'user', answer, cases });

const batched: Proof = { file: 'graph/read-refs-hidden-types.test.ts', title: 'resolves every form of permitted reference beside the restricted ones, in the order asked' };
const listings: readonly Proof[] = [
  { file: 'gate/hidden-types.test.ts', title: 'serves a listing a caller holds only to a read under the restriction it was made under' },
  { file: 'gate/hidden-types.test.ts', title: 'is not refused by a listing cut short only when the indexes of a hidden type are asked for too' },
];

const patternCases = (refusals: readonly number[]): Readonly<Record<string, ReadCase>> => Object.fromEntries(Object.entries(PATTERNS).map(([name, params], index) => [name, [params, refusals[index] ?? 0]]));

/** One row for every template of the catalog. */
export const HIDDEN_READ_REGISTER: Readonly<Record<string, ReadRow>> = {
  'file-query': { kind: 'refused', params: {}, answer: [{ file: 'gate/file-query-restricted.test.ts', title: 'is refused before it is sent when %s is hidden, masked or not' }] },
  'degree-preview-cheap': { kind: 'refused', params: anchor, answer: [{ file: 'graph/degree-hidden-types.test.ts', title: 'never runs the cheap form, and the gate refuses a request for it before execution (%o)' }] },

  connectivity: system('asks the server for its version; reads no data'),
  capabilities: system('asks the server for its version; reads no data'),
  privileges: system('asks what the login may do; reads no data'),
  'schema-tokens': system('asks which names of the whole mapping the server holds, for the source test the operator runs; answers names, never a record'),
  'schema-indexes': system('asks which indexes serve the names of the view of the person whose read needs them; answers index names, never a record', listings),
  'schema-draft-tokens': system('drafts a mapping from the whole schema; run by the operator from the command line'),
  'schema-draft-indexes': system('drafts a mapping from the whole schema; run by the operator from the command line'),
  'schema-draft-constraints': system('drafts a mapping from the whole schema; run by the operator from the command line'),
  'stable-id-duplicates': system('checks the mapping against the whole source for its diagnostics; answers counts to the operator'),
  'degree-probe': system('learns how the server plans a count, from one node of the whole mapping; answers a plan, never a record'),

  'entity-search': user([searched, nextPage, ruledShown], { 'exact values': [exact('value'), 2], 'exact text': [exact('text'), 2] }),
  'entity-related': user([nextPage, ruledShown], { 'reference values': [referenced('value'), 1], 'reference text': [referenced('text'), 1] }),
  'relationship-evidence': user([nextPage, ruledShown], { 'evidence values': [evidenced('value'), 2], 'evidence text': [evidenced('text'), 2] }),
  'entity-search-prefix': user([searched, nextPage, ruledShown], {
    'ordered values': [{ text: 'needle', targets: [{ entityType: 'person', property: 'id', match: 'value' }] }, 2],
    'unordered text': [{ text: 'needle', targets: [{ entityType: 'person', property: 'id', match: 'text' }] }, 1],
  }),
  'search-facets': user([searched, ruledShown], { 'entity values': [entityProbe('value'), 2], 'entity text': [entityProbe('text'), 2], 'evidence values': [evidenceProbe('value'), 2], 'evidence text': [evidenceProbe('text'), 2] }),
  'entity-related-context': user([{ file: 'search/search-hidden-types.test.ts', title: 'leaves a restricted relationship type out of the evidence search, its pages, the counts and the context' }, ruledShown], { 'both directions': [{ hits: [person('p2')], exact: [person('p1')] }, 4] }),

  'entity-load': user([failsClosed, { file: 'gate/hidden-types.test.ts', title: 'answers NOT_FOUND for %s and reads nothing' }, ruledShown], { 'one entity': [anchor, 1] }),
  'entity-load-many': user([failsClosed, { file: 'graph/read-refs-hidden-types.test.ts', title: 'asks nothing about a restricted reference and answers it as missing, in its place' }, ruledNamed], { 'many entities': [{ entityType: 'person', refs: ends }, 1] }),
  'edge-load': user([failsClosed, edgeAnswer, ruledNamed], { 'one edge': [{ type: 'OWNS', from: 'person', to: 'item', stableId: 'o1' }, 2] }),
  'edge-load-many': user([failsClosed, batched, ruledNamed], { 'many edges': [{ type: 'OWNS', from: 'person', to: 'item', refs: [{ stableId: 'o1' }] }, 2] }),
  'aggregate-sample': user([failsClosed, edgeAnswer, ruledNamed], { 'a timed type': [{ type: 'KNOWS', ends }, 2], 'members with no usable stable ID': [{ type: 'OWNS', ends: [person('p1'), { sourceId: 'demo', entityType: 'item', stableId: 'i2' }] }, 2] }),
  'aggregate-summary': user([batched], { 'a timed type': [{ type: 'KNOWS', ends }, 2], 'members with no usable stable ID': [{ type: 'OWNS', ends: [person('p1'), { sourceId: 'demo', entityType: 'item', stableId: 'i2' }] }, 2] }),
  'aggregate-presence': user([batched], { 'a timed type': [{ type: 'KNOWS', ends }, 2], 'members with no usable stable ID': [{ type: 'OWNS', ends: [person('p1'), { sourceId: 'demo', entityType: 'item', stableId: 'i2' }] }, 2] }),

  'degree-preview-bounded': user([{ file: 'graph/degree-hidden-types.test.ts', title: 'counts the pairs of the narrowed view, each bounded and refusing a hidden label on the far node' }, ruledShown], { 'every pair': [anchor, 5] }),
  'expand-neighbors': user([failsClosed, expanded, ruledShown], {
    'timed rows': [expand('person'), 5],
    'rows with and without a stable ID': [expand('item'), 3],
    'rows with no stable ID': [expand('vault'), 4],
    'filters': [expand('item', { filters: [code, weight], relTypes: ['OWNS'] }), 3],
    'ranked by the neighbor': [expand('item', { rank: { on: 'neighbor', property: 'code', order: 'asc' } }), 5],
    'ranked by the relationship': [expand('item', { rank: { on: 'relationship', property: 'weight', order: 'desc' } }), 5],
    'a window': [expand('person', window), 5],
  }),
  'expand-count': user([expanded, ruledShown], { 'filters': [counted('item', { filters: [code] }), 2], 'a window': [counted('person', window), 3], 'a window over an untimed type': [counted('item', window), 2] }),

  'derived-rule-run': user([failsClosed, derivedAnswer, listedAsAnyone, chainsOnServer, routesOnServer, ruledShown], { 'a stop-listed middle': [{ ...anchor, ruleId: 'through-item' }, 5], 'two middles': [{ ...anchor, ruleId: 'through-vault' }, 7] }),
  'derived-edge-support': user([failsClosed, derivedAnswer, readAsAnyone, chainsOnServer, routesOnServer, ruledNamed], { 'a stop-listed middle': [{ ruleId: 'through-item', ends }, 4], 'two middles': [{ ruleId: 'through-vault', ends }, 5] }),
  'shared-attribute': user([failsClosed, sharedAnswer, ruledShown], { 'no stop list': [shares('OWNS'), 3], 'a stop list': [shares('OPENS'), 4], 'a window': [shares('OPENS', window), 4] }),
  'shared-attribute-count': user([sharedAnswer, ruledShown], { 'no stop list': [shares('OWNS'), 4], 'a stop list': [shares('OPENS'), 5], 'a window': [shares('OPENS', window), 5] }),
  'linked-entities': user([failsClosed, linkedAnswer, ruledShown], { 'one hop': [linked({}), 2], 'two hops past a stop list': [linked({ maxHops: 2 }), 7], 'both directions': [linked({ direction: 'both', maxHops: 2 }), 7], 'a window': [linked({ maxHops: 2, ...window }), 7] }),
  'linked-entities-count': user([linkedAnswer, ruledShown], { 'one hop': [linked({}), 2], 'two hops past a stop list': [linked({ maxHops: 2 }), 8], 'both directions': [linked({ direction: 'both', maxHops: 2 }), 8], 'a window': [linked({ maxHops: 2, ...window }), 8] }),
  'shortest-paths': user([failsClosed, pathsAnswer, ruledShown], { 'along the direction': [paths('out'), 3], 'against it': [paths('in'), 3], 'either way': [paths('both'), 3] }),
  'shortest-paths-count': user([pathsAnswer, ruledShown], { 'along the direction': [paths('out'), 4], 'against it': [paths('in'), 4], 'either way': [paths('both'), 4] }),
  'pattern': user([failsClosed, patternAnswer, ruledShown], patternCases([2, 7, 6, 4, 2, 5])),
  'pattern-count': user([patternAnswer, ruledShown], patternCases([2, 7, 6, 4, 2, 5])),
};

/** The type hidden alone in the cases below: a relationship type, which leaves every label visible, so the statements carry no condition and must not name it. */
export const HIDDEN_RELATIONSHIP = 'OPENS';

/** Reads that cross the relationship type without being asked for it by name. */
export const RELATIONSHIP_ONLY_CASES: readonly (readonly [id: string, params: object])[] = [
  ['expand-neighbors', expand('vault')],
  ['expand-count', counted('vault', window)],
  ['degree-preview-bounded', anchor],
];

/**
 * How many places in each file of the gate write a `MATCH`: a tripwire for a new one, which changes a number here and needs a case in the register. It does not see a branch that a parameter selects at a place
 * already counted; the cases are what cover those.
 */
export const MATCH_SITES: Readonly<Record<string, number>> = {
  'render.ts': 4,
  'templates/aggregate-statement.ts': 5,
  'templates/degree-probe.ts': 1,
  'templates/derived-rule-statement.ts': 7,
  'templates/entity-load-many.ts': 1,
  'templates/entity-load.ts': 1,
  'templates/expand-statement.ts': 7,
  'templates/linked-entities-statement.ts': 5,
  'templates/pattern-statement.ts': 5,
  'templates/related-context-statement.ts': 2,
  'templates/search-evidence.ts': 2,
  'templates/search-facets.ts': 4,
  'templates/search-prefix.ts': 3,
  'templates/search-template.ts': 2,
  'templates/shared-attribute-statement.ts': 8,
  'templates/shortest-paths-statement.ts': 7,
  'templates/stable-id-duplicates.ts': 1,
};
