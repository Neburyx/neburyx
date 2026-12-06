import { createHash } from 'node:crypto';
import { DATA_CLASSES, droppedSchema, edgeSchema, expandPageSchema, MAX_STABLE_ID_BYTES, nodeSchema, propertySchema, TEMPLATE_RUN_NOTICE_CODES, templateRunHeavySchema, templateRunOkSchema, unreferencedHitSchema, type AskFolder, type AskIntent, type GraphProperty, type UnreferencedHit } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { VALUE_BYTES_CEILING, VALUE_BYTES_DEFAULT, VALUE_BYTES_MINIMUM } from '../mapping/budgets.js';
import type { SourceModel } from '../mapping/model.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL, TEST_CURSOR_KEY, TestExecutor } from '../testing/gate.js';
import { guideBlocks, guideTable, unticked } from '../testing/guide.js';
import { testSourceGate } from '../testing/source-gate.js';
import { budgetsFrom } from './assemble.js';
import { boundItems, READ_KINDS, type ReadKind } from './bound.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import { createCursorCodec } from './cursor/codec.js';
import { fileQueryDepsOf } from './file-query.js';
import { noDrops } from './normalize/drops.js';
import { normalizeModelOf } from './normalize/model.js';
import { ELEMENTS_PER_RESULT, READ_ENVELOPE_BYTES } from './read-bytes.js';
import type { Item } from './types.js';

/**
 * The most one read returns, as the mapping guide writes it, holds for a full page at the bound: a file query of `heavy_op_threshold` nodes and relationships, a page of `max_page` unreferenced hits with its
 * cursor and a sample of `max_page` members. Every value is at the bound and every identifier at the fixed cap, in a character JSON escapes to six bytes, the most a text can take. The figure is read from the guide and evaluated here, so the
 * guide and the test cannot differ; its terms are the product's own constants and budgets.
 */

type Expression = { readonly kind: 'number'; readonly value: number } | { readonly kind: 'name'; readonly name: string } | { readonly kind: 'call'; readonly name: string; readonly args: readonly Expression[] } | { readonly kind: 'binary'; readonly op: '+' | '*'; readonly left: Expression; readonly right: Expression };

/** A parser of the guide's figure: numbers, names, `+`, `*`, parentheses and `max(a, b)`; nothing else is read, and nothing is evaluated as code. */
function parse(text: string): Expression {
  const tokens = text.match(/\d+|[a-z_]+|[+*(),]/g) ?? [];
  if (tokens.join('') !== text.replace(/\s+/g, '')) throw new Error(`the figure holds text it cannot read: ${text}`);
  let at = 0;
  const peek = (): string | undefined => tokens[at];
  const take = (expected?: string): string => {
    const token = tokens[at];
    if (token === undefined || (expected !== undefined && token !== expected)) throw new Error(`expected ${expected ?? 'a term'} in ${text}`);
    at += 1;
    return token;
  };
  const primary = (): Expression => {
    const token = take();
    if (token === '(') {
      const inner = sum();
      take(')');
      return inner;
    }
    if (/^\d+$/.test(token)) return { kind: 'number', value: Number(token) };
    if (peek() !== '(') return { kind: 'name', name: token };
    take('(');
    const args = [sum()];
    while (peek() === ',') {
      take(',');
      args.push(sum());
    }
    take(')');
    return { kind: 'call', name: token, args };
  };
  const product = (): Expression => {
    let left = primary();
    while (peek() === '*') left = (take(), { kind: 'binary', op: '*', left, right: primary() });
    return left;
  };
  const sum = (): Expression => {
    let left = product();
    while (peek() === '+') left = (take(), { kind: 'binary', op: '+', left, right: product() });
    return left;
  };
  const expression = sum();
  if (at !== tokens.length) throw new Error(`the figure has text left over: ${text}`);
  return expression;
}

function evaluate(expression: Expression, names: ReadonlyMap<string, number>): number {
  switch (expression.kind) {
    case 'number':
      return expression.value;
    case 'name': {
      const value = names.get(expression.name);
      if (value === undefined) throw new Error(`the figure names ${expression.name}, which is not a term`);
      return value;
    }
    case 'call':
      if (expression.name !== 'max') throw new Error(`the figure calls ${expression.name}`);
      return Math.max(...expression.args.map((arg) => evaluate(arg, names)));
    case 'binary': {
      const [left, right] = [evaluate(expression.left, names), evaluate(expression.right, names)];
      return expression.op === '+' ? left + right : left * right;
    }
  }
}

