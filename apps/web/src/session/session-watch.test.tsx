import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import type { SessionLoss } from '../api/session-guard.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { me } from '../test-utils.js';
import { createSessionChannel, readNews, type BroadcastLike, type SessionNews } from './session-channel.js';
import { SessionWatch } from './session-watch.js';
import { sessionEndedMark, staysSignedOut, takeReturn } from '../sign-in/return-address.js';

const PERSON = me().principal.id;
const OTHER = '0198c0de-0000-7000-8000-00000000000b';

function watch(answer: () => MeResponse) {
  const told: unknown[] = [];
  const wire: BroadcastLike = { postMessage: (message) => told.push(message), onmessage: null };
  const channel = createSessionChannel(wire);
  const leave = vi.fn();
  let lose: (loss: SessionLoss) => void = () => {};
  const client = fakeClient({
    getMe: async () => ({ ok: true, value: answer() }),
    sessionLost: (listener) => {
      lose = listener;
      return () => {};
    },
  });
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
  return { told, leave, hear, lose: (loss: SessionLoss) => act(() => lose(loss)), reload: () => act(async () => shellData.getState().reloadMe()) };
}

const signedIn = (id = PERSON) => me({ identityMode: 'user_based', principal: { id, displayName: 'Ada', role: 'investigator' } });
const emergency = () => me({ identityMode: 'sso', principal: { id: PERSON, displayName: 'Emergency administrator', role: 'administrator', localAccount: true } });
const providerPerson = () => me({ identityMode: 'sso', principal: { id: PERSON, displayName: 'Ada', role: 'investigator' } });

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

  it('reads /v1/me again when its own person’s session was replaced elsewhere, and keeps its work', async () => {
    let reads = 0;
    const { told, leave, hear } = watch(() => {
      reads += 1;
      return signedIn();
    });
    await waitFor(() => expect(told).toHaveLength(1));
    const before = reads;
    hear({ kind: 'renewed', principalId: PERSON });
    await waitFor(() => expect(reads).toBe(before + 1));
    expect(leave).not.toHaveBeenCalled();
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

  it.each([
    ['ended', false],
    ['abandoned', true],
  ] as const)('drops its work when the client finds the session %s, and leaves the next page the address and the notice', async (loss, stays) => {
    window.history.replaceState(null, '', '/investigations?tab=views');
    const { told, leave, lose } = watch(() => signedIn());
    await waitFor(() => expect(told).toHaveLength(1));
    lose(loss);
    expect(leave).toHaveBeenCalledWith('/signin', expect.anything(), undefined, expect.any(Function));
    // nothing is written before the storage has been emptied
    expect(sessionEndedMark()).toBe(false);
    (leave.mock.calls[0]?.[3] as () => void)();
    expect([sessionEndedMark(), staysSignedOut()]).toEqual([true, stays]);
    expect(takeReturn()).toBe('/investigations?tab=views');
    // a sign-out of the page's own is told to the other tabs
    expect(told.some((news) => JSON.stringify(news).includes('signed-out'))).toBe(stays);
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['the emergency account', emergency, '/signin/local'],
    ['a person of the provider', providerPerson, '/signin'],
  ] as const)('sends %s to %s on a sign-out elsewhere and when its session ended', async (_who, answer, to) => {
    const { told, leave, hear, lose } = watch(answer);
    await waitFor(() => expect(told).toHaveLength(1));
    hear({ kind: 'signed-out' });
    expect(leave).toHaveBeenLastCalledWith(to, expect.anything());
    lose('abandoned');
    expect(leave).toHaveBeenLastCalledWith(to, expect.anything(), undefined, expect.any(Function));
  });

  it('drops its work for the start page, with no notice, when the session is another person’s by now', async () => {
    const { told, leave, lose } = watch(() => signedIn());
    await waitFor(() => expect(told).toHaveLength(1));
    lose('replaced');
    expect(leave).toHaveBeenCalledWith('/', expect.anything());
  });

  it('neither speaks nor listens where nobody signs in', async () => {
    const { told, leave, hear, reload } = watch(() => me());
    await reload();
    hear({ kind: 'signed-out' });
    expect(told).toEqual([]);
    expect(leave).not.toHaveBeenCalled();
  });

  it('takes only the kinds of news there are, each with what it needs', () => {
    expect([readNews({ kind: 'signed-out' }), readNews({ kind: 'person' }), readNews({ kind: 'renewed' }), readNews({ kind: 'other' }), readNews('signed-out'), readNews(null)]).toEqual([{ kind: 'signed-out' }, undefined, undefined, undefined, undefined, undefined]);
    expect(readNews({ kind: 'renewed', principalId: PERSON })).toEqual({ kind: 'renewed', principalId: PERSON });
  });
});
