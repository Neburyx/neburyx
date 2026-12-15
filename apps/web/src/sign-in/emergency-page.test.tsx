import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE, INVALID_REQUEST_ENTRIES, type SignInFacts } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { SignInPage } from './sign-in-page.js';

const FAILED = 'Sign-in failed. Check your details and try again.';
const UNAVAILABLE = 'Sign-in is unavailable right now. Try again shortly.';
const FEW_SECONDS = 'Too many attempts. Try again in a few seconds.';
const CHALLENGE = 'c'.repeat(43);
const SSO: SignInFacts = { identityMode: 'sso', organization: 'Example Bank (synthetic)', syntheticData: false };

const denied = { ok: false as const, failure: { code: 'ACCESS_DENIED', message: ERROR_TABLE.ACCESS_DENIED.message, retryable: false, traceId: 't' } satisfies ApiFailure };
const wrongCode = { ok: false as const, failure: { code: 'INVALID_REQUEST', message: INVALID_REQUEST_ENTRIES['sign-in-failed'].message, retryable: false, traceId: 't', details: { reason: 'sign-in-failed' } } satisfies ApiFailure };
const limited = { ok: false as const, failure: { code: 'RATE_LIMITED', message: ERROR_TABLE.RATE_LIMITED.message, retryable: true, traceId: 't', details: { retryAfterMs: 10_000 } } satisfies ApiFailure };
const busy = { ok: false as const, failure: { code: 'RATE_LIMITED', message: 'The server is busy. Try again shortly.', retryable: true, traceId: 't', details: { reason: 'busy' } } satisfies ApiFailure };

function show(overrides: Partial<ApiClient> = {}, { ended = false, facts = SSO }: { ended?: boolean; facts?: SignInFacts } = {}) {
  const client = fakeClient({
    openSignIn: vi.fn(async () => ({ ok: true as const, value: facts })),
    signInWithPassword: vi.fn(async () => ({ ok: true as const, value: { challenge: CHALLENGE } })),
    signInWithCode: vi.fn(async () => ({ ok: true as const, value: null })),
    ...overrides,
  });
  const onSignedIn = vi.fn();
  const onNotHere = vi.fn();
  render(
    <ApiClientProvider client={client}>
      <SignInPage ended={ended} onSignedIn={onSignedIn} emergency onNotHere={onNotHere} />
    </ApiClientProvider>,
  );
  return { client, onSignedIn, onNotHere, user: userEvent.setup() };
}

const alert = () => screen.getByRole('alert').textContent;
const name = () => screen.getByLabelText<HTMLInputElement>('Sign-in name');
const password = () => screen.getByLabelText<HTMLInputElement>('Password');
const digit = (position: number) => screen.getByLabelText<HTMLInputElement>(`Digit ${position} of 6`);

async function passwordStep(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByLabelText('Sign-in name');
  await user.type(name(), 'emergency.admin');
  await user.type(password(), 'a synthetic password');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
}

async function codeStep(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByLabelText('Digit 1 of 6');
  await user.keyboard('123456');
  await user.keyboard('{Enter}');
}