const FIGURE = guideBlocks().find((block) => block.marker === 'read-bytes');
const LINES = (FIGURE?.text ?? '').split('\n').filter((line) => line.trim() !== '').map((line) => {
  const [name, ...rest] = line.split('=');
  return { name: (name ?? '').trim(), expression: parse(rest.join('=')) };
});

/** The figure evaluated for the budgets and mapping given: each line names a term the next lines may use, and the last is the most one read returns. */
function readBytes(given: Readonly<Record<string, number>>): number {
  const names = new Map(Object.entries(given));
  for (const line of LINES) names.set(line.name, evaluate(line.expression, names));
  return names.get('read') ?? Number.NaN;
}

const ESCAPED = '\u0001';
const atBound = (bound: number): string => ESCAPED.repeat(bound);
const atCap = (text: string): string => text.padEnd(MAX_STABLE_ID_BYTES, ESCAPED);
const overBound = (bound: number): string => ESCAPED.repeat(bound + 7);
const utf8 = (text: string): number => Buffer.byteLength(text, 'utf8');

const TEXT = 'MATCH p = (:Item {itemId: $id})-[:LINKS*1..30]->(:Item) RETURN p';
const intent: AskIntent = { name: 'chain', parameters: ['id'], kind: 'query', query: { text: TEXT, sha256: createHash('sha256').update(TEXT, 'utf8').digest('hex') } };
const folder: AskFolder = { sourceIds: ['alpha'], source: () => ({ classification: { text: '', sha256: '' }, intents: [intent] }), intent: (_source, name) => (name === intent.name ? intent : undefined) };
const sourceFor = (budgets: Record<string, number>) =>
  sourceWith('alpha', {
    entities: [{ type: 'item', label: 'Item', stable_id: 'itemId', title: '{name}', display: { key_properties: ['name', 'note'] } }],
    relationships: [{ type: 'LINKS', from: 'item', to: 'item', stable_id: 'linkId', observed_at: 'seenAt', evidence: ['recordId', 'sourceRef'], filterable: ['memo'], kinds: { memo: 'text' } }],
    budgets: { heavy_op_threshold: 61, ...budgets },
  });
const mapping = mappingOf(sourceFor({}));
const source: SourceModel = mapping.sources[0] ?? failNoSource();
const model = normalizeModelOf(source);
const budgets = budgetsFrom(source);

/** The mapping's terms of the figure: the most projected properties of one type, and the longest name the mapping gives (a source, a type or a property key). */
function mappingTerms(): { readonly properties: number; readonly longest_name: number } {
  const entities = [...model.entitiesByType.values()];
  const properties = Math.max(...entities.map((entity) => entity.projection.length), ...model.relationships.map((row) => row.projection.length));
  const names = [source.id, ...entities.flatMap((entity) => [entity.type, entity.label, ...entity.projection]), ...model.relationships.flatMap((row) => [row.type, row.from, row.to, ...row.projection])];
  return { properties, longest_name: Math.max(...names.map(utf8)) };
}

const termsFor = (bound: number): Record<string, number> => ({
  max_value_bytes: bound,
  max_stable_id_bytes: MAX_STABLE_ID_BYTES,
  max_page: budgets.maxPage,
  heavy_op_threshold: budgets.countCap,
  elements_per_result: ELEMENTS_PER_RESULT,
  property_envelope: READ_ENVELOPE_BYTES.property,
  element_envelope: READ_ENVELOPE_BYTES.element,
  cursor_envelope: READ_ENVELOPE_BYTES.cursor,
  page_envelope: READ_ENVELOPE_BYTES.page,
  ...mappingTerms(),
});

