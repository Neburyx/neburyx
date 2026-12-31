import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AdminLimit, AdminLimitsResponse, MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const limits: AdminLimit[] = [
  { key: 'maxPage', value: 30, origin: 'mapping', productCeiling: 50, mappingCeiling: 30 },
  { key: 'maxHops', value: 3, origin: 'default', productCeiling: 4, mappingCeiling: null },
  { key: 'timeoutMs', value: 8000, origin: 'mapping', productCeiling: 10_000, mappingCeiling: 8000 },
  { key: 'pathResultsCap', value: 5, origin: 'default', productCeiling: 25, mappingCeiling: null },
  { key: 'userConcurrency', value: 2, origin: 'default', productCeiling: 8, mappingCeiling: null },
  { key: 'sourceConcurrency', value: 32, origin: 'default', productCeiling: 256, mappingCeiling: null },
  { key: 'queueWaitMs', value: 2000, origin: 'default', productCeiling: 5000, mappingCeiling: null },
  { key: 'heavyOpThreshold', value: 100_000, origin: 'mapping', productCeiling: null, mappingCeiling: 100_000 },
];
const granted = me({ identityMode: 'user_based' }).sources.map((grant) => ({ ...grant, sourceId: 'demo' }));
const admin = me({ identityMode: 'user_based', sources: granted });
const two = me({ ...admin, sources: [...granted, ...granted.map((grant) => ({ ...grant, sourceId: 'other' }))] });
const none: AdminLimitsResponse['history'] = { items: [], nextCursor: null };
const answer = (sourceId: string, history = none): ApiResult<AdminLimitsResponse> => ({ ok: true, value: { sourceId, version: history.items[0]?.version ?? 0, limits, history } });
const saved = (version: number, from: number | null, to: number) => ({ version, updatedBy: `Person ${version}`, updatedAt: '2026-01-05T10:24:00.000Z', changes: [{ key: 'timeoutMs' as const, from, to }] });
const lines = () => [...document.querySelectorAll('.budget-version')].map((line) => line.textContent);

function open(person: MeResponse = admin, getAdminLimits: ApiClient['getAdminLimits'] = async (id) => answer(id), state?: unknown) {
  const client = { ...clientWith({ me: person, sources: [source('demo'), source('other'), source('hidden')] }), getAdminLimits };
  return renderApp({ pathname: '/admin/query-budgets', state }, client);
}
const row = (label: string) => screen.getByText(label, { exact: false, selector: 'dt' }).parentElement as HTMLElement;

