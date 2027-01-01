import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminTeam, AdminTeamMember, AdminTeamMembersResponse, AdminTeamsResponse, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });
const team = (id: string, over: Partial<AdminTeam> = {}): AdminTeam => ({ id, name: `Team ${id}`, memberCount: 3, version: 1, createdAt: '2026-08-12T09:00:00.000Z', syncedAt: null, ...over });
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
    expect(await rows()).toEqual(['TeamMembersCreated (UTC)Actions', 'Fraud Ops812 Aug 2026Members', 'Older0—Members']);
    expect(screen.getByText('A team is only a group of people. It grants no access to data.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Teams · 2' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Users · 4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pending invites · 2' })).toBeTruthy();
  });

  it('shows the groups of single sign-on as read-only, with when each was last named by a sign-in and no control to change one', async () => {
    await open(me({ identityMode: 'sso' }), reply('sso', [team('1', { name: 'fraud-ops', createdAt: null, syncedAt: '2026-10-30T10:24:30.000Z' })]));
    expect(await rows()).toEqual(['Team (group)MembersLast synced at sign-in (UTC)Actions', 'fraud-ops330 Oct 2026 10:24 UTCRead-onlyMembers']);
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

const person = (over: Partial<AdminTeamMember> = {}): AdminTeamMember => ({ id: 'p1', name: 'Maya Chen', email: null, signInName: 'maya.chen', role: 'investigator', status: 'active', locked: false, syncedAt: null, ...over });
const people = (items: AdminTeamMember[], over: Partial<{ mode: 'sso'; nextCursor: string }> = {}): ApiResult<AdminTeamMembersResponse> => ({ ok: true, value: { mode: over.mode ?? 'user_based', version: 1, items, total: { value: items.length, quality: 'exact', scope: 'members' }, nextCursor: over.nextCursor ?? null } });
const refusedPeople = (code: 'ACCESS_DENIED' | 'AUDIT_UNAVAILABLE' | 'CURSOR_INVALIDATED' | 'NOT_FOUND'): ApiResult<AdminTeamMembersResponse> => ({ ok: false, failure: { code, message: code, retryable: false, traceId: 't' } });

async function openMembers(who: MeResponse, ...answers: ApiResult<AdminTeamMembersResponse>[]) {
  const reads: [string, string | undefined][] = [];
  let listed = 0;
  const mode = who.identityMode === 'sso' ? 'sso' : 'user_based';
  const client: ApiClient = {
    ...clientWith({ me: who, sources: [source('demo')] }),
    getAdminUsers: async () => ({ ok: true, value: { mode, items: [], total: { value: 4, quality: 'exact', scope: 'users' }, nextCursor: null } }),
    getAdminTeams: async () => {
      listed += 1;
      return reply(mode, [team('1', { name: 'Fraud Ops' })]);
    },
    getAdminTeamMembers: async (id, cursor) => {
      reads.push([id, cursor]);
      return answers[Math.min(reads.length, answers.length) - 1] as ApiResult<AdminTeamMembersResponse>;
    },
  };
  renderApp('/admin/users', client);
  const actor = userEvent.setup();
  await actor.click(await screen.findByRole('button', { name: 'Teams' }));
  await actor.click(await screen.findByRole('button', { name: 'Members of Fraud Ops' }));
  return { reads, actor, listed: () => listed, panel: () => screen.getByRole('complementary', { name: 'Members of Fraud Ops' }) };
}

describe('the members of a team', () => {
  it('names each with their role, sign-in name and status, offers no change and gives focus back on Escape', async () => {
    const { panel, actor, reads } = await openMembers(admin, people([person(), person({ id: 'p2', name: 'Taylor Reed', signInName: 'taylor.reed', role: 'viewer', status: 'disabled' })]));
    await screen.findByText('Maya Chen · Investigator');
    expect(within(panel()).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Maya Chen · Investigatormaya.chen · Active', 'Taylor Reed · Viewertaylor.reed · Disabled']);
    expect(within(panel()).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close members']);
    expect(document.activeElement?.textContent).toBe('Members of Fraud Ops');
    expect(reads).toEqual([['1', undefined]]);
    await actor.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Members of Fraud Ops' })).toBeNull();
    expect(screen.queryByText('Maya Chen · Investigator')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Members of Fraud Ops' }));
  });

  it('says under single sign-on when the group was last named for each person', async () => {
    const { panel } = await openMembers(me({ identityMode: 'sso' }), people([person({ signInName: null, email: 'maya.chen@example.test', syncedAt: '2026-10-30T10:24:30.000Z' })], { mode: 'sso' }));
    await screen.findByText('Maya Chen · Investigator');
    expect(within(panel()).getByRole('listitem').textContent).toBe('Maya Chen · Investigatormaya.chen@example.test · ActiveGroup named at sign-in 30 Oct 2026 10:24 UTC');
  });

  it('pages, says a team is empty and starts a changed list again', async () => {
    const { actor, reads } = await openMembers(admin, people([person()], { nextCursor: 'n' }), refusedPeople('CURSOR_INVALIDATED'), people([]));
    await actor.click(await screen.findByRole('button', { name: 'Next' }));
    await actor.click(await screen.findByRole('button', { name: 'Start list again' }));
    expect(await screen.findByText('This team has no members.')).toBeTruthy();
    expect(reads).toEqual([['1', undefined], ['1', 'n'], ['1', undefined]]);
  });

  it('offers to read again after a failed read', async () => {
    const { actor } = await openMembers(admin, refusedPeople('AUDIT_UNAVAILABLE'), people([person()]));
    await actor.click(await screen.findByRole('button', { name: 'Try again to read the members' }));
    expect(await screen.findByText('Maya Chen · Investigator')).toBeTruthy();
  });

  it('closes on a team that is gone and reads the list again', async () => {
    const { listed } = await openMembers(admin, refusedPeople('NOT_FOUND'));
    expect(await screen.findByText('That team is gone. The list was read again.')).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Members of Fraud Ops' })).toBeNull();
    expect(listed()).toBe(2);
  });

  it('removes the panel and the teams when the server refuses the person', async () => {
    await openMembers(admin, refusedPeople('ACCESS_DENIED'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Members of Fraud Ops' })).toBeNull();
    expect(screen.queryByText('Fraud Ops')).toBeNull();
  });
});
