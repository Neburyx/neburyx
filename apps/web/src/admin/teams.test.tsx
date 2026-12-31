import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminTeam, AdminTeamsResponse, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });
const team = (id: string, over: Partial<AdminTeam> = {}): AdminTeam => ({ id, name: `Team ${id}`, memberCount: 3, createdAt: '2026-08-12T09:00:00.000Z', syncedAt: null, ...over });
const reply = (mode: 'user_based' | 'sso', items: AdminTeam[], over: Partial<{ total: number; nextCursor: string }> = {}): ApiResult<AdminTeamsResponse> => ({ ok: true, value: { mode, items, total: { value: over.total ?? items.length, quality: 'exact', scope: 'teams' }, nextCursor: over.nextCursor ?? null } });
const failed = (code: 'ACCESS_DENIED' | 'AUDIT_UNAVAILABLE' | 'CURSOR_INVALIDATED'): ApiResult<AdminTeamsResponse> => ({ ok: false, failure: { code, message: code, retryable: false, traceId: 't' } });

async function open(person: MeResponse, ...answers: ApiResult<AdminTeamsResponse>[]) {
  const reads: (string | undefined)[] = [];
  const mode = person.identityMode === 'sso' ? 'sso' : 'user_based';
  const client: ApiClient = {
    ...clientWith({ me: person, sources: [source('demo')] }),
    getAdminUsers: async () => ({ ok: true, value: { mode, items: [], total: { value: 4, quality: 'exact', scope: 'users' }, ...(mode === 'sso' ? {} : { openInvites: 2 }), nextCursor: null } }),
    getAdminTeams: async (cursor) => {
      reads.push(cursor);
      return answers[Math.min(reads.length, answers.length) - 1] as ApiResult<AdminTeamsResponse>;
    },
  };
  renderApp('/admin/users', client);
  const actor = userEvent.setup();
  await actor.click(await screen.findByRole('button', { name: 'Teams' }));
  return { reads, actor };
}

const rows = async () => within(await screen.findByRole('table', { name: 'Teams' })).getAllByRole('row').map((row) => row.textContent);

describe('the Teams tab', () => {
  it('lists the local teams with their members and the date made, under the line that a team grants nothing', async () => {
    await open(admin, reply('user_based', [team('1', { name: 'Fraud Ops', memberCount: 8 }), team('2', { name: 'Older', createdAt: null, memberCount: 0 })]));
    expect(await rows()).toEqual(['TeamMembersCreated (UTC)', 'Fraud Ops812 Aug 2026', 'Older0—']);
    expect(screen.getByText('A team is only a group of people. It grants no access to data.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Teams · 2' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Users · 4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pending invites · 2' })).toBeTruthy();
  });

  it('shows the groups of single sign-on as read-only, with when each was last named by a sign-in and no control to change one', async () => {
    await open(me({ identityMode: 'sso' }), reply('sso', [team('1', { name: 'fraud-ops', createdAt: null, syncedAt: '2026-10-30T10:24:30.000Z' })]));
    expect(await rows()).toEqual(['Team (group)MembersLast synced at sign-in (UTC)', 'fraud-ops330 Oct 2026 10:24 UTCRead-only']);
    expect(screen.getByText('Teams come from the groups in your identity provider. They are read-only here and refresh when each person signs in.')).toBeTruthy();
    expect(screen.getByText('Roles come from your identity provider. Teams are read-only copies of its groups.')).toBeTruthy();
    expect(screen.getByText('Single sign-on')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pending invites|New team|Rename|Delete/ })).toBeNull();
    expect(screen.queryByText(/grants no access/)).toBeNull();
  });

  it.each([['user_based', 'No teams yet.'], ['sso', 'No teams yet. A team appears when someone in its group signs in.']] as const)('says there is no team in %s mode and shows no table', async (mode, line) => {
    await open(me({ identityMode: mode }), reply(mode, []));
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('follows the next page and comes back', async () => {
    const { reads, actor } = await open(admin, reply('user_based', [team('1')], { total: 2, nextCursor: 'n' }), reply('user_based', [team('2')], { total: 2 }), reply('user_based', [team('1')], { total: 2, nextCursor: 'n' }));
    await actor.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByText('Team 2');
    await actor.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('Team 1');
    expect(reads).toEqual([undefined, 'n', undefined]);
  });

  it('offers to start again where the list changed', async () => {
    const { actor, reads } = await open(admin, failed('CURSOR_INVALIDATED'), reply('user_based', [team('1')]));
    await actor.click(await screen.findByRole('button', { name: 'Start list again' }));
    await screen.findByText('Team 1');
    expect(reads).toHaveLength(2);
  });

  it('offers to read again after a failed read and shows no team', async () => {
    const { actor } = await open(admin, failed('AUDIT_UNAVAILABLE'), reply('user_based', [team('1')]));
    expect(screen.queryByRole('table')).toBeNull();
    await actor.click(await screen.findByRole('button', { name: 'Try again to read the teams' }));
    expect(await screen.findByText('Team 1')).toBeTruthy();
  });

  it('removes the teams when the server refuses the person', async () => {
    const { actor } = await open(admin, reply('user_based', [team('1')]), failed('ACCESS_DENIED'));
    await actor.click(await screen.findByRole('button', { name: 'Refresh teams' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Team 1')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
