import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE } from '@neburyx/contracts';
import type { RouteObject } from 'react-router';
import { fakeClient } from '../api/fake-client.js';
import { createApiClient, type ApiClient } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { answeredData, createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { appRoutes } from '../routes.js';
import { createClientState } from '../state/client-state.js';
import { me, renderApp, source } from '../test-utils.js';
import { keepReturn, keptReturn, markSessionEnded, ownPath, sessionEndedMark, takeReturn } from './return-address.js';
import { SignInGate } from './sign-in-gate.js';
import { SignInPage } from './sign-in-page.js';

const left = vi.hoisted(() => vi.fn());
vi.mock('../session/leave-page.js', () => ({ leavePage: left }));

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

describe('a person with a role and no source', () => {
  const none = (overrides: Parameters<typeof me>[0] = {}) => me({ identityMode: 'sso', principal: { id: '0198c0de-0000-7000-8000-00000000000b', displayName: 'Maya Chen', role: 'investigator' }, sources: [], ...overrides });
  const with_ = (answered: ReturnType<typeof me>, more: Partial<Parameters<typeof fakeClient>[0]> = {}) => fakeClient({ getMe: async () => ({ ok: true, value: answered }), openSignIn: ssoFacts, getSignInFacts: ssoFacts, ...more });
  const readable = [{ sourceId: 'alpha', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }];
  const title = () => screen.findByRole('heading', { level: 1, name: 'Signed in · no source access' });

  it.each(['/', '/investigations', '/sources', '/demo/entity/widget/W-1', '/signin'])('sees at %s what happened, who they are and Sign out, and nothing of the application', async (address) => {
    renderApp(address, with_(none()));
    expect(await title()).toBeTruthy();
    expect(screen.getByText('Access denied')).toBeTruthy();
    expect(screen.getByText('No source grant. Contact your organization administrator to request access.')).toBeTruthy();
    expect(screen.getByText('Maya Chen · Investigator')).toBeTruthy();
    expect(await screen.findByText('Example Bank (synthetic)')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  const administrator = none({ principal: { ...providerPerson.principal, role: 'administrator' } });

  it.each(['sso', 'user_based'] as const)('opens only Overview from the card by keyboard in %s mode', async (identityMode) => {
    const user = userEvent.setup();
    const { router } = renderApp('/', with_(none({ identityMode, principal: administrator.principal })));
    await title();
    expect(screen.getByText('You can open the admin console without a source grant.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Open Overview' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign out' }));
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/admin');
    expect(screen.getByText('No sources granted')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /View source/ })).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Investigations' }));
    expect(await title()).toBeTruthy();
  });

  it('shows an Administrator no old source on a direct visit without a grant', async () => {
    renderApp('/admin', with_(administrator, { getSources: async () => ({ ok: true, value: { items: [source('removed')], nextCursor: null } }) }));
    expect(await screen.findByText('No sources granted')).toBeTruthy();
    expect(screen.queryByText(/removed/)).toBeNull();
    expect(screen.getByText('No source granted')).toBeTruthy();
  });

  it.each(['user_based', 'sso'] as const)('keeps the exact Sources route after a reload and sidebar entry with no grants in %s', async (identityMode) => {
    const seen: string[] = [];
    const account = none({ ...administrator, identityMode, sources: [] });
    const client = createApiClient(async (path) => {
      if (path === '/v1/me') return new Response(JSON.stringify(account));
      if (path === '/v1/auth/sign-in') return new Response(JSON.stringify({ identityMode, organization: null, syntheticData: true }));
      // the overview's own numbers come from the application database, and read no source
      if (path === '/v1/admin/overview') return new Response(JSON.stringify({ users: { total: 1, active: 1 }, readsToday: 0, denied: { count: 0, last: null }, recentChanges: [], emergencySignIns: { newest: null, months: [] } }));
      seen.push(path);
      return new Response(null, { status: 403 });
    }, { signInRequired: true });
    const { router } = renderApp('/admin/sources', client);
    await screen.findByText('No sources granted');
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'Overview' }));
    const entry = screen.getByRole('link', { name: 'Sources' });
    entry.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('No sources granted');
    expect(router.state.location.pathname).toBe('/admin/sources');
    expect(seen).toEqual([]);
  });

  it('lets an Administrator without grants open the AI and privacy page', async () => {
    const administrator = none({ principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' } });
    const { router } = renderApp('/admin/ai-privacy', with_(administrator));
    expect(await screen.findByRole('heading', { name: 'AI and privacy' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/admin/ai-privacy');
  });

  it.each(['/admin/other', '/sources', '/investigations'])('keeps an Administrator without grants out of %s', async (address) => {
    renderApp(address, with_(administrator));
    await title();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
  });

  it('keeps Overview out of reach without a grant for a signed-in Investigator', async () => {
    renderApp('/admin', with_(none()));
    await title();
    expect(screen.queryByRole('link', { name: 'Open Overview' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
  });

  it('sees the same where people have a password of their own', async () => {
    renderApp('/', with_(none({ identityMode: 'user_based' })));
    expect(await title()).toBeTruthy();
  });

  it.each([['user_based', '/signin'], ['sso', '/v1/auth/oidc/logout']] as const)('ends the session from the card by keyboard with %s sign-in, after saying that a first try did not work', async (identityMode, goesTo) => {
    left.mockClear();
    const signOut = vi.fn().mockResolvedValueOnce('failed').mockResolvedValue('ended');
    renderApp('/', with_(none({ identityMode }), { signOut }));
    await title();
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Sign out did not work. Try again.'));
    expect(left).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'Signed in · no source access' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign out' }));
    await user.keyboard(' ');
    await waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    expect(left.mock.calls[0]?.[0]).toBe(goesTo);
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it('keeps the application up, as the client keeps sending, when a later read finds that the grant has gone', async () => {
    let answered = none({ sources: readable });
    const getMe = vi.fn(async () => ({ ok: true as const, value: answered }));
    const client = fakeClient({ getMe, openSignIn: ssoFacts, getSignInFacts: ssoFacts });
    const store = createShellData(client);
    render(
      <ApiClientProvider client={client}>
        <ShellDataProvider store={store}>
          <MemoryRouter>
            <SignInGate>
              <p>the application</p>
            </SignInGate>
          </MemoryRouter>
        </ShellDataProvider>
      </ApiClientProvider>,
    );
    await waitFor(() => expect(getMe).toHaveBeenCalledTimes(1));
    answered = none();
    store.getState().reloadMe();
    await waitFor(() => expect(getMe).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(answeredData(store.getState().me)?.sources).toEqual([]));
    expect(screen.getByText('the application')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Signed in · no source access' })).toBeNull();
  });

  it('keeps an admin page of an Administrator without grants up while who they are is read again', async () => {
    let next: Promise<void> = Promise.resolve();
    const getMe = vi.fn(async () => {
      await next;
      return { ok: true as const, value: administrator };
    });
    const client = fakeClient({ getMe, openSignIn: ssoFacts, getSignInFacts: ssoFacts });
    const store = createShellData(client);
    render(
      <ApiClientProvider client={client}>
        <ShellDataProvider store={store}>
          <MemoryRouter initialEntries={['/admin/users']}>
            <SignInGate>
              <p>the application</p>
            </SignInGate>
          </MemoryRouter>
        </ShellDataProvider>
      </ApiClientProvider>,
    );
    await screen.findByText('the application');
    await waitFor(() => expect(store.getState().me.phase).toBe('ready'));
    let answer = (): void => undefined;
    next = new Promise<void>((resolve) => {
      answer = resolve;
    });
    act(() => store.getState().reloadMe());
    await waitFor(() => expect(store.getState().me.phase).toBe('loading'));
    expect(screen.getByText('the application')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Signed in · no source access' })).toBeNull();
    await act(async () => answer());
  });

  it.each([
    ['one source', none({ sources: readable })],
    ['nobody signs in', none({ identityMode: 'none' })],
  ])('is not shown with %s', async (_case, answered) => {
    renderApp('/', with_(answered));
    await waitFor(() => expect(screen.queryByRole('navigation')).not.toBeNull());
    expect(screen.queryByRole('heading', { name: 'Signed in · no source access' })).toBeNull();
  });

  it('is not shown when who is there cannot be told', async () => {
    renderApp('/', fakeClient({ getMe: async () => ({ ok: false, failure: { code: 'INTERNAL_ERROR', message: 'x', retryable: true, traceId: 't' } }) }));
    await waitFor(() => expect(screen.queryByRole('navigation')).not.toBeNull());
    expect(screen.queryByRole('heading', { name: 'Signed in · no source access' })).toBeNull();
  });

  it('gets the application once a fresh read finds a source', async () => {
    let answered = none();
    const client = fakeClient({ getMe: async () => ({ ok: true, value: answered }), openSignIn: ssoFacts });
    const first = renderApp('/', client);
    await title();
    first.unmount();
    answered = none({ sources: readable });
    renderApp('/', client);
    await waitFor(() => expect(screen.queryByRole('navigation')).not.toBeNull());
    expect(screen.queryByRole('heading', { name: 'Signed in · no source access' })).toBeNull();
  });
});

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

describe('a deep link followed by somebody signed out', () => {
  const LINK = `/source-a/entity/kind-a/A%2F1?caseRef=a%20b&expires=1&signature=${'a'.repeat(43)}`;
  const ssoPerson = me({ identityMode: 'sso', principal: person.principal });
  const ssoFacts = async () => ({ ok: true as const, value: { identityMode: 'sso' as const, organization: null, syntheticData: false } });
  const NOTICE = 'Sign in to open this link.After you sign in, you go to the page the link points to.';
  const AT_PROVIDER = 'https://id.example.test/auth';

  /** A browser of single sign-on that is signed in, whose checks of links answer `expired`, and what Home and the check were asked. */
  function arrivedAt(path: string, getMe: ApiClient['getMe'] = async () => ({ ok: true, value: ssoPerson })) {
    const asked = { lists: 0, checks: [] as unknown[] };
    const client = fakeClient({
      getMe,
      listInvestigations: () => ((asked.lists += 1), new Promise<never>(() => undefined)),
      verifyLink: async (request) => (asked.checks.push(request), { ok: true, value: { outcome: 'expired' } }),
    });
    return { asked, ...renderApp(path, client) };
  }

  /** Starts single sign-on from the sign-in page and gives the path it asked to come back to. */
  async function askedReturn(): Promise<string | undefined> {
    const sent: (string | undefined)[] = [];
    const startSingleSignOn = vi.fn<ApiClient['startSingleSignOn']>(async (body) => (sent.push(body.returnPath), { ok: true, value: { outcome: 'redirect', authorizationUrl: AT_PROVIDER } }));
    const view = render(
      <ApiClientProvider client={fakeClient({ openSignIn: ssoFacts, startSingleSignOn })}>
        <SignInPage ended={false} leave={() => undefined} onSignedIn={() => undefined} />
      </ApiClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Continue with single sign-on' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    view.unmount();
    return sent[0];
  }

  it.each([
    ['user-based sign-in', facts],
    ['single sign-on', ssoFacts],
  ])('says on %s why sign-in appeared, naming nothing of the link', async (_name, openSignIn) => {
    renderApp(LINK, fakeClient({ getMe: signedOut, openSignIn }));
    const notice = await screen.findByText('Sign in to open this link.');
    expect(notice.parentElement?.textContent).toBe(NOTICE);
    expect(document.body.textContent).not.toMatch(/source-a|kind-a|A\/1|a b/);
  });

  it.each(['/', '/investigations', '/assistant'])('says nothing of a link after %s', async (path) => {
    renderApp(path, fakeClient({ getMe: signedOut, openSignIn: facts }));
    await screen.findByLabelText('Password');
    expect(screen.queryByText('Sign in to open this link.')).toBeNull();
  });

  it('keeps the notice of a session that ended, and says nothing of the link', async () => {
    keepReturn(LINK);
    markSessionEnded();
    renderApp('/signin', fakeClient({ getMe: signedOut, openSignIn: facts }));
    expect(await screen.findByText('Your session ended.')).toBeTruthy();
    expect(screen.queryByText('Sign in to open this link.')).toBeNull();
  });

  it('keeps the whole address followed, which user-based sign-in goes to', async () => {
    renderApp(LINK, fakeClient({ getMe: signedOut, openSignIn: facts }));
    await screen.findByLabelText('Password');
    expect(takeReturn()).toBe(LINK);
  });

  it('asks single sign-on to come back to the start page with a new value for every attempt and nothing of the link', async () => {
    keepReturn(LINK);
    const [first, second] = [await askedReturn(), await askedReturn()];
    expect(first).toMatch(/^\/\?referral=[A-Za-z0-9_-]{22}$/);
    expect(second).toMatch(/^\/\?referral=[A-Za-z0-9_-]{22}$/);
    expect(second).not.toBe(first);
    expect(keptReturn()).toBe(LINK);
  });

  it('goes to the link from the start page that carries the value of the last attempt, draws nothing before that, and takes the value once', async () => {
    keepReturn(LINK);
    const failed = await askedReturn();
    const back = (await askedReturn()) ?? '';
    let answer: (() => void) | undefined;
    const view = arrivedAt(back, () => new Promise((resolve) => (answer = () => resolve({ ok: true, value: ssoPerson }))));
    expect(view.container.textContent).toBe('');
    act(() => answer?.());
    expect(await screen.findByRole('heading', { level: 1, name: 'This link has expired' })).toBeTruthy();
    expect(`${view.router.state.location.pathname}${view.router.state.location.search}`).toBe(LINK);
    expect(view.asked.lists).toBe(0);
    expect(view.asked.checks).toHaveLength(1);
    expect(keptReturn()).toBeUndefined();
    view.unmount();

    for (const replayed of [back, failed ?? '']) {
      const again = arrivedAt(replayed);
      await waitFor(() => expect(again.router.state.location.search).toBe(''));
      expect(again.router.state.location.pathname).toBe('/');
      expect(again.asked.checks).toEqual([]);
      again.unmount();
    }
  });

  it.each([
    ['another value', () => keepReturn(LINK)],
    ['a tab that kept nothing, as after a cancelled sign-in followed by one elsewhere', () => undefined],
    ['storage lost after the sign-in started', () => window.sessionStorage.clear()],
  ])('stays on the start page and opens no link for %s', async (_name, before) => {
    before();
    const view = arrivedAt(`/?referral=${'b'.repeat(22)}`);
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(view.router.state.location.pathname).toBe('/');
    expect(view.asked.checks).toEqual([]);
  });

  it('opens nothing when the same value is met again while the application stays open', async () => {
    keepReturn(LINK);
    const back = (await askedReturn()) ?? '';
    const view = arrivedAt(back);
    await screen.findByRole('heading', { level: 1, name: 'This link has expired' });
    await act(async () => view.router.navigate(back));
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(view.router.state.location.pathname).toBe('/');
    expect(view.asked.checks).toHaveLength(1);
  });

  it('brings back neither link for the value of an attempt that another link has since replaced', async () => {
    keepReturn(LINK);
    const back = (await askedReturn()) ?? '';
    keepReturn('/source-a/entity/kind-a/K-2');
    const view = arrivedAt(back);
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(view.router.state.location.pathname).toBe('/');
    expect(view.asked.checks).toEqual([]);
  });

  it('opens no link for a return that carries the value twice', async () => {
    keepReturn(LINK);
    const back = (await askedReturn()) ?? '';
    const view = arrivedAt(`${back}&${back.slice(2)}`);
    await waitFor(() => expect(keptReturn()).toBeUndefined());
    expect(view.router.state.location.pathname).toBe('/');
    expect(view.asked.checks).toEqual([]);
  });

  it('keeps the link for the next attempt when the return finds no session', async () => {
    keepReturn(LINK);
    const refused = (await askedReturn()) ?? '';
    const signedOutView = renderApp(refused, fakeClient({ getMe: signedOut, openSignIn: ssoFacts }));
    expect(await screen.findByText('Sign in to open this link.')).toBeTruthy();
    expect(signedOutView.router.state.location.pathname).toBe('/signin');
    expect(keptReturn()).toBe(LINK);
    signedOutView.unmount();

    const again = arrivedAt((await askedReturn()) ?? '');
    await screen.findByRole('heading', { level: 1, name: 'This link has expired' });
    expect(`${again.router.state.location.pathname}${again.router.state.location.search}`).toBe(LINK);
  });

  it('gives the start page to whoever signs in after a return with a value that is not of the last attempt', async () => {
    keepReturn(LINK);
    await askedReturn();
    const view = renderApp(`/?referral=${'b'.repeat(22)}`, fakeClient({ getMe: signedOut, openSignIn: facts }));
    await screen.findByLabelText('Password');
    expect(screen.queryByText('Sign in to open this link.')).toBeNull();
    expect(takeReturn()).toBe('/');
    view.unmount();
  });

  it('keeps nothing of an earlier link where the tab cannot write the new one', () => {
    keepReturn(LINK);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    keepReturn('/source-a/entity/kind-a/K-2');
    write.mockRestore();
    expect(keptReturn()).toBeUndefined();
  });

  it('opens no link where the value cannot be removed, so that it is never used twice', async () => {
    keepReturn(LINK);
    const back = (await askedReturn()) ?? '';
    const removal = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('refused', 'SecurityError');
    });
    const view = arrivedAt(back);
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(view.router.state.location.pathname).toBe('/');
    expect(view.asked.checks).toEqual([]);
    removal.mockRestore();
  });

  it('asks to come back with no value where the tab cannot keep one', async () => {
    keepReturn(LINK);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(await askedReturn()).toBeUndefined();
    write.mockRestore();
  });

  it('stays on the start page where the tab refuses its storage', async () => {
    const refuse = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('refused', 'SecurityError');
    });
    const view = arrivedAt(`/?referral=${'b'.repeat(22)}`);
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(view.asked.checks).toEqual([]);
    refuse.mockRestore();
  });
});
