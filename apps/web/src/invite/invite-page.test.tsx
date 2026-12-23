import { StrictMode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE, INVALID_REQUEST_ENTRIES, type OpenedInvite, type SignInFacts } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { appRoutes } from '../routes.js';
import { createClientState } from '../state/client-state.js';
import { InvitePage } from './invite-page.js';

const TOKEN = 't'.repeat(43);
const OTHER = 'o'.repeat(43);
const KEY = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PASSWORD = 'a synthetic passphrase';
const DEAD = 'This invite has expired or was already used. Ask your administrator for a new invite.';
const REOPEN = 'Open your invite link again to continue.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';
const WRONG_CODE = 'That code is not correct. Enter the newest code from your authenticator.';
const FACTS: SignInFacts = { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: false };
const INVITE: OpenedInvite = { purpose: 'invite', role: 'investigator', expiresAt: '2027-01-02T03:04:05.000Z', authenticator: { key: KEY, uri: `otpauth://totp/Neburyx:ada.reed?secret=${KEY}` }, ticket: 'ticket-1' };

const ok = <T,>(value: T) => ({ ok: true as const, value });
type Code = 'NOT_FOUND' | 'ACCESS_DENIED' | 'INTERNAL_ERROR' | 'RATE_LIMITED' | 'AUDIT_UNAVAILABLE';
const refused = (code: Code) => ({ ok: false as const, failure: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't' } as ApiFailure });
const invalid = (reason: keyof typeof INVALID_REQUEST_ENTRIES) => ({ ok: false as const, failure: { code: 'INVALID_REQUEST', message: INVALID_REQUEST_ENTRIES[reason].message, retryable: false, traceId: 't', details: { reason } } as ApiFailure });
const openings = (...answers: Array<Awaited<ReturnType<ApiClient['openLink']>>>) => {
  const open = vi.fn<ApiClient['openLink']>(async () => ok(INVITE));
  for (const answer of answers) open.mockResolvedValueOnce(answer);
  return open;
};

function show(overrides: Partial<ApiClient> = {}, address = `/invite#t=${TOKEN}`, strict = false) {
  const client = fakeClient({
    openSignIn: vi.fn(async () => ok(FACTS)),
    openLink: vi.fn(async () => ok(INVITE)),
    finishLink: vi.fn(async () => ok(null)),
    ...overrides,
  });
  const load = vi.fn();
  const router = createMemoryRouter([{ path: '/invite', element: <InvitePage load={load} /> }], { initialEntries: [address] });
  const page = (
    <ApiClientProvider client={client}>
      <RouterProvider router={router} />
    </ApiClientProvider>
  );
  render(strict ? <StrictMode>{page}</StrictMode> : page);
  return { client, load, router, user: userEvent.setup() };
}

