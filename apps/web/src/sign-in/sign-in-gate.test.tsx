import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE } from '@neburyx/contracts';
import type { RouteObject } from 'react-router';
import { fakeClient } from '../api/fake-client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { appRoutes } from '../routes.js';
import { createClientState } from '../state/client-state.js';
import { me, renderApp } from '../test-utils.js';
import { keepReturn, keptReturn, markSessionEnded, ownPath, sessionEndedMark, takeReturn } from './return-address.js';
import { SignInGate } from './sign-in-gate.js';

const signedOut = async () => ({ ok: false as const, failure: { code: 'UNAUTHENTICATED' as const, message: ERROR_TABLE.UNAUTHENTICATED.message, retryable: false, traceId: 't' } });
const facts = async () => ({ ok: true as const, value: { identityMode: 'user_based' as const, organization: null, syntheticData: false } });
const person = me({ identityMode: 'user_based', principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' } });

afterEach(() => window.sessionStorage.clear());

describe('to sign-in and back', () => {
  it('leads every address of a signed-out browser to sign-in and keeps it', async () => {
    const { router } = renderApp('/investigations?tab=views', fakeClient({ getMe: signedOut, openSignIn: facts }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/signin');
    expect(takeReturn()).toBe('/investigations?tab=views');
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('sends a signed-in person from sign-in to the start page', async () => {
    const { router } = renderApp('/signin', fakeClient({ getMe: async () => ({ ok: true, value: person }) }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('says that a session ended to a signed-out person, and forgets it once somebody is signed in', async () => {
    markSessionEnded();
    const signedOutView = renderApp('/signin', fakeClient({ getMe: signedOut, openSignIn: facts }));
    expect(await screen.findByText('Your session ended.')).toBeTruthy();
    signedOutView.unmount();
    const { router } = renderApp('/signin', fakeClient({ getMe: async () => ({ ok: true, value: person }) }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(sessionEndedMark()).toBe(false);
  });

  it('stays at sign-in, though the server still names a person, after the page gave the session up', async () => {
    markSessionEnded(true);
    const { router } = renderApp('/signin', fakeClient({ getMe: async () => ({ ok: true, value: person }), openSignIn: facts }));
    expect(await screen.findByText('Your session ended.')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/signin');
  });

  it('forwards a signed-in person from sign-in again once they have signed in after the page gave a session up', async () => {
    markSessionEnded(true);
    takeReturn();
    const { router } = renderApp('/signin', fakeClient({ getMe: async () => ({ ok: true, value: person }) }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('says at sign-in that it is unavailable when who is there cannot be told', async () => {
    renderApp('/signin', fakeClient({ getMe: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Sign-in is unavailable right now. Try again shortly.');
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('has no sign-in page where nobody signs in', async () => {
    const openSignIn = vi.fn();
    renderApp('/signin', fakeClient({ getMe: async () => ({ ok: true, value: me() }), openSignIn }));
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(openSignIn).not.toHaveBeenCalled();
  });
});

const ssoFacts = async () => ({ ok: true as const, value: { identityMode: 'sso' as const, organization: 'Example Bank (synthetic)', syntheticData: false } });
const providerPerson = me({ identityMode: 'sso', principal: { id: '0198c0de-0000-7000-8000-00000000000b', displayName: 'Ada', role: 'investigator' } });

describe('the page of the emergency account', () => {
  it('shows at its own address to a signed-out browser, and keeps the address that was kept and the mark of an abandoned session', async () => {
    keepReturn('/sources');
    markSessionEnded(true);
    const { router } = renderApp('/signin/local', fakeClient({ getMe: async () => ({ ok: true, value: providerPerson }), openSignIn: ssoFacts }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Emergency sign-in' })).toBeTruthy();
    expect(screen.getByText('Your session ended.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/signin/local');
    expect(keptReturn()).toBe('/sources');
    expect(sessionEndedMark()).toBe(true);
  });

  it('sends a signed-out person with single sign-on to the same page as for any address, not to it', async () => {
    const { router } = renderApp('/sources', fakeClient({ getMe: signedOut, openSignIn: ssoFacts }));
    expect(await screen.findByRole('button', { name: 'Continue with single sign-on' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/signin');
    expect(screen.queryByText('Emergency sign-in')).toBeNull();
  });

  it('is no page where people have a password of their own: the address is replaced by sign-in and nothing is sent', async () => {
    const signInWithPassword = vi.fn();
    const { router } = renderApp('/signin/local', fakeClient({ getMe: signedOut, openSignIn: facts, signInWithPassword }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/signin');
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('is no page where nobody signs in', async () => {
    const openSignIn = vi.fn();
    renderApp('/signin/local', fakeClient({ getMe: async () => ({ ok: true, value: me() }), openSignIn }));
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(openSignIn).not.toHaveBeenCalled();
  });

  it('sends a signed-in person to the start page and forgets the mark', async () => {
    markSessionEnded();
    const { router } = renderApp('/signin/local', fakeClient({ getMe: async () => ({ ok: true, value: providerPerson }) }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(sessionEndedMark()).toBe(false);
  });

  it('tries again at its own address, not the identity provider’s, when who is there cannot be told', async () => {
    const user = userEvent.setup();
    const load = vi.fn();
    const client = fakeClient({ getMe: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) });
    const store = createShellData(client);
    render(
      <ApiClientProvider client={client}>
        <ShellDataProvider store={store}>
          <MemoryRouter initialEntries={['/signin/local']}>
            <SignInGate load={load}>
              <p>the application</p>
            </SignInGate>
          </MemoryRouter>
        </ShellDataProvider>
      </ApiClientProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(load).toHaveBeenCalledWith('/signin/local');
  });
});

describe('the address to return to', () => {
  const origin = 'https://graph.example.test';

  it.each(['/', '/investigations?tab=views#top', '/explore/abc'])('follows %s', (address) => {
    expect(ownPath(address, origin)).toBe(address);
  });

  it.each(['https://elsewhere.example.test/', '//elsewhere.example.test/x', '/\\elsewhere.example.test', '/\t/elsewhere.example.test', 'javascript:alert(1)', 'investigations', '/signin', '/signin?ended', '/invite', '/recover', '/a/..//elsewhere.example.test', '', null])('does not follow %j', (address) => {
    expect(ownPath(address, origin)).toBeUndefined();
  });

  it('takes every page the application has', () => {
    const pages = appRoutes(fakeClient({}), createClientState(), createBannerController());
    const paths = (routes: readonly RouteObject[], above = ''): string[] => routes.flatMap((route) => {
      const path = route.path === undefined ? above : `${above}/${route.path}`.replace(/\/+/g, '/');
      return route.children === undefined ? (route.path === '*' ? [] : [path || '/']) : paths(route.children, path);
    });
    // the development pages are not part of a build, and nobody is sent back to the page of a one-time link
    const unreachable = paths(pages).filter((path) => !path.startsWith('/dev/') && path !== '/invite' && path !== '/recover').filter((path) => ownPath(path.replace(/:\w+\??/g, 'x'), origin) === undefined);
    expect(unreachable).toEqual([]);
  });

  it('is given once, and is the start page when there is none or it is not a page of the application', () => {
    keepReturn('/sources');
    expect([takeReturn(), takeReturn()]).toEqual(['/sources', '/']);
    keepReturn('//elsewhere.example.test');
    expect(takeReturn()).toBe('/');
  });
});
