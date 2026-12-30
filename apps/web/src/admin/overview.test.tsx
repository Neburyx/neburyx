import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { MeResponse, SourcesResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiResult } from '../api/client.js';
import { ShellDataProvider, createShellData } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { KeyBindingsProvider } from '../workspace/key-binding-registry.js';
import { PageFrame } from '../shell/page-shell.js';
import { builtInKeyBindings, clientWith, me, renderApp, source } from '../test-utils.js';
import { Overview } from './overview.js';

const admin = me({ identityMode: 'user_based' });
const one = me({ identityMode: 'user_based', sources: admin.sources.map((grant) => ({ ...grant, sourceId: 'demo' })) });
const two = me({ ...one, sources: [...one.sources, ...one.sources.map((grant) => ({ ...grant, sourceId: 'another' }))] });

function show(client: ApiClient) {
  const shell = createShellData(client);
  const state = createClientState();
  state.bindSource('demo');
  render(
    <MemoryRouter initialEntries={['/admin']}>
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>
          <ShellDataProvider store={shell}>
            <KeyBindingsProvider registry={builtInKeyBindings()}>
              <PageFrame>
                <Overview />
              </PageFrame>
            </KeyBindingsProvider>
          </ShellDataProvider>
        </ClientStateProvider>
      </ApiClientProvider>
    </MemoryRouter>,
  );
  return shell;
}

const overview = () => screen.findByRole('heading', { name: 'Overview', level: 1 });
const entry = () => screen.queryByRole('link', { name: 'Overview' });

