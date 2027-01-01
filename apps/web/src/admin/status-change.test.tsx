import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminInvitesResponse, AdminRoleRequest, AdminStatusRequest, AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { ROLE_COPY } from './role-copy.js';
import { STATUS_COPY } from './status-copy.js';

const admin = me({ identityMode: 'user_based' });
const user = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: `${id}@example.test`, role: 'investigator', status: 'active', lastActiveAt: null, signInName: `person.${id}`, locked: false, breakGlass: false, version: 3, sources: [], ...over });
const list = (mode: AdminUsersResponse['mode'], items: DirectoryUser[]): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode, items, total: { value: items.length, quality: 'exact', scope: 'users' }, nextCursor: null } });
const saved: ApiResult<{ version: number }> = { ok: true, value: { version: 4 } };
const failed = (code: ApiFailure['code'], reason?: string): ApiResult<never> => ({ ok: false, failure: { code, message: `the server says ${code} ${reason ?? ''}`, retryable: false, traceId: 't', ...(reason === undefined ? {} : { details: { reason } }) } as ApiFailure });

function open({ people = [user('1')], mode = 'user_based', answers = [saved] }: { people?: DirectoryUser[]; mode?: AdminUsersResponse['mode']; answers?: ApiResult<{ version: number }>[] } = {}) {
  const sent: { verb: 'disable' | 'enable'; userId: string; body: AdminStatusRequest }[] = [];
  let stored = people;
  let reads = 0;
  const change = (verb: 'disable' | 'enable') => async (userId: string, body: AdminStatusRequest) => {
    sent.push({ verb, userId, body });
    const answer = answers[Math.min(sent.length - 1, answers.length - 1)] as ApiResult<{ version: number }>;
    if (answer.ok) stored = stored.map((item) => (item.id === userId ? { ...item, status: verb === 'disable' ? 'disabled' : 'active', version: answer.value.version } : item));
    return answer;
  };
  const client: ApiClient = {
    ...clientWith({ me: mode === 'sso' ? me({ identityMode: 'sso' }) : admin, sources: [source('demo')] }),
    getAdminUsers: async () => {
      reads += 1;
      return list(mode, stored);
    },
    postAdminUserDisable: change('disable'),
    postAdminUserEnable: change('enable'),
  };
  renderApp('/admin/users', client);
  return { sent, reads: () => reads };
}

const menu = async (name = 'Person 1') => screen.findByRole('button', { name: `Actions for ${name}` });
const choose = async (item: 'Disable' | 'Enable', name?: string) => {
  await userEvent.click(await menu(name));
  await userEvent.click(screen.getByRole('menuitem', { name: item }));
};
const dialog = () => screen.getByRole('dialog');
const confirm = (label: string) => userEvent.click(within(dialog()).getByRole('button', { name: label }));

