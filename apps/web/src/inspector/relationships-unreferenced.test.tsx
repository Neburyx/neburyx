import { act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createExpandStore } from '../api/expand-store.js';
import { createClientState } from '../state/client-state.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { fakeClient } from '../api/fake-client.js';
import { response } from '../workspace/supernode-kit.js';
import { entity, inspectorRig, select } from './inspector-kit.js';
import { at, openTab, panel, stored } from './relationship-kit.js';

const FAR_ID = 'f'.repeat(401);

async function rigWith(links: readonly object[]) {
  const state = createClientState();
  const client = fakeClient({
    expandNeighbors: () => Promise.resolve({ ok: true as const, value: response({ nodes: [], edges: [], pages: [{ neighborType: 'kind-b', returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: 'x' }, endsOverBound: { value: 3, quality: 'exact', scope: 'x' }, unreferencedLinks: links as never }] }) }),
  });
  const expand = createExpandStore(client, state, () => 'person-1');
  const rig = inspectorRig({ state, client, expand, nodes: [entity('n1'), entity('n2')] });
  loadGraph(rig.state, [entity('n1'), entity('n2')], [stored('r1', 'n1', 'n2')]);
  select(rig.state, 'n1');
  await openTab();
  await act(async () => void (await expand.expand(at('n1'), ['kind-b'])));
  return rig;
}

describe('the Relationships tab: a link whose far end has no reference', () => {
  const link = { type: 'OWNS', direction: 'out', farEntityType: 'account', reason: 'stable-id-over-bound', members: 3 };

  it('is a line with the type, the far entity type and "No reference", with nothing to press, select or cite, and no ID', async () => {
    await rigWith([link]);
    const row = panel().getByRole('listitem', { name: /No reference/ });
    expect(row.textContent).toContain('OWNS');
    expect(row.textContent).toContain('account');
    expect(row.textContent).toContain('No reference');
    expect(row.querySelector('button, a, [tabindex], [role="button"]')).toBeNull();
    expect(document.body.textContent).not.toContain(FAR_ID.slice(0, 20));
    expect(document.querySelectorAll('.unreferenced-link')).toHaveLength(1);
  });

  it('draws nothing when the pages told of no such link', async () => {
    await rigWith([]);
    expect(document.querySelector('.unreferenced-links')).toBeNull();
  });
});
