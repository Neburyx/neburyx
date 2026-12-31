import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminUsersResponse, DirectoryUser, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { ownPath } from '../sign-in/return-address.js';

const admin = me({ identityMode: 'user_based' });

const user = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: `${id}@example.test`, role: 'investigator', status: 'active', sources: [], ...over });
const reply = (...items: DirectoryUser[]): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode: 'user_based', items, total: { value: items.length, quality: 'exact', scope: 'users' }, nextCursor: null } });

function open(person: MeResponse, answer: ApiResult<AdminUsersResponse> = reply(user('1'))) {
  const reads: (string | undefined)[] = [];
  const client: ApiClient = {
    ...clientWith({ me: person, sources: person.sources.length === 0 ? [] : [source('demo')] }),
    getAdminUsers: async (cursor) => {
      reads.push(cursor);
      return answer;
    },
  };
  const view = renderApp('/admin/users', client);
  return { ...view, reads };
}

describe('the Users and access page', () => {
  it('shows each account’s name, email, role and status, and only a way to view access', async () => {
    open(admin, reply(user('1', { name: 'Maya Chen' }), user('2', { name: 'No Mail', email: null, role: null, status: 'disabled' })));
    const table = await screen.findByRole('table', { name: 'Users' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(first?.textContent).toBe('Maya Chen1@example.testInvestigatorActive—View access');
    expect(second?.textContent).toBe('No MailNo emailNo roleDisabled—View access');
    expect(within(table).getAllByRole('button').map((button) => button.textContent)).toEqual(['View access', 'View access']);
    expect(within(table).queryByRole('link')).toBeNull();
    expect(screen.getByRole('link', { name: 'Users and access' }).getAttribute('aria-current')).toBe('page');
  });

  it('opens for an Administrator who holds no source grant', async () => {
    const { reads } = open(me({ identityMode: 'sso', sources: [] }));
    expect(await screen.findByRole('table', { name: 'Users' })).toBeTruthy();
    expect(reads).toEqual([undefined]);
  });

  it.each([me(), ...(['viewer', 'investigator', null] as const).map((role) => me({ identityMode: 'sso', principal: { ...admin.principal, role } }))])('sends no directory request and shows no entry in $identityMode mode with $principal.role', async (person) => {
    const { reads } = open(person);
    await screen.findByRole('heading', { name: person.principal.role === null ? 'Signed in · no role' : 'Page not found' });
    expect(reads).toEqual([]);
    expect(screen.queryByRole('link', { name: 'Users and access' })).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('removes the page when the server refuses it', async () => {
    open(admin, { ok: false, failure: { code: 'ACCESS_DENIED', message: 'Access denied', retryable: false, traceId: 't' } });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  const sources = (viewSensitive: boolean) => [{ sourceId: 'a', name: 'fincrime', viewSensitive }, { sourceId: 'b', name: 'claims', viewSensitive: false }];

  it('lists the assigned sources by name under the line that says which are listed', async () => {
    open(admin, reply(user('1', { sources: sources(true) })));
    const table = await screen.findByRole('table', { name: 'Users' });
    expect(table.textContent).toContain('fincrimeclaims');
    expect(screen.getByText('Assigned sources lists the sources you can read.')).toBeTruthy();
    expect(screen.getByText('Roles and source grants. People sign in with a password and a one-time code.')).toBeTruthy();
  });

  it('says where identity comes from in SSO mode', async () => {
    open(me({ identityMode: 'sso' }), { ok: true, value: { mode: 'sso', items: [user('1')], total: { value: 1, quality: 'exact', scope: 'users' }, nextCursor: null } });
    expect(await screen.findByText('Roles and source grants. Identity and roles come from SSO.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'View access of Person 1' }));
    expect(screen.getByRole('dialog').textContent).toContain('Identity from SSO · read-only');
  });

  it.each([
    ['administrator', false, 'On · Administrator role'],
    ['investigator', true, 'On · granted'],
    ['investigator', false, 'Off · not granted'],
    ['viewer', true, 'Off · Restricted for Viewer role.'],
    [null, true, 'Off · no role'],
  ] as const)('shows whether a %s is shown sensitive properties when the grant says %s', async (role, granted, line) => {
    open(admin, reply(user('1', { role, sources: [{ sourceId: 'a', name: 'fincrime', viewSensitive: granted }] })));
    await userEvent.click(await screen.findByRole('button', { name: 'View access of Person 1' }));
    const drawer = screen.getByRole('dialog', { name: 'View access' });
    expect(drawer.textContent).toContain(`View sensitive properties: ${line}`);
    expect(within(drawer).queryByRole('checkbox')).toBeNull();
    expect(within(drawer).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Close']);
  });

  it('holds focus in the drawer and returns it to the button on Escape or Close', async () => {
    const keys = userEvent.setup();
    open(admin);
    const view = await screen.findByRole('button', { name: 'View access of Person 1' });
    view.focus();
    await keys.keyboard('{Enter}');
    const close = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(close);
    await keys.tab();
    expect(document.activeElement).toBe(close);
    await keys.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(view);
    await keys.keyboard('{Enter}');
    await keys.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it('can be returned to after signing in', () => {
    expect(ownPath('/admin/users', 'http://localhost')).toBe('/admin/users');
  });
});
