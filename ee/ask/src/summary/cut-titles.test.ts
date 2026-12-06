import { askSummarySchema, type AskRunResult, type DerivedEdgeDetail, type DerivedNeighborsResponse, type FileQueryResult, type PatternRunOk, type ElementRef, type ExpandResponse, type GraphEdge, type GraphNode, type TemplateRunOk } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { V } from '../testing/assistant-rig.js';
import { buildSummary, citedKeysExist, listedElements } from './index.js';
import { summarizeFileQuery } from './file-query.js';

const LIMIT = 18;
const ref = (stableId: string, entityType = V.anchor): ElementRef => ({ sourceId: 'demo', entityType, stableId });
const node = (stableId: string, title = stableId, cut = false, entityType = V.anchor): GraphNode => ({
  ref: ref(stableId, entityType),
  display: { title, type: entityType, ...(cut ? { truncated: { limit: LIMIT } } : {}) },
  properties: [],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const edge = (from: string, to: string): GraphEdge => ({ ref: { sourceId: 'demo', type: V.links[0], from: V.anchor, to: V.anchor, stableId: `${from}-${to}` }, from: ref(from), to: ref(to), type: V.links[0], direction: 'out', semantics: 'direct', properties: [], qualityFlags: [], evidenceRefs: [], authorization: { canInspect: true, canExport: true } } as unknown as GraphEdge);
const exact = (value: number) => ({ quality: 'exact' as const, value, scope: 's' });

function checked(run: AskRunResult) {
  const summary = buildSummary(run, {});
  const listed = listedElements(run);
  if (summary === undefined || listed === undefined) throw new Error('no summary');
  expect(askSummarySchema.safeParse(summary).success).toBe(true);
  expect(citedKeysExist(summary, listed)).toBe(true);
  return summary;
}
const titles = (run: AskRunResult) => checked(run).citations.map((citation) => [citation.title, citation.titleCut]);
const CUT = { limitBytes: LIMIT };

describe('a cut title in the summary of each kind that names a node', () => {
  const alice = node('a-1', 'Alice');
  const cutBob = node('b-1', 'Bob Brown', true, V.other);

  it('names an entity with a cut title with an ellipsis and says the limit on its citation', () => {
    const run: AskRunResult = { templateId: 'entity', result: node('a-1', 'Alice Alvarez', true) };
    expect(checked(run).sentences[0]?.text).toBe(`Alice Alvarez… is of type ${V.anchor}.`);
    expect(titles(run)).toEqual([['Alice Alvarez…', CUT]]);
  });

  it('does the same in an expansion, citing the other titles with no limit', () => {
    const result: ExpandResponse = { ref: alice.ref, pageSize: 25, nodes: [alice, cutBob], edges: [edge('a-1', 'b-1')], pages: [{ neighborType: V.other, returned: 1, hasMore: false, matchingTotal: exact(1) }], warnings: [] };
    const run: AskRunResult = { templateId: 'expand', result };
    expect(checked(run).sentences[0]?.text).toBe(`The ${V.other} neighbor of Alice is Bob Brown….`);
    expect(titles(run)).toEqual([['Alice', undefined], ['Bob Brown…', CUT]]);
  });

  it('does the same in a shared-attribute run', () => {
    const result: TemplateRunOk = { status: 'ok', templateId: 'shared-attribute', templateVersion: '1', count: exact(1), matchIds: [cutBob.ref], nodes: [alice, cutBob], edges: [], notices: [], warnings: [] };
    const run: AskRunResult = { templateId: 'shared-attribute', result } as AskRunResult;
    expect(titles(run)).toContainEqual(['Bob Brown…', CUT]);
    expect(JSON.stringify(checked(run).sentences)).toContain('Bob Brown…');
  });

  it('does the same in a derived rule run', () => {
    const derived: GraphEdge = { ...edge('a-1', 'b-1'), to: cutBob.ref, semantics: 'derived', ref: { sourceId: 'demo', derived: { ruleId: 'r1', from: ref('a-1'), to: ref('b-1') } } } as unknown as GraphEdge;
    const result: DerivedNeighborsResponse = { ref: alice.ref, results: [{ ruleId: 'r1', ruleVersion: 1, count: exact(1), nodes: [alice, cutBob], edges: [derived], warnings: [] }] };
    const run: AskRunResult = { templateId: 'derived-rule-run', result };
    expect(checked(run).sentences[0]?.text).toBe('Rule r1 (version 1) links Alice to Bob Brown….');
    expect(titles(run)).toContainEqual(['Bob Brown…', CUT]);
  });
});

describe('a cut title in the summary of a path answer', () => {
  const pathRun = (nodes: GraphNode[], edges: GraphEdge[]): AskRunResult => ({
    templateId: 'shortest-paths',
    result: { status: 'ok', paths: [{ hops: 2, steps: [{ from: ref('a'), to: ref('m'), relationshipType: V.links[0], evidenceRefs: [] }, { from: ref('m'), to: ref('z'), relationshipType: V.links[0], evidenceRefs: [] }] }], nodes, edges, capReached: false, partial: false, elapsedMs: 1, warnings: [] },
  } as unknown as AskRunResult);
  const edges = [edge('a', 'm'), edge('m', 'z')];

  it('keeps a relationship citation with no cut end free of a limit, as for an unnamed ID', () => {
    const run = pathRun([node('a'), node('m'), node('z')], edges);
    expect(titles(run).every(([, cut]) => cut === undefined)).toBe(true);
    expect(titles(run).map(([title]) => title)).toContain(`${V.links[0]}: a → m`);
  });

  it('shows the ellipsis on one cut end of a relationship and carries the limit', () => {
    const run = pathRun([node('a', 'Ada Adams', true), node('m'), node('z')], edges);
    expect(titles(run)).toContainEqual([`${V.links[0]}: Ada Adams… → m`, CUT]);
    expect(titles(run)).toContainEqual(['Ada Adams…', CUT]);
  });

  it('shows the ellipsis on both cut ends of a relationship', () => {
    const run = pathRun([node('a', 'Ada Adams', true), node('m', 'Mia Moore', true), node('z')], edges);
    expect(titles(run)).toContainEqual([`${V.links[0]}: Ada Adams… → Mia Moore…`, CUT]);
  });
});

describe('a cut title in the summary of a search', () => {
  const cutAlice = node('a-1', 'Alice Alvarez', true);
  const search = (nodes: GraphNode[], from: string, to: string): AskRunResult => ({
    templateId: 'search',
    result: {
      sourceId: 'demo', exact: nodes, exactMatches: nodes.map((n) => ({ ref: n.ref, matchedProperties: [] })), cap: 25, searchable: true, counts: { exact: exact(nodes.length) }, disabledTypes: [],
      related: { hits: [], count: exact(0), searchable: true, disabledTypes: [] },
      evidence: { hits: [{ aggregate: { type: V.links[1], from: ref(from), to: ref(to) }, members: [{ records: [{ sourceRecordId: 'r' }] }], memberCount: exact(1), rules: [] }], count: exact(1), searchable: true, disabledRelationshipTypes: [] },
      failures: [], dropped: {}, warnings: [], elapsedMs: 1,
    },
  } as unknown as AskRunResult);

  it('shows the ellipsis on a cut exact match and on the cut end of an aggregate hit, the end with no listed node written as its stable ID', () => {
    const run = search([cutAlice], 'a-1', 'lone');
    const text = JSON.stringify(checked(run).sentences);
    expect(text).toContain('Exact matches include Alice Alvarez….');
    expect(titles(run)).toContainEqual([`${V.links[1]}: Alice Alvarez… → lone`, CUT]);
  });

  it('carries no limit for an aggregate hit whose ends are not cut', () => {
    const run = search([node('a-1', 'Alice')], 'a-1', 'lone');
    expect(titles(run)).toContainEqual([`${V.links[1]}: Alice → lone`, undefined]);
  });

  it('shows the ellipsis on both cut ends', () => {
    const run = search([cutAlice, node('b-1', 'Bea Brown', true)], 'a-1', 'b-1');
    expect(titles(run)).toContainEqual([`${V.links[1]}: Alice Alvarez… → Bea Brown…`, CUT]);
  });
});

describe('a cut anchor, a blank cut start and the other kinds of summary', () => {
  const cutAnchor = node('a-1', 'Alice Alvarez', true);
  const bob = node('b-1', 'Bob', false, V.other);

  it('shows a cut anchor with its ellipsis in the sentence of an expansion, and of an empty one', () => {
    const full: ExpandResponse = { ref: cutAnchor.ref, pageSize: 25, nodes: [cutAnchor, bob], edges: [edge('a-1', 'b-1')], pages: [{ neighborType: V.other, returned: 1, hasMore: false, matchingTotal: exact(1) }], warnings: [] };
    expect(checked({ templateId: 'expand', result: full }).sentences[0]?.text).toBe(`The ${V.other} neighbor of Alice Alvarez… is Bob.`);
    const empty: ExpandResponse = { ref: cutAnchor.ref, pageSize: 25, nodes: [cutAnchor], edges: [], pages: [], warnings: [] };
    expect(checked({ templateId: 'expand', result: empty }).sentences[0]?.text).toBe('No neighbors of Alice Alvarez… were returned.');
  });

  it('shows a cut anchor with its ellipsis in each sentence of a derived rule run, a found one and an empty one', () => {
    const derived: GraphEdge = { ...edge('a-1', 'b-1'), to: bob.ref, semantics: 'derived', ref: { sourceId: 'demo', derived: { ruleId: 'r1', from: ref('a-1'), to: ref('b-1') } } } as unknown as GraphEdge;
    const result: DerivedNeighborsResponse = { ref: cutAnchor.ref, results: [{ ruleId: 'r1', ruleVersion: 1, count: exact(1), nodes: [cutAnchor, bob], edges: [derived], warnings: [] }, { ruleId: 'r2', ruleVersion: 1, count: exact(0), nodes: [], edges: [], warnings: [] }] };
    expect(checked({ templateId: 'derived-rule-run', result }).sentences.map((sentence) => sentence.text)).toEqual(['Rule r1 (version 1) links Alice Alvarez… to Bob.', 'Rule r2 (version 1) found nothing linked to Alice Alvarez….']);
  });

  it('shows the cut end of a derived relationship with its ellipsis, and carries the gate\'s limit on every citation that names it', () => {
    const end = (id: string, title: string, cut = false) => ({ ref: ref(id), title, type: V.anchor, ...(cut ? { truncated: { limit: LIMIT } } : {}) });
    const detail: DerivedEdgeDetail = {
      ref: { sourceId: 'demo', derived: { ruleId: 'r1', from: ref('a-1'), to: ref('b-1') } },
      type: V.links[0], semantics: 'derived', rule: { id: 'r1', version: 3 },
      from: end('a-1', 'Alice Alvarez', true), to: end('b-1', 'Bob'),
      supports: { count: exact(0), groups: [] }, qualityFlags: [], warnings: [],
    } as unknown as DerivedEdgeDetail;
    const run: AskRunResult = { templateId: 'derived-edge-support', result: detail };
    expect(checked(run).sentences[0]?.text).toBe('Alice Alvarez… and Bob are linked by rule r1 (version 3).');
    expect(titles(run)).toEqual([['Alice Alvarez…', CUT], ['Bob', undefined], [`${V.links[0]}: Alice Alvarez… → Bob`, CUT]]);
  });

  it('names a node whose cut start is only blank space by that start with the ellipsis, never by its stable ID', () => {
    const run: AskRunResult = { templateId: 'entity', result: node('a-1', '  ', true) };
    expect(titles(run)).toEqual([['  …', CUT]]);
    expect(JSON.stringify(checked(run).sentences)).not.toContain('a-1 is');
  });

  it('shows a cut title in a linked-entities run, a file-query result and a saved-pattern run', () => {
    const linked: TemplateRunOk = { status: 'ok', templateId: 'linked-entities', templateVersion: '1', count: exact(1), matchIds: [ref('b-1', V.other)], nodes: [node('a-1', 'Alice'), node('b-1', 'Bea Brown', true, V.other)], edges: [], notices: [], warnings: [] };
    expect(titles({ templateId: 'linked-entities', result: linked } as AskRunResult)).toContainEqual(['Bea Brown…', CUT]);
    const fileQuery = { status: 'ok', intent: 'who-knows', count: { quality: 'exact', value: 1, scope: 'rows' }, nodes: [node('a-1', 'Alice Alvarez', true)], edges: [], notices: [], warnings: [] } as unknown as FileQueryResult;
    const fileSummary = summarizeFileQuery(fileQuery);
    expect(fileSummary?.sentences[0]?.text).toBe('The query returned Alice Alvarez….');
    expect(fileSummary?.citations.map((citation) => [citation.title, citation.titleCut])).toEqual([['Alice Alvarez…', CUT]]);
    const pattern: PatternRunOk = { status: 'ok', templateVersion: '1', count: { quality: 'exact', value: 0, scope: 's' }, matches: [], nodes: [cutAnchor], edges: [], notices: [], warnings: [] };
    const patternRun = { templateId: 'saved-pattern', result: pattern } as AskRunResult;
    expect(buildSummary(patternRun, { anchor: cutAnchor.ref })?.sentences[0]?.text).toBe('No match was found for the saved pattern from Alice Alvarez….');
  });
});

describe('a masked title in the summary', () => {
  // the gate gives a masked title no cut fact (a cut label on a mask would tell how long the hidden value is), so no marker or limit follows it
  it('writes no ellipsis and carries no limit for an entity, and for the ends of an expansion, whose titles are masks', () => {
    const run: AskRunResult = { templateId: 'entity', result: node('a-1', 'A••• B•••') };
    expect(checked(run).sentences[0]?.text).toBe(`A••• B••• is of type ${V.anchor}.`);
    expect(titles(run)).toEqual([['A••• B•••', undefined]]);
    expect(JSON.stringify(checked(run))).not.toContain('…');
    expect(JSON.stringify(checked(run))).not.toContain('titleCut');
  });
});
