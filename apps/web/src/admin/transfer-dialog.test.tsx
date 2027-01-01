import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminTransferRequest, AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { ROLE_COPY } from './role-copy.js';
import { STATUS_COPY } from './status-copy.js';

const copy = STATUS_COPY.transfer;
const admin = me({ identityMode: 'user_based' });
const person = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: null, role: 'investigator', status: 'active', lastActiveAt: null, signInName: `person.${id}`, locked: false, breakGlass: false, version: 3, sources: [], ...over });
const LEFT = person('left', { status: 'disabled' });
const page = (items: DirectoryUser[], nextCursor: string | null = null): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode: 'user_based', items, total: { value: items.length, quality: 'exact', scope: 'users' }, nextCursor } });
const saved: ApiResult<{ version: number }> = { ok: true, value: { version: 4 } };
const failed = (code: ApiFailure['code'], reason?: string): ApiResult<never> => ({ ok: false, failure: { code, message: `the server says ${code}`, retryable: false, traceId: 't', ...(reason === undefined ? {} : { details: { reason } }) } as ApiFailure });

interface Given {
  readonly people?: DirectoryUser[];
  /** Accounts of a second page of the directory. */
  readonly more?: DirectoryUser[];
  readonly answers?: ApiResult<{ version: number }>[];
  /** The reads of the directory the dialog makes that fail, and what they answer. */
  readonly unread?: number;
  readonly refusal?: ApiResult<never>;
}

function open({ people = [LEFT, person('1')], more, answers = [saved], unread = 0, refusal = failed('INTERNAL_ERROR') }: Given = {}) {
  const sent: { userId: string; body: AdminTransferRequest }[] = [];
  let reads = 0;
  let failing = unread;
  let asking = false;
  const client: ApiClient = {
    ...clientWith({ me: admin, sources: [source('demo')] }),
    getAdminUsers: async (cursor) => {
      reads += 1;
      if (asking && failing > 0) {
        failing -= 1;
        return refusal;
      }
      if (cursor !== undefined) return page(more ?? []);
      return page(people, more === undefined ? null : 'next');
    },
    postAdminUserTransferInvestigations: async (userId, body) => {
      sent.push({ userId, body });
      return answers[Math.min(sent.length - 1, answers.length - 1)] as ApiResult<{ version: number }>;
    },
  };
  renderApp('/admin/users', client);
  const start = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Person left' }));
    asking = true;
    await userEvent.click(screen.getByRole('menuitem', { name: copy.item }));
  };
  return { sent, reads: () => reads, start };
}

const dialog = () => screen.getByRole('dialog', { name: copy.title });
const button = (name: string) => within(dialog()).getByRole('button', { name });
const choose = async (id: string) => userEvent.selectOptions(await within(dialog()).findByRole('combobox', { name: copy.to }), id);
const offered = () => within(dialog()).getAllByRole('option').map((option) => option.textContent);

