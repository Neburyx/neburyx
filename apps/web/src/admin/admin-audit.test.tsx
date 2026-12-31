import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminAuditEvent, AdminAuditResponse, MeResponse } from '@neburyx/contracts';
import type { AdminAuditFilters, ApiFailure, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });

const event = (over: Partial<AdminAuditEvent> = {}): AdminAuditEvent => ({
  id: '0192f000-0000-7000-8000-000000000001',
  at: '2026-03-02T10:17:36.000001Z',
  actor: { id: '0192f000-0000-7000-8000-000000000002', name: 'Sam Synthetic' },
  role: 'investigator',
  action: 'ai.case-summary.closed',
  result: 'partial',
  caseRef: 'CASE-1',
  source: { id: 'demo', name: 'demo' },
  resource: { type: 'view', ref: 'saved' },
  details: [{ field: 'model', value: 'model-a' }, { field: 'tokensIn', value: 1248 }, { field: 'tokensOut', value: 186 }, { field: 'elements', value: 1200 }],
  detailsUnavailable: false,
  ...over,
});

const answer = (over: Partial<AdminAuditResponse> = {}): AdminAuditResponse => ({
  from: '2026-03-02',
  to: '2026-03-02',
  items: [event()],
  nextCursor: null,
  choices: { actors: { items: [{ id: '0192f000-0000-7000-8000-000000000002', name: 'Sam Synthetic' }], complete: true }, actions: { items: ['ai.case-summary.closed', 'graph.load'], complete: true } },
  ...over,
});

const ok = (value: AdminAuditResponse): ApiResult<AdminAuditResponse> => ({ ok: true, value });
const failed = (code: 'CURSOR_INVALIDATED' | 'CONFLICT' | 'NETWORK_UNAVAILABLE' | 'ACCESS_DENIED'): ApiResult<AdminAuditResponse> => ({ ok: false, failure: { code } as ApiFailure });

function show(reply: (filters: AdminAuditFilters, call: number) => ApiResult<AdminAuditResponse> = () => ok(answer()), person: MeResponse = admin) {
  const asked: AdminAuditFilters[] = [];
  const client = {
    ...clientWith({ me: person, sources: [source('demo')] }),
    getAdminAudit: async (filters: AdminAuditFilters) => {
      asked.push(filters);
      return reply(filters, asked.length);
    },
  };
  renderApp('/admin/audit', client);
  return { asked, user: userEvent.setup() };
}

const table = () => screen.findByRole('table', { name: 'Audit events' });