describe('disabling and enabling on the Users page', () => {
  afterEach(() => {
    document.body.hidden = false;
  });

  it('offers Disable for an active or locked account and Enable for a disabled one, and no menu for the emergency row', async () => {
    open({ people: [user('1'), user('2', { status: 'disabled' }), user('3', { locked: true }), user('4', { breakGlass: true })] });
    const recover = ['Issue password-reset link', 'Issue authenticator-reset link'];
    for (const [name, items] of [['Person 1', [...recover, 'Disable']], ['Person 2', ['Enable', 'Transfer investigations…']], ['Person 3', [...recover, 'Disable']]] as const) {
      await userEvent.click(await menu(name));
      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(items);
      await userEvent.keyboard('{Escape}');
    }
    expect(screen.queryByRole('button', { name: 'Actions for Person 4' })).toBeNull();
  });

  it('has no menu under SSO', async () => {
    open({ mode: 'sso' });
    await screen.findByRole('table', { name: 'Users' });
    expect(screen.queryByRole('button', { name: /^Actions for/u })).toBeNull();
  });

  it.each(['Cancel', 'Escape'] as const)('says what a disable does, sends nothing on %s and returns to the menu button', async (way) => {
    const { sent } = open();
    await choose('Disable');
    expect(screen.getByRole('dialog', { name: 'Disable Person 1?' }).textContent).toContain(STATUS_COPY.disable.lines.join(''));
    expect(dialog().textContent).toContain(ROLE_COPY.recorded);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    if (way === 'Cancel') await confirm('Cancel');
    else await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(await menu());
  });

  it('works from the keyboard alone', async () => {
    const { sent } = open();
    (await menu()).focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Disable' }));
    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Disable' }));
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('Person 1 is disabled.')).toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it('disables at the version read, shows the stored status, then enables', async () => {
    const { sent, reads } = open({ answers: [saved, { ok: true, value: { version: 5 } }] });
    await choose('Disable');
    await confirm('Disable');
    expect((await screen.findByText('Person 1 is disabled.')).getAttribute('role')).toBe('status');
    expect(reads()).toBe(2);
    await choose('Enable');
    expect(screen.getByRole('dialog', { name: 'Enable Person 1?' }).textContent).toContain(STATUS_COPY.enable.lines.join(''));
    await confirm('Enable');
    expect(await screen.findByText('Person 1 is enabled.')).toBeTruthy();
    expect(sent).toEqual([{ verb: 'disable', userId: '1', body: { expectedVersion: 3 } }, { verb: 'enable', userId: '1', body: { expectedVersion: 4 } }]);
  });

  it('tells an Administrator disabling themself that they will be signed out', async () => {
    open({ people: [user(admin.principal.id, { name: 'Person 1', role: 'administrator' })] });
    await choose('Disable');
    expect(dialog().textContent).toContain('You will be signed out');
  });

  it('says why when the last Administrator would be lost and reads nothing again', async () => {
    const { reads } = open({ answers: [failed('CONFLICT', 'last-administrator')] });
    await choose('Disable');
    await confirm('Disable');
    expect(screen.getByRole('alert').textContent).toBe(ROLE_COPY.lastAdministrator('Person 1'));
    expect(reads()).toBe(1);
  });

  it.each(['sign-in-name-in-use', 'invite-open'])('says why an enable is refused for %s', async (reason) => {
    const { reads } = open({ people: [user('1', { status: 'disabled' })], answers: [failed('CONFLICT', reason)] });
    await choose('Enable');
    await confirm('Enable');
    expect(screen.getByRole('alert').textContent).toBe(`the server says CONFLICT ${reason}`);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(reads()).toBe(1);
  });

  it('offers Reload as Changed elsewhere for an older version', async () => {
    const { reads } = open({ answers: [failed('CONFLICT', 'stale-version')] });
    await choose('Disable');
    await confirm('Disable');
    expect(screen.getByRole('alert').textContent).toContain('Changed elsewhere');
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reads()).toBe(2);
  });

  it('stays in the dialog with Retry when nothing was stored', async () => {
    const { sent } = open({ answers: [failed('AUDIT_UNAVAILABLE'), saved] });
    await choose('Disable');
    await confirm('Disable');
    await confirm('Retry');
    expect(await screen.findByText('Person 1 is disabled.')).toBeTruthy();
    expect(sent).toHaveLength(2);
  });

  it('cannot tell after a lost answer, and reads the list again', async () => {
    const { reads } = open({ answers: [failed('NETWORK_UNAVAILABLE')] });
    await choose('Disable');
    await confirm('Disable');
    expect(await screen.findByText(`${STATUS_COPY.disable.unknown('Person 1')} ${ROLE_COPY.listed}`)).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(2));
  });
});

