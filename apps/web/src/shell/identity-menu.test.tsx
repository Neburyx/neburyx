import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, SignOutAnswer } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { me, renderApp } from '../test-utils.js';
import { initialsOf } from './person.js';

const person = (role: 'investigator' | null = 'investigator') => me({ identityMode: 'user_based', edition: 'enterprise', principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role } });

function client(overrides: Partial<ApiClient> = {}, role: 'investigator' | null = 'investigator'): ApiClient {
  return fakeClient({ getMe: async () => ({ ok: true, value: person(role) }), getSignInFacts: async () => ({ ok: true, value: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: false } }), ...overrides });
}

const identity = () => screen.getByRole('region', { name: 'Identity' });
const trigger = async () => within(identity()).findByRole('button', { name: /Avery Quinn/ });

describe('who is signed in', () => {
  it('shows the name, role and organization in place of "Local workspace"', async () => {
    renderApp('/', client());
    const button = await trigger();
    await waitFor(() => expect([...button.children].map((line) => line.textContent)).toEqual(['Avery Quinn', 'Investigator', 'Example Bank (synthetic)']));
    expect(within(identity()).queryByText('Local workspace')).toBeNull();
  });

  it('shows the name and role alone with no organization, or when it cannot be read', async () => {
    renderApp('/', client({ getSignInFacts: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) }));
    const button = await trigger();
    expect([...button.children].map((line) => line.textContent)).toEqual(['Avery Quinn', 'Investigator']);
  });

  it('keeps "Local workspace" and reads no sign-in facts where nobody signs in', async () => {
    const getSignInFacts = vi.fn();
    renderApp('/', client({ getMe: async () => ({ ok: true, value: me() }), getSignInFacts }));
    expect(await within(identity()).findByText('Local workspace')).toBeTruthy();
    expect(within(identity()).queryByRole('button')).toBeNull();
    expect(getSignInFacts).not.toHaveBeenCalled();
  });
});

describe('the identity menu', () => {
  it('opens on Sign out alone, by keyboard, and Escape returns focus to the block', async () => {
    const user = userEvent.setup();
    renderApp('/', client());
    const button = await trigger();
    button.focus();
    await user.keyboard('{Enter}');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Sign out']);
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('sends one sign-out for two presses while the first is on its way', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn(() => new Promise<SignOutAnswer>(() => undefined));
    renderApp('/', client({ signOut }, null));
    await user.click(await trigger());
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('says that a sign-out did not work, stays open and can be tried again', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn(async (): Promise<SignOutAnswer> => 'failed');
    renderApp('/', client({ signOut }));
    await user.click(await trigger());
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect((await screen.findByText('Sign out did not work. Try again.')).getAttribute('role')).toBe('alert');
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(2));
  });
});

describe('initials', () => {
  it('are of the first and last word', () => {
    expect([initialsOf('Avery Quinn'), initialsOf('  ada  '), initialsOf('Mary Ann de Souza'), initialsOf('émile zola')]).toEqual(['AQ', 'A', 'MS', 'ÉZ']);
  });
});
