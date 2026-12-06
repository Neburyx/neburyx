// @vitest-environment node
import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { profileOf } from '../inspector/inspector-kit.js';
import { elementKey } from '../state/keys.js';
import { shownTitle } from '../cut/cut-label.js';
import { resolveElements } from '../compare/compare-elements.js';
import { menuHeader } from '../workspace/menu-header.js';
import { node } from '../state/test-data.js';
import { cutCountsOf } from './cut-counts.js';
import { entityRows, relationshipRows } from './row-model.js';
import { entityColumns } from './entity-table.js';
import { keyPropertyKey } from './sort-rules.js';

const profile = profileOf();
const held = (id: string, title: string, cut?: number, properties: GraphNode['properties'] = []): GraphNode => ({ ...node('a', id), display: { title, type: 'kind-a', ...(cut === undefined ? {} : { truncated: { limit: cut } }) }, properties });
const graphOf = (nodes: GraphNode[], edges: GraphEdge[] = []) => ({ nodes, edges, entities: { value: nodes.length, quality: 'exact' as const, scope: 'loaded' }, relationships: { value: edges.length, quality: 'exact' as const, scope: 'loaded' } });

describe('a title the gate cut, wherever a title is shown', () => {
  it('ends in "…" in the shared helper, and a whole or empty title is as it was', () => {
    expect(shownTitle({ title: 'Dear claims', truncated: { limit: 1024 } })).toBe('Dear claims…');
    expect(shownTitle({ title: 'Dear claims' })).toBe('Dear claims');
    expect(shownTitle({ title: '', truncated: { limit: 1024 } })).toBe('');
  });

  it('is a cut cell in the Entities table, sorted by the cut key and never as a whole text', () => {
    const [cutRow, wholeRow] = entityRows([held('1', 'Dear claims', 1024), held('2', 'Dear claims')], [], profile);
    expect(cutRow?.title).toEqual({ text: 'Dear claims…', masked: false, cut: { limit: 1024 } });
    expect(wholeRow?.title).toEqual({ text: 'Dear claims', masked: false });
    const entityColumn = entityColumns([], { byKey: new Map(), neighbors: new Map(), sourceName: 'a', profile, masked: new Set() }).find((column) => column.id === 'entity');
    expect(entityColumn?.sortKey?.(cutRow as never)).toEqual({ cut: true, text: 'Dear claims…', limit: 1024 });
    expect(entityColumn?.sortKey?.(wholeRow as never)).toMatchObject({ kind: 'text' });
  });

  it('is a cut cell for a cut key property, and the table counts the row as holding a cut value', () => {
    const subject = held('3', 'Whole', undefined, [{ key: 'holder', value: 'Jordan', dataClass: 'text', masked: false, truncated: { limit: 512 } }]);
    const [row] = entityRows([subject], [], profile);
    expect(row?.keyValues[0]).toEqual({ text: 'Jordan…', masked: false, cut: { limit: 512 } });
    const kinds = new Map();
    const keyOf = (candidate: unknown) => keyPropertyKey(subject, profile, kinds) ?? candidate;
    expect(cutCountsOf([row], [{ id: 'keyProperty', sortKey: () => keyOf(row) }], [{ id: 'keyProperty' } as never], undefined).rows).toBe(1);
  });

  it('is a cut cell at the end of a relationship row', () => {
    const from = held('4', 'Dear claims', 1024);
    const to = held('5', 'Other');
    const link = { ref: { sourceId: 'a', stableId: 'r', type: 'OWNS', fromType: 'kind-a', toType: 'kind-a' }, from: from.ref, to: to.ref, type: 'OWNS', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] } as unknown as GraphEdge;
    const [row] = relationshipRows([link], [from, to], profile);
    expect(row?.from).toMatchObject({ text: 'Dear claims…', cut: { limit: 1024 } });
    expect(row?.to.cut).toBeUndefined();
  });

  it('is a column header with "…" and the cut label in the comparison, and a line with the label in a menu header', () => {
    const subject = held('6', 'Dear claims', 1024);
    const [resolved] = resolveElements(graphOf([subject]), profile, [elementKey(subject.ref)]);
    expect(resolved?.header).toMatchObject({ title: 'Dear claims…', titleCut: { limit: 1024 } });
    const header = menuHeader({ kind: 'node', key: elementKey(subject.ref) } as never, graphOf([subject]), { ...profile, entityTypes: profile.entityTypes.map((type) => ({ ...type, keyed: true })) });
    expect(header?.title).toBe('Dear claims…');
    expect(header?.detail).toContain('title cut');
  });
});

describe('a title the gate flagged as built by the mask', () => {
  const flagged = (title: string, cut?: number): GraphNode => ({ ...held('9', title, cut), display: { title, type: 'kind-a', masked: true, ...(cut === undefined ? {} : { truncated: { limit: cut } }) } });

  it('shows no cut mark even when a cut fact arrives with the flag, and is a masked cell', () => {
    expect(shownTitle(flagged('J••• S•••', 1024).display)).toBe('J••• S•••');
    const [row] = entityRows([flagged('J••• S•••', 1024)], [], profile);
    expect(row?.title).toEqual({ text: 'J••• S•••', masked: true });
  });

  it('is a masked cell for the flag alone, with no property of the title masked', () => {
    const [row] = entityRows([flagged('J••• S•••')], [], profile);
    expect(row?.title.masked).toBe(true);
  });

  it('keeps a cut label on an unflagged cut title', () => {
    expect(shownTitle(held('8', 'Dear claims', 1024).display)).toBe('Dear claims…');
  });
});
