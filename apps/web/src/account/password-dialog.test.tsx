import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { sessionChannel } from '../session/session-channel.js';
import { me, renderApp } from '../test-utils.js';
import { ACCOUNT_COPY } from './copy.js';

const person = (localAccount: boolean) => me({ identityMode: 'user_based', edition: 'enterprise', principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'investigator', ...(localAccount ? { localAccount: true as const } : {}) } });

function client(overrides: Partial<ApiClient> = {}, localAccount = true): ApiClient {
  return fakeClient({ getMe: async () => ({ ok: true, value: person(localAccount) }), getSignInFacts: async () => ({ ok: true, value: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: false } }), ...overrides });
}

const changed = vi.fn(async (): ReturnType<ApiClient['changePassword']> => ({ ok: true, value: null }));
const refused = (failure: ApiFailure) => vi.fn(async (): ReturnType<ApiClient['changePassword']> => ({ ok: false, failure }));

const trigger = async () => within(screen.getByRole('region', { name: 'Identity' })).findByRole('button', { name: /Avery Quinn/ });
const dialog = () => screen.getByRole('dialog');
const field = (label: string) => within(dialog()).getByLabelText<HTMLInputElement>(label);
const digits = () => within(dialog()).getAllByLabelText<HTMLInputElement>(/^Digit /);

async function open(overrides: Partial<ApiClient> = {}) {
  const user = userEvent.setup();
  renderApp('/', client(overrides));
  const button = await trigger();
  await user.click(button);
  await user.click(screen.getByRole('menuitem', { name: ACCOUNT_COPY.account }));
  return { user, button };
}

async function fill(user: ReturnType<typeof userEvent.setup>, values: { current?: string; code?: string; next?: string; repeat?: string } = {}) {
  const { current = 'old passphrase here', code = '123456', next = 'new passphrase here', repeat = next } = values;
  if (current !== '') await user.type(field('Current password'), current);
  if (code !== '') await user.type(digits()[0] as HTMLInputElement, code);
  if (next !== '') await user.type(field('New password'), next);
  if (repeat !== '') await user.type(field('Repeat new password'), repeat);
}

const submit = (user: ReturnType<typeof userEvent.setup>) => user.click(within(dialog()).getByRole('button', { name: 'Change password' }));
const described = (input: HTMLElement) =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();

describe('the Account entry', () => {
  it('stands above Sign out and takes the focus as the menu opens, for a person with a password here', async () => {
    const user = userEvent.setup();
    renderApp('/', client());
    await user.click(await trigger());
    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([ACCOUNT_COPY.account, 'Sign out']);
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[1]);
  });

  it('is not offered to a person with no password here', async () => {
    const user = userEvent.setup();
    renderApp('/', client({}, false));
    await user.click(await trigger());
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Sign out']);
  });
});

