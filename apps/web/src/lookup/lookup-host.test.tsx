import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { ID, shownState } from '../lifecycle/harness.js';
import { show } from '../workspace/context-menu-kit.js';
import { found, REGISTRY } from './lookup-fixtures.js';
import { LookupHost } from './lookup-host.js';
import type { PanelState } from './lookup-flow.js';
import { createLookupStore } from './lookup-store.js';

afterEach(cleanup);

const held: PanelState = {
  subject: 'Jordan Lee (synthetic)',
  destination: { id: REGISTRY.id, label: REGISTRY.label, host: REGISTRY.host },
  confirmedAt: '2026-12-05T22:21:30.000Z',
  parameterNames: ['name', 'country'],
  outcome: { kind: 'answer', answer: found() },
};

describe('the host of the outside lookup', () => {
  it('lets go of a held answer when the investigation is left, and the graph, the selection and the counts are as they were', () => {
    const state = shownState('open');
    const store = createLookupStore();
    show(state, {}, undefined, <LookupHost client={fakeClient()} store={store} />);
    const before = JSON.stringify([state.visibleGraph().nodes.length, state.presentation.view.getState().selection]);
    act(() => store.showPanel(held));
    expect(store.panel.getState()).toBe(held);
    expect(JSON.stringify([state.visibleGraph().nodes.length, state.presentation.view.getState().selection])).toBe(before);
    act(() => state.forget(ID));
    expect(store.panel.getState()).toBeUndefined();
    expect(store.dialog.getState()).toBeUndefined();
  });
});
