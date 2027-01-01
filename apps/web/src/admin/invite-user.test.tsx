import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminInviteRequest, AdminUsersResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const LINK = 'https://neburyx.example.test/invite#t=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const users = (mode: 'user_based' | 'sso'): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode, items: [], total: { value: 0, quality: 'exact', scope: 'users' }, nextCursor: null } });
const created: ApiResult<{ id: string; link: string; expiresAt: string }> = { ok: true, value: { id: '0192f000-0000-7000-8000-000000000001', link: LINK, expiresAt: '2026-10-31T10:30:00.000Z' } };

function open(mode: 'user_based' | 'sso' = 'user_based', answers: Awaited<ReturnType<ApiClient['postAdminInvite']>>[] = [created]) {
  const sent: AdminInviteRequest[] = [];
  const reads = { users: 0 };
  const client: ApiClient = {
    ...clientWith({ me: me({ identityMode: mode }), sources: [source('demo')] }),
    getAdminUsers: async () => {
      reads.users += 1;
      return users(mode);
    },
    getAdminInvites: async () => ({
      ok: true,
      value: {
        items: sent.map((body) => ({ id: '0192f000-0000-7000-8000-000000000001', email: body.email, signInName: body.signInName, role: body.role, issuer: { kind: 'host' as const }, expiresAt: '2026-10-31T10:30:00.000Z', expired: false, usedAt: null })),
        open: { value: sent.length, quality: 'exact', scope: 'invites' },
        olderNotShown: false,
        nextCursor: null,
      },
    }),
    postAdminInvite: async (body) => {
      sent.push(body);
      return answers.shift() ?? created;
    },
  };
  renderApp('/admin/users', client);
  return { sent, reads };
}

/** The tab of the pending invites once an answer has given its count. */
const pendingTab = () => screen.getByRole('button', { name: 'Pending invites · 1' });

async function filled() {
  await userEvent.click(await screen.findByRole('button', { name: 'Invite user' }));
  const dialog = screen.getByRole('dialog', { name: 'Invite user' });
  await userEvent.type(within(dialog).getByLabelText('Name'), 'Morgan Example');
  await userEvent.type(within(dialog).getByLabelText('Email'), 'morgan.example@example.com');
  await userEvent.type(within(dialog).getByLabelText('Sign-in name'), 'morgan.example');
  return dialog;
}

afterEach(() => window.history.replaceState(null, '', '/'));