describe('the change of one’s own password', () => {
  it('opens on the current password, and Cancel and Escape give the focus back to the control of the menu', async () => {
    const { user, button } = await open();
    expect(within(dialog()).getByRole('heading').textContent).toBe('Change password');
    expect(within(dialog()).getByText('You will be signed out on your other devices.')).toBeTruthy();
    expect(document.activeElement).toBe(field('Current password'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);

    await user.click(button);
    await user.click(screen.getByRole('menuitem', { name: ACCOUNT_COPY.account }));
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('keeps nothing typed once it is closed', async () => {
    const { user, button } = await open();
    await fill(user);
    await user.keyboard('{Escape}');
    await user.click(button);
    await user.click(screen.getByRole('menuitem', { name: ACCOUNT_COPY.account }));
    expect([field('Current password').value, field('New password').value, field('Repeat new password').value, ...digits().map((box) => box.value)].join('')).toBe('');
  });

  it('sends what was typed once, by Enter, and says what became of the other devices', async () => {
    const changePassword = vi.fn(changed);
    const { user, button } = await open({ changePassword });
    await fill(user);
    await user.keyboard('{Enter}');
    expect(await within(dialog()).findByText('You were signed out on your other devices. This one stays signed in.')).toBeTruthy();
    expect(changePassword.mock.calls).toEqual([[{ currentPassword: 'old passphrase here', code: '123456', newPassword: 'new passphrase here' }]]);
    expect(within(dialog()).getByRole('heading').textContent).toBe('Password changed');
    const close = within(dialog()).getByText('Close', { selector: 'button.secondary' });
    expect(document.activeElement).toBe(close);
    await user.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('tells the other tabs that the session was replaced, and nothing of a change that was refused', async () => {
    const tell = vi.spyOn(sessionChannel(), 'tell');
    const changePassword = vi.fn(changed).mockResolvedValueOnce({ ok: false, failure: { code: 'INTERNAL_ERROR', message: 'The request failed.', retryable: true, traceId: 't' } });
    const { user } = await open({ changePassword });
    const renewals = () => tell.mock.calls.map(([news]) => news).filter((news) => news.kind === 'renewed');
    await fill(user);
    await submit(user);
    expect(await within(dialog()).findByRole('alert')).toBeTruthy();
    expect(renewals()).toEqual([]);

    await user.type(digits()[0] as HTMLInputElement, '123456');
    await submit(user);
    expect(await within(dialog()).findByText('You were signed out on your other devices. This one stays signed in.')).toBeTruthy();
    expect(renewals()).toEqual([{ kind: 'renewed', principalId: '0198c0de-0000-7000-8000-00000000000a' }]);
    tell.mockRestore();
  });

  it('stays while the change is on its way, and sends nothing twice', async () => {
    const changePassword = vi.fn(() => new Promise<never>(() => undefined));
    const { user } = await open({ changePassword });
    await fill(user);
    await submit(user);
    await submit(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    expect(changePassword).toHaveBeenCalledTimes(1);
  });

  it('sends nothing where the two new passwords differ, and says so under the second', async () => {
    const changePassword = vi.fn(changed);
    const { user } = await open({ changePassword });
    await fill(user, { repeat: 'another passphrase' });
    await submit(user);
    expect(described(field('Repeat new password'))).toBe('The two passwords do not match.');
    expect(document.activeElement).toBe(field('Repeat new password'));
    expect(digits().map((box) => box.value).join('')).toBe('');
    expect(changePassword).not.toHaveBeenCalled();
  });

  it('asks for the current password and the whole code before anything is sent', async () => {
    const changePassword = vi.fn(changed);
    const { user } = await open({ changePassword });
    await fill(user, { current: '', code: '12' });
    await submit(user);
    expect(described(field('Current password'))).toBe('Enter your password.');
    expect(screen.getByText('Enter all six digits.')).toBeTruthy();
    expect(document.activeElement).toBe(field('Current password'));
    expect(changePassword).not.toHaveBeenCalled();
  });

  it.each([
    ['password-not-correct', 'Current password', 'The current password is not correct.'],
    ['password-too-short', 'New password', 'The password must be at least 12 characters.'],
    ['password-too-long', 'New password', 'The password must be at most 128 characters.'],
    ['password-too-common', 'New password', 'This password is too common. Choose another one.'],
    ['code-not-correct', 'Digit 1 of 6', 'That code is not correct. Enter the newest code from your authenticator.'],
  ])('puts the line of %s under its field, keeps the rest and clears the code', async (reason, label, line) => {
    const { user } = await open({ changePassword: refused({ code: 'INVALID_REQUEST', message: 'refused', retryable: false, traceId: 't', details: { reason } } as ApiFailure) });
    await fill(user);
    await submit(user);
    await waitFor(() => expect(described(field(label))).toContain(line));
    expect(document.activeElement).toBe(field(label));
    expect(digits().map((box) => box.value).join('')).toBe('');
    expect(field('New password').value).toBe('new passphrase here');
  });

  it.each([
    ['a locked account', { code: 'RATE_LIMITED', details: { reason: 'locked' } }, 'Too many attempts. Try again later.'],
    ['a change too soon after the last', { code: 'RATE_LIMITED', details: { reason: 'throttled' } }, 'Too many attempts. Try again in a few seconds.'],
    ['a busy server', { code: 'RATE_LIMITED', details: { reason: 'busy' } }, 'Sign-in is unavailable right now. Try again shortly.'],
    ['an audit record that cannot be written', { code: 'AUDIT_UNAVAILABLE' }, 'Sign-in is unavailable right now. Try again shortly.'],
    ['a fault of the server', { code: 'INTERNAL_ERROR' }, 'Sign-in is unavailable right now. Try again shortly.'],
    ['no connection', { code: 'NETWORK_UNAVAILABLE' }, 'Sign-in is unavailable right now. Try again shortly.'],
  ])('says %s above the fields, stays and clears the code', async (_name, failure, line) => {
    const { user } = await open({ changePassword: refused(failure as ApiFailure) });
    await fill(user);
    await submit(user);
    await waitFor(() => expect(within(dialog()).getByRole('alert').textContent).toBe(line));
    expect(dialog().querySelector('[aria-invalid="true"]')).toBeNull();
    expect(digits().map((box) => box.value).join('')).toBe('');
    expect(field('Current password').value).toBe('old passphrase here');
  });
});
