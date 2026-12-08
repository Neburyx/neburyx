import type { Projection, ProjectionEdge, ToolResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { fanKey, fanMembersOf } from './fan-members.js';

const SOURCE = 'src-1';
const TYPE = 'node_a';
const node = (id: string) => ({ sourceId: SOURCE, entityType: TYPE, stableId: id });
const storedRef = (id: string) => ({ form: 'stored' as const, sourceId: SOURCE, type: 'MOVES', from: TYPE, to: TYPE, stableId: id });
const link = (id: string, from: string, to: string, at?: string): ProjectionEdge => ({ ref: storedRef(id), from: node(from), to: node(to), direction: 'directed', role: 'value', ...(at === undefined ? {} : { observedAt: at }) });
const folded = (from: string, to: string, members: readonly { id: string; at?: string }[] | undefined): ProjectionEdge => ({
  ref: { form: 'aggregate', sourceId: SOURCE, type: 'MOVES', from: node(from), to: node(to) },
  from: node(from),
  to: node(to),
  direction: 'directed',
  memberCount: { quality: 'exact', value: members?.length ?? 2, scope: 'members' },
  memberData: members === undefined ? 'none' : 'complete',
  ...(members === undefined ? {} : { members: members.map((member) => ({ ref: storedRef(member.id), ...(member.at === undefined ? {} : { observedAt: member.at }) })) }),
});
const projectionOf = (edges: readonly ProjectionEdge[]): Projection => ({ coverage: { scope: 'input', retrieved: { quality: 'exact', value: edges.length, scope: 'input' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 }, nodes: [], edges: [...edges], incompleteLinks: [] }) as Projection;
const citing = (ids: readonly string[], status: 'ok' | 'partial' = 'ok'): ToolResult => ({ status, output: {}, citations: ids.map((id) => ({ kind: 'element', ref: storedRef(id) })), ...(status === 'partial' ? { omitted: [{ code: 'fan-deadline' }] } : {}) }) as unknown as ToolResult;
const WINDOW = { start: '2026-03-01T00:00:00Z', end: '2026-03-31T23:59:59Z' };
const AT = '2026-03-10T10:00:00Z';
const ids = (refs: readonly { stableId: string }[] | undefined) => (refs ?? []).map((ref) => ref.stableId);

describe('the counterparties of a fan (failure cases first)', () => {
  it('are none for a refused or failed result', () => {
    const projection = projectionOf([link('e1', 'a', 'h', AT)]);
    for (const result of [{ status: 'refused', code: 'limit' }, { status: 'failed', code: 'library-error' }] as unknown as ToolResult[]) expect(fanMembersOf(projection, result, WINDOW).size).toBe(0);
  });

  it('leave out a relationship the result does not cite, one with no time, one outside the window and one from an entity to itself', () => {
    const projection = projectionOf([link('e1', 'a', 'h', AT), link('e2', 'b', 'h'), link('e3', 'c', 'h', '2026-02-28T23:59:59Z'), link('e4', 'd', 'h', AT), link('e5', 'h', 'h', AT)]);
    const members = fanMembersOf(projection, citing(['e1', 'e2', 'e3', 'e5']), WINDOW);
    expect(ids(members.get(fanKey('in', node('h'))))).toEqual(['a']);
  });

  it('leave out a folded relationship with no member data, and count one through a listed member in the window', () => {
    const projection = projectionOf([folded('a', 'h', undefined), folded('b', 'h', [{ id: 'm1', at: AT }, { id: 'm2', at: '2025-01-01T00:00:00Z' }]), folded('c', 'h', [{ id: 'm3', at: '2025-01-01T00:00:00Z' }])]);
    const members = fanMembersOf(projection, citing(['m1', 'm3']), WINDOW);
    expect(ids(members.get(fanKey('in', node('h'))))).toEqual(['b']);
  });
});

describe('the counterparties of a fan', () => {
  it('keep the two sides of one centre apart: those it receives from and those it sends to', () => {
    const projection = projectionOf([link('e1', 'a', 'h', AT), link('e2', 'b', 'h', AT), link('e3', 'h', 'x', AT)]);
    const members = fanMembersOf(projection, citing(['e1', 'e2', 'e3']), WINDOW);
    expect(ids(members.get(fanKey('in', node('h'))))).toEqual(['a', 'b']);
    expect(ids(members.get(fanKey('out', node('h'))))).toEqual(['x']);
    expect(ids(members.get(fanKey('out', node('a'))))).toEqual(['h']);
  });

  it('name a counterparty once, however many of its relationships count, and include the window\'s bounds', () => {
    const projection = projectionOf([link('e1', 'a', 'h', WINDOW.start), link('e2', 'a', 'h', WINDOW.end)]);
    expect(ids(fanMembersOf(projection, citing(['e1', 'e2']), WINDOW).get(fanKey('in', node('h'))))).toEqual(['a']);
  });

  it('are taken from a partial result as from a whole one, and with an open window bound every cited time counts', () => {
    const projection = projectionOf([link('e1', 'a', 'h', '2020-01-01T00:00:00Z')]);
    expect(ids(fanMembersOf(projection, citing(['e1'], 'partial'), { end: WINDOW.end }).get(fanKey('in', node('h'))))).toEqual(['a']);
  });
});
