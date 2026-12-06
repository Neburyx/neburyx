import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { edgeKey, elementKey } from '../state/keys.js';
import type { LoadedGraph } from '../state/loaded-graph.js';
import { edgeRef, node, ref } from '../state/test-data.js';
import { citationEntries } from './summary-model.js';

const held = (id: string, over: Partial<GraphNode> = {}): GraphNode => ({ ...node('a', id), ref: ref('a', 'kind-a', id), display: { title: `T ${id}`, type: 'kind-a' }, ...over });
const graphOf = (nodes: GraphNode[], edges: GraphEdge[] = []): LoadedGraph => ({ nodes, edges, entities: { quality: 'exact', scope: 'loaded', value: nodes.length }, relationships: { quality: 'exact', scope: 'loaded', value: edges.length } });
const cite = (key: string, kind: 'entity' | 'relationship', elementRef: GraphNode['ref'] | GraphEdge['ref']) => ({ sentences: [{ cites: [key] }], citations: [{ key, kind, ref: elementRef }] }) as never;
const property = (truncated?: { limit: number }, masked = false) => ({ key: 'note', value: 'abc', dataClass: 'text' as const, masked, ...(truncated === undefined ? {} : { truncated }) });

describe('the entries of a live answer for an element with a cut value', () => {
  it('carry the limit for a cited entity whose title or property was cut, and none for a whole or masked one', () => {
    const titleCut = held('1', { display: { title: 'Dear', type: 'kind-a', truncated: { limit: 1024 } } });
    const propertyCut = held('2', { properties: [property({ limit: 512 })] });
    const maskedCut = held('3', { properties: [property({ limit: 512 }, true)] });
    const whole = held('4');
    const entry = (graphNode: GraphNode) => citationEntries(cite(elementKey(graphNode.ref), 'entity', graphNode.ref), graphOf([graphNode]))[0];
    expect(entry(titleCut)?.cut).toEqual({ limit: 1024 });
    expect(entry(propertyCut)?.cut).toEqual({ limit: 512 });
    expect(entry(maskedCut)?.cut).toBeUndefined();
    expect(entry(whole)?.cut).toBeUndefined();
  });

  it('carry the limit for a cited relationship with a cut property', () => {
    const from = held('5');
    const to = held('6');
    const link: GraphEdge = { ref: edgeRef('a', 'rel-1', 'OWNS', 'kind-a', 'kind-a'), from: from.ref, to: to.ref, type: 'OWNS', direction: 'from-to', semantics: 'stored', properties: [property({ limit: 256 })], evidenceRefs: [], qualityFlags: [] };
    expect(citationEntries(cite(edgeKey(link.ref), 'relationship', link.ref), graphOf([from, to], [link]))[0]?.cut).toEqual({ limit: 256 });
  });
});

describe('the title cut of a live answer\'s entry for an element the view holds', () => {
  const entry = (graphNode: GraphNode) => citationEntries(cite(elementKey(graphNode.ref), 'entity', graphNode.ref), graphOf([graphNode]))[0];

  it('is the limit of a cut title and absent for a property cut alone, a masked property cut, a whole title and a relationship', () => {
    expect(entry(held('1', { display: { title: 'Dear', type: 'kind-a', truncated: { limit: 1024 } } }))?.titleCut).toEqual({ limit: 1024 });
    expect(entry(held('2', { properties: [property({ limit: 512 })] }))?.titleCut).toBeUndefined();
    expect(entry(held('3', { properties: [property({ limit: 512 }, true)] }))?.titleCut).toBeUndefined();
    expect(entry(held('4'))?.titleCut).toBeUndefined();
    const from = held('5');
    const to = held('6');
    const link: GraphEdge = { ref: edgeRef('a', 'rel-1', 'OWNS', 'kind-a', 'kind-a'), from: from.ref, to: to.ref, type: 'OWNS', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [] } as never;
    expect(citationEntries(cite(edgeKey(link.ref), 'relationship', link.ref), graphOf([from, to], [link]))[0]?.titleCut).toBeUndefined();
  });

  it('is present for a cut title with a cut property too, and the label ends in the ellipsis', () => {
    const both = held('7', { display: { title: 'Dear', type: 'kind-a', truncated: { limit: 1024 } }, properties: [property({ limit: 512 })] });
    expect(entry(both)?.titleCut).toEqual({ limit: 1024 });
    expect(entry(both)?.label).toBe('Dear…');
  });
});

describe('the title cut of a live answer\'s entry for a citation that records one', () => {
  const stored = { limitBytes: 2048 };
  const citedWith = (graphNode: GraphNode, titleCut: { limitBytes: number } | undefined, title = 'Dear…') => ({ sentences: [{ cites: ['c1'] }], citations: [{ key: 'c1', kind: 'entity', ref: graphNode.ref, title, ...(titleCut === undefined ? {} : { titleCut }) }] }) as never;

  it('is the stored limit when the view holds no node of the citation, and the label is the stored title', () => {
    const away = held('9');
    const entry = citationEntries(citedWith(away, stored), graphOf([]))[0];
    expect(entry?.titleCut).toEqual({ limit: 2048 });
    expect(entry?.label).toBe('Dear…');
  });

  it('is absent when the citation records none: an answer stored before the field, or a whole title', () => {
    expect(citationEntries(citedWith(held('9'), undefined), graphOf([]))[0]?.titleCut).toBeUndefined();
  });

  it('never comes from the stored field when the view holds the element: a whole or masked title now carries no cut', () => {
    const present = held('9');
    expect(citationEntries(citedWith(present, stored), graphOf([present]))[0]?.titleCut).toBeUndefined();
    const cutNow = held('9', { display: { title: 'Dear', type: 'kind-a', truncated: { limit: 1024 } } });
    expect(citationEntries(citedWith(cutNow, stored), graphOf([cutNow]))[0]?.titleCut).toEqual({ limit: 1024 });
  });

  it('is absent for a relationship citation, which the frame does not draw', () => {
    const from = held('5');
    const to = held('6');
    const link: GraphEdge = { ref: edgeRef('a', 'rel-1', 'OWNS', 'kind-a', 'kind-a'), from: from.ref, to: to.ref, type: 'OWNS', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [] } as never;
    const input = { sentences: [{ cites: ['c1'] }], citations: [{ key: 'c1', kind: 'relationship', ref: link.ref, title: 'A… → B', titleCut: stored }] } as never;
    expect(citationEntries(input, graphOf([]))[0]?.titleCut).toBeUndefined();
  });
});
