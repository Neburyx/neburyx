import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminInvitesResponse, AdminUsersResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const users = (mode: 'user_based' | 'sso'): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode, items: [], total: { value: 4, quality: 'exact', scope: 'users' }, ...(mode === 'user_based' ? { openInvites: 2 } : {}), nextCursor: null } });
const row = { id: '0192f000-0000-7000-8000-000000000001', email: 'leah.novak@example.test', signInName: 'leah.novak', role: 'investigator' as const, issuer: { kind: 'person' as const, name: 'Avery Quinn' }, expiresAt: '2026-10-31T10:30:00.000Z', expired: false, usedAt: null };
const page = (more: Partial<AdminInvitesResponse> = {}): ApiResult<AdminInvitesResponse> => ({
  ok: true,
  value: {
    items: [row, { ...row, id: '0192f000-0000-7000-8000-000000000002', email: null, signInName: 'dana.cho', issuer: { kind: 'host' }, expiresAt: '2026-10-29T11:00:00.000Z', expired: true, usedAt: '2026-10-28T11:12:00.000Z' }],
    open: { value: 1, quality: 'exact', scope: 'invites' },
    olderNotShown: false,
    nextCursor: null,
    ...more,
  },
});
const refused = (code: 'ACCESS_DENIED' | 'AUDIT_UNAVAILABLE' | 'CURSOR_INVALIDATED' | 'NOT_FOUND'): ApiResult<AdminInvitesResponse> => ({ ok: false, failure: { code, message: code, retryable: code === 'AUDIT_UNAVAILABLE', traceId: 't' } });

function open(answers: ApiResult<AdminInvitesResponse>[], mode: 'user_based' | 'sso' = 'user_based', revoke: ApiClient['revokeAdminInvite'] = async () => ({ ok: true, value: null })) {
  const asked: (string | undefined)[] = [];
  const client: ApiClient = {
    ...clientWith({ me: me({ identityMode: mode }), sources: [source('demo')] }),
    getAdminUsers: async () => users(mode),
    revokeAdminInvite: revoke,
    getAdminInvites: async (cursor) => {
      asked.push(cursor);
      return answers.shift() ?? page();
    },
  };
  renderApp('/admin/users', client);
  return { asked };
}

const tab = async () => userEvent.click(await screen.findByRole('button', { name: 'Pending invites · 2' }));

afterEach(() => window.history.replaceState(null, '', '/'));

