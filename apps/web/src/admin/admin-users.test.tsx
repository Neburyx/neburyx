import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AdminUsersResponse, DirectoryUser, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { ownPath } from '../sign-in/return-address.js';

const admin = me({ identityMode: 'user_based' });

const user = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: `${id}@example.test`, role: 'investigator', status: 'active', ...over });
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
  it('shows each account’s name, email, role and status, and no action', async () => {
    open(admin, reply(user('1', { name: 'Maya Chen' }), user('2', { name: 'No Mail', email: null, role: null, status: 'disabled' })));
    const table = await screen.findByRole('table', { name: 'Users' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(first?.textContent).toBe('Maya Chen1@example.testInvestigatorActive');
    expect(second?.textContent).toBe('No MailNo emailNo roleDisabled');
    expect(within(table).queryByRole('button')).toBeNull();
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

  it('can be returned to after signing in', () => {
    expect(ownPath('/admin/users', 'http://localhost')).toBe('/admin/users');
  });
});