describe('the Query budgets page', () => {
  it('shows every limit as text with its ceilings and origin, and offers no editing', async () => {
    open();
    await screen.findByText('Request timeout', { exact: false, selector: 'dt' });
    expect(screen.getByRole('heading', { level: 1, name: 'Query budgets' })).toBe(document.activeElement);
    expect(row('Neighbors per expansion page').textContent).toBe('Neighbors per expansion pageProduct ceiling 50 · Source ceiling 3030Configuration file');
    expect(row('Max hops for paths').textContent).toBe('Max hops for pathsProduct ceiling 43Product default');
    expect(row('Request timeout').textContent).toBe('Request timeoutProduct ceiling 10 s · Source ceiling 8 s8 sConfiguration file');
    expect(row('Path results cap').textContent).toBe('Path results capProduct ceiling 255Product default');
    expect(row('Concurrent reads per user').textContent).toBe('Concurrent reads per userProduct ceiling 8 · per source, per user2Product default');
    expect(row('Concurrent reads per source').textContent).toBe('Concurrent reads per sourceProduct ceiling 256 · all users together32Product default');
    expect(row('Wait for a read slot').textContent).toBe('Wait for a read slotProduct ceiling 5 s · then "source busy, retry"2 sProduct default');
    expect(row('Heavy-operation warning threshold').textContent).toBe('Heavy-operation warning thresholdSource ceiling 100,000 · matches before a read asks to be confirmed100,000Configuration file');
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(document.querySelector('.budget-card')?.textContent).not.toMatch(/save|discard|edit|change|lowered|raised/i);
    expect(screen.getByText('No change has been saved.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Query budgets' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Synthetic data')).toBeTruthy();
  });

  it('lists the saved versions newest first, old to new, and reads the older ones on request', async () => {
    const read = vi.fn(async (id: string, _signal?: AbortSignal, cursor?: string) =>
      answer(id, cursor === undefined ? { items: [saved(3, 8000, 5000), { ...saved(2, 6000, 8000), updatedBy: null }], nextCursor: 'older' } : { items: [saved(1, null, 6000)], nextCursor: null }),
    );
    open(admin, read);
    await screen.findByRole('heading', { name: 'Change history' });
    expect(lines()).toEqual(['v3Timeout 8 s → 5 sPerson 3 · 5 Jan 20265 Jan 2026, 10:24 UTC', 'v2Timeout 6 s → 8 sA removed account · 5 Jan 20265 Jan 2026, 10:24 UTC']);
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await waitFor(() => expect(lines()).toHaveLength(3));
    expect(lines()[2]).toBe('v1First saved versionTimeout 6 sPerson 1 · 5 Jan 20265 Jan 2026, 10:24 UTC');
    expect(read).toHaveBeenLastCalledWith('demo', expect.anything(), 'older');
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });

  it('shows a save of today by its time and an older one by its date, with the whole UTC time on each', async () => {
    const today = `${new Date().toISOString().slice(0, 10)}T00:05:00.000Z`;
    open(admin, async (id) => answer(id, { items: [{ ...saved(2, 6000, 8000), updatedAt: today }, saved(1, null, 6000)], nextCursor: null }));
    await screen.findByRole('heading', { name: 'Change history' });
    const [newest, older] = [...document.querySelectorAll('.budget-version time')];
    expect(newest?.querySelector('[aria-hidden]')?.textContent).toBe('today 00:05 UTC');
    expect(older?.querySelector('[aria-hidden]')?.textContent).toBe('5 Jan 2026');
    expect(older?.getAttribute('title')).toBe('5 Jan 2026, 10:24 UTC');
    expect(older?.querySelector('.visually-hidden')?.textContent).toBe('5 Jan 2026, 10:24 UTC');
  });

  it('lists only the granted sources and reads the one asked for', async () => {
    const read = vi.fn(async (id: string) => answer(id));
    open(two, read);
    await screen.findByText('Request timeout', { exact: false, selector: 'dt' });
    expect(screen.getAllByRole('option').map((each) => each.textContent)).toEqual(['Source demo', 'Source other']);
    expect(read).toHaveBeenLastCalledWith('demo', expect.anything());
    const picker = screen.getByRole('combobox', { name: 'Limits for' });
    await userEvent.selectOptions(picker, 'other');
    await waitFor(() => expect(read).toHaveBeenLastCalledWith('other', expect.anything()));
    expect(document.activeElement).toBe(picker);
  });

  it('opens on the source a link names, and on the first one for a source that is not granted', async () => {
    const read = vi.fn(async (id: string) => answer(id));
    open(two, read, { sourceId: 'other' });
    await screen.findByText('Request timeout', { exact: false, selector: 'dt' });
    expect(read.mock.calls.map(([id]) => id)).toEqual(['other']);
  });

  it('never reads a source that is not granted', async () => {
    const read = vi.fn(async (id: string) => answer(id));
    open(two, read, { sourceId: 'hidden' });
    await screen.findByText('Request timeout', { exact: false, selector: 'dt' });
    expect(read.mock.calls.map(([id]) => id)).toEqual(['demo']);
  });

  it('shows no limits of the earlier source while another one loads, and drops its late answer', async () => {
    const pending = new Map<string, (result: ApiResult<AdminLimitsResponse>) => void>();
    open(two, (id) => new Promise((resolve) => pending.set(id, resolve)));
    await waitFor(() => expect(pending.has('demo')).toBe(true));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Limits for' }), 'other');
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'dt' })).toBeNull();
    await act(async () => pending.get('demo')?.(answer('demo')));
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'dt' })).toBeNull();
    await act(async () => pending.get('other')?.(answer('other')));
    expect(screen.getByText('Request timeout', { exact: false, selector: 'dt' })).toBeTruthy();
  });

  it('shows the failure with a retry that reads again', async () => {
    let fail = true;
    open(admin, async (id) => (fail ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : answer(id)));
    const retry = await screen.findByRole('button', { name: 'Try again to read the limits' });
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'dt' })).toBeNull();
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByText('Request timeout', { exact: false, selector: 'dt' })).toBeTruthy();
  });

  it.each(['ACCESS_DENIED', 'UNAUTHENTICATED'] as const)('removes every limit and source name after %s', async (code) => {
    const failure = { code, message: 'refused', retryable: false, traceId: 't' };
    open(two, async () => ({ ok: false, failure }));
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'dt' })).toBeNull();
    expect(screen.queryByText('Source demo')).toBeNull();
  });

  it('says when no source is granted and reads none', async () => {
    const read = vi.fn(async (id: string) => answer(id));
    open(me({ identityMode: 'user_based', sources: [] }), read);
    expect(await screen.findByText('No sources granted')).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['viewer', 'investigator'] as const)('is not there for a %s', async (role) => {
    const read = vi.fn(async (id: string) => answer(id));
    open(me({ ...admin, principal: { ...admin.principal, role } }), read);
    await screen.findByRole('heading', { name: 'Page not found' });
    expect(screen.queryByRole('link', { name: 'Query budgets' })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
