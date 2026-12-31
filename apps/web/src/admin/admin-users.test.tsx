import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminUsersResponse, DirectoryUser, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { ownPath } from '../sign-in/return-address.js';

const admin = me({ identityMode: 'user_based' });

const user = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: `${id}@example.test`, role: 'investigator', status: 'active', lastActiveAt: null, signInName: `person.${id}`, locked: false, breakGlass: false, sources: [], ...over });
const sso = (...items: DirectoryUser[]): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode: 'sso', items: items.map((item) => ({ ...item, signInName: null })), total: { value: items.length, quality: 'exact', scope: 'users' }, nextCursor: null } });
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
  // a lost or changed session hides the whole document before the browser leaves it
  afterEach(() => {
    document.body.hidden = false;
  });

  it('shows each account’s name, email, role and status, and only a way to view access', async () => {
    open(admin, reply(user('1', { name: 'Maya Chen' }), user('2', { name: 'No Mail', email: null, role: null, status: 'disabled' })));
    const table = await screen.findByRole('table', { name: 'Users' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(first?.textContent).toBe('Maya Chen1@example.testperson.1InvestigatorActiveNever—View access');
    expect(second?.textContent).toBe('No MailNo emailperson.2No roleDisabledNever—View access');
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
    open(me({ identityMode: 'sso' }), sso(user('1')));
    expect(await screen.findByText('Roles and source grants. Identity and roles come from SSO.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'View access of Person 1' }));
    expect(screen.getByRole('complementary', { name: 'View access' }).textContent).toContain('Identity and role from SSO · read-only');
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
    const drawer = screen.getByRole('complementary', { name: 'View access' });
    expect(drawer.textContent).toContain(`View sensitive properties: ${line}`);
    expect(within(drawer).queryByRole('checkbox')).toBeNull();
    expect(within(drawer).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Close']);
  });

  it('puts the panel beside the page, focuses its heading and returns to the button on Escape or Close', async () => {
    const keys = userEvent.setup();
    open(admin);
    const view = await screen.findByRole('button', { name: 'View access of Person 1' });
    view.focus();
    await keys.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'View access' }));
    await keys.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    // the table stays readable and usable beside it
    expect(screen.getByRole('table', { name: 'Users' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await keys.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'View access' })).toBeNull();
    expect(document.activeElement).toBe(view);
    await keys.keyboard('{Enter}');
    await keys.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'View access' })).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it('tells locked, disabled and active accounts apart and shows the last activity in UTC', async () => {
    open(admin, reply(user('1', { locked: true }), user('2', { locked: true, status: 'disabled' }), user('3', { lastActiveAt: '2026-10-30T10:18:00.000Z' })));
    const [, locked, disabled, active] = within(await screen.findByRole('table', { name: 'Users' })).getAllByRole('row');
    expect(locked?.textContent).toContain('LockedNever');
    expect(disabled?.textContent).toContain('DisabledNever');
    expect(active?.textContent).toContain('Active30 Oct 202610:18 UTC');
    expect(screen.getByText('User-based sign-in')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Sign-in name' })).toBeTruthy();
  });

  it('has no sign-in name or lock in SSO mode and offers no access view for the emergency account', async () => {
    open(me({ identityMode: 'sso' }), sso(user('1'), user('2', { name: 'Emergency administrator', role: 'administrator', breakGlass: true })));
    const [, , emergency] = within(await screen.findByRole('table', { name: 'Users' })).getAllByRole('row');
    expect(screen.queryByRole('columnheader', { name: 'Sign-in name' })).toBeNull();
    expect(screen.queryByText('User-based sign-in')).toBeNull();
    expect(emergency?.textContent).toContain('Emergency administratorLocal account · break-glassBreak-glass');
    expect(emergency?.textContent).toContain('Not editable');
    expect(within(emergency as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('shows what each role may do under the accounts', async () => {
    open(admin);
    const table = await screen.findByRole('table', { name: 'Role permissions' });
    expect(within(table).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'PermissionAdministratorInvestigatorViewer',
      'Explore✓Yes✓Yes✓Yes',
      'Save✓Yes✓Yes—No',
      'Export✓Yes✓Yes—No',
      'View sensitive properties✓YesExplicit grant—No',
      'Manage users✓Yes—No—No',
    ]);
  });

  it('can be returned to after signing in', () => {
    expect(ownPath('/admin/users', 'http://localhost')).toBe('/admin/users');
  });

  const page = (items: DirectoryUser[], nextCursor: string | null, total = 3): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode: 'user_based', items, total: { value: total, quality: 'exact', scope: 'users' }, nextCursor } });
  const failed = (code: 'INTERNAL_ERROR' | 'AUDIT_UNAVAILABLE' | 'CURSOR_INVALIDATED' | 'ACCESS_DENIED' | 'UNAUTHENTICATED'): ApiResult<AdminUsersResponse> => ({ ok: false, failure: { code, message: 'no', retryable: code === 'INTERNAL_ERROR', traceId: 't' } });
  const moved: ApiResult<AdminUsersResponse> = { ok: false, failure: { code: 'CONFLICT', message: 'no', retryable: true, traceId: 't', details: { reason: 'read-access-changed' } } };
  const held = user('1', { sources: [{ sourceId: 'a', name: 'fincrime', viewSensitive: false }] });

  /** A read that answers when the test says. */
  function later() {
    let answer: (value: ApiResult<AdminUsersResponse>) => void = () => undefined;
    const read = new Promise<ApiResult<AdminUsersResponse>>((resolve) => (answer = resolve));
    return { read, answer: (value: ApiResult<AdminUsersResponse>) => answer(value) };
  }

  /** A page whose directory answers in turn from the list, and records which cursor each read named. */
  function openScripted(...answers: (ApiResult<AdminUsersResponse> | Promise<ApiResult<AdminUsersResponse>>)[]) {
    const reads: (string | undefined)[] = [];
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async (cursor) => {
        reads.push(cursor);
        return await (answers.shift() ?? page([], null, 0));
      },
    };
    renderApp('/admin/users', client);
    return { reads };
  }

  it('moves to the next page and back, with the total of each and the focus on its first control', async () => {
    const keys = userEvent.setup();
    const { reads } = openScripted(page([user('1')], 'two'), page([user('2')], null), page([user('1')], 'two'));
    expect(await screen.findByText('Users · 3')).toBeTruthy();
    await keys.click(screen.getByRole('button', { name: 'Next' }));
    const second = await screen.findByRole('button', { name: 'View access of Person 2' });
    await waitFor(() => expect(document.activeElement).toBe(second));
    expect(screen.getByText('Users · 3')).toBeTruthy();
    expect(screen.queryByText('Person 1')).toBeNull();
    await keys.click(screen.getByRole('button', { name: 'Previous' }));
    const first = await screen.findByRole('button', { name: 'View access of Person 1' });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(reads).toEqual([undefined, 'two', undefined]);
  });

  it('shows no table and no count when the first read fails, and reads again on retry', async () => {
    openScripted(failed('INTERNAL_ERROR'), page([user('1')], null, 1));
    const retry = await screen.findByRole('button', { name: 'Try again to read the users' });
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/Users ·/)).toBeNull();
    await userEvent.click(retry);
    expect(await screen.findByText('Users · 1')).toBeTruthy();
  });

  it.each(['INTERNAL_ERROR', 'AUDIT_UNAVAILABLE'] as const)('marks the last answer while refreshing and keeps it when the refresh fails with %s', async (code) => {
    const next = later();
    openScripted(page([user('1')], null, 1), next.read);
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh users' }));
    expect(screen.getByText('Showing the last answer while refreshing')).toBeTruthy();
    expect(screen.getByText('Person 1')).toBeTruthy();
    next.answer(failed(code));
    expect(await screen.findByText(/Could not refresh the users/)).toBeTruthy();
    expect(screen.getByText('Person 1')).toBeTruthy();
  });

  it('closes an open drawer when the list is read again', async () => {
    openScripted(page([user('1')], null, 1), later().read);
    await userEvent.click(await screen.findByRole('button', { name: 'View access of Person 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh users' }));
    expect(screen.queryByRole('complementary', { name: 'View access' })).toBeNull();
  });

  it.each([
    ['ACCESS_DENIED', failed('ACCESS_DENIED')],
    ['UNAUTHENTICATED', failed('UNAUTHENTICATED')],
    ['a change of access', moved],
  ] as const)('removes the accounts, their sources and the open drawer when a refresh answers %s', async (_name, refusal) => {
    const next = later();
    openScripted(page([held], null, 1), next.read);
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh users' }));
    await userEvent.click(screen.getByRole('button', { name: 'View access of Person 1' }));
    expect(screen.getByRole('complementary', { name: 'View access' }).textContent).toContain('fincrime');
    next.answer(refusal);
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'View access' })).toBeNull());
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/Users ·/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/Person 1|fincrime/);
  });

  it('reads the list again from the retry after a change of access', async () => {
    const { reads } = openScripted(page([held], null, 1), moved, page([user('3')], null, 1));
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh users' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again to read the users' }));
    expect(await screen.findByText('Person 3')).toBeTruthy();
    expect(reads).toHaveLength(3);
  });

  it('keeps the page reached when an earlier read answers late', async () => {
    const late = later();
    openScripted(page([user('1')], 'two'), late.read, page([user('2')], null));
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh users' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Person 2')).toBeTruthy();
    late.answer(page([user('9')], null));
    await late.read;
    expect(screen.queryByText('Person 9')).toBeNull();
    expect(screen.getByText('Person 2')).toBeTruthy();
  });

  it('keeps nothing of one person’s list once another is signed in', async () => {
    let person = admin;
    const answers = [page([held], 'two'), failed('CURSOR_INVALIDATED'), page([user('3')], null, 1)];
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getMe: async () => ({ ok: true, value: person }),
      getAdminUsers: async () => answers.shift() ?? page([user('3')], null, 1),
    };
    renderApp('/admin/users', client);
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    person = me({ identityMode: 'user_based', principal: { ...admin.principal, id: '0198c0de-0000-7000-8000-0000000000ff' } });
    await userEvent.click(await screen.findByRole('button', { name: 'Start list again' }));
    expect(await screen.findByText('Person 3')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Person 1|fincrime/);
  });

  it('offers to start the list again when its cursor no longer holds', async () => {
    const keys = userEvent.setup();
    const { reads } = openScripted(page([user('1')], 'two'), failed('CURSOR_INVALIDATED'), page([user('3')], null, 1));
    await keys.click(await screen.findByRole('button', { name: 'Next' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The list of users changed.');
    expect(screen.queryByRole('table')).toBeNull();
    await keys.click(screen.getByRole('button', { name: 'Start list again' }));
    expect(await screen.findByText('Person 3')).toBeTruthy();
    expect(reads).toEqual([undefined, 'two', undefined]);
  });
});
