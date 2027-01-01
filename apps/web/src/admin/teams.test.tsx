import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AdminTeam, AdminTeamMember, AdminTeamMembersResponse, AdminTeamsResponse, DirectoryUser, AdminUsersResponse, MeResponse } from '@neburyx/contracts';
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
    expect(await rows()).toEqual(['TeamMembersCreated (UTC)Actions', 'Fraud Ops812 Aug 2026Rename·Members·Delete', 'Older0—Rename·Members·Delete']);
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
  it('names each with their role, sign-in name and status, offers to remove each and gives focus back on Escape', async () => {
    const { panel, actor, reads } = await openMembers(admin, people([person(), person({ id: 'p2', name: 'Taylor Reed', signInName: 'taylor.reed', role: 'viewer', status: 'disabled' })]));
    await screen.findByText('Maya Chen · Investigator');
    expect(within(panel()).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Maya Chen · InvestigatorRemovemaya.chen · Active', 'Taylor Reed · ViewerRemovetaylor.reed · Disabled']);
    expect(within(panel()).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close members', 'Remove Maya Chen', 'Remove Taylor Reed', 'Add to team']);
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
    expect(within(panel()).queryByRole('button', { name: /Remove|Add/ })).toBeNull();
    expect(within(panel()).queryByRole('textbox')).toBeNull();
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

type Write = ApiResult<never> | ApiResult<{ id: string; version: number }>;
const stored: Write = { ok: true, value: { id: '00000000-0000-4000-8000-000000000001', version: 2 } };
const refusedWrite = (code: 'ACCESS_DENIED' | 'AUDIT_UNAVAILABLE' | 'NOT_FOUND' | 'NETWORK_UNAVAILABLE'): Write => ({ ok: false, failure: code === 'NETWORK_UNAVAILABLE' ? { code } : { code, message: `said ${code}`, retryable: false, traceId: 't' } });
const conflict = (reason: 'stale-version' | 'team-name-in-use' | 'person-not-eligible' | 'read-access-changed', message: string = reason): Write => ({ ok: false, failure: { code: 'CONFLICT', message, retryable: false, traceId: 't', details: { reason } } });

async function manage(lists: AdminTeam[][], ...writes: Write[]) {
  const sent: unknown[][] = [];
  let listed = 0;
  let asked = 0;
  const next = (...call: unknown[]) => {
    sent.push(call);
    return writes[Math.min(sent.length, writes.length) - 1] as Write;
  };
  const client: ApiClient = {
    ...clientWith({ me: admin, sources: [source('demo')] }),
    getMe: async () => {
      asked += 1;
      return { ok: true, value: admin };
    },
    getAdminUsers: async () => ({ ok: true, value: { mode: 'user_based', items: [], total: { value: 4, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }),
    getAdminTeams: async () => {
      listed += 1;
      return reply('user_based', lists[Math.min(listed, lists.length) - 1] as AdminTeam[]);
    },
    postAdminTeam: async (body) => next('create', body),
    putAdminTeam: async (id, body) => next('rename', id, body),
    deleteAdminTeam: async (id, version) => {
      const result = next('delete', id, version);
      return result.ok ? { ok: true, value: null } : result;
    },
  };
  renderApp('/admin/users', client);
  const actor = userEvent.setup();
  await actor.click(await screen.findByRole('button', { name: 'Teams' }));
  await screen.findByRole('table', { name: 'Teams' });
  return { sent, actor, listed: () => listed, asked: () => asked };
}

const fraud = team('1', { name: 'Fraud Ops', memberCount: 8, version: 3 });
const button = (name: string) => screen.getByRole('button', { name });
const field = () => screen.getByRole('textbox', { name: 'Team name' });

describe('creating, renaming and deleting a team', () => {
  it('creates a team from the keyboard with the trimmed name, reads the list again and returns the focus', async () => {
    const { sent, actor, listed } = await manage([[fraud]], stored);
    await actor.click(button('New team'));
    expect(document.activeElement).toBe(field());
    expect((button('Create team') as HTMLButtonElement).disabled).toBe(true);
    await actor.type(field(), '  Claims  {Enter}');
    expect(await screen.findByText('The team Claims was created.')).toBeTruthy();
    expect(sent).toEqual([['create', { name: 'Claims' }]]);
    expect(listed()).toBe(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button('New team'));
  });

  it('renames from the version shown, and says a name is taken with the typed name kept', async () => {
    const { sent, actor } = await manage([[fraud]], conflict('team-name-in-use', 'A team already has this name.'), stored);
    await actor.click(button('Rename Fraud Ops'));
    expect((button('Save name') as HTMLButtonElement).disabled).toBe(true);
    await actor.clear(field());
    await actor.type(field(), 'Claims{Enter}');
    expect(await screen.findByText('A team already has this name.')).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe('Claims');
    await actor.type(field(), ' West{Enter}');
    expect(await screen.findByText('The team is now called Claims West.')).toBeTruthy();
    expect(sent.at(-1)).toEqual(['rename', '1', { name: 'Claims West', expectedVersion: 3 }]);
  });

  it('keeps the typed name where someone else changed the team, and saves from what Reload read', async () => {
    const { sent, actor, listed } = await manage([[fraud], [{ ...fraud, version: 4 }]], conflict('stale-version'), stored);
    await actor.click(button('Rename Fraud Ops'));
    await actor.clear(field());
    await actor.type(field(), 'Claims{Enter}');
    expect(await screen.findByText('Changed elsewhere')).toBeTruthy();
    expect((button('Save name') as HTMLButtonElement).disabled).toBe(true);
    await actor.keyboard('{Enter}');
    expect(sent).toHaveLength(1);
    await actor.click(button('Reload'));
    await screen.findByRole('button', { name: 'Save name' });
    expect(listed()).toBe(2);
    expect(screen.queryByText('Changed elsewhere')).toBeNull();
    expect((field() as HTMLInputElement).value).toBe('Claims');
    await actor.click(button('Save name'));
    expect(sent.at(-1)).toEqual(['rename', '1', { name: 'Claims', expectedVersion: 4 }]);
  });

  it('asks before a delete, showing the name and the number of members, and sends nothing on Escape', async () => {
    const { sent, actor } = await manage([[fraud], []], stored);
    await actor.click(button('Delete Fraud Ops'));
    const dialog = screen.getByRole('dialog', { name: 'Delete Fraud Ops?' });
    expect(within(dialog).getByText('Fraud Ops has 8 members.')).toBeTruthy();
    expect(within(dialog).getByText('The people in it and their access are unchanged.')).toBeTruthy();
    expect(within(dialog).getByText('This action is recorded in the audit log.')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    await actor.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button('Delete Fraud Ops'));
    expect(sent).toEqual([]);
    await actor.click(button('Delete Fraud Ops'));
    await actor.click(button('Delete team'));
    expect(await screen.findByText('The team Fraud Ops was deleted.')).toBeTruthy();
    expect(sent).toEqual([['delete', '1', 3]]);
    expect(await screen.findByText('No teams yet.')).toBeTruthy();
    expect(document.activeElement).toBe(button('New team'));
  });

  it('asks again with what is stored where the team changed before the delete', async () => {
    const { sent, actor } = await manage([[fraud], [{ ...fraud, memberCount: 9, version: 4 }]], conflict('stale-version'), stored);
    await actor.click(button('Delete Fraud Ops'));
    await actor.click(button('Delete team'));
    await actor.click(await screen.findByRole('button', { name: 'Reload' }));
    expect(await screen.findByText('Fraud Ops has 9 members.')).toBeTruthy();
    await actor.click(button('Delete team'));
    expect(sent.at(-1)).toEqual(['delete', '1', 4]);
  });

  it.each([
    ['NOT_FOUND', 'That team is gone. The list was read again.'],
    ['NETWORK_UNAVAILABLE', 'Whether the change was saved is not known here. The list was read again and shows what is stored.'],
  ] as const)('after %s closes the dialog, says what is known and reads again', async (code, line) => {
    const { actor, listed } = await manage([[fraud]], refusedWrite(code));
    await actor.click(button('Delete Fraud Ops'));
    await actor.click(button('Delete team'));
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(listed()).toBe(2);
  });

  it('stays with the dialog where nothing could be recorded', async () => {
    const { actor, listed } = await manage([[fraud]], refusedWrite('AUDIT_UNAVAILABLE'));
    await actor.click(button('Delete Fraud Ops'));
    await actor.click(button('Delete team'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(listed()).toBe(1);
  });

  it('removes the teams when a change is refused for access', async () => {
    const { actor } = await manage([[fraud]], refusedWrite('ACCESS_DENIED'));
    await actor.click(button('Delete Fraud Ops'));
    await actor.click(button('Delete team'));
    await vi.waitFor(() => expect(screen.queryByText('Fraud Ops')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes and reads who the person is where their access changed while the change waited', async () => {
    const { actor, asked } = await manage([[fraud]], conflict('read-access-changed'));
    const before = asked();
    await actor.click(button('Delete Fraud Ops'));
    await actor.click(button('Delete team'));
    await vi.waitFor(() => expect(asked()).toBeGreaterThan(before));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

const account = (id: string, over: Partial<DirectoryUser> = {}): DirectoryUser => ({ id, name: `Person ${id}`, email: null, role: 'investigator', status: 'active', lastActiveAt: null, signInName: `person.${id}`, locked: false, breakGlass: false, version: 1, sources: [], ...over });

/** The team holds Maya on its first page and Taylor on its second; the accounts come in two pages. */
async function changing(writes: Write[], { holdUsers = false, holdWrites = false, membersFailFrom }: { holdUsers?: boolean; holdWrites?: boolean; membersFailFrom?: number } = {}) {
  const sent: unknown[][] = [];
  const reads = { users: 0, members: 0, teams: 0 };
  let version = 1;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const next = async (...call: unknown[]) => {
    sent.push(call);
    const result = writes[Math.min(sent.length, writes.length) - 1] as Write;
    if (holdWrites) await held;
    version += 1;
    return result;
  };
  const taylor = person({ id: 'p2', name: 'Taylor Reed', signInName: 'taylor.reed' });
  const usersPage = (items: DirectoryUser[], nextCursor: string | null): ApiResult<AdminUsersResponse> => ({ ok: true, value: { mode: 'user_based', items, total: { value: 5, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor } });
  const client: ApiClient = {
    ...clientWith({ me: admin, sources: [source('demo')] }),
    getAdminUsers: async (cursor) => {
      reads.users += 1;
      if (cursor === undefined) return usersPage([account('p1', { name: 'Maya Chen' }), account('p3', { name: 'Person Off', status: 'disabled' })], 'u');
      if (holdUsers) await held;
      return usersPage([account('p2', { name: 'Taylor Reed' }), account('p4', { name: 'Noor Haddad' }), account('p5', { name: 'Breaker', breakGlass: true })], null);
    },
    getAdminTeams: async () => {
      reads.teams += 1;
      return reply('user_based', [team('1', { name: 'Fraud Ops' })]);
    },
    getAdminTeamMembers: async (_id, cursor) => {
      reads.members += 1;
      if (membersFailFrom !== undefined && reads.members >= membersFailFrom) return refusedPeople('AUDIT_UNAVAILABLE');
      const answer = cursor === undefined ? people([person()], { nextCursor: 'm' }) : people([taylor]);
      return answer.ok ? { ok: true, value: { ...answer.value, version } } : answer;
    },
    postAdminTeamMember: async (id, body) => next('add', id, body),
    deleteAdminTeamMember: async (id, userId, from) => {
      const result = await next('remove', id, userId, from);
      return result.ok ? { ok: true, value: null } : result;
    },
  };
  renderApp('/admin/users', client);
  const actor = userEvent.setup();
  await actor.click(await screen.findByRole('button', { name: 'Teams' }));
  await actor.click(await screen.findByRole('button', { name: 'Members of Fraud Ops' }));
  await screen.findByText('Maya Chen · Investigator');
  const search = () => screen.getByRole('textbox', { name: 'Add a person' });
  return { sent, reads, actor, search, release };
}

describe('adding and removing members', () => {
  it('says changes are stored at once and recorded, and removes a member from the version shown', async () => {
    const { sent, reads, actor, search } = await changing([stored]);
    expect(screen.getByText('Changes are saved when you press a button and are recorded in the audit log.')).toBeTruthy();
    const onArrival = reads.users;
    await actor.click(button('Remove Maya Chen'));
    expect(await screen.findByText('Maya Chen was removed from the team.')).toBeTruthy();
    expect(sent).toEqual([['remove', '1', 'p1', 1]]);
    // the accounts are read only for a search
    expect(reads.users).toBe(onArrival);
    expect(reads.members).toBe(2);
    expect(reads.teams).toBe(2);
    expect(document.activeElement).toBe(search());
  });

  it('reads every page before it answers a search, and offers only active accounts that are not members', async () => {
    const { actor, search, release, reads } = await changing([stored], { holdUsers: true });
    const before = reads.users;
    await actor.type(search(), 'o');
    expect(await screen.findByText('Loading people')).toBeTruthy();
    expect(screen.queryByText(/No active account/)).toBeNull();
    expect((button('Add to team') as HTMLButtonElement).disabled).toBe(true);
    release();
    // Taylor is a member on the second page of the team
    await screen.findByRole('button', { name: /^Noor Haddad/ });
    expect(screen.queryByRole('button', { name: /^(Taylor|Person Off|Breaker)/ })).toBeNull();
    await actor.clear(search());
    await actor.type(search(), 'zzz');
    expect(screen.getByText('No active account that is not in the team matches.')).toBeTruthy();
    expect(reads.users).toBe(before + 2);
  });

  it('adds a person from the keyboard and no longer offers them', async () => {
    const { sent, actor, search } = await changing([stored]);
    await actor.type(search(), 'person.p4');
    (await screen.findByRole('button', { name: /^Noor Haddad/ })).focus();
    await actor.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: /^Noor Haddad/ }).getAttribute('aria-pressed')).toBe('true');
    expect(sent).toEqual([]);
    button('Add to team').focus();
    await actor.keyboard('{Enter}');
    expect(await screen.findByText('Noor Haddad was added to the team.')).toBeTruthy();
    expect(sent).toEqual([['add', '1', { userId: 'p4', expectedVersion: 1 }]]);
    expect(screen.queryByRole('button', { name: /^Noor Haddad/ })).toBeNull();
    expect((button('Add to team') as HTMLButtonElement).disabled).toBe(true);
    // ready for the next name, with nothing said about the one just added
    expect((search() as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(/No active account/)).toBeNull();
  });

  it('keeps a name typed while a person is being added', async () => {
    const { actor, search, release } = await changing([stored], { holdWrites: true });
    await actor.type(search(), 'noor');
    await actor.click(await screen.findByRole('button', { name: /^Noor Haddad/ }));
    await actor.click(button('Add to team'));
    await actor.clear(search());
    await actor.type(search(), 'taylor');
    release();
    expect(await screen.findByText('Noor Haddad was added to the team.')).toBeTruthy();
    expect((search() as HTMLInputElement).value).toBe('taylor');
  });

  it('says why a person cannot be added', async () => {
    const { actor, search } = await changing([conflict('person-not-eligible', 'This person cannot be added to a team.')]);
    await actor.type(search(), 'noor');
    await actor.click(await screen.findByRole('button', { name: /^Noor Haddad/ }));
    await actor.click(button('Add to team'));
    expect(await screen.findByText('This person cannot be added to a team.')).toBeTruthy();
  });

  it('offers Reload where the team changed elsewhere and shows nothing as changed', async () => {
    const { actor, reads, sent } = await changing([conflict('stale-version')]);
    await actor.click(button('Remove Maya Chen'));
    expect(await screen.findByText('Changed elsewhere')).toBeTruthy();
    expect(screen.queryByText(/was removed/)).toBeNull();
    expect(reads.members).toBe(1);
    await actor.click(button('Reload'));
    await screen.findByText('Maya Chen · Investigator');
    expect(screen.queryByText('Changed elsewhere')).toBeNull();
    expect(reads.members).toBe(2);
    expect(sent).toHaveLength(1);
  });

  it('says it cannot tell after a lost answer and reads the members again', async () => {
    const { actor, reads } = await changing([refusedWrite('NETWORK_UNAVAILABLE')]);
    await actor.click(button('Remove Maya Chen'));
    expect(await screen.findByText('Whether the change was saved is not known here. The members were read again and show what is stored.')).toBeTruthy();
    expect(reads.members).toBe(2);
  });

  it('removes the panel and the teams when a change is refused for access', async () => {
    const { actor } = await changing([refusedWrite('ACCESS_DENIED')]);
    await actor.click(button('Remove Maya Chen'));
    await vi.waitFor(() => expect(screen.queryByText('Maya Chen · Investigator')).toBeNull());
    expect(screen.queryByRole('complementary', { name: 'Members of Fraud Ops' })).toBeNull();
  });
});

describe('a change of members that is answered late or not at all', () => {
  it('reads the people again where one is removed while the search is still being read', async () => {
    const { actor, reads, search, release } = await changing([stored], { holdUsers: true });
    await actor.type(search(), 'maya');
    await vi.waitFor(() => expect(reads.users).toBe(3));
    const before = reads.users;
    await actor.click(button('Remove Maya Chen'));
    await screen.findByText('Maya Chen was removed from the team.');
    await vi.waitFor(() => expect(reads.users).toBeGreaterThan(before));
    release();
  });

  it.each([
    ['a refusal', conflict('stale-version'), 'The change to the members of Fraud Ops was not saved.'],
    ['a lost answer', refusedWrite('NETWORK_UNAVAILABLE'), 'Whether the change to the members of Fraud Ops was saved is not known here.'],
    ['a team that is gone', refusedWrite('NOT_FOUND'), 'The change to the members of Fraud Ops was not saved.'],
  ])('says %s on the page where the panel was closed before it came', async (_what, write, said) => {
    const { actor, release } = await changing([write], { holdWrites: true });
    await actor.click(button('Remove Maya Chen'));
    await actor.click(button('Close members'));
    release();
    expect(await screen.findByText(said)).toBeTruthy();
    expect(screen.queryByText('That team is gone. The list was read again.')).toBeNull();
  });

  it('leaves another panel open where the answer for a closed one says its team is gone', async () => {
    const { actor, release } = await changing([refusedWrite('NOT_FOUND')], { holdWrites: true });
    await actor.click(button('Remove Maya Chen'));
    await actor.click(button('Close members'));
    await actor.click(button('Members of Fraud Ops'));
    await screen.findByText('Maya Chen · Investigator');
    release();
    await screen.findByText('The change to the members of Fraud Ops was not saved.');
    expect(screen.getByRole('complementary', { name: 'Members of Fraud Ops' })).toBeTruthy();
  });

  it('does not say the members were read again where that read failed', async () => {
    const { actor } = await changing([refusedWrite('NETWORK_UNAVAILABLE')], { membersFailFrom: 2 });
    await actor.click(button('Remove Maya Chen'));
    expect(await screen.findByText('Whether the change was saved is not known here.')).toBeTruthy();
    expect(screen.queryByText(/were read again/)).toBeNull();
  });
});

describe('a name typed over a list that has moved on', () => {
  it('stays in the dialog where the read again finds the page gone', async () => {
    let listed = 0;
    const client: ApiClient = {
      ...clientWith({ me: admin, sources: [source('demo')] }),
      getAdminUsers: async () => ({ ok: true, value: { mode: 'user_based', items: [], total: { value: 4, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }),
      getAdminTeams: async () => {
        listed += 1;
        return listed === 1 ? reply('user_based', [team('1', { name: 'Fraud Ops' })]) : failed('CURSOR_INVALIDATED');
      },
      putAdminTeam: async () => conflict('stale-version'),
    };
    renderApp('/admin/users', client);
    const actor = userEvent.setup();
    await actor.click(await screen.findByRole('button', { name: 'Teams' }));
    await actor.click(await screen.findByRole('button', { name: 'Rename Fraud Ops' }));
    await actor.type(field(), ' north');
    await actor.click(button('Save name'));
    await actor.click(await screen.findByRole('button', { name: 'Reload' }));
    await vi.waitFor(() => expect(listed).toBe(2));
    expect((field() as HTMLInputElement).value).toBe('Fraud Ops north');
    // the dialog says why it can do nothing more, and closing it leaves the focus on the way forward
    expect(await screen.findByText('This team is no longer on this page of the list. Close this and find it again.')).toBeTruthy();
    expect(screen.queryByText('Changed elsewhere')).toBeNull();
    await actor.click(button('Cancel'));
    expect(document.activeElement).toBe(button('Start list again'));
  });
});
