import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf } from '../investigations/test-data.js';
import { me, renderApp, source } from '../test-utils.js';
import { pagedClient, rowsOf, signedInClient, viewsOf } from './page-fixtures.js';

const VIEWER: MeResponse['capabilities'] = ['explore'];
const INVESTIGATOR: MeResponse['capabilities'] = ['explore', 'save', 'export', 'ai'];
const signedIn = (client: ApiClient, capabilities: MeResponse['capabilities']): ApiClient => ({ ...client, getMe: async () => ({ ok: true, value: me({ capabilities }) }) });
const menuRows = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((row) => [row.textContent, row.getAttribute('aria-disabled')]);

describe('the Investigations page of a person who can save nothing', () => {
  it('opens from the row menu and offers no change there', async () => {
    const { client } = pagedClient(rowsOf(1), []);
    const view = renderApp('/investigations', signedIn(client, VIEWER));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Case 1/ }));
    expect(document.querySelector('.investigations-list-footnote')?.textContent).toContain('A named view is a saved copy of exploration state.');
    expect(menuRows()).toEqual([['Open', null], ['Rename', 'true'], ['Close', 'true'], ['Archive', 'true'], ['Delete', 'true']]);
    for (const name of ['Rename', 'Close', 'Archive', 'Delete']) await user.click(screen.getByRole('menuitem', { name }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Open' }));
    await waitFor(() => expect(view.router.state.location.pathname).toMatch(/^\/explore\//));
  });

  it('offers no Restore of a deleted investigation', async () => {
    const rows = rowsOf(1, () => ({ deletedAt: '2026-11-01T10:00:00.000Z', purgeAfter: '2026-12-01T10:00:00.000Z' }));
    const { client } = pagedClient(rows);
    renderApp('/investigations?deleted=1', signedIn(client, VIEWER));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Restore/ })).toHaveProperty('disabled', true));
  });

  it('offers neither Open nor Delete of a saved view', async () => {
    const { client } = pagedClient(rowsOf(1), viewsOf(2));
    renderApp('/investigations?tab=views', signedIn(client, VIEWER));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await waitFor(() => expect(screen.getByRole('button', { name: /Open “View 1”/ })).toHaveProperty('disabled', true));
    for (const button of screen.getAllByRole('button', { name: /^(Open|Delete) “View/ })) expect(button).toHaveProperty('disabled', true);
  });

  it.each(['tab', 'link'] as const)('says by %s that evidence packs are not for the role, and reads no list of them', async (way) => {
    const { client } = pagedClient(rowsOf(1), []);
    let listed = 0;
    const counting: ApiClient = { ...signedIn(client, VIEWER), listEvidencePacks: async (page, signal) => {
      listed += 1;
      return client.listEvidencePacks(page, signal);
    } };
    renderApp(way === 'link' ? '/investigations?tab=evidence' : '/investigations', counting);
    const tab = await screen.findByRole('tab', { name: 'Evidence packs · not available' });
    if (way === 'tab') await userEvent.setup().click(tab);
    expect(await screen.findByText('Evidence packs are not available to your role')).toBeDefined();
    expect(screen.getByText('Viewers cannot create or open evidence packs. An administrator can change your role.')).toBeDefined();
    expect(screen.getByText('You can still explore investigations. Saving and exporting are not available to Viewers.')).toBeDefined();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: /Download|Open/ })).toBeNull();
    expect(listed).toBe(0);
  });

  it('keeps the evidence packs tab for a person who can save', async () => {
    const { client } = pagedClient(rowsOf(1), []);
    renderApp('/investigations?tab=evidence', signedIn(client, INVESTIGATOR));
    await screen.findByRole('tabpanel');
    expect(screen.queryByText('Evidence packs are not available to your role')).toBeNull();
  });

  it('leaves the lists as they were for a person who can save', async () => {
    const { client } = pagedClient(rowsOf(1), viewsOf(2));
    renderApp('/investigations?tab=views', signedIn(client, INVESTIGATOR));
    for (const button of await screen.findAllByRole('button', { name: /^(Open|Delete) “View/ })) expect(button).toHaveProperty('disabled', false);
  });
});

describe('the Investigations page of a signed-in viewer with no investigation', () => {
  it('says that a viewer cannot start one, with no button, and that evidence packs are not available', async () => {
    const { client } = signedInClient([], {}, 'viewer');
    renderApp('/investigations', client);
    await waitFor(() => expect(document.querySelector('.investigations-nothing')?.textContent).toBe('No investigations yetViewers can explore, but cannot start an investigation.'));
    expect(screen.queryByRole('link', { name: 'Go to Home' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Filter investigations' })).toBeNull();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Investigations (0)', 'Saved views (0)', 'Evidence packs · not available']);
    expect(document.querySelector('.investigations-list-footnote')).not.toBeNull();
  });

  it('asks an administrator for access, for a viewer whose last grant was removed', async () => {
    const person = me({ identityMode: 'user_based', edition: 'enterprise', capabilities: ['explore'] });
    const principal = { ...person.principal, role: 'viewer' as const };
    let reads = 0;
    const { client } = signedInClient([], { getMe: async () => ({ ok: true, value: { ...person, principal, sources: (reads += 1) === 1 ? person.sources : [] } }) }, 'viewer');
    renderApp('/investigations', client);
    await waitFor(() => expect(document.querySelector('.investigations-nothing')?.textContent).toBe('No source is granted to youAn investigation opens on a granted source. Ask an administrator for access.'));
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Investigations (0)', 'Saved views (0)', 'Evidence packs · not available']);
  });
});

describe('a saved view asked for on the way to an investigation', () => {
  const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: nodeOf('source-a', 'kind-a', 'A-1') };

  it('is not offered to a person who can save nothing, and nothing is restored', async () => {
    const restored: unknown[] = [];
    const { client } = knowing([A], {
      getMe: async () => ({ ok: true, value: me({ capabilities: VIEWER }) }),
      getSources: async () => ({ ok: true, value: { items: [source('source-a')], nextCursor: null } }),
      restoreView: async (...args) => {
        restored.push(args);
        return { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } };
      },
    });
    renderApp({ pathname: `/explore/${INVESTIGATION_A}`, state: { restoreView: { id: 'view-1', name: 'View 1' } } }, client);
    await screen.findByText('Your changes are not saved.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(restored).toEqual([]);
  });
});
