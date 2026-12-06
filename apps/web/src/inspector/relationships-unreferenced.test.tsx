import { act, cleanup } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createExpandStore } from '../api/expand-store.js';
import { createClientState } from '../state/client-state.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { fakeClient } from '../api/fake-client.js';
import { response } from '../workspace/supernode-kit.js';
import { entity, inspectorRig, select } from './inspector-kit.js';
import { at, openTab, panel, stored } from './relationship-kit.js';
import { NO_REFERENCE_LINE } from '../cut/cut-label.js';

async function rigWith(links: readonly object[], off: { readonly relationship?: string; readonly entity?: string } = {}) {
  const state = createClientState();
  const client = fakeClient({
    expandNeighbors: () => Promise.resolve({ ok: true as const, value: response({ nodes: [], edges: [], pages: [{ neighborType: 'kind-b', returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: 'x' }, endsOverBound: { value: 3, quality: 'exact', scope: 'x' }, unreferencedLinks: links as never }] }) }),
  });
  const expand = createExpandStore(client, state, () => 'person-1');
  const rig = inspectorRig({ state, client, expand, nodes: [entity('n1'), entity('n2')] });
  loadGraph(rig.state, [entity('n1'), entity('n2')], [stored('r1', 'n1', 'n2')]);
  select(rig.state, 'n1');
  rig.state.presentation.setMappedTypes({ entityTypes: [entity('n1').ref.entityType], relationshipTypes: ['OWNS'] } as never);
  if (off.relationship !== undefined) rig.state.setRelationshipTypeOff(off.relationship, true);
  if (off.entity !== undefined) rig.state.setEntityTypeOff(off.entity, true);
  await openTab();
  await act(async () => void (await expand.expand(at('n1'), ['kind-b'])));
  return rig;
}

describe('the Relationships tab: a link whose far end has no reference', () => {
  const link = { type: 'OWNS', direction: 'out', farEntityType: entity('n2').ref.entityType, reason: 'stable-id-over-bound', members: 3 };

  it('is a line with the type, the far entity type and "No reference", with nothing to press, select or cite, and no ID', async () => {
    await rigWith([link]);
    const row = panel().getByRole('listitem', { name: /No reference/ });
    expect(row.textContent).toContain('OWNS');
    expect(row.textContent).toContain('Kind A');
    expect(row.textContent).toContain('No reference');
    expect(row.querySelector('button, a, [tabindex], [role="button"]')).toBeNull();
    expect(document.querySelectorAll('.unreferenced-link')).toHaveLength(1);
  });

  it('draws nothing when the pages told of no such link', async () => {
    await rigWith([]);
    expect(document.querySelector('.unreferenced-links')).toBeNull();
  });

  it('says in words, visibly, that it has no reference', async () => {
    await rigWith([link]);
    expect(panel().getByText(NO_REFERENCE_LINE)).toBeTruthy();
    expect(panel().getByText(/3 relationships/)).toBeTruthy();
  });

  it('follows the rules an edge follows: put through the same hidden case, an edge and an unreferenced link are both listed or both left out', async () => {
    const ends = () => [document.querySelectorAll('.relationship-row').length, document.querySelectorAll('.unreferenced-link').length];
    await rigWith([link]);
    expect(ends()).toEqual([1, 1]);
    cleanup();
    await rigWith([link], { relationship: 'OWNS' });
    expect(ends()).toEqual([0, 0]);
    cleanup();
    await rigWith([link], { entity: link.farEntityType });
    expect(ends()).toEqual([0, 0]);
  });
});

describe('the Relationships tab: how a link whose far end has no reference reads', () => {
  const link = { type: 'OWNS', direction: 'out', farEntityType: entity('n2').ref.entityType, reason: 'stable-id-over-bound' };

  it('shows the type and the far entity type only, and keeps the direction in the accessible name', async () => {
    await rigWith([link]);
    const row = panel().getByRole('listitem', { name: /No reference/ });
    expect(row.querySelector('span')?.textContent).toBe('OWNS Kind A');
    expect(row.textContent).not.toContain('from this entity');
    expect(row.getAttribute('aria-label')).toContain('from this entity');
  });
});
