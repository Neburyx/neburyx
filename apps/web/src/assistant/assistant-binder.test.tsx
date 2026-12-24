import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { bindAssistantPanel } from './assistant-binder.js';
import { createAssistantSession } from './assistant-session.js';
import { ASSISTANT_PANEL_ID, ASSISTANT_PANEL_WIDEST_SHARE, ASSISTANT_PANEL_WIDTH } from './panel-layout.js';

// the assistant's action is registered for the whole page, so a test that fails before it stops its panel would fail every test after it
const stops: (() => void)[] = [];
const bindPanel = (...args: Parameters<typeof bindAssistantPanel>): (() => void) => {
  const stop = bindAssistantPanel(...args);
  stops.push(stop);
  return stop;
};
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const registered = (panels: ReturnType<typeof createPanelRegistry>) => panels.view.getState().find(({ id }) => id === ASSISTANT_PANEL_ID);

describe('the Assistant panel registration', () => {
  it('registers a floating panel at the right that opens at 380 px and may be drawn at 60% of the window', () => {
    const state = createClientState();
    const panels = createPanelRegistry();
    const unbind = bindPanel(state, panels);
    act(() => state.presentation.setAssistantOpen(true));
    const panel = registered(panels);
    expect(panel?.initialWidth).toBe(ASSISTANT_PANEL_WIDTH);
    expect(panel?.widestShareOfWindow).toBe(ASSISTANT_PANEL_WIDEST_SHARE);
    expect(panel?.placement.kind === 'floating' ? panel.placement.side : undefined).toBe('right');
    unbind();
  });

  it('is taken out when closed and opens again at the width the person gave it', () => {
    const state = createClientState();
    const panels = createPanelRegistry();
    const unbind = bindPanel(state, panels);
    act(() => state.presentation.setAssistantOpen(true));
    act(() => state.presentation.setPanelSize(ASSISTANT_PANEL_ID, 700));
    act(() => state.presentation.setAssistantOpen(false));
    expect(registered(panels)).toBeUndefined();
    act(() => state.presentation.setAssistantOpen(true));
    expect(registered(panels)).toBeDefined();
    expect(state.presentation.view.getState().panelSizes.get(ASSISTANT_PANEL_ID)).toBe(700);
    unbind();
  });
});

describe('the thread and the typed message across a second opening by a signed-in person', () => {
  const record = { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, sourceState: 'available' as const, startingEntity: null, version: 1, save: { kind: 'unsaved' as const } };

  /** A session with a typed message for investigation i-1, then taken off the workspace while the server is asked. */
  function concealedWithText() {
    const state = createClientState();
    state.bindSource('a');
    state.show({ id: 'i-1', sourceId: 'a', record, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    const session = createAssistantSession();
    stops.push(bindAssistantPanel(state, createPanelRegistry(), session));
    session.store.setState({ ...session.store.getState(), input: 'not sent yet' });
    const epoch = session.store.getState().epoch;
    state.conceal('i-1');
    return { state, session, epoch };
  }

  it('are kept while the server is asked and once it has answered', () => {
    const { state, session, epoch } = concealedWithText();
    expect(session.store.getState().input).toBe('not sent yet');
    expect(state.resume('i-1')).toBe('resumed');
    expect(session.store.getState()).toMatchObject({ input: 'not sent yet', epoch, investigationId: 'i-1' });
  });

  it('are kept when what was read is dropped and it is read anew under another access', () => {
    const { state, session } = concealedWithText();
    state.forget('i-1', { keepConcealed: true });
    state.show({ id: 'i-1', sourceId: 'a', record, resultKeys: [], nodeRefs: [], edgeRefs: [], access: 'second' }, []);
    expect(session.store.getState().input).toBe('not sent yet');
  });

  it('go when the investigation is not found', () => {
    const { state, session } = concealedWithText();
    state.forget('i-1');
    expect(session.store.getState().input).toBe('');
  });

  it('go when its source is lost while the server is asked', () => {
    const { state, session } = concealedWithText();
    state.dropLostSources(new Set(['a']));
    expect(session.store.getState().input).toBe('');
  });

  it('go when another investigation is shown instead', () => {
    const { state, session } = concealedWithText();
    state.show({ id: 'i-2', sourceId: 'a', record, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    expect(session.store.getState().input).toBe('');
  });

  it('go when it comes back closed, since the server cleared its own thread', () => {
    const { state, session } = concealedWithText();
    state.resume('i-1');
    state.describeInvestigation({ ...record, status: 'closed', readOnly: true });
    expect(session.store.getState().input).toBe('');
  });
});
