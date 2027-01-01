import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminRoleRequest, AdminUsersResponse, DirectoryUser, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { ROLE_COPY } from './role-copy.js';

const admin = me({ identityMode: 'user_based' });
const user = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: `${id}@example.test`, role: 'investigator', status: 'active', lastActiveAt: null, signInName: `person.${id}`, locked: false, breakGlass: false, version: 3, sources: [], ...over });
const list = (mode: AdminUsersResponse['mode'], items: DirectoryUser[]): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode, items, total: { value: items.length, quality: 'exact', scope: 'users' }, nextCursor: null } });
const saved: ApiResult<{ version: number }> = { ok: true, value: { version: 4 } };
const failed = (code: ApiFailure['code'], reason?: string): ApiResult<never> => ({ ok: false, failure: { code, message: `the server says ${code}`, retryable: false, traceId: 't', ...(reason === undefined ? {} : { details: { reason } }) } as ApiFailure });

interface Setup {
  readonly person?: MeResponse;
  readonly mode?: AdminUsersResponse['mode'];
  readonly people?: DirectoryUser[];
  readonly answers?: ApiResult<{ version: number }>[];
}

function open({ person = admin, mode = 'user_based', people = [user('1')], answers = [saved] }: Setup = {}) {
  const sent: { userId: string; body: AdminRoleRequest }[] = [];
  let stored = people;
  let reads = 0;
  const client: ApiClient = {
    ...clientWith({ me: person, sources: [source('demo')] }),
    getAdminUsers: async () => {
      reads += 1;
      return list(mode, stored);
    },
    putAdminUserRole: async (userId, body) => {
      sent.push({ userId, body });
      const answer = answers[Math.min(sent.length - 1, answers.length - 1)] as ApiResult<{ version: number }>;
      if (answer.ok) stored = stored.map((item) => (item.id === userId ? { ...item, role: body.role, version: answer.value.version } : item));
      return answer;
    },
  };
  renderApp('/admin/users', client);
  return { sent, reads: () => reads };
}

const control = async (name = 'Person 1') => (await screen.findByRole('combobox', { name: `Role of ${name}` })) as HTMLSelectElement;
const dialog = () => screen.getByRole('dialog', { name: 'Change the role of Person 1?' });
const pick = async (role: string, name?: string) => userEvent.selectOptions(await control(name), role);
const confirm = () => userEvent.click(within(dialog()).getByRole('button', { name: 'Change role' }));