describe('inviting a person', () => {
  it('sends the fields once, shows the link with its expiry, and keeps nothing of it once closed', async () => {
    const { sent } = open();
    const dialog = await filled();
    expect(within(dialog).getByLabelText('Role')).toHaveProperty('value', 'investigator');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    const done = await screen.findByRole('dialog', { name: 'Invite created' });
    expect(sent).toEqual([{ name: 'Morgan Example', email: 'morgan.example@example.com', signInName: 'morgan.example', role: 'investigator' }]);
    expect(within(done).getByLabelText('One-time link')).toHaveProperty('value', LINK);
    expect(done.textContent).toContain('Send this link to Morgan Example yourself');
    expect(done.textContent).toContain('expires in 24 hours (31 Oct 2026 10:30 UTC)');
    await userEvent.click(within(done).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.innerHTML).not.toContain(LINK);
    expect(document.activeElement).toBe(pendingTab());
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    expect(within(screen.getByRole('dialog')).getByLabelText('Name')).toHaveProperty('value', '');
  });

  it('says which field is wrong and which name is taken, and keeps what was typed', async () => {
    const { sent } = open('user_based', [{ ok: false, failure: { code: 'CONFLICT', message: 'An invite for this sign-in name is still open. Revoke it or wait until it expires.', retryable: false, traceId: 't', details: { reason: 'invite-open' } } }]);
    const dialog = await filled();
    const name = within(dialog).getByLabelText('Sign-in name');
    await userEvent.clear(name);
    await userEvent.type(name, 'mo');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('3 to 64');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(sent).toEqual([]);
    await userEvent.type(name, 'rgan');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('still open'));
    expect(name).toHaveProperty('value', 'morgan');
    expect(screen.queryByRole('dialog', { name: 'Invite created' })).toBeNull();
  });

  it('says the invite may exist when no answer comes back, and does not send again', async () => {
    const { sent, reads } = open('user_based', [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }]);
    const dialog = await filled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('the invite may exist. Check Pending invites and revoke it');
    expect(sent).toHaveLength(1);
    const before = reads.users;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(reads.users).toBe(before + 1));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Invite user' }));
  });

  it('asks for the link to be copied by hand where there is no clipboard, and stays open until Done or Close', async () => {
    open();
    const dialog = await filled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    const done = await screen.findByRole('dialog', { name: 'Invite created' });
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      await userEvent.click(within(done).getByRole('button', { name: 'Copy the link' }));
      expect(await within(done).findByText('Select the link and copy it by hand.')).toBeTruthy();
    } finally {
      if (clipboard === undefined) Reflect.deleteProperty(navigator, 'clipboard');
      else Object.defineProperty(navigator, 'clipboard', clipboard);
    }
    await userEvent.click(done.parentElement as HTMLElement);
    expect(within(done).getByLabelText('One-time link')).toHaveProperty('value', LINK);
  });

  it('puts the pending list, with the new invite, behind the link', async () => {
    open();
    const dialog = await filled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    const done = await screen.findByRole('dialog', { name: 'Invite created' });
    const table = await screen.findByRole('table', { name: 'Pending invites' });
    expect(table.textContent).toContain('morgan.example@example.com');
    // the tab takes its count after the list is drawn
    expect((await screen.findByRole('button', { name: 'Pending invites · 1' })).getAttribute('aria-current')).toBe('page');
    expect(within(done).getByLabelText('One-time link')).toHaveProperty('value', LINK);
  });

  it.each(['Users', 'Pending invites'])('brings back no row of %s that a change of access removed while the dialog was open', async (list) => {
    const changed = { ok: false, failure: { code: 'CONFLICT', message: 'Your access changed.', retryable: false, traceId: 't', details: { reason: 'read-access-changed' } } } as const;
    const person = { id: '0192f000-0000-7000-8000-000000000002', name: 'Old Person', email: 'old.person@example.test', role: 'viewer', status: 'active', lastActiveAt: null, signInName: 'old.person', locked: false, breakGlass: false, version: 1, sources: [] } as const;
    const invite = { id: '0192f000-0000-7000-8000-000000000003', email: 'old.person@example.test', signInName: 'old.person', role: 'viewer', issuer: { kind: 'host' }, expiresAt: '2026-10-31T10:30:00.000Z', expired: false, usedAt: null } as const;
    let answer: (() => void) | undefined;
    let reads = 0;
    /** The first read answers, the refresh is held until the test says, and nothing later answers at all. */
    const held = <T,>(first: T): Promise<T | typeof changed> => {
      reads += 1;
      if (reads === 1) return Promise.resolve(first);
      if (reads === 2) return new Promise((resolve) => (answer = () => resolve(changed)));
      return new Promise(() => undefined);
    };
    const rows: ApiResult<AdminUsersResponse> = { ok: true, value: { mode: 'user_based', items: [{ ...person, sources: [] }], total: { value: 1, quality: 'exact', scope: 'users' }, openInvites: 1, nextCursor: null } };
    const client: ApiClient = {
      ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
      getAdminUsers: async () => (list === 'Users' ? held(rows) : { ...rows, value: { ...rows.value, items: [] } }),
      getAdminInvites: async () => held({ ok: true, value: { items: [invite], open: { value: 1, quality: 'exact', scope: 'invites' }, olderNotShown: false, nextCursor: null } }),
    };
    renderApp('/admin/users', client);
    if (list !== 'Users') await userEvent.click(await screen.findByRole('button', { name: 'Pending invites · 1' }));
    await screen.findByRole('table', { name: list });
    await userEvent.click(screen.getByRole('button', { name: list === 'Users' ? 'Refresh users' : 'Refresh invites' }));
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    answer?.();
    await waitFor(() => expect(screen.queryByRole('table', { name: list })).toBeNull());
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('table', { name: list })).toBeNull();
    expect(document.body.textContent).not.toContain('old.person@example.test');
  });

  it('puts the focus on the link and keeps it through Esc', async () => {
    open();
    const dialog = await filled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    const done = await screen.findByRole('dialog', { name: 'Invite created' });
    expect(document.activeElement).toBe(within(done).getByLabelText('One-time link'));
    await userEvent.keyboard('{Escape}');
    expect(within(done).getByLabelText('One-time link')).toHaveProperty('value', LINK);
    await userEvent.click(within(done).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says the invite may exist when the person changed after it was stored', async () => {
    open('user_based', [{ ok: false, failure: { code: 'CONFLICT', message: 'Your access changed', retryable: false, traceId: 't', details: { reason: 'read-access-changed' } } }]);
    const dialog = await filled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('the invite may exist');
  });

  it('is not offered where people sign in through single sign-on', async () => {
    open('sso');
    await screen.findByRole('button', { name: 'Refresh users' });
    expect(screen.queryByRole('button', { name: 'Invite user' })).toBeNull();
  });
});