const password = () => screen.getByLabelText<HTMLInputElement>('Password');
const repeat = () => screen.getByLabelText<HTMLInputElement>('Repeat password');
const digit = (position: number) => screen.getByLabelText<HTMLInputElement>(`Digit ${position} of 6`);
const code = () => [1, 2, 3, 4, 5, 6].map((position) => digit(position).value).join('');
const finishButton = () => screen.getByRole('button', { name: 'Finish' });
const alerts = () => screen.getAllByRole('alert').map((region) => region.textContent).join('');
/** The lines under the fields, which are announced without being alerts. */
const described = (field: HTMLElement) => (field.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
const form = () => screen.findByRole('button', { name: 'Finish' });
/**
 * Focus that the page moves in an effect, after what a test has just waited for is drawn. The wait for that drawing ends with a zero
 * timer, and React runs the effect from `setImmediate`: on a busy machine the timer comes first, so focus is waited for, not read.
 */
const focusOn = (element: () => Element) => waitFor(() => expect(document.activeElement).toBe(element()));

async function fill(user: ReturnType<typeof userEvent.setup>, given = PASSWORD, again = given) {
  await user.type(password(), given);
  await user.type(repeat(), again);
  await user.click(digit(1));
  await user.keyboard('123456');
}

describe('the invite page', () => {
  it('opens the link, takes the token out of the address and shows the three steps', async () => {
    const { client, router } = show();
    await form();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Join Example Bank (synthetic)');
    expect(screen.getByText('You were invited as an Investigator. This link works once and expires in 24 hours.')).toBeTruthy();
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code of the authenticator key' })).toBeTruthy();
    expect(router.state.location.hash).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(client.openLink).toHaveBeenCalledWith({ token: TOKEN }, expect.anything());
    await focusOn(password);
  });

  it('shows no title and no badge until the facts say which organization it is, then names it', async () => {
    let answer: () => void = () => {};
    const openSignIn = vi.fn<ApiClient['openSignIn']>(() => new Promise((resolve) => (answer = () => resolve(ok({ ...FACTS, syntheticData: true })))));
    show({ openSignIn });
    await waitFor(() => expect(openSignIn).toHaveBeenCalled());

    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(document.body.textContent).not.toContain('Join');
    expect(screen.queryByText(/synthetic data/i)).toBeNull();

    answer();
    await form();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Join Example Bank (synthetic)');
  });

  it('names the organization when the facts are read and the link then fails, and names nothing when the facts cannot be read', async () => {
    show({ openLink: vi.fn(async () => refused('INTERNAL_ERROR')) });
    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Join Example Bank (synthetic)');
    cleanup();

    show({ openSignIn: vi.fn(async () => refused('INTERNAL_ERROR')) });
    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('opens the link once where the page is drawn twice', async () => {
    const { client } = show({}, `/invite#t=${TOKEN}`, true);
    await form();

    expect(vi.mocked(client.openLink).mock.calls.filter(([, signal]) => signal?.aborted !== true)).toHaveLength(1);
  });

  it('names who invited, and joins the product where no organization is set', async () => {
    show({ openSignIn: vi.fn(async () => ok({ ...FACTS, organization: null })), openLink: vi.fn(async () => ok({ ...INVITE, role: 'viewer' as const, issuer: { name: 'Avery Quinn', role: 'administrator' as const } })) });
    await form();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Join Neburyx');
    expect(screen.getByText('Avery Quinn (Administrator) invited you as a Viewer. This link works once and expires in 24 hours.')).toBeTruthy();
  });

  it('finishes once, says the account is ready and goes to the start page', async () => {
    let answer: () => void = () => {};
    const finishLink = vi.fn(() => new Promise<ReturnType<typeof ok<null>>>((resolve) => (answer = () => resolve(ok(null)))));
    const { load, user } = show({ finishLink });
    await form();
    await fill(user);
    await user.keyboard('{Enter}');
    await user.click(finishButton());

    expect(finishLink).toHaveBeenCalledTimes(1);
    expect(finishLink).toHaveBeenCalledWith({ token: TOKEN, password: PASSWORD, code: '123456', ticket: 'ticket-1' }, expect.anything());
    expect(finishButton().getAttribute('aria-busy')).toBe('true');
    act(() => answer());

    expect(await screen.findByRole('heading', { name: 'Your account is ready' })).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(document.body.textContent).not.toContain('JBSW');
    const signIn = screen.getByRole('button', { name: 'Sign in' });
    await focusOn(() => signIn);
    await user.click(signIn);
    expect(load).toHaveBeenCalledWith('/');
  });

  it('sends nothing while something is missing, and says what under the first such field', async () => {
    const { client, user } = show();
    await form();
    await user.click(finishButton());
    expect(document.activeElement).toBe(password());
    expect(password().getAttribute('aria-invalid')).toBe('true');
    await user.type(password(), PASSWORD);
    await user.type(repeat(), PASSWORD);
    await user.click(finishButton());

    expect(document.activeElement).toBe(digit(1));
    expect(digit(1).getAttribute('aria-invalid')).toBe('true');
    expect(client.finishLink).not.toHaveBeenCalled();
  });

  it('sends nothing where the passwords differ', async () => {
    const { client, user } = show();
    await form();
    await fill(user, PASSWORD, `${PASSWORD}x`);
    await user.click(finishButton());

    expect(described(repeat())).toContain('The two passwords do not match.');
    expect(client.finishLink).not.toHaveBeenCalled();
    expect(code()).toBe('');
    expect(repeat().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(repeat());
  });

  it.each([
    ['password-too-short', 'The password must be at least 12 characters.'],
    ['password-too-long', 'The password must be at most 128 characters.'],
    ['password-too-common', 'This password is too common. Choose another one.'],
  ] as const)('shows %s under the password, keeps what was typed and clears the code', async (reason, text) => {
    const { user } = show({ finishLink: vi.fn(async () => invalid(reason)) });
    await form();
    await fill(user);
    await user.click(finishButton());

    await waitFor(() => expect(described(password())).toContain(text));
    expect(screen.getByText(text).getAttribute('aria-live')).toBe('polite');
    expect(password().value).toBe(PASSWORD);
    expect(password().getAttribute('aria-invalid')).toBe('true');
    expect(code()).toBe('');
    expect(document.activeElement).toBe(password());
  });

  it('marks, clears and focuses the boxes of a wrong code', async () => {
    const { user } = show({ finishLink: vi.fn(async () => invalid('code-not-correct')) });
    await form();
    await fill(user);
    await user.click(finishButton());

    await waitFor(() => expect(described(digit(1))).toContain(WRONG_CODE));
    expect(code()).toBe('');
    expect([1, 2, 3, 4, 5, 6].map((position) => digit(position).getAttribute('aria-invalid'))).toEqual(Array.from({ length: 6 }, () => 'true'));
    expect(document.activeElement).toBe(digit(1));
    expect(password().value).toBe(PASSWORD);
    expect(repeat().value).toBe(PASSWORD);
  });

  it.each(['RATE_LIMITED', 'AUDIT_UNAVAILABLE', 'INTERNAL_ERROR'] as const)('keeps the form and lets the person finish again after %s', async (failure) => {
    const finishLink = vi.fn<ApiClient['finishLink']>().mockResolvedValueOnce(refused(failure)).mockResolvedValue(ok(null));
    const { user } = show({ finishLink });
    await form();
    await fill(user);
    await user.click(finishButton());
    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    await waitFor(() => expect(finishButton().getAttribute('aria-busy')).toBe('false'));
    await user.click(finishButton());

    expect(await screen.findByRole('heading', { name: 'Your account is ready' })).toBeTruthy();
  });

  const lapses = [
    ['the setup had timed out', invalid('enrolment-expired')],
    ['the proof had lapsed', refused('ACCESS_DENIED')],
  ] as const;

  it.each(lapses)('opens the link again, once, where %s', async (_, lapse) => {
    const fresh = { ...INVITE, authenticator: { key: 'KRUGS4ZANFXW2YLTKRUGS4ZANFXW2YLT', uri: 'otpauth://totp/Neburyx:ada.reed?secret=KRUG' }, ticket: 'ticket-2' };
    const openLink = openings(ok(INVITE), ok(fresh));
    const finishLink = vi.fn<ApiClient['finishLink']>().mockResolvedValueOnce(lapse).mockResolvedValue(ok(null));
    const { user } = show({ openLink, finishLink });
    await form();
    await fill(user);
    await user.click(finishButton());

    expect(await screen.findByText('This setup timed out.')).toBeTruthy();
    expect(screen.getByText('Scan the new code, then enter the newest code from your authenticator.')).toBeTruthy();
    expect(screen.getByText('KRUG S4ZA NFXW 2YLT KRUG S4ZA NFXW 2YLT')).toBeTruthy();
    expect(password().value).toBe(PASSWORD);
    expect(code()).toBe('');
    expect(document.activeElement).toBe(digit(1));
    await user.keyboard('654321');
    await user.click(finishButton());
    expect(finishLink).toHaveBeenLastCalledWith({ token: TOKEN, password: PASSWORD, code: '654321', ticket: 'ticket-2' }, expect.anything());
    expect(openLink).toHaveBeenCalledTimes(2);
  });

  it('cannot be finished until a setup succeeds, where the second opening fails', async () => {
    const openLink = openings(ok(INVITE), refused('INTERNAL_ERROR'), ok({ ...INVITE, ticket: 'ticket-2' }));
    const finishLink = vi.fn<ApiClient['finishLink']>().mockResolvedValue(invalid('enrolment-expired'));
    const { user } = show({ openLink, finishLink });
    await form();
    await fill(user);
    await user.click(finishButton());

    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    expect((finishButton() as HTMLButtonElement).disabled).toBe(true);
    expect(password().value).toBe(PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('This setup timed out.')).toBeTruthy();
    expect((finishButton() as HTMLButtonElement).disabled).toBe(false);
    expect(password().value).toBe(PASSWORD);
    expect(finishLink).toHaveBeenCalledTimes(1);
  });

  it('shows no form where the first opening fails, and opens on Try again', async () => {
    const { user } = show({ openLink: openings(refused('INTERNAL_ERROR')) });
    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));
    expect(screen.queryByLabelText('Password')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await form()).toBeTruthy();
  });

  it('shows the failure where the sign-in facts cannot be read, and sends no token', async () => {
    const { client } = show({ openSignIn: vi.fn(async () => refused('INTERNAL_ERROR')) });
    await waitFor(() => expect(alerts()).toContain(UNAVAILABLE));

    expect(client.openLink).not.toHaveBeenCalled();
  });

  it.each([
    ['once', openings(refused('ACCESS_DENIED')), 2, 'Finish'],
    ['not twice', openings(refused('ACCESS_DENIED'), refused('ACCESS_DENIED')), 2, 'Try again'],
  ] as const)('reads the proof again %s where the first opening is refused', async (_, openLink, calls, button) => {
    const { client } = show({ openLink });

    expect(await screen.findByRole('button', { name: button })).toBeTruthy();
    expect(openLink).toHaveBeenCalledTimes(calls);
    expect(client.openSignIn).toHaveBeenCalledTimes(calls);
    expect(screen.queryByText('This setup timed out.')).toBeNull();
  });

  it.each([
    ['on opening', { openLink: vi.fn(async () => refused('NOT_FOUND')) }, false],
    ['on Finish', { finishLink: vi.fn(async () => refused('NOT_FOUND')) }, true],
    ['on opening again', { openLink: openings(ok(INVITE), refused('NOT_FOUND')), finishLink: vi.fn(async () => invalid('enrolment-expired')) }, true],
  ] as const)('shows only that the invite is over, for a dead link %s', async (_, overrides, finish) => {
    const { user } = show(overrides);
    if (finish) {
      await form();
      await fill(user);
      await user.click(finishButton());
    }

    await waitFor(() => expect(alerts()).toBe(DEAD));
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it.each([`#t=${TOKEN.slice(1)}`, `#t=${TOKEN}x`, `#t=${TOKEN.slice(1)}!`])('asks for nothing where the token is altered: %s', async (hash) => {
    const { client, router } = show({}, `/invite${hash}`);
    await waitFor(() => expect(alerts()).toBe(DEAD));

    expect(client.openSignIn).not.toHaveBeenCalled();
    expect(client.openLink).not.toHaveBeenCalled();
    expect(router.state.location.hash).toBe('');
  });

  it('asks for the link again where the page holds no token, and takes it in the same tab', async () => {
    const { client, router } = show({}, '/invite');
    expect(await screen.findByText(REOPEN)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Join Example Bank (synthetic)'));
    expect(client.openLink).not.toHaveBeenCalled();

    await act(() => router.navigate(`/invite#t=${OTHER}`));

    expect(await form()).toBeTruthy();
    expect(client.openLink).toHaveBeenCalledWith({ token: OTHER }, expect.anything());
    expect(router.state.location.hash).toBe('');
  });

  it('drops what was typed and read when the page is left', async () => {
    const { user } = show();
    await form();
    await fill(user);

    act(() => void window.dispatchEvent(new Event('pagehide')));

    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(document.body.textContent).not.toContain('JBSW');
    expect(screen.getByText(REOPEN)).toBeTruthy();
  });

  it('leaves nothing of the link in browser storage', async () => {
    const { user } = show();
    await form();
    await fill(user);
    await user.click(finishButton());
    await screen.findByRole('heading', { name: 'Your account is ready' });

    expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
  });
});

describe('the invite page among the pages of the application', () => {
  it('asks for the sign-in facts and the invite, and for nothing of the application', async () => {
    const getMe = vi.fn<ApiClient['getMe']>(() => new Promise(() => undefined));
    const getAiStatus = vi.fn<ApiClient['getAiStatus']>(() => new Promise(() => undefined));
    const getSources = vi.fn<ApiClient['getSources']>(() => new Promise(() => undefined));
    const openLink = vi.fn<ApiClient['openLink']>(async () => ok(INVITE));
    const client = fakeClient({ getMe, getAiStatus, getSources, openSignIn: async () => ok(FACTS), openLink });
    window.history.pushState(null, '', '/invite');
    render(<RouterProvider router={createMemoryRouter(appRoutes(client, createClientState()), { initialEntries: [`/invite#t=${TOKEN}`] })} />);

    await screen.findByRole('button', { name: 'Finish' });
    expect(openLink).toHaveBeenCalledTimes(1);
    expect([getMe, getAiStatus, getSources].map((read) => read.mock.calls.length)).toEqual([0, 0, 0]);
    window.history.pushState(null, '', '/');
  });
});

describe('the invite page of a deployment with synthetic data', () => {
  it('says so before anyone signs in, and only there', async () => {
    show({ openSignIn: async () => ok({ ...FACTS, syntheticData: true }), openLink: openings(ok(INVITE)) });
    await screen.findByRole('button', { name: 'Finish' });
    const badge = screen.getByText('Synthetic data');
    expect(badge.previousElementSibling).toBe(screen.getByRole('heading', { name: 'Join Example Bank (synthetic)' }));
    expect(screen.getAllByText('Synthetic data')).toHaveLength(1);
    cleanup();

    show({ openLink: openings(ok(INVITE)) });
    await screen.findByRole('button', { name: 'Finish' });
    expect(screen.queryByText('Synthetic data')).toBeNull();
  });
});

describe('a recovery link on the invite page', () => {
  it.each([
    ['for a new password', { purpose: 'password_reset', expiresAt: '2027-01-02T03:04:05.000Z' }],
    ['for a new authenticator', { purpose: 'mfa_reset', expiresAt: '2027-01-02T03:04:05.000Z', authenticator: { key: KEY, uri: 'otpauth://totp/x' }, ticket: 'ticket-9' }],
  ] as const)('%s is shown as a dead link, with no form', async (_kind, answer) => {
    show({ openLink: vi.fn(async () => ok(answer)) });

    await waitFor(() => expect(alerts()).toContain(DEAD));
    expect(screen.queryByLabelText('Password')).toBeNull();
  });
});