describe('changing a role on the Users page', () => {
  afterEach(() => {
    document.body.hidden = false;
  });

  it('asks first, naming the person, both roles, the sign-out and the record', async () => {
    const { sent } = open();
    await pick('viewer');
    expect(dialog().textContent).toContain('Person 1’s role changes from Investigator to Viewer. They are signed out now.');
    expect(dialog().textContent).toContain(ROLE_COPY.recorded);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(sent).toEqual([]);
  });

  it.each(['Cancel', 'Escape'] as const)('sends nothing on %s and returns to the control, which keeps the old role', async (way) => {
    const { sent } = open();
    await pick('viewer');
    if (way === 'Cancel') await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    else await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([]);
    const select = await control();
    expect(select.value).toBe('investigator');
    expect(document.activeElement).toBe(select);
  });

  it('sends the version the list was read at, then shows the stored role and says so', async () => {
    const { sent, reads } = open();
    await pick('viewer');
    await confirm();
    expect((await screen.findByText('The role of Person 1 is now Viewer.')).getAttribute('role')).toBe('status');
    expect(sent).toEqual([{ userId: '1', body: { role: 'viewer', expectedVersion: 3 } }]);
    expect(reads()).toBe(2);
    expect((await control()).value).toBe('viewer');
  });

  it('keeps the old role and says why when the last Administrator would be lost', async () => {
    const { reads } = open({ people: [user('1', { role: 'administrator' })], answers: [failed('CONFLICT', 'last-administrator')] });
    await pick('viewer');
    await confirm();
    expect(screen.getByRole('alert').textContent).toBe('At least one active Administrator is required. Make another user an Administrator before changing or disabling Person 1.');
    expect(screen.queryByRole('dialog')).toBeNull();
    const select = await control();
    expect(select.value).toBe('administrator');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(reads()).toBe(1);
  });

  it.each(['stale-version', 'account-disabled'])('offers Reload as Changed elsewhere for %s and shows no change', async (reason) => {
    const { reads } = open({ answers: [failed('CONFLICT', reason)] });
    await pick('viewer');
    await confirm();
    expect(screen.getByRole('alert').textContent).toContain('Changed elsewhere');
    expect((await control()).value).toBe('investigator');
    expect(screen.queryByText(/^The role of/u)).toBeNull();
    expect(reads()).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reads()).toBe(2);
    expect(screen.queryByText('Changed elsewhere')).toBeNull();
  });

  it.each(['AUDIT_UNAVAILABLE', 'RATE_LIMITED', 'INVALID_REQUEST'] as const)('stays in the dialog with Retry when %s stored nothing', async (code) => {
    const { sent } = open({ answers: [failed(code), saved] });
    await pick('viewer');
    await confirm();
    expect(within(dialog()).getByRole('alert')).toBeTruthy();
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('The role of Person 1 is now Viewer.')).toBeTruthy();
    expect(sent).toHaveLength(2);
  });

  it('says a person who is gone is no longer listed and reads the list again', async () => {
    const { reads } = open({ answers: [failed('NOT_FOUND')] });
    await pick('viewer');
    await confirm();
    expect(await screen.findByText('Person 1 is no longer listed. Nothing was changed.')).toBeTruthy();
    expect(reads()).toBe(2);
  });

  it.each(['NETWORK_UNAVAILABLE', 'INTERNAL_ERROR', 'UNREADABLE_RESPONSE'] as const)('cannot tell after %s, and reads the list again', async (code) => {
    const { reads } = open({ answers: [failed(code)] });
    await pick('viewer');
    await confirm();
    expect(await screen.findByText(`${ROLE_COPY.unknown('Person 1')} ${ROLE_COPY.listed}`)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(reads()).toBe(2);
  });

  it('removes the page and its data when the change is refused', async () => {
    open({ answers: [failed('ACCESS_DENIED')] });
    await pick('viewer');
    await confirm();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('tells an Administrator changing their own role that they will be signed out, and reads the list afterwards', async () => {
    const { reads } = open({ people: [user(admin.principal.id, { name: 'Person 1', role: 'administrator' })] });
    await pick('viewer');
    expect(dialog().textContent).toContain('Your role changes from Administrator to Viewer. You will be signed out.');
    await confirm();
    await waitFor(() => expect(reads()).toBe(2));
  });

  it('opens the list on an arrow key instead of taking each press as a pick', async () => {
    open();
    const select = await control();
    const picker = vi.fn();
    select.showPicker = picker;
    expect(fireEvent.keyDown(select, { key: 'ArrowDown' })).toBe(false);
    expect(picker).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('gives a disabled account’s control nothing to do and the emergency row none', async () => {
    open({ people: [user('1', { status: 'disabled' }), user('2', { breakGlass: true, role: 'administrator' })] });
    expect((await control()).disabled).toBe(true);
    expect(screen.queryByRole('combobox', { name: 'Role of Person 2' })).toBeNull();
  });

  it('shows roles as text in SSO mode', async () => {
    open({ person: me({ identityMode: 'sso' }), mode: 'sso' });
    const table = await screen.findByRole('table', { name: 'Users' });
    expect(within(table).queryByRole('combobox')).toBeNull();
    expect(table.textContent).toContain('Investigator');
  });
});

describe('a role change and the read of the list that follows it', () => {
  function reading(answer: ApiResult<{ version: number }>, after: () => Promise<ApiResult<AdminUsersResponse>>) {
    let reads = 0;
    const sent: AdminRoleRequest[] = [];
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async () => ((reads += 1) === 1 ? list('user_based', [user('1')]) : after()),
      putAdminUserRole: async (_userId, body) => {
        sent.push(body);
        return answer;
      },
    };
    renderApp('/admin/users', client);
    return sent;
  }

  it.each([
    ['a lost answer', failed('NETWORK_UNAVAILABLE'), ROLE_COPY.unknown('Person 1')],
    ['a stored change', saved, ROLE_COPY.saved('Person 1', 'Viewer')],
  ] as const)('says what %s came to when the list cannot be read either', async (_name, answer, line) => {
    reading(answer, async () => failed('NETWORK_UNAVAILABLE'));
    await pick('viewer');
    await confirm();
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByText(ROLE_COPY.listed, { exact: false })).toBeNull();
  });

  it.each([
    ['is still out', () => new Promise<never>(() => undefined)],
    ['failed', async () => failed('NETWORK_UNAVAILABLE')],
  ] as const)('starts no further change while the read %s, and keeps the focus', async (_name, after) => {
    const sent = reading(saved, after);
    await pick('viewer');
    await confirm();
    const select = await control();
    await waitFor(() => expect(select.getAttribute('aria-disabled')).toBe('true'));
    expect(select.disabled).toBe(false);
    expect(document.activeElement).toBe(select);
    await pick('administrator');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('says nothing was changed where the caller’s own access changed while saving', async () => {
    const sent = reading(failed('CONFLICT', 'read-access-changed'), async () => list('user_based', [user('1')]));
    await pick('viewer');
    await confirm();
    expect(await screen.findByText(ROLE_COPY.accessChanged)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toHaveLength(1);
  });
});