describe('the Audit log page', () => {
  it.each([me(), ...(['viewer', 'investigator'] as const).map((role) => me({ identityMode: 'sso', principal: { ...admin.principal, role } }))])('is not found in $identityMode mode for $principal.role, and reads nothing', async (person) => {
    const { asked } = show(undefined, person);
    await screen.findByRole('heading', { name: 'Page not found' });
    expect(screen.queryByRole('link', { name: 'Audit log' })).toBeNull();
    expect(asked).toEqual([]);
  });

  it('shows an Administrator with no grant the events that have no source', async () => {
    show(() => ok(answer({ items: [event({ action: 'auth.signin', source: null, caseRef: null, resource: null, role: null })] })), me({ identityMode: 'user_based', sources: [] }));
    const [, row] = within(await table()).getAllByRole('row');
    expect(row?.textContent).toContain('Signed in');
    expect(screen.getByRole('link', { name: 'Audit log' })).toBeTruthy();
  });

  it('lists each event and counts only the rows on the page', async () => {
    show(() => ok(answer({ nextCursor: 'next', items: [event(), event({ id: '0192f000-0000-7000-8000-000000000003', action: 'graph.load', result: 'refused', details: [{ field: 'route', value: 'refuse' }] })] })));
    const rows = within(await table()).getAllByRole('row');
    expect(rows.map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent))).toEqual([
      ['Timestamp (UTC)', 'User', 'Action', 'Investigation', 'Source', 'Resource', 'Status'],
      ['2 Mar 202610:17:36 UTC', 'Sam Synthetic', 'AI case summary', 'CASE-1', 'demo', 'Saved view saved', 'partial'],
      ['2 Mar 202610:17:36 UTC', 'Sam Synthetic', 'graph.loadroute: refuse', 'CASE-1', 'demo', 'Saved view saved', 'refused'],
    ]);
    expect(screen.getByText('2 events on this page · more on the next page · 2 Mar 2026 · All timestamps UTC')).toBeTruthy();
  });

  it('tells a user account by its name and an invite by its long id in the panel only', async () => {
    const { user } = show(() => ok(answer({ items: [event({ action: 'user.role.changed', resource: { type: 'user', ref: '0192f000-0000-7000-8000-000000000009', name: 'Taylor Synthetic' } }), event({ id: '0192f000-0000-7000-8000-000000000003', action: 'user.invite.redeem', resource: { type: 'user_invite', ref: 'invite-id' } })] })));
    const [, person, invite] = within(await table()).getAllByRole('row');
    expect(person?.textContent).toContain('Taylor Synthetic');
    expect(person?.textContent).not.toContain('0192f000');
    expect(invite?.textContent).toContain('Invite');
    expect(invite?.textContent).not.toContain('invite-id');
    await user.click(within(invite as HTMLElement).getByRole('button', { name: 'Redeemed invite' }));
    expect(screen.getByRole('complementary', { name: 'Redeemed invite' }).textContent).toContain('Invite invite-id');
  });

  it('asks again from the first page for each filter and range', async () => {
    const { asked, user } = show((filters) => ok(answer({ nextCursor: filters.cursor === undefined ? 'two' : null })));
    await table();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(asked.at(-1)).toEqual({ cursor: 'two', from: answer().from, to: answer().to }));
    await user.click(await screen.findByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(asked.at(-1)).toEqual({}));
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await user.selectOptions(await screen.findByLabelText('Status'), 'denied');
    await waitFor(() => expect(asked.at(-1)).toEqual({ result: 'denied' }));
    await user.selectOptions(await screen.findByLabelText('User'), 'Sam Synthetic');
    await user.selectOptions(await screen.findByLabelText('Action'), 'graph.load');
    await waitFor(() => expect(asked.at(-1)).toEqual({ result: 'denied', actorId: '0192f000-0000-7000-8000-000000000002', action: 'graph.load' }));
    await user.selectOptions(await screen.findByLabelText('Status'), '');
    await waitFor(() => expect(asked.at(-1)).toEqual({ actorId: '0192f000-0000-7000-8000-000000000002', action: 'graph.load' }));
  });

  it('asks for a chosen range and refuses one it cannot ask for', async () => {
    const { asked, user } = show();
    await table();
    await user.click(screen.getByText('2 Mar 2026', { selector: 'summary' }));
    await user.clear(screen.getByLabelText('From'));
    await user.type(screen.getByLabelText('From'), '2026-01-01');
    await user.click(screen.getByRole('button', { name: 'Show events' }));
    expect(screen.getByRole('alert').textContent).toBe('A range holds at most 31 days.');
    expect(asked).toHaveLength(1);
    await user.clear(screen.getByLabelText('From'));
    await user.type(screen.getByLabelText('From'), '2026-02-01');
    await user.click(screen.getByRole('button', { name: 'Show events' }));
    await waitFor(() => expect(asked.at(-1)).toEqual({ from: '2026-02-01', to: '2026-03-02' }));
  });

  it('says that a list of choices is incomplete', async () => {
    show(() => ok(answer({ choices: { actors: { items: [], complete: false }, actions: { items: [], complete: false } } })));
    await table();
    expect(screen.getByText(/Not every user of this range is listed/)).toBeTruthy();
    expect(screen.getByText(/Not every action of this range is listed/)).toBeTruthy();
  });

  it('says so when there is nothing to show', async () => {
    show(() => ok(answer({ items: [] })));
    await screen.findByText('No events to show for this range and these filters.');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it.each(['CURSOR_INVALIDATED', 'CONFLICT'] as const)('drops the rows on %s and starts the list again', async (code) => {
    const { asked, user } = show((filters) => (filters.cursor === undefined ? ok(answer({ nextCursor: 'two' })) : failed(code)));
    await table();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    for (const name of ['User', 'Action']) expect(within(screen.getByRole('combobox', { name })).getAllByRole('option')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Start list again' }));
    await table();
    expect(asked.at(-1)).toEqual({});
  });

  it('keeps the focus on a filter that was changed by keyboard, moves it to the list after paging, and asks the same days for the next page', async () => {
    const { asked, user } = show((filters) => ok(answer({ nextCursor: filters.cursor === undefined ? 'two' : null })));
    await table();
    const status = screen.getByRole('combobox', { name: 'Status' });
    status.focus();
    await user.selectOptions(status, 'partial');
    await table();
    expect(document.activeElement).toBe(status);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await table();
    expect(document.activeElement?.classList.contains('audit-results')).toBe(true);
    expect(asked.at(-1)).toEqual({ result: 'partial', cursor: 'two', from: answer().from, to: answer().to });
  });

  it('offers to read again after a failure', async () => {
    const { user } = show((_filters, call) => (call === 1 ? failed('NETWORK_UNAVAILABLE') : ok(answer())));
    await user.click(await screen.findByRole('button', { name: 'Retry audit log' }));
    await table();
  });

  it('clears the rows and the open event when the read is refused', async () => {
    const { user } = show((filters) => (filters.cursor === undefined ? ok(answer({ nextCursor: 'two' })) : failed('ACCESS_DENIED')));
    await table();
    await user.click(screen.getByRole('button', { name: 'AI case summary' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'AI case summary' })).toBeNull();
  });

  it('opens one event from the keyboard and returns to its row when closed', async () => {
    const { user } = show();
    await table();
    const row = screen.getByRole('button', { name: 'AI case summary' });
    row.focus();
    await user.keyboard('{Enter}');
    const panel = screen.getByRole('complementary', { name: 'AI case summary' });
    expect(document.activeElement).toBe(within(panel).getByRole('heading', { name: 'AI case summary' }));
    expect([...panel.querySelectorAll('dl > div')].map((fact) => [...fact.children].map((part) => part.textContent))).toEqual([
      ['Actor', 'Sam Synthetic'], ['Role', 'Investigator'], ['Action code', 'ai.case-summary.closed'], ['Investigation', 'CASE-1'], ['Source', 'demo · read-only'], ['Resource', 'Saved view saved'], ['Model reference', 'model-a'], ['Tokens in / out', '1,248 / 186'], ['Element count', '1,200'], ['Status', 'partial'],
    ]);
    expect(within(panel).getByText('No prompt, query text or summary text is stored.')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'AI case summary' })).toBeNull();
    expect(document.activeElement).toBe(row);
    await user.click(row.closest('tr')?.querySelector('td') as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Close event' }));
    expect(screen.queryByRole('complementary', { name: 'AI case summary' })).toBeNull();
  });

  it('says that details are unavailable, and closes the event with the next page', async () => {
    const { user } = show((filters) => ok(answer({ nextCursor: filters.cursor === undefined ? 'two' : null, items: [event({ details: [], detailsUnavailable: true })] })));
    await table();
    await user.click(screen.getByRole('button', { name: 'AI case summary' }));
    expect(screen.getByText('Details unavailable')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('button', { name: 'Previous' });
    expect(screen.queryByText('Details unavailable')).toBeNull();
  });
});