describe('the page of the emergency account', () => {
  it('says what its frame says at the password step, with no single sign-on and no organization', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Emergency sign-in' })).toBeTruthy();
    expect(screen.getByText('For the emergency administrator only. Use it when single sign-on is unavailable.')).toBeTruthy();
    expect(screen.getByText('Every sign-in here is recorded in the audit log and shown to administrators.')).toBeTruthy();
    expect(screen.getByText('Step 1 of 2. A one-time code follows.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(name().placeholder).toBe('');
    expect(password().placeholder).toBe('••••••••••••');
    expect(screen.queryByText(/single sign-on$/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /single sign-on/i })).toBeNull();
    expect(screen.queryByText(/managed by your organization/)).toBeNull();
    expect(screen.queryByText('Example Bank (synthetic)')).toBeNull();
    expect(alert()).toBe('');
  });

  it('keeps its title and its warning at the code step, and offers the way back', async () => {
    const { user } = show();
    await passwordStep(user);
    await screen.findByLabelText('Digit 1 of 6');
    expect(screen.getByRole('heading', { level: 1, name: 'Emergency sign-in' })).toBeTruthy();
    expect(screen.getByText('Every sign-in here is recorded in the audit log and shown to administrators.')).toBeTruthy();
    expect(screen.getByText('Step 2 of 2. Open your authenticator app and type the 6-digit code.')).toBeTruthy();
    expect(screen.getByText('One-time code')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to the sign-in name and password' })).toBeTruthy();
    expect(alert()).toBe('');
  });

  it('shows the notice that the session ended below the warning', async () => {
    show({}, { ended: true });
    const notice = await screen.findByText('Your session ended.');
    expect(screen.getByText('Sign in again to continue.')).toBeTruthy();
    const warning = screen.getByText('Every sign-in here is recorded in the audit log and shown to administrators.');
    expect(warning.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('signs in with a name, a password and a code', async () => {
    const { user, client, onSignedIn } = show();
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(client.signInWithCode).toHaveBeenCalledWith({ challenge: CHALLENGE, code: '123456' }, expect.anything());
  });

  it('sends a refused password step once more with the facts read again, then says that sign-in failed', async () => {
    const signInWithPassword = vi.fn(async () => denied);
    const { user, client } = show({ signInWithPassword });
    await passwordStep(user);
    await waitFor(() => expect(alert()).toBe(FAILED));
    expect(signInWithPassword).toHaveBeenCalledTimes(2);
    expect(client.openSignIn).toHaveBeenCalledTimes(2);
    expect(password().value).toBe('');
    expect(name().value).toBe('');
  });

  it.each([
    ['an address that is not allowed', denied],
    ['a code that is not right', wrongCode],
  ])('goes back to the password step with the generic failure for %s at the code step', async (_what, answer) => {
    const { user } = show({ signInWithCode: vi.fn(async () => answer) });
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(alert()).toBe(FAILED));
    expect(name().value).toBe('');
    expect(password().value).toBe('');
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
  });

  it('asks to wait a few seconds under the password, clearing it and keeping the name', async () => {
    const { user } = show({ signInWithPassword: vi.fn(async () => limited) });
    await passwordStep(user);
    await waitFor(() => expect(alert()).toBe(FEW_SECONDS));
    expect(password().value).toBe('');
    expect(name().value).toBe('emergency.admin');
    expect(screen.getByText('Step 1 of 2. A one-time code follows.')).toBeTruthy();
  });

  it('asks to wait a few seconds at the code step, which stays, with the code cleared', async () => {
    const { user } = show({ signInWithCode: vi.fn(async () => limited) });
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(alert()).toBe(FEW_SECONDS));
    expect(digit(1).value).toBe('');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  const unavailable = [
    ['a busy server', busy],
    ['an audit record that cannot be written', { ok: false as const, failure: { code: 'AUDIT_UNAVAILABLE', message: ERROR_TABLE.AUDIT_UNAVAILABLE.message, retryable: true, traceId: 't' } satisfies ApiFailure }],
    ['a fault of the server', { ok: false as const, failure: { code: 'INTERNAL_ERROR', message: ERROR_TABLE.INTERNAL_ERROR.message, retryable: false, traceId: 't' } satisfies ApiFailure }],
    ['no connection', { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' } satisfies ApiFailure }],
  ] as const;

  it.each(unavailable)('says that sign-in is unavailable for %s at the password step', async (_what, answer) => {
    const { user } = show({ signInWithPassword: vi.fn(async () => answer) });
    await passwordStep(user);
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
  });

  it.each(unavailable)('says that sign-in is unavailable for %s at the code step, back at the password step with everything cleared', async (_what, answer) => {
    const { user } = show({ signInWithCode: vi.fn(async () => answer) });
    await passwordStep(user);
    await codeStep(user);
    await waitFor(() => expect(alert()).toBe(UNAVAILABLE));
    expect(name().value).toBe('');
    expect(password().value).toBe('');
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
  });

  it('leaves where the server does not name single sign-on, sending nothing', async () => {
    const { client, onNotHere } = show({}, { facts: { identityMode: 'user_based', organization: null, syntheticData: false } });
    await waitFor(() => expect(onNotHere).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(client.signInWithPassword).not.toHaveBeenCalled();
  });
});