describe('moving a disabled account’s investigations on the Users page', () => {
  afterEach(() => {
    document.body.hidden = false;
  });

  it('is offered in the menu of a disabled account and of no other', async () => {
    open({ people: [LEFT, person('1'), person('2', { locked: true })] });
    for (const name of ['Person 1', 'Person 2']) {
      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
      expect(screen.queryByRole('menuitem', { name: copy.item })).toBeNull();
      await userEvent.keyboard('{Escape}');
    }
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Person left' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([STATUS_COPY.enable.item, copy.item]);
  });

  it('offers every account that can receive them, of every page, with its sign-in name and role', async () => {
    const { start } = open({
      people: [LEFT, person('1'), person('2', { role: 'viewer' }), person('3', { status: 'disabled' }), person('4', { breakGlass: true })],
      more: [person('5', { role: 'administrator', locked: true })],
    });
    await start();
    await within(dialog()).findByRole('combobox');
    expect(offered()).toEqual([copy.choose, 'Person 1 · person.1 · Investigator', 'Person 5 · person.5 · Administrator']);
    expect(dialog().textContent).toContain(copy.line('Person left', 'person.left'));
    expect(dialog().textContent).toContain(ROLE_COPY.recorded);
    expect(button(copy.confirm).hasAttribute('disabled')).toBe(true);
  });

  it('says where nobody can receive them, and cannot be confirmed', async () => {
    const { start } = open({ people: [LEFT, person('2', { role: 'viewer' })] });
    await start();
    expect(await within(dialog()).findByText(copy.nobody)).toBeDefined();
    expect(button(copy.confirm).hasAttribute('disabled')).toBe(true);
  });

  it('reads the people again on Retry where they could not be read', async () => {
    const { start } = open({ unread: 1 });
    await start();
    expect(await within(dialog()).findByRole('alert')).toBeDefined();
    await userEvent.click(within(dialog()).getByRole('button', { name: /^Try again/u }));
    expect(await within(dialog()).findByRole('combobox')).toBeDefined();
  });

  it.each(['Cancel', 'Escape'] as const)('sends nothing on %s and returns to the menu button', async (way) => {
    const { sent, start } = open();
    await start();
    await choose('1');
    if (way === 'Cancel') await userEvent.click(button('Cancel'));
    else await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions for Person left' }));
    expect(sent).toEqual([]);
  });

  it('sends the person chosen and says who owns the investigations now, with no number', async () => {
    const { sent, start } = open();
    await start();
    await choose('1');
    await userEvent.click(button(copy.confirm));
    expect(await screen.findByText(copy.saved('Person left', 'Person 1'))).toBeDefined();
    expect(sent).toEqual([{ userId: 'left', body: { toUserId: '1', expectedVersion: 3 } }]);
  });

  it('says what choosing oneself does, and stops saying it for anyone else', async () => {
    const self = person(admin.principal.id, { name: 'Me', role: 'administrator' });
    const { start } = open({ people: [LEFT, person('1'), self] });
    await start();
    await choose(self.id);
    expect(within(dialog()).getByText(copy.own('Person left'))).toBeDefined();
    await choose('1');
    expect(within(dialog()).queryByText(copy.own('Person left'))).toBeNull();
  });

  it.each(['recipient-not-eligible', 'account-active', 'stale-version'])('says that nothing was moved on %s, and reads the list again on Reload', async (reason) => {
    const { reads, start } = open({ answers: [failed('CONFLICT', reason)] });
    await start();
    await choose('1');
    await userEvent.click(button(copy.confirm));
    expect((await screen.findByRole('alert')).textContent).toContain(copy.elsewhere);
    const before = reads();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it('keeps the dialog where the transfer could not be recorded, says whose limit it is, and sends again on Retry', async () => {
    const { sent, start } = open({ answers: [failed('AUDIT_UNAVAILABLE'), saved] });
    await start();
    await choose('1');
    await userEvent.click(button(copy.confirm));
    expect((await within(dialog()).findByRole('alert')).textContent).toBe('Nothing was moved, because the transfer could not be recorded in the audit log. Ask the person who runs this installation to check it. A very large transfer may need more time; see docs/identity.md.');
    await userEvent.click(button(ROLE_COPY.retry));
    expect(await screen.findByText(copy.saved('Person left', 'Person 1'))).toBeDefined();
    expect(sent).toHaveLength(2);
  });

  it('keeps the dialog on an answer that says nothing was stored', async () => {
    const { start } = open({ answers: [failed('RATE_LIMITED')] });
    await start();
    await choose('1');
    await userEvent.click(button(copy.confirm));
    expect(await within(dialog()).findByRole('alert')).toBeDefined();
    expect(button(ROLE_COPY.retry)).toBeDefined();
  });

  it('says that it is not known whether they were moved where the answer is lost', async () => {
    const { start } = open({ answers: [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }] });
    await start();
    await choose('1');
    await userEvent.click(button(copy.confirm));
    expect(await screen.findByText('It is not known whether Person left’s investigations were moved. Look in the audit log before you try again.', { exact: false })).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('removes the page and its data where the dialog may not read the people', async () => {
    const { sent, start } = open({ unread: 1, refusal: failed('ACCESS_DENIED') });
    await start();
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Users' })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Person 1')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('removes the page and its data where access is refused', async () => {
    const { start } = open({ answers: [failed('ACCESS_DENIED')] });
    await start();
    await choose('1');
    await userEvent.click(button(copy.confirm));
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Users' })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Person 1')).toBeNull();
  });
});