/** One row of a file query: a chain of items joined by relationships, as many as the count cap allows, every value over the bound and every identifier at the fixed cap, whatever the bound. */
function chainRow(bound: number): Record<string, unknown> {
  const nodes = Math.floor((budgets.countCap + 1) / 2);
  const item = (index: number) => ({ $type: 'node', elementId: `n${index}`, labels: ['Item'], properties: { itemId: atCap(`${index}`), name: overBound(bound), note: overBound(bound) } });
  const link = (index: number) => ({
    $type: 'relationship',
    elementId: `r${index}`,
    type: 'LINKS',
    startElementId: `n${index}`,
    endElementId: `n${index + 1}`,
    properties: { linkId: atCap(`${index}`), seenAt: atBound(bound), recordId: atCap(`a${index}`), sourceRef: atCap(`b${index}`), memo: overBound(bound) },
  });
  return { p: { $type: 'path', start: item(0), segments: Array.from({ length: nodes - 1 }, (_unused, index) => ({ relationship: link(index), end: item(index + 1) })) } };
}

async function fileQueryPage(bound: number): Promise<{ readonly bytes: number; readonly elements: number; readonly walked: ReadonlySet<ReadKind> }> {
  const parts = testSourceGate(mappingOf(sourceFor({ max_value_bytes: bound })), { executor: new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [chainRow(bound)] })), fileQueries: fileQueryDepsOf(() => folder) });
  const page = await parts.gate.fileQuery({ traceId: 'tr-read-bytes', principal: LOCAL_PRINCIPAL, sourceId: 'alpha', intent: 'chain', values: { id: '0' } });
  const [item] = page.items;
  const elements = item !== undefined && 'nodes' in item && Array.isArray(item.nodes) && 'edges' in item && Array.isArray(item.edges) ? item.nodes.length + item.edges.length : 0;
  // walked again by the step to learn the kinds the page holds: what the gate returned is already within the bound, so nothing more is cut
  const again = boundItems(page.items, bound);
  expect(again.cut).toBe(0);
  return { bytes: utf8(JSON.stringify(page.items)), elements, walked: again.walked };
}

const textAt = (key: string, bound: number): GraphProperty => ({ key, value: overBound(bound), dataClass: 'text', masked: false });
const widest = (bound: number): GraphProperty[] => Array.from({ length: mappingTerms().properties }, (_unused, index) => textAt(`p${index}`, bound));
const resultOf = (parts: Record<string, unknown>): Item => ({ nodes: [], unreferenced: [], edges: [], dropped: noDrops(), warnings: [], ...parts });

/** A page of `max_page` unreferenced hits, every property and title over the bound, with the cursor of a next page whose time is at the bound and whose stable ID is at the identifier cap. */
function hitsPage(bound: number): { readonly items: readonly Item[]; readonly cursor: string } {
  const hits: UnreferencedHit[] = Array.from({ length: budgets.maxPage }, () => ({ entityType: 'item', title: overBound(bound), properties: widest(bound), reason: 'stable-id-over-bound' }));
  const codec = createCursorCodec({ key: TEST_CURSOR_KEY, clock: () => 1_000_000 });
  const binding = { source: 'alpha', principal: LOCAL_PRINCIPAL.id, policyVersion: 'policy-1', filterHash: 'f'.repeat(64), sort: 'observed-newest', target: 'expand-neighbors', targetVersion: '1' };
  const cursor = codec.mint(binding, { phase: 2, ts: atBound(bound), tk: 3, id: ESCAPED.repeat(MAX_STABLE_ID_BYTES), rtype: 'LINKS', dir: 'out', nType: 'item' });
  return { items: [resultOf({ unreferenced: hits })], cursor };
}

/** A sample of `max_page` members of an aggregate, each with the widest projection over the bound and a time. */
function samplePage(bound: number): readonly Item[] {
  const rows = Array.from({ length: budgets.maxPage }, () => ({ observedAt: atBound(bound), properties: widest(bound) }));
  return [resultOf({ aggregateSample: { order: 'observed-newest', rows } })];
}

