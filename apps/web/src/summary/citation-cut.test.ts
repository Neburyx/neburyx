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
