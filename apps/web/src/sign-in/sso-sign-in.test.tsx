import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE, type SignInFacts, type SsoLoginResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { me, renderApp } from '../test-utils.js';
import { keepReturn, markSessionEnded, sessionEndedMark, takeReturn } from './return-address.js';
import { SignInPage } from './sign-in-page.js';
import { ssoProblemOf } from './sso-sign-in.js';

const BUTTON = 'Continue with single sign-on';
const FACTS: SignInFacts = { identityMode: 'sso', organization: 'Example Bank (synthetic)', syntheticData: true };
const AT_PROVIDER = 'https://id.example.test/auth?state=s';
const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Maya Chen', role: null };

const facts = async () => ({ ok: true as const, value: FACTS });
const answers = (...values: SsoLoginResponse[]) => vi.fn(async () => ({ ok: true as const, value: values.length > 1 ? (values.shift() as SsoLoginResponse) : (values[0] as SsoLoginResponse) }));
const redirect: SsoLoginResponse = { outcome: 'redirect', authorizationUrl: AT_PROVIDER };
const refused = (code: 'ACCESS_DENIED' | 'RATE_LIMITED') => ({ ok: false as const, failure: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't' } as ApiFailure });

function show(overrides: Partial<ApiClient> = {}, { ended = false, returned }: { readonly ended?: boolean; readonly returned?: ReturnType<typeof ssoProblemOf> } = {}) {
  const client = fakeClient({ openSignIn: vi.fn(facts), startSingleSignOn: answers(redirect), ...overrides });
  const leave = vi.fn();
  render(
    <ApiClientProvider client={client}>
      <SignInPage ended={ended} returned={returned} leave={leave} onSignedIn={() => undefined} />
    </ApiClientProvider>,
  );
  return { client, leave, user: userEvent.setup() };
}

const button = (name = BUTTON) => screen.findByRole('button', { name });
const alert = () => screen.getByRole('alert').textContent;

afterEach(() => window.sessionStorage.clear());

