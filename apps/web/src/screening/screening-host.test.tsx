import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { me, renderApp, source } from '../test-utils.js';
import { SCREENING_COPY } from './copy.js';
import { bindScreeningPanel } from './screening-binder.js';
import { ID } from './screening-fixtures.js';

afterEach(cleanup);

const gone = { ok: false as const, failure: { code: 'NOT_FOUND' as const, message: 'x', retryable: false, traceId: 't' } };

describe('the Screening panel in the registered panel host', () => {
  it('is drawn by the host when a screening is opened, says an expired result is expired, and gives the focus back to the control that opened it', async () => {
    const state = createClientState();
    const client = fakeClient({ getMe: async () => ({ ok: true, value: me({}) }), getSources: async () => ({ ok: true, value: { items: [source('a')], nextCursor: null } }), readScreening: async () => gone });
    const { panels } = renderApp('/explore', client, state);
    const unbind = bindScreeningPanel(state, panels);
    await screen.findByText('Local workspace');
    act(() => {
      state.bindSource('a');
      state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'Linked accounts', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    });
    const opener = document.createElement('button');
    opener.textContent = 'Opener';
    document.body.append(opener);
    opener.focus();
    act(() => state.presentation.openScreening(ID));
    expect(await screen.findByRole('complementary', { name: SCREENING_COPY.title })).toBeTruthy();
    expect(await screen.findByText(SCREENING_COPY.expiredTitle)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: SCREENING_COPY.title })).toBeNull());
    expect(state.presentation.view.getState().screeningId).toBeUndefined();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
    unbind();
  });

  it('puts the focus on the workspace when the control that opened it has gone, and Escape closes it', async () => {
    const state = createClientState();
    const client = fakeClient({ getMe: async () => ({ ok: true, value: me({}) }), getSources: async () => ({ ok: true, value: { items: [source('a')], nextCursor: null } }), readScreening: async () => gone });
    const { panels } = renderApp('/explore', client, state);
    const unbind = bindScreeningPanel(state, panels);
    await screen.findByText('Local workspace');
    act(() => {
      state.bindSource('a');
      state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'Linked accounts', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    });
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    opener.remove();
    act(() => state.presentation.openScreening(ID));
    await screen.findByText(SCREENING_COPY.expiredTitle);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(state.presentation.view.getState().screeningId).toBeUndefined());
    await waitFor(() => expect(document.activeElement?.tagName).toBe('MAIN'));
    unbind();
  });
});
