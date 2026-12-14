import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE, INVALID_REQUEST_ENTRIES, type SignInFacts } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { SignInPage } from './sign-in-page.js';

const FAILED = 'Sign-in failed. Check your details and try again.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';
const CHALLENGE = 'c'.repeat(43);
const FACTS: SignInFacts = { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: false };

const refused = (code: 'ACCESS_DENIED' | 'INTERNAL_ERROR' | 'AUDIT_UNAVAILABLE') => ({ ok: false as const, failure: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't' } satisfies ApiFailure });
const failedSignIn = { ok: false as const, failure: { code: 'INVALID_REQUEST', message: INVALID_REQUEST_ENTRIES['sign-in-failed'].message, retryable: false, traceId: 't', details: { reason: 'sign-in-failed' } } satisfies ApiFailure };

function show(overrides: Partial<ApiClient> = {}, ended = false) {
  const client = fakeClient({
    openSignIn: vi.fn(async () => ({ ok: true as const, value: FACTS })),
    signInWithPassword: vi.fn(async () => ({ ok: true as const, value: { challenge: CHALLENGE } })),
    signInWithCode: vi.fn(async () => ({ ok: true as const, value: null })),
    ...overrides,
  });
  const onSignedIn = vi.fn();
  render(
    <ApiClientProvider client={client}>
      <SignInPage ended={ended} onSignedIn={onSignedIn} />
    </ApiClientProvider>,
  );
  return { client, onSignedIn, user: userEvent.setup() };
}

const alert = () => screen.getByRole('alert').textContent;
const name = () => screen.getByLabelText<HTMLInputElement>('Sign-in name');
const password = () => screen.getByLabelText<HTMLInputElement>('Password');
const digit = (position: number) => screen.getByLabelText<HTMLInputElement>(`Digit ${position} of 6`);

async function passwordStep(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByLabelText('Sign-in name');
  await user.type(name(), 'ada.reed');
  await user.type(password(), 'a synthetic password');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
}

async function codeStep(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'Enter your code' });
  await user.keyboard('123456');
  await user.keyboard('{Enter}');
}

