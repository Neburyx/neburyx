import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_SOURCES_LIMIT, SETTING_NAMES, actionName, type AdminAuditEvent } from '@neburyx/contracts';
import type { AdminOverviewResponse, AdminSourcesResponse, MeResponse, SourcesResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { ShellDataProvider, createShellData } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { KeyBindingsProvider } from '../workspace/key-binding-registry.js';
import { PageFrame } from '../shell/page-shell.js';
import { builtInKeyBindings, clientWith, me, renderApp, source, testReport } from '../test-utils.js';
import { lastTestOfReport } from '../sources/health-facts.js';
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
    expect(screen.getByText('All connected')).toBeTruthy();
  });

  it('keeps the other links and puts Sources once, after Overview in Administration', async () => {
    const user = userEvent.setup();
    renderApp('/sources', clientWith({ me: admin, sources: [source('demo')] }));
    const sidebar = within(screen.getByRole('complementary'));
    const group = await sidebar.findByRole('navigation', { name: 'Administration' });
    expect(sidebar.getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Investigations', 'Assistant', 'Patterns', 'Overview', 'Users and access', 'Sources', 'Query budgets', 'Audit log', 'AI and privacy']);
    expect(within(group).getByRole('link', { name: 'Sources' }).getAttribute('href')).toBe('/admin/sources');
    screen.getByRole('link', { name: 'Patterns' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(entry());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(await overview());
    await user.click(within(screen.getByRole('complementary')).getByRole('link', { name: 'Sources' }));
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
  const started: string[] = [];
  let end: (answer: Awaited<ReturnType<ApiClient['testSource']>>) => void = () => { throw new Error('not started'); };
  const ordinary: string[] = [];
  const client = {
    ...clientWith({ me: initial }),
    getMe: async () => ({ ok: true as const, value: as }),
    getSources: async () => {
      ordinary.push('ordinary');
      return { ok: true as const, value: { items: as.sources.map(({ sourceId }) => source(sourceId)), nextCursor: null } };
    },
    testSource: (id: string): ReturnType<ApiClient['testSource']> => {
      started.push(id);
      return new Promise((resolve) => { end = resolve; });
    },
    getAdminSources: () => new Promise<AdministrativeReply>((resolve) => requests.push(resolve)),
  };
  const { router } = renderApp('/admin/sources', client);
  return {
    requests,
    ordinary,
    started,
    reject: (failure: ApiFailure) => act(async () => end({ ok: false, failure })),
    finish: (id: string, at: string) => act(async () => end({ ok: true, value: testReport(id, { checkedAt: at }) })),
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
    await userEvent.setup().click(await screen.findByRole('link', { name: /(View source|Test connection) · Source target/ }));
    expect(await screen.findByText(/target.demo.test/)).toBeTruthy();
    expect(pages).toEqual([undefined, 'second']);
    const chosen = screen.getByRole('button', { name: 'Source target' });
    await waitFor(() => expect(document.activeElement).toBe(chosen));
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
  it('hides an old success while testing, then accepts only current stored UTC facts', async () => {
    const date = '2026-10-11T10:14:23.000Z';
    const older = { at: '2026-10-10T17:19:01.000Z', version: '5.26.3', outcome: 'pass' as const, verification: 'privileges-inspected' as const };
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), lastCheck: older }], nextCursor: null } });
    expect(screen.getByText('Read-only verified')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    expect(screen.queryByText('Read-only verified')).toBeNull();
    expect(screen.queryByText('Passed')).toBeNull();
    await app.finish('demo', date);
    expect(screen.queryByText('Read-only verified')).toBeNull();
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), lastCheck: older }], nextCursor: null } });
    expect(screen.queryByText('Read-only verified')).toBeNull();
    expect(screen.queryByText('Passed')).toBeNull();
    expect(screen.getAllByText('No current test')).toHaveLength(2);
  });

  it('keeps a late warning on its own row after selection changes and recovers a failed refresh with a GET', async () => {
    const app = openAdminPage(two);
    const user = userEvent.setup();
    await screen.findByText('Loading sources…');
    await app.answer(list('demo', 'another'));
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await user.click(screen.getByRole('button', { name: 'Source another' }));
    expect(screen.getByRole('button', { name: 'Test connection' }).getAttribute('aria-busy')).toBe('false');
    const date = '2026-10-12T15:00:00.000Z';
    await app.finish('demo', date);
    await app.answer({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    expect(screen.getByRole('alert').textContent).toContain('refresh');
    expect(document.body.textContent).not.toContain('demo.demo.test');
    await user.click(screen.getByRole('button', { name: /try again/i }));
    const lastCheck = { at: date, version: '5.26.31', outcome: 'warn' as const, verification: 'writable' as const };
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), lastCheck }, sampleItem('another')], nextCursor: null } });
    const active = screen.getByRole('region', { name: 'Source another' });
    expect(active.textContent).not.toContain('5.26.31');
    await user.click(screen.getByRole('button', { name: 'Source demo' }));
    const result = screen.getByRole('region', { name: 'Source demo' });
    expect(result.textContent).toContain('Warning');
    expect(result.textContent).toContain('Login can write');
    expect(app.started).toEqual(['demo']);
  });

  it('restarts an invalid page from the permitted list and never sends a second test', async () => {
    const app = openAdminPage(two);
    const user = userEvent.setup();
    await screen.findByText('Loading sources…');
    await app.answer({ ok: true, value: { items: [sampleItem('demo')], nextCursor: 'page-two' } });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await app.answer(list('another'));
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    app.usePerson(one);
    await app.finish('another', '2026-10-23T10:11:12.000Z');
    await app.answer({ ok: false, failure: { code: 'CURSOR_INVALIDATED', traceId: 't', message: 'Start again.', retryable: false } });
    expect(document.body.textContent).not.toContain('Source another');
    expect(screen.getByRole('complementary').textContent).not.toContain('2 sources');
    await user.click(screen.getByRole('button', { name: 'Start list again' }));
    await app.answer(list('demo'));
    expect(app.started).toEqual(['another']);
    expect(screen.getByRole('region', { name: 'Source demo' })).toBeTruthy();
  });

  it('waits for a deliberate test retry, handles busy and audit outages, and omits remote messages', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer(list('demo'));
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Test connection' });
    await user.click(button);
    await app.reject({ code: 'NETWORK_UNAVAILABLE' });
    expect(screen.getByRole('alert').textContent).toContain('may still finish');
    expect(button.getAttribute('aria-busy')).toBe('false');
    expect(app.started).toHaveLength(1);
    for (const code of ['SOURCE_BUSY', 'AUDIT_UNAVAILABLE'] as const) {
      await user.click(button);
      await app.reject({ code, message: 'private-marker.mapping', traceId: 'tr-demo', retryable: true });
      expect(screen.getByRole('alert').textContent).not.toContain('private-marker');
      expect(screen.getByRole('alert').textContent).toContain('tr-demo');
      expect(document.activeElement).toBe(button);
      expect(screen.queryByText('Passed')).toBeNull();
    }
    expect(app.started).toHaveLength(3);
    await user.click(button);
    await app.finish('demo', '2026-10-10T10:10:10.000Z');
    await app.answer(list('demo'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(app.started).toHaveLength(4);
  });

  it('refuses a late pending test after the last grant is removed and drops its selected inspector', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer(list('demo'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    app.usePerson(me({ identityMode: 'user_based', sources: [] }));
    await app.refresh();
    await screen.findByText('No sources granted');
    await app.finish('demo', '2026-10-10T10:10:10.000Z');
    expect(app.requests).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Source demo');
    expect(screen.queryByText('Passed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
  });

  it('removes shell details after a refused test and rechecks the role without replaying it', async () => {
    const app = openAdminPage(one);
    await screen.findByText('Loading sources…');
    await app.answer(list('demo'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    app.usePerson(me({ ...one, principal: { ...one.principal, role: 'viewer' } }));
    await app.reject({ code: 'ACCESS_DENIED', message: 'marker-never-displayed', retryable: false, traceId: 'tr-demo' });
    await screen.findByRole('alert');
    expect(document.body.textContent).not.toMatch(/Source demo|marker-never-displayed|demo.demo.test|Administrator/);
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
    expect(app.started).toHaveLength(1);
    expect(app.requests).toHaveLength(0);
  });

  it.each(['ACCESS_DENIED', 'NOT_FOUND'] as const)('recovers the zero-grant console when the POST first returns %s', async (code) => {
    const app = openAdminPage(one);
    const person = userEvent.setup();
    await screen.findByText('Loading sources…');
    await app.answer(list('demo'));
    await person.click(screen.getByRole('button', { name: 'Test connection' }));
    app.usePerson(me({ ...one, sources: [] }));
    await app.reject({ code, message: 'private-marker', traceId: 't', retryable: false });
    expect(await screen.findByText('No sources granted')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Administration' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/demo.demo.test|Source demo|private-marker|Test connection/);
    expect(app.started).toEqual(['demo']);
    expect(app.requests).toHaveLength(0);
    expect(app.ordinary).toHaveLength(1);
  });

  it.each(['ordinary first', 'admin first'])('keeps new source health across the shell when the lists arrive %s', async (order) => {
    const user = userEvent.setup();
    let adminReads = 0;
    let ordinaryReads = 0;
    let finishAdmin: (reply: AdministrativeReply) => void = () => { throw new Error('no admin read'); };
    let finishOrdinary: (reply: ApiResult<SourcesResponse>) => void = () => { throw new Error('no ordinary read'); };
    const { router } = renderApp('/admin/sources', {
      ...clientWith({ me: one }),
      getSources: () => ++ordinaryReads === 1
        ? Promise.resolve({ ok: true, value: { items: [source('demo')], nextCursor: null } })
        : new Promise((resolve) => { finishOrdinary = resolve; }),
      getAdminSources: () => ++adminReads === 1
        ? Promise.resolve(list('demo'))
        : new Promise((resolve) => { finishAdmin = resolve; }),
      testSource: async (sourceId) => ({ ok: true, value: testReport(sourceId, { outcome: 'fail', state: 'unavailable' }) }),
    });
    const shell = await screen.findByRole('region', { name: 'Source' });
    await user.click(await screen.findByRole('button', { name: 'Test connection' }));
    const down = { state: 'unavailable' as const, stateReason: 'The source did not answer.' };
    const publishAdmin = () => act(async () => finishAdmin({ ok: true, value: { items: [{ ...sampleItem('demo'), ...down }], nextCursor: null } }));
    const publishOrdinary = () => act(async () => finishOrdinary({ ok: true, value: { items: [source('demo', down)], nextCursor: null } }));
    if (order === 'ordinary first') {
      await publishOrdinary();
      await publishAdmin();
    } else {
      await publishAdmin();
      await publishOrdinary();
    }
    expect(shell.textContent).toMatch(/unavailable/i);
    await act(async () => { await router.navigate('/admin'); });
    expect(within(await screen.findByRole('region', { name: 'Needs attention' })).getByText('Source demo')).toBeTruthy();
    await act(async () => { await router.navigate('/'); });
    expect((await screen.findByRole('region', { name: 'Source health' })).textContent).toContain('Unavailable');
    expect(ordinaryReads).toBe(2);
    expect(adminReads).toBe(2);
  });

  it('will not restore a withdrawn alias or count from a late ordinary source refresh', async () => {
    let ordinary = 0;
    let admin = 0;
    let finish: (reply: ApiResult<SourcesResponse>) => void = () => { throw new Error('no ordinary read'); };
    const initial = [source('demo'), source('another')];
    const { router } = renderApp('/admin/sources', {
      ...clientWith({ me: two }),
      getSources: () => ++ordinary === 1
        ? Promise.resolve({ ok: true, value: { items: initial, nextCursor: null } })
        : new Promise((resolve) => { finish = resolve; }),
      getAdminSources: async () => ++admin > 1 ? list('demo') : list('demo', 'another'),
      testSource: async (id) => ({ ok: true, value: testReport(id) }),
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Source another' })).toBeNull());
    await act(async () => finish({ ok: true, value: { items: initial, nextCursor: null } }));
    expect(document.body.textContent).not.toMatch(/2 sources|Source another/);
    await act(async () => { await router.navigate('/'); });
    expect(document.body.textContent).not.toContain('Source another');
  });

  it('carries the previous UTC baseline from ordinary Sources to Administration after uncertainty', async () => {
    const item = sampleItem('demo');
    const checkedAt = '2026-10-19T11:30:00.000Z';
    const old = { at: checkedAt, version: '5.26.3', outcome: 'pass' as const, verification: 'privileges-inspected' as const };
    let lastCheck = { ...old, at: checkedAt };
    const attempts: string[] = [];
    const { router } = renderApp('/sources', {
      ...clientWith({ me: one, sources: [source('demo', { lastTestAt: checkedAt, lastTest: { ...lastTestOfReport(testReport('demo')), checkedAt } })] }),
      getAdminSources: async () => ({ ok: true, value: { items: [{ ...item, lastCheck }], nextCursor: null } }),
      testSource: async (id) => { attempts.push(id); return { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }; },
    });
    const person = userEvent.setup();
    await person.click(await screen.findByRole('button', { name: 'Test source' }));
    await screen.findByRole('alert');
    await act(async () => { await router.navigate('/admin/sources'); });
    await screen.findByRole('button', { name: 'Test connection' });
    expect(screen.queryByText('Read-only verified')).toBeNull();
    lastCheck = { ...old, at: '2026-10-19T11:35:00.000Z' };
    await person.click(screen.getByRole('button', { name: 'Refresh sources' }));
    expect(await screen.findByText('Read-only verified')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('could belong to another test');
    expect(attempts).toEqual(['demo']);
  });

  it('shows a newer stored check after contact is lost without claiming it answered the POST', async () => {
    const app = openAdminPage(one);
    const user = userEvent.setup();
    await screen.findByText('Loading sources…');
    const old = { at: '2026-10-19T11:30:00.000Z', version: '5.26.3', outcome: 'pass' as const, verification: 'privileges-inspected' as const };
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), lastCheck: old }], nextCursor: null } });
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await app.reject({ code: 'NETWORK_UNAVAILABLE' });
    await app.refresh();
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), lastCheck: old }], nextCursor: null } });
    expect(screen.queryByText('Read-only verified')).toBeNull();
    await app.refresh();
    const later = { at: '2026-10-19T11:31:00.000Z', version: null, outcome: 'fail' as const, verification: 'unknown' as const };
    await app.answer({ ok: true, value: { items: [{ ...sampleItem('demo'), lastCheck: later }], nextCursor: null } });
    expect(screen.getByRole('region', { name: 'Source demo' }).textContent).toContain('Failed');
    expect(screen.getByRole('alert').textContent).toContain('stored');
    expect(app.started).toEqual(['demo']);
  });

  it('tests the selected source once by keyboard and keeps its result on the refreshed row', async () => {
    const starts: string[] = [];
    const reads: Array<string | undefined> = [];
    let finish: (result: Awaited<ReturnType<ApiClient['testSource']>>) => void = () => { throw new Error('not started'); };
    const at = '2026-10-23T12:00:00.000Z';
    renderApp('/admin/sources', {
      ...clientWith({ me: two, sources: [source('demo'), source('another')] }),
      getAdminSources: async (cursor) => {
        reads.push(cursor);
        const check = { at, version: '5.26.32', outcome: 'pass' as const, verification: 'privileges-inspected' as const };
        const another = { ...sampleItem('another'), lastCheck: reads.length === 1 ? null : check };
        return { ok: true, value: { items: [sampleItem('demo'), another], nextCursor: null } };
      },
      testSource: (id) => {
        starts.push(id);
        return new Promise((resolve) => { finish = resolve; });
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Source another' }));
    const action = screen.getByRole('button', { name: 'Test connection' });
    action.focus();
    expect(starts).toEqual([]);
    await user.keyboard('{Enter}{Enter}');
    expect(action.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('table').textContent).toContain('Testing');
    expect(starts).toEqual(['another']);
    await act(async () => finish({ ok: true, value: testReport('another', { checkedAt: at }) }));
    expect((await screen.findByRole('region', { name: 'Source another' })).textContent).toContain('Passed');
    expect(document.activeElement).toBe(action);
    expect(screen.getByRole('table').querySelector('time')?.dateTime).toBe(at);
    expect(reads).toEqual([undefined, undefined]);
  });

  it('withholds the action when no permitted mapping is served', async () => {
    const row = { ...sampleItem('demo'), mappingSummary: null, identity: null };
    renderApp('/admin/sources', { ...clientWith({ me: one }), getAdminSources: async () => ({ ok: true, value: { items: [row], nextCursor: null } }) });
    await screen.findByRole('region', { name: 'Source demo' });
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
  });

  it('shows only granted rows and keeps the original workspace Sources destination', async () => {
    const user = userEvent.setup();
    const client = { ...clientWith({ me: one, sources: [source('demo')] }), getAdminSources: async () => ({ ok: true as const, value: { items: ['demo', 'revoked'].map((id) => ({ ...source(id), identity: 'service-principal' as const, limits: null, users: null, connection: null, secretReference: null, lastCheck: null })), nextCursor: null } }) };
    renderApp('/admin', client);
    await screen.findByText('All connected');
    await user.click(within(screen.getByRole('complementary')).getByRole('link', { name: 'Sources' }));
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
    expect(screen.queryByRole('button', { name: /apply|save|edit limits/i })).toBeNull();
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
    const go = notices.getByRole('link', { name: 'Test connection · Source demo' });
    expect(go.getAttribute('href')).toBe('/admin/sources');
    await userEvent.setup().click(go);
    expect(await screen.findByRole('heading', { name: 'Sources', level: 1 })).toBeTruthy();
  });

  it('shows an unknown and a degraded source by state, without reporting the reason of an unserved source', async () => {
    const hidden = source('demo', { state: 'unknown', stateReason: 'Do not name the mapping', mappingSummary: null });
    const degraded = source('another', { state: 'degraded', stateReason: 'The read took too long.' });
    renderApp('/admin', clientWith({ me: two, sources: [hidden, degraded] }));
    const notices = within(await attention());
    expect(card().getByText('1 of 2')).toBeTruthy();
    expect(card().getByText('Source another degraded')).toBeTruthy();
    expect(notices.getByRole('link', { name: 'View source · Source another' })).toBeTruthy();
    expect(notices.getByRole('link', { name: 'View source · Source demo' })).toBeTruthy();
    expect(notices.getByText('Unknown')).toBeTruthy();
    expect(notices.getByText('Degraded')).toBeTruthy();
    expect(notices.getByText('The read took too long.')).toBeTruthy();
    expect(screen.queryByText('Do not name the mapping')).toBeNull();
  });

  const inState = (id: string, state: 'connected' | 'degraded' | 'unavailable' | 'unknown') => source(id, { state, stateReason: state === 'connected' ? null : 'A stored reason.' });

  it.each([
    ['every source connected', ['connected', 'connected'], '2 of 2', 'All connected'],
    ['one unavailable', ['unavailable', 'connected'], '1 of 2', 'Source demo unavailable'],
    ['both unavailable', ['unavailable', 'unavailable'], '0 of 2', 'Source demo and 1 more unavailable'],
    ['one unavailable beside a degraded one', ['degraded', 'unavailable'], '1 of 2', 'Source another unavailable'],
    ['one degraded', ['degraded', 'connected'], '2 of 2', 'Source demo degraded'],
    ['both degraded', ['degraded', 'degraded'], '2 of 2', 'Source demo and 1 more degraded'],
    ['one not checked', ['connected', 'unknown'], '1 of 2', 'Source another not checked'],
  ] as const)('counts the sources that answer and names the worst one: %s', async (_name, [demo, another], number, line) => {
    renderApp('/admin', clientWith({ me: two, sources: [inState('demo', demo), inState('another', another)] }));
    await attention();
    expect(card().getByText(number)).toBeTruthy();
    expect(card().getByText(line)).toBeTruthy();
    expect(card().queryByRole('link')).toBeNull();
  });

  it('lists what is unavailable before what is degraded and what was not checked', async () => {
    renderApp('/admin', clientWith({ me: two, sources: [inState('another', 'unknown'), inState('demo', 'unavailable')] }));
    expect(within(await attention()).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Source demo', 'Source another']);
  });

  it('draws the panel for an Administrator with no grant', async () => {
    renderApp('/admin', clientWith({ me: me({ ...one, sources: [] }) }));
    expect(within(await attention()).getByText('No sources to watch.')).toBeTruthy();
    expect(card().getByText('0')).toBeTruthy();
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
    const client: ApiClient = { ...clientWith({ me: two }), getAdminOverview: async () => ({ ok: true, value: numbers() }), getMe: async () => ({ ok: true as const, value: who }), getSources: async (): Promise<ApiResult<SourcesResponse>> => online ? { ok: true, value: { items: [source('another'), unavailable], nextCursor: null } } : { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } };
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

const card = (name: string) => within(screen.getByRole('region', { name }));

const numbers = (over: Partial<AdminOverviewResponse> = {}): AdminOverviewResponse => ({ users: { total: 3, active: 2 }, readsToday: 0, denied: { count: 0, last: null }, recentChanges: [], emergencySignIns: { newest: null, months: [] }, ...over });

const change = (action: string, over: Partial<AdminAuditEvent> = {}): AdminAuditEvent => ({
  id: `0198c0de-0000-7000-8000-${String(action.length).padStart(12, '0')}`,
  at: '2026-03-02T09:12:41.000000Z',
  actor: { id: '0198c0de-0000-7000-8000-00000000000a', name: 'Avery Quinn' },
  role: 'administrator',
  action,
  result: 'success',
  caseRef: null,
  source: null,
  resource: null,
  details: [],
  detailsUnavailable: false,
  ...over,
});

describe('the recent changes', () => {
  const answering = (value: AdminOverviewResponse): ApiClient => ({ ...clientWith({ me: one, sources: [source('demo')] }), getAdminOverview: async () => ({ ok: true, value }) });
  const panel = () => screen.findByRole('region', { name: 'Recent changes' });
  const demo = { id: 'demo', name: 'demo' };
  const jordan = { type: 'user', ref: 'u1', name: 'Jordan Pike' };
  const setting = { type: 'setting', ref: 'features.ask' };
  const detail = (field: AdminAuditEvent['details'][number]['field'], value: string | number) => ({ field, value });

  const invite = { type: 'user_invite', ref: 'i1' };

  it.each<[string, Partial<AdminAuditEvent>, string]>([
    ['admin.settings.update', { resource: setting, details: [detail('settingBefore', 'on'), detail('settingAfter', 'off')] }, `Feature switch · ${SETTING_NAMES['features.ask']} · off`],
    ['admin.limits.update', { source: demo, details: [detail('limitsVersion', 3), detail('maxHops', '4 to 3')] }, 'Query budget · demo · max hops 4 → 3'],
    ['admin.limits.update', { source: demo, details: [detail('limitsVersion', 2), detail('timeoutMs', '8000 to 5000'), detail('queueWaitMs', 'none to 2000')] }, 'Query budget · demo · timeout 8 s → 5 s, slot wait 2 s'],
    ['admin.grants.update', { source: demo, resource: jordan, details: [detail('change', 'granted'), { field: 'viewSensitive', value: false }] }, 'Role grant · Jordan Pike · added demo'],
    ['admin.grants.update', { source: demo, resource: jordan, details: [detail('change', 'granted'), { field: 'viewSensitive', value: true }] }, 'Role grant · Jordan Pike · added demo with sensitive values'],
    // a sign-in and an acceptance are the person's own event, on themselves or on the link
    ['user.role.changed', { details: [detail('fromRole', 'viewer'), detail('toRole', 'investigator')] }, 'Role · Avery Quinn · viewer → investigator'],
    ['user.invite.redeem', { resource: invite }, 'Invitation · Avery Quinn · accepted'],
    ['user.invite', { resource: invite }, actionName('user.invite')],
    ['user.invite.revoke', { resource: invite }, actionName('user.invite.revoke')],
    ['user.password_reset', { resource: invite }, actionName('user.password_reset')],
    ['user.authenticator_reset', { resource: invite }, actionName('user.authenticator_reset')],
    ['user.disable', { resource: jordan }, 'Account · Jordan Pike · disabled'],
    ['user.enable', { resource: jordan }, 'Account · Jordan Pike · enabled'],
    ['user.investigations.transfer', { resource: jordan, details: [{ field: 'fromAccount', value: 'Jordan Pike' }, { field: 'toAccount', value: 'Riley Quinn' }] }, 'Account · Jordan Pike · investigations transferred to Riley Quinn'],
    ['user.break_glass.create', { resource: jordan }, 'Emergency account · Jordan Pike · created'],
    ['user.break_glass.replace', { resource: jordan }, 'Emergency account · Jordan Pike · replaced'],
    ['user.break_glass.unlock', { resource: jordan }, 'Emergency account · Jordan Pike · unlocked'],
    ['source.type_rules.record', { source: demo }, 'Type rules · demo · recorded'],
    ['source.rebind', { source: demo }, 'Source identity · demo · saved investigations moved'],
  ])('says what %s did and by whom, and opens it in the Audit log', async (action, over, sentence) => {
    show(answering(numbers({ recentChanges: [change(action, over)] })));
    await overview();
    const link = await within(await panel()).findByRole('link', { name: sentence });
    expect(link.getAttribute('href')).toBe(`/admin/audit?from=2026-03-02&to=2026-03-02&action=${action}&result=success`);
    expect(within(await panel()).getByText('Avery Quinn')).toBeDefined();
  });

  it('names the action alone where the details cannot be told', async () => {
    show(answering(numbers({ recentChanges: [change('admin.settings.update', { resource: setting, detailsUnavailable: true })] })));
    await overview();
    expect(await within(await panel()).findByRole('link', { name: actionName('admin.settings.update') })).toBeDefined();
  });

  it('gives the clock for a change of today, then Yesterday, then the day', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    show(answering(numbers({ recentChanges: [today, yesterday, '2026-03-02'].map((day, index) => change('user.invite', { id: `0198c0de-0000-7000-8000-00000000001${index}`, at: `${day}T00:05:00.000000Z` })) })));
    await overview();
    await within(await panel()).findAllByRole('listitem');
    expect([...(await panel()).querySelectorAll('time')].map((time) => time.textContent)).toEqual(['00:05 UTC', 'Yesterday', '2 Mar 2026']);
  });

  it('says there is no change only when the server read none', async () => {
    show(answering(numbers()));
    await overview();
    expect(await within(await panel()).findByText('No changes to show in the last 31 days')).toBeDefined();
    expect(within(await panel()).getByRole('link', { name: 'Open audit log' }).getAttribute('href')).toBe('/admin/audit');
  });

  it('says the changes could not be read, never that there are none', async () => {
    show(answering(numbers({ recentChanges: null })));
    await overview();
    expect(await within(await panel()).findByText('The changes could not be read.')).toBeDefined();
    expect(within(await panel()).queryByText(/No changes/)).toBeNull();
  });
});

describe('the emergency sign-in notice', () => {
  const answering = (value: AdminOverviewResponse, sources = [source('demo')]): ApiClient => ({ ...clientWith({ me: me({ ...one, sources: sources.length === 0 ? [] : one.sources }), sources }), getAdminOverview: async () => ({ ok: true, value }) });
  const panel = () => screen.findByRole('region', { name: 'Needs attention' });
  const newest = { at: '2026-03-02T09:12:41.000000Z', clientAddress: '192.0.2.7' };
  const address = (from: string, to: string) => `/admin/audit?from=${from}&to=${to}&action=auth.break_glass.signin&result=success`;

  it.each([['a granted source', [source('demo')]], ['no granted source', []]])('gives time and address and opens that day in the Audit log, with %s', async (_name, sources) => {
    show(answering(numbers({ emergencySignIns: { newest, months: [] } }), sources));
    await overview();
    const notice = within(await panel());
    expect(await notice.findByText('Break-glass sign-in')).toBeDefined();
    expect((await panel()).textContent).toContain('2 Mar 2026 09:12 UTC · from 192.0.2.7');
    expect(notice.getByRole('link', { name: 'Open audit log · Break-glass sign-in' }).getAttribute('href')).toBe(address('2026-03-02', '2026-03-02'));
    expect(notice.queryByText(/Months with one/)).toBeNull();
  });

  it('offers no list for a single month, and opens that whole month so that every sign-in of it is listed', async () => {
    show(answering(numbers({ emergencySignIns: { newest, months: ['2026-03'] } })));
    await overview();
    expect((await within(await panel()).findByRole('link', { name: 'Open audit log · Break-glass sign-in' })).getAttribute('href')).toBe(address('2026-03-01', '2026-03-31'));
    expect(within(await panel()).queryByText(/Months with one/)).toBeNull();
  });

  it('offers every month that holds one, each as a whole month of the Audit log', async () => {
    show(answering(numbers({ emergencySignIns: { newest, months: ['2026-03', '2025-02'] } })));
    await overview();
    expect((await within(await panel()).findByRole('link', { name: 'Mar 2026' })).getAttribute('href')).toBe(address('2026-03-01', '2026-03-31'));
    expect(within(await panel()).getByRole('link', { name: 'Feb 2025' }).getAttribute('href')).toBe(address('2025-02-01', '2025-02-28'));
  });

  it('says nothing of them where there is none', async () => {
    show(answering(numbers()));
    await overview();
    expect(await within(await panel()).findByText('All listed sources are connected.')).toBeDefined();
    expect(within(await panel()).queryByText(/Break-glass|emergency/)).toBeNull();
  });

  it('says they could not be checked when they could not be read', async () => {
    show(answering(numbers({ emergencySignIns: null })));
    await overview();
    expect(await within(await panel()).findByText('The emergency sign-ins could not be checked.')).toBeDefined();
  });
});

describe('the numbers of the server', () => {
  const answering = (value: AdminOverviewResponse): ApiClient => ({ ...clientWith({ me: one, sources: [source('demo')] }), getAdminOverview: async () => ({ ok: true, value }) });

  it('shows the accounts and how many were active in the last 30 days', async () => {
    show(answering(numbers({ users: { total: 1400, active: 12 } })));
    await overview();
    expect(await card('Users').findByText('1,400')).toBeDefined();
    expect(card('Users').getByText('12 active in the last 30 days')).toBeDefined();
  });

  it('says Unavailable, never 0, for a part the server could not read', async () => {
    show(answering(numbers({ users: null })));
    await overview();
    expect(await card('Users').findByText('Unavailable')).toBeDefined();
    expect(card('Users').queryByText('0')).toBeNull();
    expect(card('Sources').getByText('1 of 1')).toBeDefined();
  });

  it('shows the requests that read today and the refusals of the last day with the newest', async () => {
    show(answering(numbers({ readsToday: 1284, denied: { count: 6, last: { role: 'viewer', action: 'export.create', at: '2026-03-02T09:12:41.000000Z' } } })));
    await overview();
    expect(await card('Reads today').findByText('1,284')).toBeDefined();
    expect(card('Access denied · 24 h').getByText('6')).toBeDefined();
    expect(card('Access denied · 24 h').getByText(/^Last:/).textContent).toBe('Last: Viewer · Exported evidence · 09:12 UTC');
  });

  it('shows no newest refusal where there is none, and says so of a person with no role', async () => {
    show(answering(numbers()));
    await overview();
    expect(await card('Access denied · 24 h').findByText('0')).toBeDefined();
    expect(card('Access denied · 24 h').queryByText(/Last:/)).toBeNull();
  });

  it('names no role where the refused person had none', async () => {
    show(answering(numbers({ denied: { count: 1, last: { role: null, action: 'access.denied', at: '2026-03-02T23:59:00.000000Z' } } })));
    await overview();
    expect((await card('Access denied · 24 h').findByText(/^Last:/)).textContent).toContain('Last: No role ·');
  });

  it('says Unavailable for a count that could not be read', async () => {
    show(answering(numbers({ readsToday: null, denied: null })));
    await overview();
    expect(await card('Reads today').findByText('Unavailable')).toBeDefined();
    expect(card('Access denied · 24 h').getByText('Unavailable')).toBeDefined();
    expect(card('Users').getByText('3')).toBeDefined();
  });

  it('keeps the source card and offers another try when the overview could not be read', async () => {
    let reads = 0;
    show({ ...clientWith({ me: one, sources: [source('demo')] }), getAdminOverview: async () => (++reads === 1 ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : { ok: true, value: numbers() }) });
    await overview();
    expect(await card('Users').findByText('Unavailable')).toBeDefined();
    expect(card('Sources').getByText('1 of 1')).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Try again to read the overview' }));
    expect(await card('Users').findByText('2 active in the last 30 days')).toBeDefined();
  });
});
