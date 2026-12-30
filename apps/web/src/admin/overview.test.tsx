import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_SOURCES_LIMIT } from '@neburyx/contracts';
import type { AdminSourcesResponse, MeResponse, SourcesResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiResult } from '../api/client.js';
import { ShellDataProvider, createShellData } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { KeyBindingsProvider } from '../workspace/key-binding-registry.js';
import { PageFrame } from '../shell/page-shell.js';
import { builtInKeyBindings, clientWith, me, renderApp, source } from '../test-utils.js';
import { Overview } from './overview.js';

const sampleLimits = { maxPage: 30, defaultPage: 15, maxHops: 3, timeoutMs: 2500, pathResultsCap: 15, userConcurrency: 2, sourceConcurrency: 32, queueWaitMs: 2000, breakerFailures: 5, breakerWindowMs: 60_000, breakerCooldownMs: 30_000, requestsPerMinute: 120, heavyOpThreshold: 500, maxValueBytes: 1024, rankedReadMaxNeighbors: 100000 };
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
    expect(screen.getByRole('link', { name: 'View sources' }).getAttribute('href')).toBe('/admin/sources');
  });

  it('keeps the other links and puts Sources once, after Overview in Administration', async () => {
    const user = userEvent.setup();
    renderApp('/sources', clientWith({ me: admin, sources: [source('demo')] }));
    const sidebar = within(screen.getByRole('complementary'));
    const group = await sidebar.findByRole('navigation', { name: 'Administration' });
    expect(sidebar.getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Investigations', 'Assistant', 'Patterns', 'Overview', 'Sources']);
    expect(within(group).getByRole('link', { name: 'Sources' }).getAttribute('href')).toBe('/admin/sources');
    screen.getByRole('link', { name: 'Patterns' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(entry());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(await overview());
    await user.click(screen.getByRole('link', { name: 'View sources' }));
    expect(await screen.findByRole('heading', { name: 'Sources', level: 1 })).toBeTruthy();
  });
});

type AdministrativeReply = ApiResult<AdminSourcesResponse>;
const sampleItem = (id: string) => ({
  ...source(id),
  limits: sampleLimits,
  connection: { host: id + '.demo.test', port: 7687, tls: 'required' as const },
  users: 11,
  identity: 'service-principal' as const,
  secretReference: 'DATA_REF',
  lastCheck: null,
});
const list = (...ids: string[]): AdministrativeReply => ({ ok: true, value: { items: ids.map(sampleItem), nextCursor: null } });
function openAdminPage(initial = two) {
  const requests: Array<(reply: AdministrativeReply) => void> = [];
  let as = initial;
  const ordinary: string[] = [];
  const client = {
    ...clientWith({ me: initial }),
    getMe: async () => ({ ok: true as const, value: as }),
    getSources: async () => {
      ordinary.push('ordinary');
      return { ok: true as const, value: { items: as.sources.map(({ sourceId }) => source(sourceId)), nextCursor: null } };
    },
    getAdminSources: () => new Promise<AdministrativeReply>((resolve) => requests.push(resolve)),
  };
  const { router } = renderApp('/admin/sources', client);
  return {
    requests,
    ordinary,
    router,
    usePerson: (who: MeResponse) => { as = who; },
    answer: async (reply: AdministrativeReply) => {
      await act(async () => {
        const resolve = requests.shift();
        if (resolve === undefined) throw new Error('expected a pending source list');
        resolve(reply);
      });
    },
    refresh: () => userEvent.setup().click(screen.getByRole('button', { name: 'Refresh sources' })),
  };
}

describe('Sources refresh', () => {
  it('follows the Overview selection onto its granted page without opening a different inspector', async () => {
    const first = Array.from({ length: ADMIN_SOURCES_LIMIT }, (_, i) => 'graph-' + String(i).padStart(3, '0'));
    const wanted = 'target';
    const person = me({ ...one, sources: [...first, wanted].flatMap((sourceId) => one.sources.map((grant) => ({ ...grant, sourceId }))) });
    const pages: (string | undefined)[] = [];
    renderApp('/admin', {
      ...clientWith({ me: person, sources: [source(wanted, { state: 'unavailable', stateReason: 'The source did not answer.' })] }),
      getAdminSources: async (cursor) => {
        pages.push(cursor);
        if (cursor === undefined) return { ok: true, value: { items: first.map(sampleItem), nextCursor: 'second' } };
        expect(screen.queryByText(/graph-000.demo.test/)).toBeNull();
        return list(wanted);
      },
    });
    await userEvent.setup().click(await screen.findByRole('link', { name: /View source · Source target/ }));
    expect(await screen.findByText(/target.demo.test/)).toBeTruthy();
    expect(pages).toEqual([undefined, 'second']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Source target' }));
  });

  // SessionWatch conceals the old document before it leaves. The test router stays in that document.
  afterEach(() => { document.body.hidden = false; });

  it('clears the selected source and its facts while permission is checked, even on retry', async () => {
    const app = openAdminPage();
    await screen.findByText('Loading sources…');
    await app.answer(list('demo', 'another'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Source another' }));
    expect(screen.getByText(/another.demo.test/)).toBeTruthy();
    app.usePerson(one);
    await app.refresh();
    expect(document.body.textContent).not.toContain('another.demo.test');
    await app.answer({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    await userEvent.setup().click(screen.getByRole('button', { name: /try again/i }));
    expect(document.body.textContent).not.toContain('another.demo.test');
    await app.answer(list('demo'));
    expect(screen.getByText(/demo.demo.test/)).toBeTruthy();
    expect(app.router.state.location.state).toBeNull();
  });

  it('keeps the page available when the last grant is taken without an ordinary read or stale details', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer(list('demo'));
    const before = app.ordinary.length;
    app.usePerson(me({ identityMode: 'user_based', sources: [] }));
    await app.refresh();
    expect(await screen.findByText('No sources granted')).toBeTruthy();
    expect(app.ordinary).toHaveLength(before);
    expect(app.requests).toHaveLength(0);
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.body.textContent).not.toContain('demo.demo.test');
  });

  it('ignores a delayed answer after a change of person, even with the same grant', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    const current = me({ ...one, principal: { ...one.principal, id: '0198c0de-0000-7000-8000-00000000001e' } });
    app.usePerson(current);
    await app.refresh();
    await app.answer(list('demo'));
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.body.textContent).not.toContain('demo.demo.test');
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), alias: 'Current only', connection: null }], nextCursor: null } });
    expect(document.body.textContent).toContain('Current only');
    expect(document.body.hidden).toBe(true);
    expect(document.body.textContent).not.toContain('demo.demo.test');
  });

  it('ignores the late page after a role change', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    app.usePerson(me({ ...one, principal: { ...one.principal, role: 'viewer' } }));
    await app.refresh();
    await app.answer(list('demo'));
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.body.textContent).not.toContain('demo.demo.test');
  });

  it('never shows a refusal as an empty list or as a previous successful answer', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer(list('demo'));
    expect(screen.getByRole('region', { name: 'Source' }).textContent).toContain('Source demo');
    await app.refresh();
    await app.answer({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'Access denied', retryable: false, traceId: 't' } });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Source demo');
    expect(screen.queryByRole('button', { name: 'Refresh sources' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Administration' })).toBeNull();
    expect(app.requests).toHaveLength(0);
    expect(document.body.textContent).not.toContain('demo.demo.test');
    expect(screen.queryByText('No sources granted')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('removes an alias and the count from the shell when a fresher page loses the grant', async () => {
    const app = openAdminPage(two);
    await screen.findByText('Loading sources…');
    const line = screen.getByRole('region', { name: 'Source' });
    expect(line.textContent).toContain('2 sources');
    await app.answer(list('demo'));
    expect(line.textContent).not.toContain('2 sources');
    expect(line.textContent).toContain('Source demo');
    await app.refresh();
    await app.answer(list('another'));
    expect(document.body.textContent).not.toContain('Source demo');
  });

  it('checks the current role once after refusal and cannot replay the old alias', async () => {
    let meCalls = 0;
    let adminCalls = 0;
    const granted = { ...one, principal: { ...one.principal, role: 'viewer' as const } };
    renderApp('/admin/sources', {
      ...clientWith({ me: one, sources: [source('demo')] }),
      getMe: async () => ({ ok: true, value: ++meCalls === 1 ? one : granted }),
      getAdminSources: async () => {
        adminCalls++;
        return { ok: false, failure: { code: 'ACCESS_DENIED', message: 'Access denied', retryable: false, traceId: 'r' } };
      },
    });
    await screen.findByRole('alert');
    expect(meCalls).toBe(2);
    expect(adminCalls).toBe(1);
    expect(screen.getByRole('complementary').textContent).not.toContain('Source demo');
    expect(screen.queryByRole('button', { name: 'Refresh sources' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Administration' })).toBeNull();
  });

  it('respects the rate limit after a new read', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer({ ok: false, failure: { code: 'RATE_LIMITED', message: 'Try again later.', traceId: 't', retryable: true, details: { retryAfterMs: 30_000 } } });
    expect(screen.getByRole('button', { name: /try again/i }).hasAttribute('disabled')).toBe(true);
  });
});

describe('Sources in Administration', () => {
  it('shows only granted rows and keeps the original workspace Sources destination', async () => {
    const user = userEvent.setup();
    const client = { ...clientWith({ me: one, sources: [source('demo')] }), getAdminSources: async () => ({ ok: true as const, value: { items: ['demo', 'revoked'].map((id) => ({ ...source(id), identity: 'service-principal' as const, limits: null, users: null, connection: null, secretReference: null, lastCheck: null })), nextCursor: null } }) };
    renderApp('/admin', client);
    await user.click(await screen.findByRole('link', { name: 'View sources' }));
    const list = await screen.findByRole('table');
    expect(within(list).getByText('Source demo')).toBeTruthy();
    expect(within(list).getByText('Connected')).toBeTruthy();
    expect(within(list).queryByText('Source revoked')).toBeNull();
    expect(screen.getByRole('link', { name: 'Sources' }).getAttribute('href')).toBe('/admin/sources');
    await user.click(within(list).getByRole('button', { name: 'Source demo' }));
    expect(screen.getByRole('heading', { name: 'Source demo', level: 2 })).toBeTruthy();
    await user.click(screen.getByRole('link', { name: 'Open in Sources' }));
    expect(await screen.findByRole('heading', { name: 'Sources', level: 1 })).toBeTruthy();
  });

  it.each([
    ['writable', 'Login can write'],
    ['unknown', 'Read-only status unknown'],
    ['privileges-inspected', 'Read-only verified'],
  ] as const)('keeps the service identity separate from a %s privilege result', async (verification, verdict) => {
    const item = { ...sampleItem('demo'), lastCheck: { at: '2026-01-31T14:00:00.000Z', version: '5.26.1', outcome: 'warn' as const, verification } };
    renderApp('/admin/sources', { ...clientWith({ me: one }), getAdminSources: async () => ({ ok: true, value: { items: [item], nextCursor: null } }) });
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Service principal')).toBeTruthy();
    expect(table.textContent).not.toMatch(/read-only/i);
    expect(screen.getByRole('region', { name: 'Source demo' }).textContent).toContain(verdict);
  });

  it('selects by keyboard and keeps each verified result with its own connection', async () => {
    const user = userEvent.setup();
    const rows = ['demo', 'another'].map((id) => ({
      ...source(id),
      users: id === 'demo' ? null : 0,
      limits: sampleLimits,
      identity: 'service-principal' as const,
      secretReference: id === 'demo' ? 'GRAPH_PASSWORD' : 'SECOND_PASSWORD',
      connection: { host: id + '.example.test', port: 7687, tls: 'required' as const },
      lastCheck: id === 'demo' ? { at: '2027-01-31T14:00:00.000Z', version: '5.26.1', outcome: 'pass' as const, verification: 'privileges-inspected' as const } : null,
    }));
    renderApp('/admin/sources', { ...clientWith({ me: two }), getAdminSources: async () => ({ ok: true, value: { items: rows, nextCursor: null } }) });
    const card = await screen.findByRole('region', { name: 'Source demo' });
    expect(card.textContent).toContain('Privileges inspected');
    expect(card.textContent).toContain('demo.example.test:7687');
    const next = screen.getByRole('button', { name: 'Source another' });
    next.focus();
    await user.keyboard('{Enter}');
    const detail = screen.getByRole('region', { name: 'Source another' });
    expect(detail.textContent).toContain('Read-only status unknown');
    expect(detail.textContent).toContain('another.example.test:7687');
    expect(detail.textContent).not.toContain('GRAPH_PASSWORD');
    expect(detail.textContent).toContain('Page 30');
    expect(detail.textContent).toContain('2.5 s');
    expect(detail.textContent).toContain('3 hops');
    expect(detail.textContent).toContain('500');
    expect(document.querySelector('.admin-source-list')?.textContent).toContain('Page 30');
    expect(detail.textContent).not.toContain('Privileges inspected');
    expect(next.getAttribute('aria-pressed')).toBe('true');
    const list = within(screen.getByRole('table'));
    expect(list.getByText('0')).toBeTruthy();
    expect(list.getByText('Unknown')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /apply|save|test connection|edit limits/i })).toBeNull();
    expect(document.activeElement).toBe(next);
  });

  it('shows an empty list to an Administrator with no grants', async () => {
    renderApp('/admin/sources', clientWith({ me: me({ identityMode: 'user_based', sources: [] }) }));
    expect(await screen.findByText('No sources granted')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sources' }).getAttribute('aria-current')).toBe('page');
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
    expect(go.getAttribute('href')).toBe('/admin/sources');
    await userEvent.setup().click(go);
    expect(await screen.findByRole('heading', { name: 'Sources', level: 1 })).toBeTruthy();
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
