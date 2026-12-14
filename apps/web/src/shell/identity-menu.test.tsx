import { act, screen, waitFor, within } from '@testing-library/react';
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
    await waitFor(() => expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain('Sign out did not work. Try again.'));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(2));
  });
});

describe('the identity menu with single sign-on', () => {
  const sso = (role: 'investigator' | null) => ({ ok: true, value: { ...person(role), identityMode: 'sso' as const } }) as const;

  it.each([
    ['investigator', ['Avery Quinn', 'Investigator', 'Example Bank (synthetic)']],
    [null, ['Avery Quinn', 'Example Bank (synthetic)']],
  ] as const)('shows the person and the role (%s), and Sign out alone', async (role, lines) => {
    const user = userEvent.setup();
    renderApp('/', client({ getMe: async () => sso(role), getSignInFacts: async () => ({ ok: true, value: { identityMode: 'sso', organization: 'Example Bank (synthetic)', syntheticData: false } }) }));
    const button = await trigger();
    await waitFor(() => expect([...button.children].map((line) => line.textContent)).toEqual(lines));
    await user.click(button);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Sign out']);
  });
});

describe('the identity menu of the workspace rail', () => {
  const initials = () => screen.findByRole('button', { name: 'Avery Quinn' });
  const heading = () => document.getElementById(screen.getByRole('menuitem').getAttribute('aria-describedby') ?? '');

  it('says who is signed in above Sign out, and describes Sign out with it', async () => {
    const user = userEvent.setup();
    renderApp('/explore', client());
    await user.click(await initials());
    await waitFor(() => expect([...(heading()?.children ?? [])].map((line) => line.textContent)).toEqual(['Avery Quinn', 'Investigator', 'Example Bank (synthetic)']));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Sign out']);
  });

  it('leaves out a role and an organization there are none of', async () => {
    const user = userEvent.setup();
    renderApp('/explore', client({ getSignInFacts: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) }, null));
    await user.click(await initials());
    expect([...(heading()?.children ?? [])].map((line) => line.textContent)).toEqual(['Avery Quinn']);
  });

  it('still closes on Escape after the name is pressed, which takes the focus off Sign out', async () => {
    const user = userEvent.setup();
    renderApp('/explore', client());
    await user.click(await initials());
    await user.click(screen.getByText('Avery Quinn', { selector: '.identity-name' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(await initials());
  });

  it('closes when another control takes the focus, and takes no key from it', async () => {
    const user = userEvent.setup();
    renderApp('/explore', client());
    await user.click(await initials());
    const other = screen.getAllByRole('button').find((button) => button.closest('.identity-menu') === null && button !== document.querySelector('.rail-initials'));
    act(() => other?.focus());
    expect(screen.queryByRole('menu')).toBeNull();
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(other);
  });

  it.each(['{ArrowDown}', '{ArrowUp}'])('takes the focus back to the item with %s, and round again where it is the only one', async (key) => {
    const user = userEvent.setup();
    renderApp('/explore', client());
    await user.click(await initials());
    await user.click(screen.getByText('Avery Quinn', { selector: '.identity-name' }));
    await user.keyboard(key);
    expect(document.activeElement).toBe(screen.getByRole('menuitem'));
    await user.keyboard(key);
    expect(document.activeElement).toBe(screen.getByRole('menuitem'));
  });

  it('keeps the sidebar menu to Sign out, the block beneath it saying who', async () => {
    const user = userEvent.setup();
    renderApp('/', client());
    await user.click(await trigger());
    expect(screen.getByRole('menuitem').getAttribute('aria-describedby')).toBeNull();
    expect(screen.getAllByText('Avery Quinn')).toHaveLength(1);
  });
});

describe('initials', () => {
  it('are of the first and last word', () => {
    expect([initialsOf('Avery Quinn'), initialsOf('  ada  '), initialsOf('Mary Ann de Souza'), initialsOf('émile zola')]).toEqual(['AQ', 'A', 'MS', 'ÉZ']);
  });
});