describe('the sign-in pages', () => {
  it('shows the organization, and focus on the name', async () => {
    show();
    expect(await screen.findByText('Example Bank (synthetic)')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(name()));
    expect(alert()).toBe('');
  });

  it.each([true, false])('shows that the data is synthetic only when the facts say so (%s)', async (syntheticData) => {
    show({ openSignIn: async () => ({ ok: true, value: { ...FACTS, syntheticData } }) });
    await screen.findByText('Example Bank (synthetic)');
    expect(screen.queryByText('Synthetic data') !== null).toBe(syntheticData);
  });

  it('leaves the organization out when none is set', async () => {
    const openSignIn = vi.fn(async () => ({ ok: true as const, value: { identityMode: 'user_based' as const, organization: null, syntheticData: false } }));
    show({ openSignIn });
    await waitFor(() => expect(openSignIn).toHaveBeenCalled());
    expect(screen.queryByText('Organization')).toBeNull();
  });

  it('says that the session ended', () => {
    show({}, true);
    expect(screen.getByRole('status').textContent).toBe('Your session ended.Sign in again to continue.');
  });

  it('goes from the password to the code, and on to the application', async () => {
    const { client, onSignedIn, user } = show();
    await passwordStep(user);
    await codeStep(user);
    expect(client.signInWithPassword).toHaveBeenCalledWith({ name: 'ada.reed', password: 'a synthetic password' }, expect.any(AbortSignal));
    expect(client.signInWithCode).toHaveBeenCalledWith({ challenge: CHALLENGE, code: '123456' }, expect.any(AbortSignal));
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('returns to an empty password step with one message after a failed code step', async () => {
    const { onSignedIn, user } = show({ signInWithCode: async () => failedSignIn });
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(alert()).toBe(FAILED));
    expect([name().value, password().value]).toEqual(['', '']);
    expect(document.activeElement).toBe(name());
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('goes back from the code step by its link, with nothing kept', async () => {
    const { user } = show();
    await passwordStep(user);
    await user.click(await screen.findByRole('button', { name: 'Back to the sign-in name and password' }));
    expect([name().value, password().value]).toEqual(['', '']);
    expect(alert()).toBe('');
  });

  it.each([
    ['the server fails', refused('INTERNAL_ERROR')],
    ['the record cannot be kept', refused('AUDIT_UNAVAILABLE')],
    ['hashing is full', { ok: false as const, failure: { code: 'RATE_LIMITED', message: 'The server is busy. Try again shortly.', retryable: true, traceId: 't', details: { reason: 'busy' } } satisfies ApiFailure }],
    ['there is no connection', { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } }],
  ])('says sign-in is unavailable when %s at either step', async (_name, answer) => {
    const first = show({ signInWithPassword: async () => answer });
    await passwordStep(first.user);
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
  });

  it.each([
    ['the server fails', refused('INTERNAL_ERROR')],
    ['the record cannot be kept', refused('AUDIT_UNAVAILABLE')],
    ['hashing is full', { ok: false as const, failure: { code: 'RATE_LIMITED', message: 'The server is busy. Try again shortly.', retryable: true, traceId: 't', details: { reason: 'busy' } } satisfies ApiFailure }],
    ['there is no connection', { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } }],
  ])('starts again at an empty password step when %s at the code step', async (_name, answer) => {
    const signInWithCode = vi.fn(async () => answer);
    const { user } = show({ signInWithCode });
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
    expect([name().value, password().value]).toEqual(['', '']);
    expect(document.activeElement).toBe(name());
    expect(signInWithCode).toHaveBeenCalledOnce();
  });

  it('says to wait after a limit on this name or address, keeps the name, and takes the next try', async () => {
    const limited = { ok: false as const, failure: { code: 'RATE_LIMITED', message: ERROR_TABLE.RATE_LIMITED.message, retryable: true, traceId: 't', details: { retryAfterMs: 30_000 } } satisfies ApiFailure };
    const signInWithPassword = vi.fn<ApiClient['signInWithPassword']>().mockResolvedValueOnce(limited).mockResolvedValue({ ok: true, value: { challenge: CHALLENGE } });
    const { user } = show({ signInWithPassword });
    await passwordStep(user);
    await waitFor(() => expect(alert()).toBe('Too many attempts. Try again in a minute.'));
    expect(name().value).not.toBe('');
    expect(password().value).toBe('');

    await user.type(password(), 'a synthetic passphrase{Enter}');
    expect(await screen.findByLabelText('Digit 1 of 6')).toBeTruthy();
    expect(alert()).toBe('');
    expect(signInWithPassword).toHaveBeenCalledTimes(2);
  });

  it('sends each step once, however often it is submitted, and offers no way back while the code is checked', async () => {
    const signInWithPassword = vi.fn(async () => ({ ok: true as const, value: { challenge: CHALLENGE } }));
    const signInWithCode = vi.fn(() => new Promise<never>(() => {}));
    const { user } = show({ signInWithPassword, signInWithCode });
    await screen.findByLabelText('Sign-in name');
    await user.type(name(), 'ada.reed');
    await user.type(password(), 'a synthetic password{Enter}{Enter}');
    await codeStep(user);
    await user.keyboard('{Enter}');
    expect([signInWithPassword.mock.calls.length, signInWithCode.mock.calls.length]).toEqual([1, 1]);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Back to the sign-in name and password' }).disabled).toBe(true);
  });

  it('marks what is missing and sends nothing', async () => {
    const { client, user } = show();
    await screen.findByLabelText('Sign-in name');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect([name().getAttribute('aria-invalid'), password().getAttribute('aria-invalid'), document.activeElement]).toEqual(['true', 'true', name()]);
    expect([screen.getByText('Enter your sign-in name.').id, screen.getByText('Enter your password.').id]).toEqual([name().getAttribute('aria-describedby')?.split(' ').at(-1), password().getAttribute('aria-describedby')]);
    await user.type(name(), 'ada.reed{Enter}');
    expect(document.activeElement).toBe(password());
    expect(client.signInWithPassword).not.toHaveBeenCalled();
  });

  it('asks for no password where the server does not say that people have one', async () => {
    show({ openSignIn: async () => ({ ok: true as const, value: { identityMode: 'none' as const, organization: null, syntheticData: false } }) });
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('asks for the proof again and repeats the password step once after a refused proof', async () => {
    const answers = [refused('ACCESS_DENIED'), { ok: true as const, value: { challenge: CHALLENGE } }];
    const signInWithPassword = vi.fn(async () => answers.shift() ?? refused('ACCESS_DENIED'));
    const { client, user } = show({ signInWithPassword });
    await passwordStep(user);
    expect(await screen.findByRole('heading', { name: 'Enter your code' })).toBeTruthy();
    expect(signInWithPassword).toHaveBeenCalledTimes(2);
    expect(client.openSignIn).toHaveBeenCalledTimes(2);
  });

  it('gives up after a second refused proof', async () => {
    const signInWithPassword = vi.fn(async () => refused('ACCESS_DENIED'));
    const { user } = show({ signInWithPassword });
    await passwordStep(user);
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
    expect(signInWithPassword).toHaveBeenCalledTimes(2);
  });

  it('returns to the password step with the failure message after a refused proof at the code step', async () => {
    const { user } = show({ signInWithCode: async () => refused('ACCESS_DENIED') });
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(alert()).toBe(FAILED));
  });

  it('takes a pasted code into the six boxes, and Backspace goes back', async () => {
    const { client, user } = show();
    await passwordStep(user);
    await screen.findByRole('heading', { name: 'Enter your code' });
    expect(document.activeElement).toBe(digit(1));
    await user.paste('12 34-56');
    expect([1, 2, 3, 4, 5, 6].map((position) => digit(position).value).join('')).toBe('123456');
    expect(document.activeElement).toBe(digit(6));
    await user.keyboard('{Backspace}{Backspace}');
    expect(document.activeElement).toBe(digit(5));
    await user.keyboard('{Enter}');
    expect(client.signInWithCode).not.toHaveBeenCalled();
    await user.keyboard('78{Enter}');
    expect(client.signInWithCode).toHaveBeenCalledWith({ challenge: CHALLENGE, code: '123478' }, expect.any(AbortSignal));
  });

  it('goes to the first empty box on every submit of an unfinished code', async () => {
    const { user } = show();
    await passwordStep(user);
    await screen.findByRole('heading', { name: 'Enter your code' });
    await user.keyboard('12');
    for (const _turn of [1, 2]) {
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(document.activeElement).toBe(digit(3));
    }
    expect(screen.getByText('Enter all six digits.')).toBeTruthy();
  });

  it('keeps each digit in its own box, and replaces the code with one pasted anywhere', async () => {
    const { user } = show();
    await passwordStep(user);
    await screen.findByRole('heading', { name: 'Enter your code' });
    const code = () => [1, 2, 3, 4, 5, 6].map((position) => digit(position).value || '_').join('');
    await user.keyboard('123456');
    await user.click(digit(3));
    await user.keyboard('{Backspace}');
    expect(code()).toBe('12_456');
    await user.keyboard('9');
    expect(code()).toBe('129456');
    await user.click(digit(4));
    await user.paste('654321');
    expect(code()).toBe('654321');
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(digit(5));
  });

  it('shows no field until the facts say that people have a password', async () => {
    let answer: (value: { ok: true; value: SignInFacts }) => void = () => {};
    show({ openSignIn: () => new Promise((resolve) => (answer = resolve)) });
    expect([screen.queryByLabelText('Sign-in name'), screen.queryByLabelText('Password')]).toEqual([null, null]);
    answer({ ok: true, value: FACTS });
    await waitFor(() => expect(document.activeElement).toBe(name()));
  });

  it('shows no field when the facts cannot be read, and reads them again on request', async () => {
    const openSignIn = vi.fn<ApiClient['openSignIn']>(async () => ({ ok: true, value: FACTS }));
    openSignIn.mockResolvedValueOnce({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    const { user } = show({ openSignIn });
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
    expect([screen.queryByLabelText('Sign-in name'), screen.queryByLabelText('Password')]).toEqual([null, null]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(document.activeElement).toBe(name()));
    expect(alert()).toBe('');
  });

  it('loads a page the browser kept as it was left again, and applies no answer that comes after leaving', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    try {
      let answer: (value: { ok: true; value: { challenge: string } }) => void = () => {};
      const { user } = show({ signInWithPassword: () => new Promise((resolve) => (answer = resolve)) });
      await passwordStep(user);
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      answer({ ok: true, value: { challenge: CHALLENGE } });
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      expect(reload).toHaveBeenCalledOnce();
      await waitFor(() => expect(password().value).toBe(''));
      expect(screen.queryByRole('heading', { name: 'Enter your code' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes a whole code that replaces one box in a single change', async () => {
    const { user } = show();
    await passwordStep(user);
    await screen.findByRole('heading', { name: 'Enter your code' });
    await user.keyboard('1');
    fireEvent.change(digit(1), { target: { value: '123456' } });
    expect([1, 2, 3, 4, 5, 6].map((position) => digit(position).value).join('')).toBe('123456');
  });

  it('keeps nothing typed in storage or in the address, and drops it when the page is left', async () => {
    const { user } = show();
    await passwordStep(user);
    await screen.findByRole('heading', { name: 'Enter your code' });
    await user.keyboard('123');
    expect(window.location.href).not.toContain('ada.reed');
    expect(JSON.stringify([window.localStorage, window.sessionStorage])).not.toMatch(/ada\.reed|synthetic|123|cccc/);
    window.dispatchEvent(new Event('pagehide'));
    await waitFor(() => expect(name().value).toBe(''));
  });
});