describe('the sign-in page of single sign-on', () => {
  it('shows the organization and one action with focus on it, and no name or password', async () => {
    show();
    expect(await screen.findByText('Example Bank (synthetic)')).toBeTruthy();
    // the action takes focus in an effect that runs after the page is shown, so focus is waited for and not read at the moment the action is found
    const action = await button();
    await waitFor(() => expect(document.activeElement).toBe(action));
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    expect(screen.getByText(/Authentication is managed by your organization/)).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('shows no organization line where there is none', async () => {
    show({ openSignIn: async () => ({ ok: true, value: { ...FACTS, organization: null } }) });
    await button();
    expect(screen.queryByText('Organization')).toBeNull();
  });

  it('leaves out an address longer than the request takes, and still starts the sign-in', async () => {
    keepReturn(`/investigations?q=${'a'.repeat(2049)}`);
    const { client, leave, user } = show();
    await user.click(await button());
    await waitFor(() => expect(leave).toHaveBeenCalledWith(AT_PROVIDER));
    expect(client.startSingleSignOn).toHaveBeenCalledWith({}, expect.any(AbortSignal));
  });

  it('starts the sign-in for the page asked for, once for two presses, and leaves for the provider', async () => {
    keepReturn('/investigations?tab=views');
    markSessionEnded();
    const { client, leave, user } = show({}, { ended: true });
    await user.dblClick(await button());
    await waitFor(() => expect(leave).toHaveBeenCalledWith(AT_PROVIDER));
    expect(client.startSingleSignOn).toHaveBeenCalledTimes(1);
    expect(client.startSingleSignOn).toHaveBeenCalledWith({ returnPath: '/investigations?tab=views' }, expect.any(AbortSignal));
    expect(sessionEndedMark()).toBe(false);
    // kept, for a sign-in that fails at the provider
    expect(takeReturn()).toBe('/investigations?tab=views');
  });

  it('says that a session ended above the action', async () => {
    show({}, { ended: true });
    await button();
    expect(screen.getByRole('status').textContent).toBe('Your session ended.Sign in again to continue.');
  });

  it.each([
    ['failed', 'Sign-in failed', 'Sign-in did not complete'],
    ['timeout', 'Unavailable', 'Identity provider timed out'],
    ['busy', 'Unavailable', 'Sign-in is unavailable right now'],
  ] as const)('shows what the return from the provider said (%s), with its reference and focus on Try again', async (outcome, chip, title) => {
    show({}, { returned: { outcome, traceId: 'tr-0198c0de-0000-7000-8000-000000000001' } });
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy();
    expect(screen.getByText(chip)).toBeTruthy();
    expect(screen.getByText('tr-0198c0de-0000-7000-8000-000000000001')).toBeTruthy();
    expect(screen.getByText('Not signed in.')).toBeTruthy();
    const retry = await button('Try again');
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('shows the newer reference where trying again fails again', async () => {
    const { user } = show({ startSingleSignOn: answers({ outcome: 'timeout', traceId: 'tr-0198c0de-0000-7000-8000-000000000002' }) }, { returned: { outcome: 'failed', traceId: 'tr-0198c0de-0000-7000-8000-000000000001' } });
    await user.click(await button('Try again'));
    expect(await screen.findByText('tr-0198c0de-0000-7000-8000-000000000002')).toBeTruthy();
    expect(screen.queryByText('tr-0198c0de-0000-7000-8000-000000000001')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Identity provider timed out' })).toBeTruthy();
  });

  it('reads the proof again and starts once more after a refused proof', async () => {
    const results = [refused('ACCESS_DENIED'), { ok: true as const, value: redirect }];
    const startSingleSignOn = vi.fn(async () => results.shift() ?? refused('ACCESS_DENIED'));
    const { client, leave, user } = show({ startSingleSignOn });
    await user.click(await button());
    await waitFor(() => expect(leave).toHaveBeenCalledWith(AT_PROVIDER));
    expect(startSingleSignOn).toHaveBeenCalledTimes(2);
    expect(client.openSignIn).toHaveBeenCalledTimes(2);
  });

  it('says that there were too many attempts, and can be tried again', async () => {
    const { leave, user } = show({ startSingleSignOn: async () => refused('RATE_LIMITED') });
    await user.click(await button());
    await waitFor(() => expect(alert()).toBe('Too many attempts. Try again in a minute.'));
    expect((await button()).getAttribute('aria-busy')).toBe('false');
    expect(leave).not.toHaveBeenCalled();
  });
});

describe('what the address of the sign-in page says', () => {
  it('is read only where it is an outcome with a reference', () => {
    const traceId = 'tr-0198c0de-0000-7000-8000-000000000000';
    expect(ssoProblemOf(`?outcome=timeout&traceId=${traceId}`)).toEqual({ outcome: 'timeout', traceId });
    for (const search of ['', '?outcome=timeout', `?outcome=redirect&traceId=${traceId}`, '?outcome=failed&traceId=%3Cb%3E', '?outcome=failed&traceId=Call-0800-000-0000-for-support', `?outcome=failed&traceId=${traceId}x`]) expect(ssoProblemOf(search)).toBeUndefined();
  });
});

describe('single sign-on in the application', () => {
  const signedIn = (role: 'investigator' | null, more: Partial<ApiClient> = {}) => fakeClient({ getMe: async () => ({ ok: true, value: me({ identityMode: 'sso', principal: { ...PERSON, role } }) }), getSignInFacts: facts, ...more });

  it('shows the outcome the provider’s return carries', async () => {
    renderApp('/signin?outcome=failed&traceId=tr-0198c0de-0000-7000-8000-000000000009', fakeClient({ getMe: async () => ({ ok: false, failure: { code: 'UNAUTHENTICATED', message: ERROR_TABLE.UNAUTHENTICATED.message, retryable: false, traceId: 't' } }), openSignIn: facts }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign-in did not complete' })).toBeTruthy();
    expect(screen.getByText('tr-0198c0de-0000-7000-8000-000000000009')).toBeTruthy();
    // read once: a reload of this address says nothing of it
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it.each(['/', '/investigations', '/signin'])('shows a person with no role who they are and Sign out, at %s, and nothing of the application', async (address) => {
    renderApp(address, signedIn(null));
    expect(await screen.findByRole('heading', { level: 1, name: 'Signed in · no role' })).toBeTruthy();
    expect(screen.getByText('Maya Chen')).toBeTruthy();
    expect(await screen.findByText('Example Bank (synthetic)')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('says that a sign-out of a person with no role did not work', async () => {
    renderApp('/', signedIn(null, { signOut: async () => 'failed' }));
    await userEvent.setup().click(await button('Sign out'));
    await waitFor(() => expect(alert()).toBe('Sign out did not work. Try again.'));
  });

  it('forgets what was kept for after sign-in once the person is in the application', async () => {
    keepReturn('/investigations');
    markSessionEnded();
    renderApp('/', signedIn('investigator'));
    await waitFor(() => expect(sessionEndedMark()).toBe(false));
    expect(takeReturn()).toBe('/');
  });
});