describe('the open invites a change will end', () => {
  const invites = (value: number, links = 0): ApiResult<AdminInvitesResponse> => ({ ok: true, value: { items: [], open: { value, quality: 'exact', scope: 'invites' }, openRecoveryLinks: { value: links, quality: 'exact', scope: 'links' }, olderNotShown: false, nextCursor: null } });

  function counted(people: DirectoryUser[], answer: ApiResult<AdminInvitesResponse>) {
    const asked: (string | undefined)[] = [];
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async () => list('user_based', people),
      getAdminInvites: async (_cursor, _signal, issuedBy) => {
        asked.push(issuedBy);
        return answer;
      },
    };
    renderApp('/admin/users', client);
    return asked;
  }

  const demote = async (role: AdminRoleRequest['role'] = 'viewer') => userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Role of Person 1' }), role);

  it.each([
    [0, 'They have no open invites or recovery links to end.'],
    [1, 'The open invites they made will end (1 now).'],
    [3, 'The open invites they made will end (3 now).'],
  ])('says, on the demotion of an Administrator with %s, how many will end', async (value, line) => {
    const asked = counted([user('1', { role: 'administrator' })], invites(value));
    await demote();
    expect(await within(dialog()).findByText(line)).toBeTruthy();
    expect(asked).toEqual(['1']);
  });

  it.each([
    [0, 1, 'The open recovery links they made will end (1 now).'],
    [1, 1, 'The open invites and recovery links they made will end (1 invite, 1 recovery link now).'],
    [2, 3, 'The open invites and recovery links they made will end (2 invites, 3 recovery links now).'],
  ])('counts the recovery links beside %s invites: %s', async (value, links, line) => {
    counted([user('1', { role: 'administrator' })], invites(value, links));
    await demote();
    expect(await within(dialog()).findByText(line)).toBeTruthy();
  });

  it('counts nothing for a change that takes no Administrator role away', async () => {
    const asked = counted([user('1')], invites(2));
    await demote('administrator');
    expect(dialog().textContent).not.toContain('open invite');
    expect(asked).toEqual([]);
  });

  it('says on a disable how many will end, and nothing of none for an account that is no Administrator', async () => {
    const asked = counted([user('1')], invites(2));
    await choose('Disable');
    expect(await within(dialog()).findByText('The open invites they made will end (2 now).')).toBeTruthy();
    await confirm('Cancel');
    expect(asked).toEqual(['1']);
  });

  it('names no number for a disable of an account that is no Administrator and has none', async () => {
    const asked = counted([user('1')], invites(0));
    await choose('Disable');
    await waitFor(() => expect(asked).toEqual(['1']));
    expect(dialog().textContent).not.toContain('open invite');
  });

  it('says that the number could not be read, and still offers the change', async () => {
    counted([user('1', { role: 'administrator' })], failed('NETWORK_UNAVAILABLE'));
    await choose('Disable');
    expect(await within(dialog()).findByText('How many open invites and recovery links they made will end could not be read.')).toBeTruthy();
    expect(dialog().textContent).not.toMatch(/\d+ open invite/u);
    expect((within(dialog()).getByRole('button', { name: 'Disable' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says they are being counted until the number is read, and lets the change be confirmed', async () => {
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async () => list('user_based', [user('1', { role: 'administrator' })]),
      getAdminInvites: () => new Promise<never>(() => undefined),
    };
    renderApp('/admin/users', client);
    await demote();
    expect(within(dialog()).getByRole('status').textContent).toBe(STATUS_COPY.invites.counting(false));
    expect((within(dialog()).getByRole('button', { name: 'Change role' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('the row menu while the list is being read again', () => {
  // the first read answers at once; the one that follows a disable of Person 2 waits for `answer`
  async function rereading() {
    let reads = 0;
    let answer: (items: DirectoryUser[]) => void = () => undefined;
    const sent: string[] = [];
    const people = [user('1'), user('2')];
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async () => ((reads += 1) === 1 ? list('user_based', people) : new Promise<ApiResult<AdminUsersResponse>>((resolve) => (answer = (items) => resolve(list('user_based', items))))),
      postAdminUserDisable: async (userId) => {
        sent.push(userId);
        return { ok: true, value: { version: 4 } };
      },
    };
    const view = renderApp('/admin/users', client);
    await choose('Disable', 'Person 2');
    await confirm('Disable');
    await waitFor(() => expect(reads).toBe(2));
    const announced = () => [...view.container.querySelectorAll('[aria-live="polite"].visually-hidden')].map((region) => region.textContent).join('');
    return { sent, announced, button: await menu(), finish: (items: DirectoryUser[] = people) => act(async () => answer(items)) };
  }
  const entry = (name: RegExp) => screen.getByRole('menuitem', { name });

  it.each([/Issue password-reset link/u, /Issue authenticator-reset link/u, /Disable/u])('keeps the menu open on a pick of %s, says why, and starts it only when picked again after the read', async (name) => {
    const { sent, announced, button, finish } = await rereading();
    await userEvent.click(button);
    expect(announced()).toBe('');
    await userEvent.click(entry(name));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(entry(name));
    expect(entry(name).textContent).toContain(STATUS_COPY.waiting);
    expect(announced()).toBe(STATUS_COPY.waiting);

    await finish();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(entry(name));
    expect(entry(name).textContent).not.toContain(STATUS_COPY.waiting);
    expect(announced()).toBe('');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(sent).toEqual(['2']);
  });

  it.each([[/Enable/u], [/Transfer investigations/u]])('holds %s of a disabled account the same way', async (name) => {
    let reads = 0;
    let answer: () => void = () => undefined;
    const people = [user('1', { status: 'disabled' }), user('2')];
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async () => ((reads += 1) === 1 ? list('user_based', people) : new Promise<ApiResult<AdminUsersResponse>>((resolve) => (answer = () => resolve(list('user_based', people))))),
      postAdminUserDisable: async () => ({ ok: true, value: { version: 4 } }),
    };
    renderApp('/admin/users', client);
    await choose('Disable', 'Person 2');
    await confirm('Disable');
    await waitFor(() => expect(reads).toBe(2));
    await userEvent.click(await menu());
    await userEvent.click(entry(name));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(entry(name));
    await act(async () => answer());
    await userEvent.click(entry(name));
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('closes by Esc during the read, back to its button', async () => {
    const { button } = await rereading();
    await userEvent.click(button);
    await userEvent.keyboard('{Enter}{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('closes the menu of a row the read changed, back to its button', async () => {
    const { button, finish } = await rereading();
    await userEvent.click(button);
    await userEvent.keyboard('{Enter}');
    await finish([user('1', { status: 'disabled', version: 4 }), user('2')]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('puts the focus on the Users tab when the read no longer has the row', async () => {
    const { button, finish } = await rereading();
    await userEvent.click(button);
    await userEvent.keyboard('{Enter}');
    await finish([user('2')]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-current')).toBe('page');
  });
});
