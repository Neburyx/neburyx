import { StrictMode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE, INVALID_REQUEST_ENTRIES, type OpenedLink, type SignInFacts } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { appRoutes } from '../routes.js';
import { createClientState } from '../state/client-state.js';
import { RecoveryPage } from './recovery-page.js';

const TOKEN = 't'.repeat(43);
const KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const NEXT_KEY = 'KRUGS4ZANFXW2YLTKRUGS4ZANFXW2YLT';
const PASSWORD = 'a synthetic passphrase';
const CURRENT = 'the current synthetic passphrase';
const DEAD = 'This link has expired or was already used. Ask your administrator for a new link.';
const REOPEN = 'Open your link again to continue.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';
const WRONG_CODE = 'That code is not correct. Enter the newest code from your authenticator.';
const FACTS: SignInFacts = { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: false };
const EXPIRES = '2027-01-02T03:04:05.000Z';
const PASSWORD_LINK: OpenedLink = { purpose: 'password_reset', expiresAt: EXPIRES };
const setup = (key: string, ticket: string): OpenedLink => ({ purpose: 'mfa_reset', expiresAt: EXPIRES, authenticator: { key, uri: `otpauth://totp/Neburyx:ada.reed?secret=${key}` }, ticket });
const AUTHENTICATOR_LINK = setup(KEY, 'ticket-1');
const INVITE_LINK: OpenedLink = { purpose: 'invite', role: 'viewer', expiresAt: EXPIRES, authenticator: { key: KEY, uri: 'otpauth://totp/x' }, ticket: 'ticket-9' };

const ok = <T,>(value: T) => ({ ok: true as const, value });
type Code = 'NOT_FOUND' | 'ACCESS_DENIED' | 'INTERNAL_ERROR' | 'RATE_LIMITED' | 'AUDIT_UNAVAILABLE';
const refused = (code: Code) => ({ ok: false as const, failure: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't' } as ApiFailure });
const invalid = (reason: keyof typeof INVALID_REQUEST_ENTRIES) => ({ ok: false as const, failure: { code: 'INVALID_REQUEST', message: INVALID_REQUEST_ENTRIES[reason].message, retryable: false, traceId: 't', details: { reason } } as ApiFailure });
/** Gives each answer in turn, and the last one from then on. */
const answers = <T,>(...results: readonly T[]) => {
  const left = [...results];
  return vi.fn(async (): Promise<T> => (left.length > 1 ? (left.shift() as T) : (left[0] as T)));
};

function show(link: OpenedLink, overrides: Partial<ApiClient> = {}, address = `/recover#t=${TOKEN}`, strict = false) {
  const client = fakeClient({
    openSignIn: vi.fn(async () => ok(FACTS)),
    openLink: vi.fn(async () => ok(link)),
    finishLink: vi.fn(async () => ok(null)),
    ...overrides,
  });
  const load = vi.fn();
  const router = createMemoryRouter([{ path: '/recover', element: <RecoveryPage load={load} /> }], { initialEntries: [address] });
  const page = (
    <ApiClientProvider client={client}>
      <RouterProvider router={router} />
    </ApiClientProvider>
  );
  render(strict ? <StrictMode>{page}</StrictMode> : page);
  return { client, load, router, user: userEvent.setup() };
}