describe('the Administration entry', () => {
  it.each([me(), ...(['viewer', 'investigator', null] as const).map((role) => me({ identityMode: 'sso', principal: { ...admin.principal, role } }))])('keeps the page and its link out in $identityMode mode with $principal.role', async (person) => {
    renderApp('/admin', clientWith({ me: person, sources: [source('demo')] }));
    await screen.findByRole('heading', { name: person.principal.role === null ? 'Signed in · no role' : 'Page not found' });
    expect(entry()).toBeNull();
    expect(screen.queryByText('Administration')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
    if (person.principal.role !== null) expect(screen.getByRole('link', { name: 'Sources' })).toBeTruthy();
  });

  it('withholds the page and its link while checking the role again, after an error and after demotion', async () => {
    const pending: Array<(reply: ApiResult<MeResponse>) => void> = [];
    const client = { ...clientWith({ me: admin, sources: [source('demo')] }), getMe: () => new Promise<ApiResult<MeResponse>>((resolve) => pending.push(resolve)) };
    const shell = show(client);
    const answer = async (result: ApiResult<MeResponse>) => act(async () => pending.shift()?.(result));
    const hidden = () => {
      expect(entry()).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
    };
    hidden();
    await answer({ ok: true, value: admin });
    expect(await overview()).toBeTruthy();
    act(() => shell.getState().reloadMe());
    hidden();
    await answer({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    hidden();
    act(() => shell.getState().reloadMe());
    await answer({ ok: true, value: admin });
    expect(await overview()).toBeTruthy();
    act(() => shell.getState().reloadMe());
    await answer({ ok: true, value: me({ identityMode: 'user_based', principal: { ...admin.principal, role: 'viewer' } }) });
    hidden();
  });

  it.each([admin, me({ identityMode: 'sso' }), me({ identityMode: 'sso', principal: { ...admin.principal, localAccount: true } })])('admits the current Administrator at the address in $identityMode', async (person) => {
    renderApp('/admin', clientWith({ me: person, sources: [source('demo')] }));
    expect(await overview()).toBeTruthy();
    expect(entry()?.getAttribute('aria-current')).toBe('page');
    expect(await screen.findByText('1 of 1')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View sources' }).getAttribute('href')).toBe('/sources');
  });

  it('keeps the other links and puts Sources once, after Overview in Administration', async () => {
    const user = userEvent.setup();
    renderApp('/sources', clientWith({ me: admin, sources: [source('demo')] }));
    const sidebar = within(screen.getByRole('complementary'));
    const group = await sidebar.findByRole('navigation', { name: 'Administration' });
    expect(sidebar.getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Investigations', 'Assistant', 'Patterns', 'Overview', 'Sources']);
    expect(within(group).getByRole('link', { name: 'Sources' }).getAttribute('aria-current')).toBe('page');
    screen.getByRole('link', { name: 'Patterns' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(entry());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(await overview());
    await user.click(screen.getByRole('link', { name: 'View sources' }));
    expect(await screen.findByRole('heading', { name: 'Sources', level: 1 })).toBeTruthy();
  });
});

describe('the health of the sources this person can use', () => {
  const attention = () => screen.findByRole('region', { name: 'Needs attention' });
  const card = () => within(screen.getByRole('region', { name: 'Sources' }));
  const unavailable = source('demo', { state: 'unavailable', stateReason: 'The source did not answer.' });

  it('says what needs attention and gives a path to the permitted sources', async () => {
    renderApp('/admin', clientWith({ me: two, sources: [source('another'), unavailable] }));
    const notices = within(await attention());
    expect(notices.getByText('Source demo')).toBeTruthy();
    expect(notices.getByText('Unavailable')).toBeTruthy();
    expect(notices.getByText('The source did not answer.')).toBeTruthy();
    expect(notices.queryByText('Source another')).toBeNull();
    expect(card().getByText('1 of 2')).toBeTruthy();
    const go = notices.getByRole('link', { name: 'View source · Source demo' });
    expect(go.getAttribute('href')).toBe('/sources');
    await userEvent.setup().click(go);
    expect(await screen.findByRole('region', { name: 'Source demo health' })).toBeTruthy();
  });

  it('shows an unknown and a degraded source by state, without reporting the reason of an unserved source', async () => {
    const hidden = source('demo', { state: 'unknown', stateReason: 'Do not name the mapping', mappingSummary: null });
    const degraded = source('another', { state: 'degraded', stateReason: 'The read took too long.' });
    renderApp('/admin', clientWith({ me: two, sources: [hidden, degraded] }));
    const notices = within(await attention());
    expect(card().getByText('0 of 2')).toBeTruthy();
    expect(notices.getByText('Unknown')).toBeTruthy();
    expect(notices.getByText('Degraded')).toBeTruthy();
    expect(notices.getByText('The read took too long.')).toBeTruthy();
    expect(screen.queryByText('Do not name the mapping')).toBeNull();
  });

  it('keeps an unreturned source unknown and shows no issue for a connected source', async () => {
    renderApp('/admin', clientWith({ me: two, sources: [source('another')] }));
    await overview();
    expect(card().getByText('1 of 1')).toBeTruthy();
    expect(within(await attention()).getByText('All listed sources are connected.')).toBeTruthy();
    expect(screen.queryByText('Source demo')).toBeNull();
  });

  it('marks an empty permitted answer without suggesting a failed read', async () => {
    renderApp('/admin', clientWith({ me: one, sources: [] }));
    await overview();
    expect(card().getByText('No sources listed')).toBeTruthy();
    expect(card().queryByRole('alert')).toBeNull();
  });

  it('keeps only current grants after a failed refresh and removes the revoked name from the entire shell', async () => {
    let who = two;
    let online = true;
    const client: ApiClient = { ...clientWith({ me: two }), getMe: async () => ({ ok: true as const, value: who }), getSources: async (): Promise<ApiResult<SourcesResponse>> => online ? { ok: true, value: { items: [source('another'), unavailable], nextCursor: null } } : { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } };
    const shell = show(client);
    expect(within(await attention()).getByText('Source demo')).toBeTruthy();
    who = me({ ...one, sources: two.sources.slice(1) });
    online = false;

    await act(async () => shell.getState().reload());
    expect(document.body.textContent).not.toContain('Source demo');
    expect(screen.queryByText('Unavailable')).toBeNull();
    expect(document.body.textContent).not.toContain('2 sources');
    expect(screen.getByText('1 of 1')).toBeTruthy();
    expect(screen.getByText(/Last known/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Source' }).textContent).toContain('Source another');
  });

  it('drops the heading alias and badge when the Administrator loses the role and the selected source', async () => {
    let who = two;
    const client = { ...clientWith({ me: two, sources: [source('demo'), source('another', { synthetic: false })] }), getMe: async () => ({ ok: true as const, value: who }) };
    const shell = show(client);
    await overview();
    expect(card().getByText('2 of 2')).toBeTruthy();
    who = me({ ...one, sources: two.sources.slice(1), principal: { ...one.principal, role: 'viewer' } });
    await act(async () => shell.getState().reloadMe());
    await screen.findByRole('heading', { name: 'Page not found' });
    expect(document.body.textContent).not.toContain('Source demo');
    expect(screen.queryByText('Synthetic data')).toBeNull();
  });

  it('does not use a delayed answer for an earlier Administrator with the same source ID', async () => {
    const pending: Array<(result: ApiResult<SourcesResponse>) => void> = [];
    let who = one;
    const client = { ...clientWith({ me: one }), getMe: async () => ({ ok: true as const, value: who }), getSources: () => new Promise<ApiResult<SourcesResponse>>((resolve) => pending.push(resolve)) };
    const shell = show(client);
    await overview();
    who = me({ ...one, principal: { ...one.principal, id: '0198c0de-0000-7000-8000-00000000000e' } });
    await act(async () => shell.getState().reloadMe());
    await act(async () => pending.shift()?.({ ok: true, value: { items: [unavailable], nextCursor: null } }));
    expect(document.body.textContent).not.toContain('Source demo');
    expect(document.body.textContent).not.toContain('0 of 1');
  });

  it('clears a previous source answer when the API refuses access', async () => {
    const pending: Array<(result: ApiResult<SourcesResponse>) => void> = [];
    const client = { ...clientWith({ me: one }), getSources: () => new Promise<ApiResult<SourcesResponse>>((resolve) => pending.push(resolve)) };
    const shell = show(client);
    const answer = async (result: ApiResult<SourcesResponse>) => act(async () => pending.shift()?.(result));
    await answer({ ok: true, value: { items: [unavailable], nextCursor: null } });
    await attention();
    act(() => shell.getState().reloadSources());
    await answer({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'Access denied', retryable: false, traceId: 't' } });
    expect(document.body.textContent).not.toContain('Source demo');
    expect(card().getByRole('alert')).toBeTruthy();
    expect(card().queryByRole('button')).toBeNull();

    act(() => shell.getState().reloadSources());
    expect(document.body.textContent).not.toContain('Source demo');
    await answer({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    expect(document.body.textContent).not.toContain('Source demo');
    await userEvent.setup().click(card().getByRole('button'));
    await answer({ ok: true, value: { items: [source('demo')], nextCursor: null } });
    expect(card().getByText('1 of 1')).toBeTruthy();
    expect(document.body.textContent).toContain('Source demo');
  });

  it('respects the wait before a retry after rate limiting', async () => {
    const client = { ...clientWith({ me: one }), getSources: async (): Promise<ApiResult<SourcesResponse>> => ({ ok: false, failure: { code: 'RATE_LIMITED', message: 'Try again later.', traceId: 't', retryable: true, details: { retryAfterMs: 30_000 } } }) };
    renderApp('/admin', client);
    await overview();
    const retry = card().getByRole('button');
    expect(retry.hasAttribute('disabled')).toBe(true);
    expect(card().queryByText('0')).toBeNull();
  });

  it('distinguishes waiting, an error and a successful retry', async () => {
    const user = userEvent.setup();
    const pending: Array<(result: ApiResult<SourcesResponse>) => void> = [];
    const client = { ...clientWith({ me: one }), getSources: () => new Promise<ApiResult<SourcesResponse>>((resolve) => pending.push(resolve)) };
    renderApp('/admin', client);
    await overview();
    expect(card().getByRole('status').textContent).toBe('Loading sources…');
    await act(async () => pending.shift()?.({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }));
    expect(card().getByRole('alert')).toBeTruthy();
    expect(card().queryByText('0')).toBeNull();
    await user.click(card().getByRole('button', { name: /source/i }));
    expect(card().getByRole('status')).toBeTruthy();
    await act(async () => pending.shift()?.({ ok: true, value: { items: [source('demo')], nextCursor: null } }));
    expect(card().getByText('1 of 1')).toBeTruthy();
    expect(card().queryByRole('alert')).toBeNull();
  });
});
