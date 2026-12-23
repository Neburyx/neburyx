import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { parseMapping } from '../mapping/load.js';
import { fakeClock, gateRequest, harness, LOCAL_PRINCIPAL, TEST_CURSOR_KEY, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { normalizedOf, onlineIndexesOf, searchModelOf, type StoredNode, type StoredRelationship } from '../testing/search-fixtures.js';
import { allowlistFromMapping } from './allowlist.js';
import { CatalogError, createTemplateCatalog, type TemplateDefinition } from './catalog.js';
import { createCursorCodec, CURSOR_TTL_MS, type CursorPosition } from './cursor/codec.js';
import type { ExecuteCall, ExecuteOutcome } from './executor.js';
import { normalizeModelOf } from './normalize/model.js';
import { SEARCH_EVIDENCE_ID, searchEvidenceTemplate } from './templates/search-evidence.js';
import { SEARCH_EXACT_ID, searchExactTemplate } from './templates/search-exact.js';
import { SEARCH_PREFIX_ID, searchPrefixTemplate } from './templates/search-prefix.js';
import { SEARCH_RELATED_ID, searchRelatedTemplate } from './templates/search-related.js';
import type { GatePage } from './types.js';

const mapping = parseMapping(
  fileOf(
    baseSource({
      id: 'demo',
      entities: [
        { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'nickname'], reference: ['batchRef', 'ownerRef'] },
        { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId', search: ['gadgetId', 'region'] },
      ],
      relationships: [{ type: 'MADE_FROM', from: 'widget', to: 'gadget', stable_id: 'linkId', evidence: ['recordId', 'docId'] }],
    }),
  ),
  'neburyx.yaml',
);
const [source] = mapping.sources;
if (source === undefined) throw new Error('the mapping has no source');
const catalog = createTemplateCatalog({ templates: [searchExactTemplate, searchRelatedTemplate, searchPrefixTemplate, searchEvidenceTemplate] });
const ONLINE = { sourceId: source.id, entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
const TEXT = 'needle';
const MATCHES = 61;

/** The element IDs of the matches, put in the store out of their order so that the order of a page is the read's and not the store's. */
const shuffled = <Value>(values: readonly Value[]): Value[] => values.map((value, index) => ({ value, key: (index * 37) % values.length })).sort((first, second) => first.key - second.key).map((entry) => entry.value);
const elementIdOf = (index: number): string => `4:n:${index}`;

const widgetsCarrying = (property: string, value: (index: number) => string): StoredNode[] =>
  Array.from({ length: MATCHES }, (_, index) => ({ elementId: elementIdOf(index), label: 'Widget', properties: { widgetId: `W-${index}`, [property]: value(index) } }));

const GADGET: StoredNode = { elementId: '4:g:0', label: 'Gadget', properties: { gadgetId: 'GD-0' } };
const relationships: StoredRelationship[] = Array.from({ length: MATCHES }, (_, index) => ({
  elementId: `5:r:${index}`,
  type: 'MADE_FROM',
  from: { elementId: elementIdOf(index), label: 'Widget', properties: { widgetId: `W-${index}` } },
  to: GADGET,
  properties: { linkId: `L-${index}`, recordId: TEXT },
}));

interface Case {
  readonly name: string;
  readonly templateId: string;
  readonly params: Record<string, unknown>;
  readonly stored: readonly StoredNode[];
  readonly idsOf: (page: GatePage) => readonly string[];
}

const nodeIds = (page: GatePage): readonly string[] => normalizedOf(page).nodes.map((node) => node.ref.stableId);
const edgeIds = (page: GatePage): readonly string[] => normalizedOf(page).edges.flatMap((edge) => ('stableId' in edge.ref ? [edge.ref.stableId] : []));

const CASES: readonly Case[] = [
  { name: 'the exact search', templateId: SEARCH_EXACT_ID, params: { text: TEXT, targets: [{ entityType: 'widget', property: 'nickname', match: 'value' }, { entityType: 'gadget', property: 'region', match: 'value' }] }, stored: shuffled(widgetsCarrying('nickname', () => TEXT)), idsOf: nodeIds },
  { name: 'the related lookup', templateId: SEARCH_RELATED_ID, params: { text: TEXT, targets: [{ entityType: 'widget', property: 'batchRef', match: 'value' }] }, stored: shuffled(widgetsCarrying('batchRef', () => TEXT)), idsOf: nodeIds },
  { name: 'the evidence lookup', templateId: SEARCH_EVIDENCE_ID, params: { text: TEXT, targets: [{ relationshipType: 'MADE_FROM', from: 'widget', to: 'gadget', property: 'recordId', match: 'value' }] }, stored: [], idsOf: edgeIds },
];

function rig(stored: readonly StoredNode[], respond?: (call: ExecuteCall) => Promise<ExecuteOutcome> | undefined, clock = fakeClock()) {
  const model = searchModelOf(stored, () => undefined, shuffled(relationships));
  const executor = new TestExecutor((call) => respond?.(call) ?? model(call));
  const parts = harness({ catalog, executor, modelFor: () => normalizeModelOf(source), allowlistFor: () => allowlist, clock: clock.now });
  return { ...parts, clock };
}
const allowlist = allowlistFromMapping(source);

const read = (templateId: string, params: unknown, overrides: Parameters<typeof gateRequest>[0] = {}) => gateRequest({ sourceId: source.id, templateId, params, limit: 25, indexes: ONLINE, ...overrides });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? error.code : 'not an AppError';
  }
}

