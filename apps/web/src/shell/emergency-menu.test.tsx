import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@neburyx/contracts';
import { ACCOUNT_COPY } from '../account/copy.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { me, renderApp } from '../test-utils.js';
import { RailIdentity } from '../workspace/rail-identity.js';
import { createShellData, ShellDataProvider } from './shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';

const left = vi.hoisted(() => vi.fn());
vi.mock('../session/leave-page.js', () => ({ leavePage: left }));

const PRINCIPAL = '0198c0de-0000-7000-8000-00000000000a';
const emergency = (): MeResponse => me({ identityMode: 'sso', edition: 'enterprise', principal: { id: PRINCIPAL, displayName: 'Emergency administrator', role: 'administrator', localAccount: true } });
const providerPerson = (): MeResponse => me({ identityMode: 'sso', edition: 'enterprise', principal: { id: PRINCIPAL, displayName: 'Ada Reed', role: 'investigator' } });
const asks = (answer: MeResponse) => fakeClient({ getMe: async () => ({ ok: true, value: answer }), signOut: vi.fn(async () => 'ended' as const), getSignInFacts: async () => ({ ok: true, value: { identityMode: 'sso', organization: null, syntheticData: false } }) });

beforeEach(() => left.mockClear());

describe('the identity menu of the emergency account', () => {
  it('offers Account and Sign out in the header menu, and signs out to its own page, not the identity provider’s', async () => {
    const user = userEvent.setup();
    renderApp('/', asks(emergency()));
    await user.click(await within(screen.getByRole('region', { name: 'Identity' })).findByRole('button', { name: /Emergency administrator/ }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([ACCOUNT_COPY.account, 'Sign out']);
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    expect(left.mock.calls[0]?.[0]).toBe('/signin/local');
  });

  it('keeps Sign out alone, to the identity provider, for a person of the provider', async () => {
    const user = userEvent.setup();
    renderApp('/', asks(providerPerson()));
    await user.click(await within(screen.getByRole('region', { name: 'Identity' })).findByRole('button', { name: /Ada Reed/ }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Sign out']);
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    expect(left.mock.calls[0]?.[0]).toBe('/v1/auth/oidc/logout');
  });

  it('does the same from the workspace rail', async () => {
    const user = userEvent.setup();
    const client = asks(emergency());
    const shellData = createShellData(client);
    render(
      <ClientStateProvider state={createClientState()}>
        <ApiClientProvider client={client}>
          <ShellDataProvider store={shellData}>
            <RailIdentity />
          </ShellDataProvider>
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await act(async () => shellData.getState().reloadMe());
    await user.click(await screen.findByRole('button', { name: 'Emergency administrator' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([ACCOUNT_COPY.account, 'Sign out']);
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    expect(left.mock.calls[0]?.[0]).toBe('/signin/local');
  });
});