describe('the most one read returns', () => {
  it('is written in the guide as a figure of named terms, with no number copied from the budgets or the constants', () => {
    expect(FIGURE, 'the guide has the figure under its marker').toBeDefined();
    expect(LINES.at(-1)?.name).toBe('read');
    const numbers = new Set((FIGURE?.text ?? '').match(/\d+/g) ?? []);
    for (const copied of [VALUE_BYTES_DEFAULT, VALUE_BYTES_CEILING, VALUE_BYTES_MINIMUM, DEFAULT_BUDGETS.maxPage, DEFAULT_BUDGETS.countCap, MAX_STABLE_ID_BYTES, ELEMENTS_PER_RESULT, ...Object.values(READ_ENVELOPE_BYTES)]) expect(numbers.has(String(copied)), String(copied)).toBe(false);
  });

  it('names each kind of item of the list the bound step and the per-read figure share, and how each is kept to the bound', () => {
    expect(guideTable('read-kinds').map(([kind, keptBy]) => [unticked(kind ?? ''), keptBy])).toEqual(Object.entries(READ_KINDS));
  });

  it.each([VALUE_BYTES_MINIMUM, VALUE_BYTES_DEFAULT])('holds for a full page at a bound of %i bytes of every kind the bound step walks', async (bound) => {
    const limit = readBytes(termsFor(bound));
    expect(limit).toBeGreaterThan(0);
    const file = await fileQueryPage(bound);
    expect(file.elements, 'the file query returned as many nodes and relationships as the count cap allows').toBe(budgets.countCap);
    expect(file.bytes).toBeLessThanOrEqual(limit);
    const hits = hitsPage(bound);
    const walked = new Set<ReadKind>(file.walked);
    const measured = [boundItems(hits.items, bound), boundItems(samplePage(bound), bound)];
    for (const page of measured) for (const kind of page.walked) walked.add(kind);
    const [hitsBounded, sampleBounded] = measured;
    expect(utf8(JSON.stringify(hitsBounded?.items)) + utf8(hits.cursor)).toBeLessThanOrEqual(limit);
    expect(utf8(JSON.stringify(sampleBounded?.items))).toBeLessThanOrEqual(limit);
    expect([...walked].sort()).toEqual(Object.entries(READ_KINDS).filter(([, keptBy]) => keptBy === 'cut').map(([kind]) => kind).sort());
  });

  // a file query page holds `heavy_op_threshold` elements, so the figure is taken for that many (a page of results holds more); measured: about 0.30 at the smallest bound and 0.48 at the default
  it.each([
    [VALUE_BYTES_MINIMUM, 0.25],
    [VALUE_BYTES_DEFAULT, 0.45],
  ])('is not looser than the full file query page at a bound of %i bytes by more than a fixed factor, so the figure cannot drift looser unnoticed', async (bound, fraction) => {
    const limit = readBytes({ ...termsFor(bound), max_page: 0 });
    const file = await fileQueryPage(bound);
    expect(file.bytes).toBeGreaterThanOrEqual(limit * fraction);
    expect(file.bytes).toBeLessThanOrEqual(limit);
  });

  it('is evaluated from the guide: a figure that names a term the product does not give fails', () => {
    expect(() => evaluate(parse('read = unknown_term + 1'.split('=')[1] ?? ''), new Map())).toThrow('unknown_term');
    expect(() => parse('1 - 2')).toThrow();
  });
});

/**
 * The fixed bytes of each kind, measured: the fullest shape of that kind the contract allows, checked by its own schema, with every free text empty, every count at the largest safe integer, the longest
 * name of each fixed list of words, and no element, value or name inside it (those are the figure's other terms). Each envelope of the product is the next power of two at or above its kind's largest shape.
 */
