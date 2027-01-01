import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminRecoveryLink, AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { RECOVERY_COPY } from './recovery-copy.js';
import { ROLE_COPY } from './role-copy.js';

const admin = me({ identityMode: 'user_based' });
const user = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: `${id}@example.test`, role: 'investigator', status: 'active', lastActiveAt: null, signInName: `person.${id}`, locked: false, breakGlass: false, version: 3, sources: [], ...over });
const LINK = 'https://graph.example.test/recover#t=synthetic-token';
const made: ApiResult<AdminRecoveryLink> = { ok: true, value: { link: LINK, expiresAt: '2026-11-03T10:30:00.000Z' } };
const failed = (code: ApiFailure['code'], reason?: string): ApiResult<never> => ({ ok: false, failure: { code, message: `the server says ${code} ${reason ?? ''}`, retryable: false, traceId: 't', ...(reason === undefined ? {} : { details: { reason } }) } as ApiFailure });

function open({ people = [user('1')], answers = [made] }: { people?: DirectoryUser[]; answers?: ApiResult<AdminRecoveryLink>[] } = {}) {
  const sent: string[] = [];
  let reads = 0;
  const client: ApiClient = {
    ...clientWith({ me: admin, sources: [source('demo')] }),
    getAdminUsers: async () => {
      reads += 1;
      const value: AdminUsersResponse = { mode: 'user_based', items: people, total: { value: people.length, quality: 'exact', scope: 'users' }, nextCursor: null };
      return { ok: true, value };
    },
    postAdminUserResetMfa: async (userId) => {
      sent.push(`mfa ${userId}`);
      return answers[Math.min(sent.length - 1, answers.length - 1)] as ApiResult<AdminRecoveryLink>;
    },
    postAdminUserResetPassword: async (userId) => {
      sent.push(userId);
      return answers[Math.min(sent.length - 1, answers.length - 1)] as ApiResult<AdminRecoveryLink>;
    },
  };
  renderApp('/admin/users', client);
  return { sent, reads: () => reads };
}

const ITEM = RECOVERY_COPY.password_reset.item;
const menu = () => screen.findByRole('button', { name: 'Actions for Person 1' });
const choose = async () => {
  await userEvent.click(await menu());
  await userEvent.click(screen.getByRole('menuitem', { name: ITEM }));
};
const dialog = () => screen.getByRole('dialog');
const confirm = (label: string) => userEvent.click(within(dialog()).getByRole('button', { name: label }));

describe('issuing a password-reset link from the Users page', () => {
  it('is offered above Disable, not for a disabled account and not for oneself', async () => {
    open({ people: [user('1'), user('2', { status: 'disabled' }), user(admin.principal.id, { name: 'Person 3' })] });
    for (const [name, items] of [['Person 1', [ITEM, RECOVERY_COPY.mfa_reset.item, 'Disable']], ['Person 2', ['Enable', 'Transfer investigations…']], ['Person 3', ['Disable']]] as const) {
      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(items);
      await userEvent.keyboard('{Escape}');
    }
  });

  it.each(['Cancel', 'Escape'] as const)('says what it does, sends nothing on %s and returns to the menu button', async (way) => {
    const { sent } = open();
    await choose();
    const shown = screen.getByRole('dialog', { name: 'Issue a password-reset link?' });
    for (const line of RECOVERY_COPY.password_reset.lines('Person 1')) expect(shown.textContent).toContain(line);
    expect(shown.textContent).toContain(ROLE_COPY.recorded);
    expect(document.activeElement).toBe(within(shown).getByRole('button', { name: 'Cancel' }));
    expect(within(shown).getByRole('button', { name: 'Issue link' }).className).toBe('primary');
    if (way === 'Cancel') await confirm('Cancel');
    else await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(await menu());
  });

  it('shows the link once with Copy, keeps it on Escape and forgets it on Done', async () => {
    const { sent, reads } = open();
    await choose();
    await confirm('Issue link');
    const shown = await screen.findByRole('dialog', { name: RECOVERY_COPY.password_reset.made });
    const link = within(shown).getByRole('textbox', { name: 'One-time link' }) as HTMLInputElement;
    expect(link.value).toBe(LINK);
    expect(document.activeElement).toBe(link);
    expect(within(shown).getByRole('button', { name: 'Copy the link' })).toBeTruthy();
    expect(shown.textContent).toContain('72 hours (3 Nov 2026 10:30 UTC)');
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    await confirm('Done');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.innerHTML).not.toContain('synthetic-token');
    expect(document.activeElement).toBe(await menu());
    expect(sent).toEqual(['1']);
    // a lockout the issue cleared shows in the list
    expect(reads()).toBe(2);
  });

  it.each(['key-mismatch', 'not-editable'])('says why it is refused for %s and reads nothing again', async (reason) => {
    const { reads } = open({ answers: [failed('CONFLICT', reason)] });
    await choose();
    await confirm('Issue link');
    expect(screen.getByRole('alert').textContent).toBe(`the server says CONFLICT ${reason}`);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(reads()).toBe(1);
  });

  it('offers Reload as Changed elsewhere for an account that was disabled meanwhile', async () => {
    open({ answers: [failed('CONFLICT', 'account-disabled')] });
    await choose();
    await confirm('Issue link');
    expect(screen.getByRole('alert').textContent).toContain('Changed elsewhere');
  });

  it('stays in the dialog with Retry when nothing was stored', async () => {
    const { sent } = open({ answers: [failed('AUDIT_UNAVAILABLE'), made] });
    await choose();
    await confirm('Issue link');
    await confirm('Retry');
    expect(await screen.findByRole('dialog', { name: RECOVERY_COPY.password_reset.made })).toBeTruthy();
    expect(sent).toHaveLength(2);
  });

  it('cannot tell after a lost answer, says that a new one replaces it and reads the list again', async () => {
    open({ answers: [failed('NETWORK_UNAVAILABLE')] });
    await choose();
    await confirm('Issue link');
    expect(await screen.findByText(`${RECOVERY_COPY.password_reset.unknown('Person 1')} ${ROLE_COPY.listed}`)).toBeTruthy();
    expect(RECOVERY_COPY.password_reset.unknown('Person 1')).toBe('It is not known whether a password-reset link was made for Person 1. A new one replaces it.');
    expect(RECOVERY_COPY.mfa_reset.unknown('Person 1')).toBe('It is not known whether an authenticator-reset link was made for Person 1. A new one replaces it.');
  });

  it('asks in its own words for an authenticator-reset link and sends that request', async () => {
    const { sent } = open();
    await userEvent.click(await menu());
    await userEvent.click(screen.getByRole('menuitem', { name: RECOVERY_COPY.mfa_reset.item }));
    const shown = screen.getByRole('dialog', { name: 'Issue an authenticator-reset link?' });
    for (const line of RECOVERY_COPY.mfa_reset.lines('Person 1')) expect(shown.textContent).toContain(line);
    await confirm('Issue link');
    expect(await screen.findByRole('dialog', { name: 'Authenticator-reset link issued' })).toBeTruthy();
    expect(sent).toEqual(['mfa 1']);
  });
});
