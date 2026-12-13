import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { me } from '../test-utils.js';
import { createSessionChannel, readNews, type BroadcastLike, type SessionNews } from './session-channel.js';
import { SessionWatch } from './session-watch.js';

const PERSON = me().principal.id;
const OTHER = '0198c0de-0000-7000-8000-00000000000b';

function watch(answer: () => MeResponse) {
  const told: unknown[] = [];
  const wire: BroadcastLike = { postMessage: (message) => told.push(message), onmessage: null };
  const channel = createSessionChannel(wire);
  const leave = vi.fn();
  const client = fakeClient({ getMe: async () => ({ ok: true, value: answer() }) });
  const shellData = createShellData(client);
  render(
    <ClientStateProvider state={createClientState()}>
      <ApiClientProvider client={client}>
        <ShellDataProvider store={shellData}>
          <SessionWatch channel={channel} leave={leave} />
        </ShellDataProvider>
      </ApiClientProvider>
    </ClientStateProvider>,
  );
  const hear = (news: SessionNews) => act(() => wire.onmessage?.({ data: news }));
  return { told, leave, hear, reload: () => act(async () => shellData.getState().reloadMe()) };
}

const signedIn = (id = PERSON) => me({ identityMode: 'user_based', principal: { id, displayName: 'Ada', role: 'investigator' } });

describe('what a tab does on news of another', () => {
  it('says who it is once that is known', async () => {
    const { told, leave } = watch(() => signedIn());
    await waitFor(() => expect(told).toEqual([{ kind: 'person', principalId: PERSON }]));
    expect(leave).not.toHaveBeenCalled();
  });

  it('drops its work for sign-in on a sign-out elsewhere', async () => {
    const { told, leave, hear } = watch(() => signedIn());
    await waitFor(() => expect(told).toHaveLength(1));
    hear({ kind: 'signed-out' });
    expect(leave).toHaveBeenCalledWith('/signin', expect.anything());
  });

  it('drops its work when another person is signed in elsewhere, and keeps it for the same one', async () => {
    const { told, leave, hear } = watch(() => signedIn());
    await waitFor(() => expect(told).toHaveLength(1));
    hear({ kind: 'person', principalId: PERSON });
    expect(leave).not.toHaveBeenCalled();
    hear({ kind: 'person', principalId: OTHER });
    expect(leave).toHaveBeenCalledWith('/', expect.anything());
  });

  it('drops its work when a later read of /v1/me names another person', async () => {
    let id = PERSON;
    const { told, leave, reload } = watch(() => signedIn(id));
    await waitFor(() => expect(told).toHaveLength(1));
    id = OTHER;
    await reload();
    await waitFor(() => expect(leave).toHaveBeenCalledWith('/', expect.anything()));
    expect(told).toHaveLength(1);
  });

  it('neither speaks nor listens where nobody signs in', async () => {
    const { told, leave, hear, reload } = watch(() => me());
    await reload();
    hear({ kind: 'signed-out' });
    expect(told).toEqual([]);
    expect(leave).not.toHaveBeenCalled();
  });

  it('takes only the two kinds of news', () => {
    expect([readNews({ kind: 'signed-out' }), readNews({ kind: 'person' }), readNews({ kind: 'other' }), readNews('signed-out'), readNews(null)]).toEqual([{ kind: 'signed-out' }, undefined, undefined, undefined, undefined]);
  });
});