describe('the fixed bytes around a value', () => {
  const STAND_IN = 'x';
  const LARGEST = Number.MAX_SAFE_INTEGER;
  const longest = (words: readonly string[]): string => words.reduce((long, word) => (word.length > long.length ? word : long), '');
  const emptied = (shape: unknown): number => utf8(JSON.stringify(shape).replaceAll(`"${STAND_IN}"`, '""'));
  const nextPowerOfTwo = (bytes: number): number => 2 ** Math.ceil(Math.log2(bytes));
  const ref = { sourceId: STAND_IN, entityType: STAND_IN, stableId: STAND_IN };
  const estimated = { value: LARGEST, quality: 'estimated', scope: STAND_IN, observedAt: STAND_IN };
  const label = { limit: VALUE_BYTES_CEILING };
  const times = { observedFirst: STAND_IN, observedLast: STAND_IN, observedAt: STAND_IN, validFrom: STAND_IN, validTo: STAND_IN };
  const edgeOf = (extra: Record<string, unknown>) => ({ from: ref, to: ref, type: STAND_IN, direction: 'from-to', semantics: 'unknown', properties: [], evidenceRefs: [], qualityFlags: [], ...times, ...extra });

  // a property's key and value are the figure's `name` and `value`, quotes included, so their four quotes are taken off; the comma before the next one is added
  const property = emptied(propertySchema.parse({ key: STAND_IN, value: STAND_IN, dataClass: longest(DATA_CLASSES), masked: false, maskedBy: 'request', truncated: label })) - 4 + 1;
  const elements = [
    nodeSchema.parse({ ref, display: { title: STAND_IN, type: STAND_IN, styleRules: [], truncated: label, masked: true }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: false, canExport: false } }),
    edgeSchema.parse(edgeOf({ ref: { sourceId: STAND_IN, type: STAND_IN, from: STAND_IN, to: STAND_IN, stableId: STAND_IN } })),
    edgeSchema.parse(edgeOf({ ref: { sourceId: STAND_IN, aggregate: { type: STAND_IN, from: ref, to: ref } }, memberCount: estimated })),
    edgeSchema.parse(edgeOf({ ref: { sourceId: STAND_IN, derived: { ruleId: STAND_IN, from: ref, to: ref } }, semantics: 'derived', derivation: { ruleId: STAND_IN, ruleVersion: LARGEST, supportingEdgeRefs: [] } })),
    unreferencedHitSchema.parse({ entityType: STAND_IN, title: STAND_IN, properties: [], reason: 'stable-id-over-bound', titleTruncated: label, masked: false }),
  ].map((shape) => emptied(shape) + 1);
  const notices = TEMPLATE_RUN_NOTICE_CODES.map((code) => (code === 'windowNotApplied' ? { code, relationshipTypes: [] } : code === 'supernodesSkipped' ? { code, entities: [] } : { code }));
  const run = { templateId: STAND_IN, templateVersion: STAND_IN, presetId: STAND_IN, notices };
  const dropped = droppedSchema.parse(Object.fromEntries(Object.keys(droppedSchema.shape).map((reason) => [reason, LARGEST])));
  const pages = [
    templateRunOkSchema.parse({ status: 'ok', ...run, count: estimated, matchIds: [], links: [], nodes: [], edges: [], warnings: [] }),
    templateRunHeavySchema.parse({ status: 'heavy', ...run, estimate: { value: LARGEST, quality: 'lowerBound', scope: STAND_IN }, threshold: LARGEST, continueLimit: 1, warnings: [] }),
    expandPageSchema.parse({ neighborType: STAND_IN, returned: LARGEST, hasMore: true, matchingTotal: estimated, nextPageWithheld: true, window: { applied: 'partial', notAppliedTo: [], undatedLeftOut: LARGEST } }),
    resultOf({ unreferenced: [], aggregateSample: { order: 'observed-newest', rows: [] }, dropped }),
  ].map((shape) => emptied([shape]));
  const codec = createCursorCodec({ key: TEST_CURSOR_KEY, clock: () => 1_000_000 });
  const binding = { source: STAND_IN, principal: STAND_IN, policyVersion: STAND_IN, filterHash: 'f'.repeat(64), sort: 'observed-newest', target: 'expand-neighbors', targetVersion: STAND_IN };
  const cursor = utf8(codec.mint(binding, { phase: LARGEST, ts: '', tk: LARGEST, id: '', rtype: '', dir: 'out', nType: '' }));
  const measured = { property, element: Math.max(...elements), cursor, page: Math.max(...pages) };

  it('are the next power of two at or above the largest shape of each kind', () => {
    expect(READ_ENVELOPE_BYTES).toEqual({ property: nextPowerOfTwo(measured.property), element: nextPowerOfTwo(measured.element), cursor: nextPowerOfTwo(measured.cursor), page: nextPowerOfTwo(measured.page) });
  });
});

function failNoSource(): never {
  throw new Error('the mapping has no source');
}
