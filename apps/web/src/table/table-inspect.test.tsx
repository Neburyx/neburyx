import { fireEvent, screen, within, act } from '@testing-library/react';
import type { GraphEdge } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOT_AVAILABLE_TITLE } from '../evidence/copy.js';
import { detailOf } from '../evidence/evidence-kit.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import { frames, open, tableWorkspace } from './table-workspace-kit.js';

const drawer = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const rows = (): HTMLElement[] => within(within(drawer()).getByRole('grid')).getAllByRole('row').slice(1);
const dock = (): HTMLElement => screen.getByRole('complementary', { name: 'Relationship evidence' });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe.each(PACKS)('Inspect on a relationship row, on the %s pack', (name) => {
  const pack = packOf(name);
  const a = packNode('e1', pack.types[0].type);
  const b = packNode('e2', pack.types[1].type);
  const stored = packEdge('r1', a, b);
  const aggregate: GraphEdge = { ...stored, ref: { sourceId: 'a', aggregate: { type: 'link-b', from: a.ref, to: b.ref } }, type: 'link-b', memberCount: { value: 3, quality: 'exact', scope: 'x' } };
  const derived: GraphEdge = { ...stored, ref: { sourceId: 'a', derived: { ruleId: 'rule-1', from: a.ref, to: b.ref } }, type: 'link-c', semantics: 'derived', derivation: { ruleId: 'rule-1', ruleVersion: 2, supportingEdgeRefs: [] }, observedAt: undefined };
  const inspectRow = async (at: number): Promise<void> => {
    fireEvent.click(within(drawer()).getByRole('tab', { name: /^Relationships/ }));
    const row = rows()[at];
    if (row === undefined) throw new Error(`no row ${at}`);
    fireEvent.click(within(row).getByRole('button', { name: /^Inspect / }));
    await frames();
  };

  it.each([
    ['stored', 0, stored],
    ['aggregate', 1, aggregate],
    ['rule-derived', 2, derived],
  ])('opens the panel on a %s relationship and reads it once, keeping the rows while the read is still out', async (_kind, at, edge) => {
    const asked: unknown[] = [];
    const { evidence, state } = await tableWorkspace(pack, [a, b], [stored, aggregate, derived], {
      getEdge: (...given) => {
        asked.push(given);
        return new Promise(() => {});
      },
    });
    open();
    await inspectRow(at);
    expect(evidence.target.getState()).toEqual(edge.ref);
    expect([...state.presentation.view.getState().selection]).toEqual([edgeKey(edge.ref)]);
    expect(dock().contains(document.activeElement)).toBe(true);
    expect(asked).toHaveLength(1);
    expect(rows()).toHaveLength(3);
  });

  it('shows the panel’s own state when the source holds no record', async () => {
    await tableWorkspace(pack, [a, b], [stored], { getEdge: async () => ({ ok: true, value: detailOf(stored, { evidence: { status: 'not-available', code: 'EVIDENCE_NOT_AVAILABLE' } }) }) });
    open();
    await inspectRow(0);
    expect(within(dock()).getByText(NOT_AVAILABLE_TITLE)).toBeDefined();
    expect(document.querySelector('.table-note')?.textContent).toBe('');
  });

  it('comes back to the first row, drawn again, when the inspected relationship left a list that is scrolled away', async () => {
    // enough rows to scroll the first out of the drawn window; each more adds to the mounting time, which counts against the test's time limit
    const ends = Array.from({ length: 61 }, (_, at) => packNode(`m${String(at).padStart(3, '0')}`, pack.types[0].type));
    const hub = ends[0] ?? a;
    const links = ends.slice(1).map((end, at) => packEdge(`l${String(at).padStart(3, '0')}`, hub, end));
    const { state, evidence } = await tableWorkspace(pack, ends, links, { getEdge: () => new Promise(() => {}) });
    open();
    fireEvent.click(within(drawer()).getByRole('tab', { name: /^Relationships/ }));
    const body = (): HTMLElement => within(drawer()).getByRole('tabpanel');
    body().scrollTop = 1500;
    fireEvent.scroll(body());
    const far = rows().find((row) => Number(row.getAttribute('aria-rowindex')) > 30);
    if (far === undefined) throw new Error('no far row');
    const at = Number(far.getAttribute('aria-rowindex')) - 2;
    // a press gives the row the focus before it clicks, which this document does not do by itself
    act(() => far.focus());
    fireEvent.click(within(far).getByRole('button', { name: /^Inspect / }));
    await frames();
    act(() => state.hide([elementKey(ends[at + 1]?.ref ?? hub.ref)]));
    fireEvent.scroll(body());
    expect(evidence.target.getState()).toEqual(links[at]?.ref);
    expect(rows().some((row) => row.getAttribute('aria-rowindex') === '2')).toBe(false);
    act(() => evidence.close());
    await frames();
    expect(document.activeElement?.getAttribute('aria-rowindex')).toBe('2');
    expect(body().scrollTop).toBe(0);
  });
});

