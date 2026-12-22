import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf } from '../investigations/test-data.js';
import { aiStatus, me, renderApp } from '../test-utils.js';
import { createClientState } from '../state/client-state.js';
import { createPanelRegistryFor } from '../workspace/panel-registry.js';
import { ASSISTANT_COPY } from './copy.js';

afterEach(cleanup);

const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: nodeOf('source-a', 'kind-a', 'A-1') };
const viewer = me({ capabilities: ['explore'], principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person', role: 'viewer' } });

function setup(path: string, getMe: ApiClient['getMe']) {
  const asked: string[] = [];
  const record = (name: string) => async () => {
    asked.push(name);
    return { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } };
  };
  const { client, calls } = knowing([A], {
    getMe,
    getAiStatus: async () => ({ ok: true, value: aiStatus({ assistant: 800 }) }),
    assistantThread: record('thread'),
    listAssistantThreads: record('threads'),
    lookupAssistantChats: record('lookup'),
    assistantTurn: record('turn'),
  });
  const state = createClientState();
  const view = renderApp(path, client, state, undefined, undefined, undefined, undefined, undefined, createPanelRegistryFor(state));
  return { ...view, asked, calls };
}

const card = () => screen.queryByRole('heading', { name: ASSISTANT_COPY.lockedTitle });

describe.each(['/assistant', `/assistant/${INVESTIGATION_A}`])('%s for a person whose role may not use AI features', (path) => {
  it('says why, whom to ask and offers the way back, and reads nothing of the Assistant', async () => {
    const h = setup(path, async () => ({ ok: true, value: viewer }));
    expect(await screen.findByRole('heading', { name: ASSISTANT_COPY.lockedTitle })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Assistant', level: 1 })).toBeTruthy();
    expect(screen.getByText('Enterprise')).toBeTruthy();
    expect(screen.getByText('Viewers can explore a graph, but cannot use Ask, the Assistant or case summaries. An administrator can change your role.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await act(async () => undefined);
    expect(h.asked).toEqual([]);
    expect(h.calls.getInvestigation).toEqual([]);
  });

  it('goes to the investigations list by the keyboard', async () => {
    const h = setup(path, async () => ({ ok: true, value: viewer }));
    const back = await screen.findByRole('link', { name: 'Back to investigations' });
    const user = userEvent.setup();
    for (let press = 0; press < 30 && document.activeElement !== back; press += 1) await user.tab();
    expect(document.activeElement).toBe(back);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(h.router.state.location.pathname).toBe('/investigations'));
  });

  it('goes to the investigations list by the mouse', async () => {
    const h = setup(path, async () => ({ ok: true, value: viewer }));
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Back to investigations' }));
    await waitFor(() => expect(h.router.state.location.pathname).toBe('/investigations'));
  });

  it('draws neither the card nor the Assistant until who the person is has answered', async () => {
    const h = setup(path, () => new Promise(() => undefined));
    await act(async () => undefined);
    expect(card()).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(h.asked).toEqual([]);
  });

  it('shows the failure with a way to try again when who the person is cannot be read, and nothing of the Assistant', async () => {
    let answers = false;
    const h = setup(path, async () => (answers ? { ok: true, value: viewer } : { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }));
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(card()).toBeNull();
    expect(h.asked).toEqual([]);
    answers = true;
    await userEvent.setup().click(again);
    expect(await screen.findByRole('heading', { name: ASSISTANT_COPY.lockedTitle })).toBeTruthy();
  });
});