describe('pending invites', () => {
  it('shows each invite with who sent it, when it ends and whether it was used, and the open count', async () => {
    open([page()]);
    await tab();
    const table = await screen.findByRole('table', { name: 'Pending invites' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(first?.textContent).toBe('leah.novak@example.testInvestigatorAvery Quinn31 Oct 202610:30 UTCNot usedRevoke');
    expect(second?.textContent).toBe('dana.choInvestigatorHost commandExpired29 Oct 202628 Oct 202611:12 UTCUsed');
    expect(screen.getByRole('button', { name: 'Pending invites · 1' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Users · 4' })).toBeTruthy();
    expect(screen.queryByText(/last 30 days/)).toBeNull();
  });

  it('says that older invites are left out, and continues from the cursor', async () => {
    const { asked } = open([page({ olderNotShown: true, nextCursor: 'next' }), page({ olderNotShown: true })]);
    await tab();
    expect(await screen.findByText('This list shows the invites of the last 30 days.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('button', { name: 'Previous' })).toBeTruthy();
    expect(asked).toEqual([undefined, 'next']);
  });

  it('starts again from the newest after a stale cursor', async () => {
    open([page({ nextCursor: 'next' }), refused('CURSOR_INVALIDATED')]);
    await tab();
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect((await screen.findByRole('alert')).textContent).toContain('This list changed');
    await userEvent.click(screen.getByRole('button', { name: 'Start list again' }));
    expect(await screen.findByRole('table', { name: 'Pending invites' })).toBeTruthy();
  });

  it('shows nothing when the read cannot be recorded, and offers to try again', async () => {
    open([refused('AUDIT_UNAVAILABLE')]);
    await tab();
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /again/i }));
    expect(await screen.findByRole('table', { name: 'Pending invites' })).toBeTruthy();
  });

  it('keeps the rows it holds when a refresh fails, and says why after a space', async () => {
    open([page(), refused('AUDIT_UNAVAILABLE')]);
    await tab();
    await screen.findByRole('table', { name: 'Pending invites' });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh invites' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not refresh the invites\. [A-Z]/);
    expect(screen.getByRole('table', { name: 'Pending invites' })).toBeTruthy();
  });

  it('drops the rows it holds once the person is refused', async () => {
    open([page(), refused('ACCESS_DENIED')]);
    await tab();
    await screen.findByRole('table', { name: 'Pending invites' });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh invites' }));
    await screen.findByRole('alert');
    expect(document.body.textContent).not.toContain('leah.novak');
  });

  it('drops them too where the deployment no longer keeps invites', async () => {
    open([page(), refused('NOT_FOUND')]);
    await tab();
    await screen.findByRole('table', { name: 'Pending invites' });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh invites' }));
    await screen.findByRole('alert');
    expect(document.body.textContent).not.toContain('leah.novak');
  });

  it('gives the focus to the tab that was pressed', async () => {
    open([page()]);
    await tab();
    await screen.findByRole('table', { name: 'Pending invites' });
    expect(document.activeElement?.textContent).toContain('Pending invites');
  });

  it('begins the list again where a later page has no invite left, and focuses a page reached by Next', async () => {
    const { asked } = open([page({ nextCursor: 'next' }), page({ items: [] }), page()]);
    await tab();
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('table', { name: 'Pending invites' })).toBeTruthy();
    expect(screen.queryByText('No invites in the last 30 days.')).toBeNull();
    expect(asked).toHaveLength(3);
    expect(document.activeElement?.closest('tbody')).not.toBeNull();
  });

  const revoking = async (answer: ApiResult<null>, after: ApiResult<AdminInvitesResponse> = page({ items: [] })) => {
    const sent: string[] = [];
    open([page(), after], 'user_based', async (id) => {
      sent.push(id);
      return answer;
    });
    await tab();
    const opener = await screen.findByRole('button', { name: 'Revoke the invite for leah.novak@example.test' });
    await userEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Revoke this invite?' });
    expect(dialog.textContent).toContain('The invite link for leah.novak@example.test stops working.');
    expect(dialog.textContent).toContain('This action is recorded in the audit log.');
    return { sent, opener, dialog };
  };

  it('still says an invite was revoked when the list begins again under it', async () => {
    open([page({ nextCursor: 'next' }), page(), page({ items: [] }), page()]);
    await tab();
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke the invite for leah.novak@example.test' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke invite' }));
    expect(await screen.findByText('The invite for leah.novak@example.test was revoked.')).toBeTruthy();
    expect(await screen.findByRole('table', { name: 'Pending invites' })).toBeTruthy();
    expect(screen.getByText('The invite for leah.novak@example.test was revoked.')).toBeTruthy();
  });

  it('offers Revoke on open invites only, asks first, and reads the list again once revoked', async () => {
    const { sent, opener, dialog } = await revoking({ ok: true, value: null });
    expect(screen.getAllByRole('button', { name: /^Revoke the invite/, hidden: true })).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(opener);
    await userEvent.click(opener);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke invite' }));
    expect((await screen.findByText('The invite for leah.novak@example.test was revoked.')).getAttribute('role')).toBe('status');
    expect(sent).toEqual([row.id]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('No invites in the last 30 days.')).toBeTruthy();
  });

  it('says an invite was already used and reads the list again', async () => {
    const { dialog } = await revoking({ ok: false, failure: { code: 'CONFLICT', message: 'The invite was already used.', retryable: false, traceId: 't', details: { reason: 'invite-used' } } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke invite' }));
    expect(await screen.findByText(/already used/)).toBeTruthy();
    expect(await screen.findByText('No invites in the last 30 days.')).toBeTruthy();
  });

  it('keeps the dialog and the row when the revocation cannot be recorded', async () => {
    const { dialog } = await revoking({ ok: false, failure: { code: 'AUDIT_UNAVAILABLE', message: 'The action could not be recorded.', retryable: true, traceId: 't' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke invite' }));
    expect((await within(dialog).findByRole('alert')).textContent).not.toBe('');
    expect(screen.getByText('leah.novak@example.test', { selector: 'th' })).toBeTruthy();
  });

  it('claims nothing when no answer comes back to a revoke, and reads the list again', async () => {
    const { dialog } = await revoking({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke invite' }));
    expect(await screen.findByText('No answer came back. The list is read again.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('No invites in the last 30 days.')).toBeTruthy();
    expect(screen.queryByText(/was revoked/)).toBeNull();
  });

  it('has no tab where people sign in through single sign-on', async () => {
    open([page()], 'sso');
    await screen.findByRole('button', { name: 'Refresh users' });
    expect(screen.queryByRole('button', { name: /Pending invites/ })).toBeNull();
  });
});