const newPassword = () => screen.getByLabelText<HTMLInputElement>('New password');
const repeat = () => screen.getByLabelText<HTMLInputElement>('Repeat new password');
const currentPassword = () => screen.getByLabelText<HTMLInputElement>('Current password');
const digit = (position: number) => screen.getByLabelText<HTMLInputElement>(`Digit ${position} of 6`);
const code = () => [1, 2, 3, 4, 5, 6].map((position) => digit(position).value).join('');
const resetButton = () => screen.getByRole('button', { name: 'Reset password' });
const saveButton = () => screen.getByRole('button', { name: 'Save new authenticator' });
const alerts = () => screen.getAllByRole('alert').map((region) => region.textContent).join('');
const described = (field: HTMLElement) => (field.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
const ready = () => screen.findByRole('button', { name: 'Reset password' });
const readyAuthenticator = () => screen.findByRole('button', { name: 'Save new authenticator' });
/**
 * Focus that the page moves in an effect, after what a test has just waited for is drawn. The wait for that drawing ends with a zero
 * timer, and React runs the effect from `setImmediate`: on a busy machine the timer comes first, so focus is waited for, not read.
 */
const focusOn = (element: () => Element) => waitFor(() => expect(document.activeElement).toBe(element()));

async function fillPassword(user: ReturnType<typeof userEvent.setup>, first = PASSWORD, second = first, typed = '123456') {
  await user.click(digit(1));
  await user.keyboard(typed);
  await user.type(newPassword(), first);
  await user.type(repeat(), second);
}

async function fillAuthenticator(user: ReturnType<typeof userEvent.setup>, typed = '123456') {
  await user.type(currentPassword(), CURRENT);
  await user.click(digit(1));
  await user.keyboard(typed);
}

describe('a password-reset link', () => {
  it('takes the token out of the address, shows the form and asks only for the facts and the link', async () => {
    const { client, router } = show(PASSWORD_LINK);
    await ready();

    expect(router.state.location.hash).toBe('');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Reset your password');
    expect(screen.getByText('An administrator sent you this link. It works once and expires in 72 hours.')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'QR code of the authenticator key' })).toBeNull();
    await focusOn(() => digit(1));
    expect(client.openLink).toHaveBeenCalledWith({ token: TOKEN }, expect.any(AbortSignal));
    expect(client.finishLink).not.toHaveBeenCalled();
  });

  it('sends the code and the new password, says it was reset, keeps nothing and loads the application', async () => {
    const { client, load, user } = show(PASSWORD_LINK);
    await ready();
    await fillPassword(user);
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { name: 'Your password was reset' })).toBeTruthy();
    expect(client.finishLink).toHaveBeenCalledExactlyOnceWith({ token: TOKEN, password: PASSWORD, code: '123456' }, expect.any(AbortSignal));
    expect(screen.queryByLabelText('New password')).toBeNull();
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(document.activeElement).toBe(button);
    await user.click(button);
    expect(load).toHaveBeenCalledWith('/');
  });

  it('asks for nothing where the two passwords differ, and says so under the second', async () => {
    const { client, user } = show(PASSWORD_LINK);
    await ready();
    await fillPassword(user, PASSWORD, `${PASSWORD}x`);
    await user.click(resetButton());

    expect(client.finishLink).not.toHaveBeenCalled();
    expect(described(repeat())).toContain('The two passwords do not match.');
    expect(document.activeElement).toBe(repeat());
    expect(code()).toBe('');
  });

  it('names the empty fields and sends nothing', async () => {
    const { client, user } = show(PASSWORD_LINK);
    await ready();
    await user.click(resetButton());

    expect(client.finishLink).not.toHaveBeenCalled();
    expect(described(newPassword())).toContain('Enter your password.');
    expect(document.activeElement).toBe(digit(1));
  });

  it.each([
    ['password-too-short', 'The password must be at least 12 characters.'],
    ['password-too-long', 'The password must be at most 128 characters.'],
    ['password-too-common', 'This password is too common. Choose another one.'],
  ] as const)('puts the line of %s under the password, clears the code and keeps the passwords', async (reason, line) => {
    const { user } = show(PASSWORD_LINK, { finishLink: vi.fn(async () => invalid(reason)) });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    await waitFor(() => expect(document.activeElement).toBe(newPassword()));
    expect(described(newPassword())).toContain(line);
    expect((newPassword()).value).toBe(PASSWORD);
    expect(code()).toBe('');
  });

  it('puts the line of a wrong code under the code and focuses its first box', async () => {
    const { user } = show(PASSWORD_LINK, { finishLink: vi.fn(async () => invalid('code-not-correct')) });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    await waitFor(() => expect(document.activeElement).toBe(digit(1)));
    expect(described(digit(1))).toContain(WRONG_CODE);
    expect(code()).toBe('');
    expect((newPassword()).value).toBe(PASSWORD);
  });

  it.each(['INTERNAL_ERROR', 'RATE_LIMITED', 'AUDIT_UNAVAILABLE'] as const)('keeps what was typed after %s, and sends it again', async (failure) => {
    const finishLink = answers<Awaited<ReturnType<ApiClient['finishLink']>>>(refused(failure), ok(null));
    const { user } = show(PASSWORD_LINK, { finishLink });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    expect([code(), newPassword().value]).toEqual(['123456', PASSWORD]);
    await user.click(resetButton());
    expect(await screen.findByRole('heading', { name: 'Your password was reset' })).toBeTruthy();
    expect(finishLink).toHaveBeenCalledTimes(2);
  });

  it('keeps what was typed when the server cannot be reached, and sends it again', async () => {
    const lost = { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE', message: '', retryable: true } as ApiFailure };
    const finishLink = answers<Awaited<ReturnType<ApiClient['finishLink']>>>(lost, ok(null));
    const { user } = show(PASSWORD_LINK, { finishLink });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    expect([code(), newPassword().value]).toEqual(['123456', PASSWORD]);
    await user.click(resetButton());
    expect(await screen.findByRole('heading', { name: 'Your password was reset' })).toBeTruthy();
    expect(finishLink).toHaveBeenCalledTimes(2);
  });

  it('reads a refused proof again and sends the same once more', async () => {
    const finishLink = answers<Awaited<ReturnType<ApiClient['finishLink']>>>(refused('ACCESS_DENIED'), ok(null));
    const openSignIn = vi.fn(async () => ok(FACTS));
    const { user } = show(PASSWORD_LINK, { finishLink, openSignIn });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    expect(await screen.findByRole('heading', { name: 'Your password was reset' })).toBeTruthy();
    expect(openSignIn).toHaveBeenCalledTimes(2);
    expect(finishLink).toHaveBeenCalledTimes(2);
  });

  it('says it is unavailable and offers another try where the proof is refused twice, and that try sends again', async () => {
    const finishLink = answers<Awaited<ReturnType<ApiClient['finishLink']>>>(refused('ACCESS_DENIED'), refused('ACCESS_DENIED'), ok(null));
    const { user } = show(PASSWORD_LINK, { finishLink });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(alerts()).toContain(UNAVAILABLE);
    await user.click(again);
    expect(await screen.findByRole('heading', { name: 'Your password was reset' })).toBeTruthy();
  });

  it('shows the dead link when the retry after a refused proof answers so', async () => {
    const finishLink = answers<Awaited<ReturnType<ApiClient['finishLink']>>>(refused('ACCESS_DENIED'), refused('NOT_FOUND'));
    const { user } = show(PASSWORD_LINK, { finishLink });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());

    await waitFor(() => expect(alerts()).toContain(DEAD));
    expect(screen.queryByLabelText('New password')).toBeNull();
  });

  it('sends nothing on a second press while one is under way, and says the button is busy', async () => {
    let answer: (value: Awaited<ReturnType<ApiClient['finishLink']>>) => void = () => {};
    const finishLink = vi.fn(() => new Promise<Awaited<ReturnType<ApiClient['finishLink']>>>((resolve) => (answer = resolve)));
    const { user } = show(PASSWORD_LINK, { finishLink });
    await ready();
    await fillPassword(user);
    await user.click(resetButton());
    await user.click(resetButton());

    expect(resetButton().getAttribute('aria-busy')).toBe('true');
    expect(finishLink).toHaveBeenCalledOnce();
    await act(async () => answer(ok(null)));
  });
});

