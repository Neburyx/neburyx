import { fireEvent, screen, within, act } from '@testing-library/react';
import type { GraphEdge } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { NOT_AVAILABLE_TITLE } from '../evidence/copy.js';
import { detailOf } from '../evidence/evidence-kit.js';
import { edgeKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import { open, tableWorkspace } from './table-workspace-kit.js';

const frames = (): Promise<void> => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));
const drawer = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const rows = (): HTMLElement[] => within(within(drawer()).getByRole('grid')).getAllByRole('row').slice(1);
const dock = (): HTMLElement => screen.getByRole('complementary', { name: 'Relationship evidence' });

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
});