/** The signed body of a cursor: readable, as the decisions of the format say, and checked by its signature. */
function bodyOf(cursor: string | undefined): Record<string, unknown> {
  const [, body] = (cursor ?? '').split('.');
  return JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('the declaration of the search templates', () => {
  it.each([
    [SEARCH_EXACT_ID, 'n'],
    [SEARCH_RELATED_ID, 'n'],
    [SEARCH_EVIDENCE_ID, 'r'],
  ])('declares %s paged, bound to the element ID order, with ORDER BY elementId and LIMIT $limit + 1 in every branch and in the union', (id, variable) => {
    const template = catalog.find(id);
    expect(template?.paged).toBe(true);
    expect(template?.sort).toBe('elementId');
    const order = `ORDER BY elementId(${variable}) LIMIT $limit + 1`;
    for (const text of [template?.searchBranches?.value ?? '', template?.searchBranches?.text ?? '']) {
      expect(text).toContain(`($cursor IS NULL OR elementId(${variable}) > $cursor.after)`);
      expect(text).toContain(order);
    }
    expect(template?.cypher).toContain(`} WITH ${variable === 'n' ? 'n, collect(DISTINCT entityType) AS entityTypes' : 'r, a, b'} ${order}`);
  });

  const failure = (definition: TemplateDefinition): string => {
    try {
      createTemplateCatalog({ templates: [definition] });
    } catch (error) {
      if (error instanceof CatalogError) return error.message;
      throw error;
    }
    return 'accepted';
  };
  const branches = searchExactTemplate.searchBranches;
  if (branches === undefined) throw new Error('the search template has no branches');

  it('declares the prefix read paged, bound to the matched value, with its position holding a value and a cut of LIMIT $limit + 1 in every part and in the union', () => {
    const template = catalog.find(SEARCH_PREFIX_ID);
    expect(template?.paged).toBe(true);
    expect(template?.sort).toBe('matchedValue');
    expect(template?.positionValues).toEqual(['value']);
    expect(template?.cypher).toContain('ORDER BY lowest, elementId(n) LIMIT $limit + 1');
    const ordered = template?.searchBranches?.value ?? '';
    expect(ordered.split(' UNION ')).toHaveLength(2);
    for (const part of ordered.split(' UNION ')) expect(part).toContain('LIMIT $limit + 1');
    const unordered = template?.searchBranches?.text ?? '';
    expect(unordered).toContain('$cursor IS NULL');
    expect(unordered).not.toMatch(/ORDER BY/);
  });

  it('refuses a search template that is not paged, or binds another order, or says no next position', () => {
    expect(failure({ ...searchExactTemplate, paged: false, rows: 'one' })).toBe("the template entity-search has search branches and is neither paged by element ID nor declared cutMeans: 'lowerBound'");
    expect(failure({ ...searchExactTemplate, paged: false, cutMeans: 'duplicate' })).toBe("the template entity-search has search branches and is neither paged by element ID nor declared cutMeans: 'lowerBound'");
    expect(failure({ ...searchExactTemplate, sort: 'title' })).toBe('the template entity-search has search branches and is not paged by element ID');
    const { nextPosition: _removed, ...withoutPosition } = searchExactTemplate;
    expect(failure(withoutPosition)).toBe('the template entity-search has search branches and is not paged by element ID');
  });

  it('refuses a branch that does not read after the cursor or does not sort before its limit, and a union that is not sorted', () => {
    const unsorted = 'MATCH (n:@label) WHERE n.@property = $text AND ($cursor IS NULL OR elementId(n) > $cursor.after)@visible RETURN n, @entityType AS entityType LIMIT $limit + 1';
    const noCursor = 'MATCH (n:@label) WHERE n.@property = $text@visible WITH n ORDER BY elementId(n) LIMIT $limit + 1 RETURN n, @entityType AS entityType';
    const message = 'the template entity-search has a branch text that does not read the page after the cursor in ORDER BY elementId(n) LIMIT $limit + 1';
    expect(failure({ ...searchExactTemplate, searchBranches: { ...branches, text: unsorted } })).toBe(message);
    expect(failure({ ...searchExactTemplate, searchBranches: { ...branches, value: noCursor } })).toBe(message);
    expect(failure({ ...searchExactTemplate, cypher: 'CALL { @searchBranches(targets) } WITH n LIMIT $limit + 1 RETURN n' })).toBe('the template entity-search has search branches and its Cypher is not cut in ORDER BY elementId(n) LIMIT $limit + 1');
  });

  it('refuses a capped search template whose branch or statement reads a cursor or sorts before its limit', () => {
    const { sort: _sort, nextPosition: _position, ...capped } = { ...searchExactTemplate, paged: false, cutMeans: 'lowerBound' as const };
    const message = 'the template entity-search has search branches, is not paged and reads a cursor or sorts before its limit';
    expect(failure(capped)).toBe(message);
  });

  it('refuses a prefix template that reads another order, does not cut before it sorts, reads a later page of an unordered target, or names no position value', () => {
    const prefixBranches = searchPrefixTemplate.searchBranches;
    if (prefixBranches === undefined) throw new Error('the prefix template has no branches');
    const id = SEARCH_PREFIX_ID;
    const byElement = prefixBranches.value.replace('ORDER BY n.@property, elementId(n) LIMIT', 'ORDER BY elementId(n) LIMIT');
    const uncut = prefixBranches.value.replace('WITH n ORDER BY n.@property, elementId(n) LIMIT $limit + 1', 'WITH n ORDER BY n.@property, elementId(n)');
    const startsWithBound = prefixBranches.value.replace('n.@property > coalesce($cursor.value, $text) AND n.@property < $upper', 'n.@property STARTS WITH $text AND n.@property > coalesce($cursor.value, $text)');
    const laterPage = prefixBranches.text.replace('$cursor IS NULL AND ', '');
    const sortedUnordered = prefixBranches.text.replace('WITH n LIMIT', 'WITH n ORDER BY n.@property LIMIT');
    const orderMessage = `the template ${id} has an ordered branch text that does not read the page after the cursor in the order of the matched value, cut at LIMIT $limit + 1`;
    const unorderedMessage = `the template ${id} has an unordered branch text that is not read on the first page only, or sorts before its limit`;
    expect(failure({ ...searchPrefixTemplate, searchBranches: { ...prefixBranches, value: byElement } })).toBe(orderMessage);
    expect(failure({ ...searchPrefixTemplate, searchBranches: { ...prefixBranches, value: uncut } })).toBe(orderMessage);
    expect(failure({ ...searchPrefixTemplate, searchBranches: { ...prefixBranches, value: startsWithBound } })).toBe(orderMessage);
    expect(failure({ ...searchPrefixTemplate, searchBranches: { ...prefixBranches, text: laterPage } })).toBe(unorderedMessage);
    expect(failure({ ...searchPrefixTemplate, searchBranches: { ...prefixBranches, text: sortedUnordered } })).toBe(unorderedMessage);
    expect(failure({ ...searchPrefixTemplate, cypher: searchPrefixTemplate.cypher.replace('ORDER BY lowest, elementId(n)', 'ORDER BY elementId(n)') })).toBe(`the template ${id} has search branches and its Cypher is not cut in ORDER BY the matched value, element ID LIMIT $limit + 1`);
    expect(failure({ ...searchPrefixTemplate, positionValues: [] })).toBe(`the template ${id} is paged by the matched value and does not say where the next page starts and that its position holds a value`);
  });

  it('refuses an evidence template that pages by the node and not the relationship', () => {
    const evidence = searchEvidenceTemplate.searchBranches;
    if (evidence === undefined) throw new Error('the evidence template has no branches');
    const byNode = evidence.value.replaceAll('elementId(r)', 'elementId(a)');
    expect(failure({ ...searchEvidenceTemplate, searchBranches: { ...evidence, value: byNode } })).toContain('does not read the page after the cursor in ORDER BY elementId(r)');
  });
});

describe.each(CASES)('$name read page by page', ({ templateId, params, stored, idsOf }) => {
  it('signs the next cursor for this source, person, template, parameters and sort, holding the element ID of the last row shown', async () => {
    const { gate, executor } = rig(stored);
    const page = await gate.run(read(templateId, params));
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const body = bodyOf(page.nextCursor);
    expect(body).toMatchObject({ s: source.id, p: LOCAL_PRINCIPAL.id, o: 'elementId', t: templateId, f: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(executor.calls).toHaveLength(1);
    // the last row shown is the 25th match in element ID order; the 26th only says there is more
    const order = (templateId === SEARCH_EVIDENCE_ID ? relationships : stored).map((value) => value.elementId).sort();
    expect(body['d']).toEqual({ after: order[24], held: 25 });
    expect(executor.calls[0]?.parameters['cursor']).toBeNull();
  });

  it('reads the rows after the cursor only, so three pages over 61 matches return each once, none skipped, in element ID order', async () => {
    const { gate, executor } = rig(stored);
    const first = await gate.run(read(templateId, params));
    const second = await gate.run(read(templateId, params, { cursor: first.nextCursor }));
    const third = await gate.run(read(templateId, params, { cursor: second.nextCursor }));
    expect([idsOf(first).length, idsOf(second).length, idsOf(third).length]).toEqual([25, 25, 11]);
    expect([first.hasMore, second.hasMore, third.hasMore]).toEqual([true, true, false]);
    expect(third.nextCursor).toBeUndefined();
    const all = [...idsOf(first), ...idsOf(second), ...idsOf(third)];
    expect(new Set(all).size).toBe(MATCHES);
    // the hits held travel in the cursor for the gate alone: the statement reads the keyset only
    expect(executor.calls[1]?.parameters['cursor']).toEqual({ after: (bodyOf(first.nextCursor)['d'] as { after: string }).after });
    expect([first.held, second.held, third.held]).toEqual([25, 50, 61]);
    expect(bodyOf(second.nextCursor)['d']).toMatchObject({ held: 50 });
    const after = String((bodyOf(first.nextCursor)['d'] as { after: string }).after);
    const afterSecond = String((bodyOf(second.nextCursor)['d'] as { after: string }).after);
    expect(after < afterSecond).toBe(true);
  });

  it('refuses a cursor from another text, another source, another person, another group or with a changed byte, as CURSOR_INVALIDATED and without reading', async () => {
    const { gate, executor } = rig(stored);
    const first = await gate.run(read(templateId, params));
    const cursor = first.nextCursor ?? '';
    const changed = cursor.slice(0, 10) + (cursor[10] === 'A' ? 'B' : 'A') + cursor.slice(11);
    const otherTemplate = templateId === SEARCH_RELATED_ID ? SEARCH_EXACT_ID : SEARCH_RELATED_ID;
    const otherParams = otherTemplate === SEARCH_RELATED_ID ? { text: TEXT, targets: [{ entityType: 'widget', property: 'batchRef', match: 'value' }] } : { text: TEXT, targets: [{ entityType: 'widget', property: 'nickname', match: 'value' }] };
    const refused = [
      read(templateId, { ...params, text: `${String(params['text'])}x` }, { cursor }),
      read(templateId, params, { cursor, sourceId: 'another-source', indexes: { ...ONLINE, sourceId: 'another-source' } }),
      read(templateId, params, { cursor, principal: { ...LOCAL_PRINCIPAL, id: 'another-person' } }),
      read(otherTemplate, otherParams, { cursor }),
      read(templateId, params, { cursor: changed }),
    ];
    const calls = executor.calls.length;
    for (const request of refused) expect(await codeOf(gate.run(request))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(calls);
  });

  it('refuses a cursor whose count of hits held was edited, and a signed position without a whole, non-negative count, as CURSOR_INVALIDATED and without reading', async () => {
    const { gate, executor, clock } = rig(stored);
    const first = await gate.run(read(templateId, params));
    const [version, , mac] = (first.nextCursor ?? '').split('.');
    const body = bodyOf(first.nextCursor);
    const position = body['d'] as Record<string, unknown>;
    const edited = `${version}.${Buffer.from(JSON.stringify({ ...body, d: { ...position, held: 0 } }), 'utf8').toString('base64url')}.${mac}`;
    // a cursor signed with the gate's own key and binding, so only the gate's reading of the count refuses it
    const codec = createCursorCodec({ key: TEST_CURSOR_KEY, clock: clock.now });
    const binding = { source: String(body['s']), principal: String(body['p']), policyVersion: String(body['pv']), filterHash: String(body['f']), sort: String(body['o']), target: String(body['t']), targetVersion: String(body['tv']) };
    const after = String(position['after']);
    const positions: readonly CursorPosition[] = [{ after }, { after, held: -1 }, { after, held: 2.5 }, { after, held: '25' }];
    const signed = positions.map((positionOf) => codec.mint(binding, positionOf));
    expect(await gate.run(read(templateId, params, { cursor: codec.mint(binding, { after, held: 25 }) }))).toMatchObject({ held: 50 });
    const calls = executor.calls.length;
    for (const cursor of [edited, ...signed]) expect(await codeOf(gate.run(read(templateId, params, { cursor })))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(calls);
  });

  it('refuses a cursor once it has expired', async () => {
    const { gate, clock } = rig(stored);
    const first = await gate.run(read(templateId, params));
    clock.advance(CURSOR_TTL_MS);
    expect(await codeOf(gate.run(read(templateId, params, { cursor: first.nextCursor })))).toBe('CURSOR_INVALIDATED');
  });

  it('fails a page whose sorted read exceeds the transaction timeout with QUERY_TIMEOUT and its budget, returns no row, and keeps the cursor of the previous page usable', async () => {
    let timeouts = 1;
    const { gate } = rig(stored, (call) => (call.parameters['cursor'] !== null && timeouts-- > 0 ? Promise.resolve({ status: 'timeout' }) : undefined));
    const first = await gate.run(read(templateId, params));
    const failed = await gate.run(read(templateId, params, { cursor: first.nextCursor })).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(AppError);
    expect(failed).toMatchObject({ code: 'QUERY_TIMEOUT', details: { timeoutMs: 5000 } });
    const retried = await gate.run(read(templateId, params, { cursor: first.nextCursor }));
    expect(idsOf(retried)).toHaveLength(25);
    expect(idsOf(retried).some((id) => idsOf(first).includes(id))).toBe(false);
  });
});

describe('a node found through two properties', () => {
  it('is on one page only, once, when the pages are read', async () => {
    const both: StoredNode[] = Array.from({ length: 30 }, (_, index) => ({ elementId: elementIdOf(index), label: 'Widget', properties: { widgetId: index === 7 ? TEXT : `W-${index}`, nickname: TEXT } }));
    const { gate } = rig(both);
    const params = { text: TEXT, targets: [{ entityType: 'widget', property: 'widgetId', match: 'value' }, { entityType: 'widget', property: 'nickname', match: 'value' }] };
    const first = await gate.run(read(SEARCH_EXACT_ID, params));
    const second = await gate.run(read(SEARCH_EXACT_ID, params, { cursor: first.nextCursor }));
    const all = [...nodeIds(first), ...nodeIds(second)];
    expect(all).toHaveLength(30);
    expect(all.filter((id) => id === TEXT)).toHaveLength(1);
  });
});


describe('the prefix read through the gate, page by page', () => {
  const PREFIX = 'nee';
  const valueOf = (index: number): string => `needle-${String(index).padStart(3, '0')}`;
  const valueTargets = [{ entityType: 'widget', property: 'nickname', match: 'value' }];
  const params = { text: PREFIX, targets: valueTargets };
  const stored = shuffled(widgetsCarrying('nickname', valueOf));
  const orderedIds = [...stored].sort((first, second) => String(first.properties['nickname']).localeCompare(String(second.properties['nickname']))).map((node) => String(node.properties['widgetId']));
  const positionOf = (cursor: string | undefined): { readonly after: string; readonly value: string; readonly held: number } => {
    const position = bodyOf(cursor)['d'];
    return position as { after: string; value: string; held: number };
  };

  it('answers the first page in the order of the matched value, with a cursor that holds the last row shown and the value it matched', async () => {
    const { gate, executor } = rig(stored);
    const page = await gate.run(read(SEARCH_PREFIX_ID, params));
    expect(nodeIds(page)).toEqual(orderedIds.slice(0, 25));
    expect(page.hasMore).toBe(true);
    expect(positionOf(page.nextCursor)).toEqual({ after: expect.any(String), value: valueOf(24), held: 25 });
    expect(bodyOf(page.nextCursor)).toMatchObject({ o: 'matchedValue', t: SEARCH_PREFIX_ID });
    expect(executor.calls[0]?.parameters['cursor']).toBeNull();
  });

  it('reads the rows after the cursor only, so three pages over 61 matches return each once, none skipped, in the order of the value', async () => {
    const { gate, executor } = rig(stored);
    const first = await gate.run(read(SEARCH_PREFIX_ID, params));
    const second = await gate.run(read(SEARCH_PREFIX_ID, params, { cursor: first.nextCursor }));
    const third = await gate.run(read(SEARCH_PREFIX_ID, params, { cursor: second.nextCursor }));
    expect([nodeIds(first).length, nodeIds(second).length, nodeIds(third).length]).toEqual([25, 25, 11]);
    expect([first.hasMore, second.hasMore, third.hasMore]).toEqual([true, true, false]);
    expect(third.nextCursor).toBeUndefined();
    expect([...nodeIds(first), ...nodeIds(second), ...nodeIds(third)]).toEqual(orderedIds);
    expect([first.held, second.held, third.held]).toEqual([25, 25, 25]);
    expect(executor.calls[1]?.parameters['cursor']).toEqual({ after: positionOf(first.nextCursor).after, value: valueOf(24) });
  });

  it('reads at most one more than the page for each part of each target, however many entities match', async () => {
    const reads: number[] = [];
    const model = searchModelOf(stored, (rows) => reads.push(rows), shuffled(relationships));
    const counted = new TestExecutor((call) => model(call));
    const parts = harness({ catalog, executor: counted, modelFor: () => normalizeModelOf(source), allowlistFor: () => allowlist });
    const first = await parts.gate.run(read(SEARCH_PREFIX_ID, params));
    await parts.gate.run(read(SEARCH_PREFIX_ID, params, { cursor: first.nextCursor }));
    expect(reads.length).toBeGreaterThan(0);
    expect(Math.max(...reads)).toBeLessThanOrEqual(26);
  });

  it('continues a run of entities that share one value across pages, each once, in element ID order', async () => {
    const same: StoredNode[] = Array.from({ length: 40 }, (_, index) => ({ elementId: `4:t:${String(index).padStart(2, '0')}`, label: 'Widget', properties: { widgetId: `W-${index}`, nickname: 'needle-same' } }));
    const after: StoredNode = { elementId: '4:t:99', label: 'Widget', properties: { widgetId: 'W-after', nickname: 'needle-zzz' } };
    const { gate } = rig(shuffled([...same, after]));
    const first = await gate.run(read(SEARCH_PREFIX_ID, params));
    const second = await gate.run(read(SEARCH_PREFIX_ID, params, { cursor: first.nextCursor }));
    expect(positionOf(first.nextCursor).value).toBe('needle-same');
    expect([...nodeIds(first), ...nodeIds(second)]).toEqual([...same.map((node) => String(node.properties['widgetId'])), 'W-after']);
    expect(second.hasMore).toBe(false);
  });

  it('never holds more hits than the distinct entities when an entity matched through two properties comes on two pages', async () => {
    const twice: StoredNode[] = Array.from({ length: 30 }, (_, index) => ({ elementId: elementIdOf(index), label: 'Widget', properties: { widgetId: `needle-z${String(index).padStart(3, '0')}`, nickname: valueOf(index) } }));
    const { gate } = rig(shuffled(twice));
    const twoTargets = { text: PREFIX, targets: [...valueTargets, { entityType: 'widget', property: 'widgetId', match: 'value' }] };
    const first = await gate.run(read(SEARCH_PREFIX_ID, twoTargets));
    const second = await gate.run(read(SEARCH_PREFIX_ID, twoTargets, { cursor: first.nextCursor }));
    const ids = [...nodeIds(first), ...nodeIds(second)];
    expect(ids.length).toBeGreaterThan(new Set(ids).size);
    expect(first.held).toBeLessThanOrEqual(30);
    expect(second.held).toBeLessThanOrEqual(30);
    expect(second.held).toBeLessThanOrEqual(new Set(ids).size);
  });

  it('reads every part of the statement of a page in the order of the value with a cut of its own, and gives a target with no ordered index no later page', async () => {
    const { gate, executor } = rig(shuffled(stored));
    const mixed = { text: PREFIX, targets: [...valueTargets, { entityType: 'gadget', property: 'region', match: 'text' }] };
    const first = await gate.run(read(SEARCH_PREFIX_ID, mixed));
    await gate.run(read(SEARCH_PREFIX_ID, mixed, { cursor: first.nextCursor }));
    for (const call of executor.calls) {
      const parts = call.cypher.split(' UNION ');
      expect(parts.length).toBeGreaterThanOrEqual(3);
      for (const part of parts.filter((text) => text.includes('n.nickname'))) {
        expect(part).toMatch(/WITH n ORDER BY (elementId\(n\)|n\.nickname, elementId\(n\)) LIMIT \$limit \+ 1/);
        expect(part).not.toContain('STARTS WITH');
      }
      for (const part of parts.filter((text) => text.includes('n.region'))) {
        expect(part).toContain('$cursor IS NULL');
        expect(part).not.toMatch(/ORDER BY/);
        expect(part).toContain('LIMIT $limit + 1');
      }
      expect(call.cypher).toMatch(/ORDER BY lowest, elementId\(n\) LIMIT \$limit \+ 1/);
    }
  });

  it('puts a target with no ordered index on the first page only, and no later page returns its rows', async () => {
    const gadgets: StoredNode[] = Array.from({ length: 5 }, (_, index) => ({ elementId: `4:g:${index}`, label: 'Gadget', properties: { gadgetId: `GD-${index}`, region: `needle-!${index}` } }));
    const { gate } = rig(shuffled([...stored, ...gadgets]));
    const both = { text: PREFIX, targets: [...valueTargets, { entityType: 'gadget', property: 'region', match: 'text' }] };
    const first = await gate.run(read(SEARCH_PREFIX_ID, both));
    const second = await gate.run(read(SEARCH_PREFIX_ID, both, { cursor: first.nextCursor }));
    expect(nodeIds(first).filter((id) => id.startsWith('GD-'))).toHaveLength(5);
    expect(nodeIds(second).filter((id) => id.startsWith('GD-'))).toEqual([]);
    expect(nodeIds(second)).toHaveLength(25);
  });

  it('withholds the cursor of a page that ends on a value over the value bound, and says there is more', async () => {
    const long = (index: number): string => `${valueOf(index)}-${'x'.repeat(2000)}`;
    const { gate } = rig(shuffled(widgetsCarrying('nickname', long)));
    const page = await gate.run(read(SEARCH_PREFIX_ID, params));
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBeUndefined();
    expect(page.cursorWithheld).toBe(true);
  });

  it('refuses a cursor from another text, source, person, template, mask or with a changed byte, as CURSOR_INVALIDATED and without reading', async () => {
    const { gate, executor } = rig(stored);
    const first = await gate.run(read(SEARCH_PREFIX_ID, params));
    const cursor = first.nextCursor ?? '';
    const changed = cursor.slice(0, 10) + (cursor[10] === 'A' ? 'B' : 'A') + cursor.slice(11);
    const refused = [
      read(SEARCH_PREFIX_ID, { ...params, text: 'need' }, { cursor }),
      read(SEARCH_PREFIX_ID, params, { cursor, sourceId: 'another-source', indexes: { ...ONLINE, sourceId: 'another-source' } }),
      read(SEARCH_PREFIX_ID, params, { cursor, principal: { ...LOCAL_PRINCIPAL, id: 'another-person' } }),
      read(SEARCH_EXACT_ID, { text: PREFIX, targets: valueTargets }, { cursor }),
      read(SEARCH_PREFIX_ID, params, { cursor, mask: true }),
      read(SEARCH_PREFIX_ID, params, { cursor: changed }),
    ];
    const calls = executor.calls.length;
    for (const request of refused) expect(await codeOf(gate.run(request))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(calls);
  });

  it('refuses a cursor once it has expired, and a signed position that has no value or element ID of text', async () => {
    const { gate, executor, clock } = rig(stored);
    const first = await gate.run(read(SEARCH_PREFIX_ID, params));
    const body = bodyOf(first.nextCursor);
    const codec = createCursorCodec({ key: TEST_CURSOR_KEY, clock: clock.now });
    const binding = { source: String(body['s']), principal: String(body['p']), policyVersion: String(body['pv']), filterHash: String(body['f']), sort: String(body['o']), target: String(body['t']), targetVersion: String(body['tv']) };
    const after = positionOf(first.nextCursor).after;
    const positions: readonly CursorPosition[] = [{ after }, { value: 'needle-024' }, { after, value: 7 }, { after: 3, value: 'needle-024' }];
    const calls = executor.calls.length;
    for (const position of positions) expect(await codeOf(gate.run(read(SEARCH_PREFIX_ID, params, { cursor: codec.mint(binding, { ...position, held: 25 }) })))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(calls);
    clock.advance(CURSOR_TTL_MS);
    expect(await codeOf(gate.run(read(SEARCH_PREFIX_ID, params, { cursor: first.nextCursor })))).toBe('CURSOR_INVALIDATED');
  });

  it('fails a page that times out with QUERY_TIMEOUT, returns no row, and keeps the cursor of the previous page usable', async () => {
    let timeouts = 1;
    const { gate } = rig(stored, (call) => (call.parameters['cursor'] !== null && timeouts-- > 0 ? Promise.resolve({ status: 'timeout' }) : undefined));
    const first = await gate.run(read(SEARCH_PREFIX_ID, params));
    expect(await codeOf(gate.run(read(SEARCH_PREFIX_ID, params, { cursor: first.nextCursor })))).toBe('QUERY_TIMEOUT');
    expect(nodeIds(await gate.run(read(SEARCH_PREFIX_ID, params, { cursor: first.nextCursor })))).toEqual(orderedIds.slice(25, 50));
  });
});
