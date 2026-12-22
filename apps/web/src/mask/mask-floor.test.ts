import type { MeResponse } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { createShellData } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { node } from '../state/test-data.js';
import { me } from '../test-utils.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { bindMaskFloor } from './mask-floor.js';
import { maskSwitchOf } from './mask-switch.js';

const permitted = (maskedByPolicy: boolean): MeResponse => me({ sources: [{ sourceId: 'a', viewSensitive: true, maskedByPolicy, synthetic: true }] });

async function bound(person: MeResponse | undefined) {
  const client = fakeClient({ getMe: async () => (person === undefined ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : { ok: true, value: person }) });
  const state = createClientState();
  const shell = createShellData(client);
  bindMaskFloor(state, client, shell);
  shell.start();
  await vi.waitFor(() => expect(['ready', 'failed']).toContain(shell.getState().me.phase));
  await Promise.resolve();
  return { client, state };
}

describe('the floor a policy puts under masking', () => {
  it('turns masking on and holds it once the record says a source is masked by policy', async () => {
    const { client, state } = await bound(permitted(true));
    expect([state.mask.getState(), state.maskLocked.getState()]).toEqual([true, true]);
    maskSwitchOf(state, client).turn(false);
    state.setMask(false);
    expect(state.mask.getState()).toBe(true);
  });

  it.each([
    ['no source is masked by policy', permitted(false)],
    ['the record could not be read', undefined],
  ])('leaves the setting to the person when %s', async (_case, person) => {
    const { state } = await bound(person);
    expect([state.mask.getState(), state.maskLocked.getState()]).toEqual([false, false]);
  });

  it('holds masking on when a property that was loaded says a policy masked it', async () => {
    const { state } = await bound(undefined);
    loadGraph(state, [{ ...node('a', 'n1'), properties: [{ key: 'holder', value: 'J•••', dataClass: 'name', masked: true, maskedBy: 'policy' }] }], []);
    await vi.waitFor(() => expect(state.maskLocked.getState()).toBe(true));
    expect(state.mask.getState()).toBe(true);
  });
});