describe('an authenticator-reset link', () => {
  it('shows the key to scan or type and focuses the current password', async () => {
    show(AUTHENTICATOR_LINK);
    await readyAuthenticator();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Set up a new authenticator');
    expect(screen.getByRole('img', { name: 'QR code of the authenticator key' })).toBeTruthy();
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeTruthy();
    await focusOn(currentPassword);
  });

  it('sends the current password, the new code and the ticket, and says it was replaced', async () => {
    const { client, user } = show(AUTHENTICATOR_LINK);
    await readyAuthenticator();
    await fillAuthenticator(user);
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { name: 'Your authenticator was replaced' })).toBeTruthy();
    expect(client.finishLink).toHaveBeenCalledExactlyOnceWith({ token: TOKEN, currentPassword: CURRENT, code: '123456', ticket: 'ticket-1' }, expect.any(AbortSignal));
  });

  it('puts a wrong current password under its field, keeps it, clears the code and focuses it', async () => {
    const { user } = show(AUTHENTICATOR_LINK, { finishLink: vi.fn(async () => invalid('password-not-correct')) });
    await readyAuthenticator();
    await fillAuthenticator(user);
    await user.click(saveButton());

    await waitFor(() => expect(document.activeElement).toBe(currentPassword()));
    expect(described(currentPassword())).toContain('The current password is not correct.');
    expect((currentPassword()).value).toBe(CURRENT);
    expect(code()).toBe('');
  });

  it('gives a new key after a setup that timed out, keeps the current password and focuses the code', async () => {
    const openLink = answers<Awaited<ReturnType<ApiClient['openLink']>>>(ok(AUTHENTICATOR_LINK), ok(setup(NEXT_KEY, 'ticket-2')));
    const { user } = show(AUTHENTICATOR_LINK, { openLink, finishLink: vi.fn(async () => invalid('enrolment-expired')) });
    await readyAuthenticator();
    await fillAuthenticator(user);
    await user.click(saveButton());

    expect(await screen.findByText('This setup timed out.')).toBeTruthy();
    expect(screen.getByText('KRUG S4ZA NFXW 2YLT KRUG S4ZA NFXW 2YLT')).toBeTruthy();
    expect((currentPassword()).value).toBe(CURRENT);
    expect(document.activeElement).toBe(digit(1));
  });

  it('keeps the submit unusable after a new setup could not be read, until another try gives one', async () => {
    const openLink = answers<Awaited<ReturnType<ApiClient['openLink']>>>(ok(AUTHENTICATOR_LINK), refused('INTERNAL_ERROR'), ok(setup(NEXT_KEY, 'ticket-2')));
    const { user } = show(AUTHENTICATOR_LINK, { openLink, finishLink: vi.fn(async () => invalid('enrolment-expired')) });
    await readyAuthenticator();
    await fillAuthenticator(user);
    await user.click(saveButton());

    const again = await screen.findByRole('button', { name: 'Try again' });
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    expect((currentPassword()).value).toBe(CURRENT);
    await user.click(again);
    expect(await screen.findByText('This setup timed out.')).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it('after a refused proof that cannot be read again, keeps the submit unusable until a setup is read', async () => {
    const openSignIn = answers<Awaited<ReturnType<ApiClient['openSignIn']>>>(ok(FACTS), refused('INTERNAL_ERROR'), ok(FACTS));
    const { user } = show(AUTHENTICATOR_LINK, { openSignIn, finishLink: vi.fn(async () => refused('ACCESS_DENIED')) });
    await readyAuthenticator();
    await fillAuthenticator(user);
    await user.click(saveButton());

    const again = await screen.findByRole('button', { name: 'Try again' });
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    expect(code()).toBe('');
    await user.click(again);
    await waitFor(() => expect((saveButton() as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('a link that cannot be used', () => {
  it('shows a dead link and no form', async () => {
    show(PASSWORD_LINK, { openLink: vi.fn(async () => refused('NOT_FOUND')) });

    await waitFor(() => expect(alerts()).toContain(DEAD));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it.each(['short', `${TOKEN}x`, `${TOKEN.slice(1)}=`])('takes the fragment %s as a dead link without a request', async (token) => {
    const { client } = show(PASSWORD_LINK, {}, `/recover#t=${token}`);

    await waitFor(() => expect(alerts()).toContain(DEAD));
    expect(client.openSignIn).not.toHaveBeenCalled();
    expect(client.openLink).not.toHaveBeenCalled();
  });

  it('takes an invite link as a dead link', async () => {
    show(INVITE_LINK);

    await waitFor(() => expect(alerts()).toContain(DEAD));
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });

  it('asks to open the link again where the page holds no token, and shows the neutral heading', async () => {
    const { client } = show(PASSWORD_LINK, {}, '/recover');

    expect(await screen.findByText(REOPEN)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Account recovery');
    expect(client.openLink).not.toHaveBeenCalled();
  });

  it('says it is unavailable where the link cannot be opened, and opens it on another try', async () => {
    const openLink = answers<Awaited<ReturnType<ApiClient['openLink']>>>(refused('INTERNAL_ERROR'), ok(PASSWORD_LINK));
    const { user } = show(PASSWORD_LINK, { openLink });

    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(alerts()).toContain(UNAVAILABLE);
    await user.click(again);
    expect(await ready()).toBeTruthy();
  });

  it('opens the link once under strict mode', async () => {
    const { client } = show(PASSWORD_LINK, {}, undefined, true);
    await ready();

    expect(vi.mocked(client.openLink).mock.calls.filter(([, signal]) => signal?.aborted !== true)).toHaveLength(1);
  });

  it('drops what was typed when the page is left', async () => {
    const { user } = show(PASSWORD_LINK);
    await ready();
    await fillPassword(user);
    act(() => void window.dispatchEvent(new Event('pagehide')));

    expect(screen.getByText(REOPEN)).toBeTruthy();
    expect(screen.queryByLabelText('New password')).toBeNull();
  });
});

describe('the recovery route', () => {
  it('stands outside the application: it reads nothing of it', async () => {
    window.history.replaceState(null, '', '/recover');
    const client = fakeClient({ openSignIn: vi.fn(async () => ok(FACTS)), openLink: vi.fn(async () => ok(PASSWORD_LINK)), getMe: vi.fn(), getSources: vi.fn() });
    const routes = appRoutes(client, createClientState());
    const router = createMemoryRouter(routes, { initialEntries: [`/recover#t=${TOKEN}`] });
    render(
      <ApiClientProvider client={client}>
        <RouterProvider router={router} />
      </ApiClientProvider>,
    );

    expect(await ready()).toBeTruthy();
    expect(client.getMe).not.toHaveBeenCalled();
    expect(client.getSources).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/');
  });
});
