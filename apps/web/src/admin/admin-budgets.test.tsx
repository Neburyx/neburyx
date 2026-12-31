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
const row = (label: string) => screen.getByText(label, { exact: false, selector: 'label' }).closest('.budget-limit') as HTMLElement;
const field = (label: string) => screen.getByRole<HTMLInputElement>('textbox', { name: label });

describe('the Query budgets page', () => {
  it('shows every limit in a field with its unit, ceilings and origin', async () => {
    open();
    await screen.findByText('Request timeout', { exact: false, selector: 'label' });
    expect(screen.getByRole('heading', { level: 1, name: 'Query budgets' })).toBe(document.activeElement);
    const shown = (label: string) => [field(label).value, row(label).textContent];
    expect(shown('Neighbors per expansion page')).toEqual(['30', 'Neighbors per expansion pageProduct ceiling 50 · Source ceiling 30Configuration file']);
    expect(shown('Max hops for paths')).toEqual(['3', 'Max hops for pathsProduct ceiling 4Product default']);
    expect(shown('Request timeout')).toEqual(['8', 'Request timeoutProduct ceiling 10 s · Source ceiling 8 sConfiguration files']);
    expect(shown('Path results cap')).toEqual(['5', 'Path results capProduct ceiling 25Product default']);
    expect(shown('Concurrent reads per user')).toEqual(['2', 'Concurrent reads per userProduct ceiling 8 · per source, per userProduct default']);
    expect(shown('Concurrent reads per source')).toEqual(['32', 'Concurrent reads per sourceProduct ceiling 256 · all users togetherProduct default']);
    expect(shown('Wait for a read slot')).toEqual(['2', 'Wait for a read slotProduct ceiling 5 s · then "source busy, retry"Product defaults']);
    expect(shown('Heavy-operation warning threshold')).toEqual(['100000', 'Heavy-operation warning thresholdCeiling 100,000, set in the configuration file · matches before a read asks to be confirmedConfiguration file']);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
    expect(screen.getByText('Limits can be lowered or raised up to the product ceiling. A change applies to new requests only and is recorded in the audit log.')).toBeTruthy();
    expect(screen.getByText('No change has been saved.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Query budgets' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Synthetic data')).toBeTruthy();
  });

  it('says of the threshold that the configuration file can raise the default', async () => {
    open(admin, async (id) => ({ ok: true, value: { sourceId: id, version: 0, history: none, limits: limits.map((limit) => (limit.key === 'heavyOpThreshold' ? { ...limit, value: 500, origin: 'default' as const, productCeiling: 500, mappingCeiling: null } : limit)) } }));
    await screen.findByText('Request timeout', { exact: false, selector: 'label' });
    expect(row('Heavy-operation warning threshold').textContent).toContain('Ceiling 500, the default; the configuration file can raise it');
  });

  const written = (version: number) => ({ ok: true as const, value: { sourceId: 'demo', version } });
  const save = () => screen.getByRole('button', { name: 'Save changes' });
  const type = async (label: string, text: string) => {
    await userEvent.clear(field(label));
    if (text !== '') await userEvent.type(field(label), text);
  };
  function openToSave(put: ApiClient['putAdminLimits'], read: ApiClient['getAdminLimits'] = async (id) => answer(id)) {
    const client = { ...clientWith({ me: two, sources: [source('demo'), source('other')] }), getAdminLimits: read, putAdminLimits: put };
    return renderApp({ pathname: '/admin/query-budgets' }, client);
  }
  const loaded = () => screen.findByText('Request timeout', { exact: false, selector: 'label' });

  it('saves only the changed limits, in stored units, against the version that was open, and shows what is read after', async () => {
    let version = 0;
    const put = vi.fn<ApiClient['putAdminLimits']>(async () => written((version = 1)));
    const read: ApiClient['getAdminLimits'] = async (id) =>
      version === 0 ? answer(id) : { ok: true, value: { sourceId: id, version, history: { items: [saved(1, 8000, 3250)], nextCursor: null }, limits: limits.map((limit) => (limit.key === 'timeoutMs' ? { ...limit, value: 3250, origin: 'saved' as const } : limit)) } };
    openToSave(put, read);
    await loaded();
    await type('Request timeout', '3.25');
    await type('Max hops for paths', '3');
    expect(row('Request timeout').textContent).toContain('Your unsaved value · was 8 s');
    expect(row('Max hops for paths').textContent).not.toContain('unsaved');
    await userEvent.click(save());
    await screen.findByText('Saved', { selector: '[role="status"]' });
    expect(put.mock.calls.map(([body]) => body)).toEqual([{ sourceId: 'demo', limits: { timeoutMs: 3250 }, expectedVersion: 0 }]);
    await waitFor(() => expect(row('Request timeout').textContent).toContain('Saved limits'));
    expect(field('Request timeout').value).toBe('3.25');
    expect(row('Request timeout').textContent).not.toContain('unsaved');
    expect(lines()).toHaveLength(1);
  });

  it.each([
    ['Neighbors per expansion page', '31', 'Enter a whole number from 1 to 30.'],
    ['Neighbors per expansion page', '0', 'Enter a whole number from 1 to 30.'],
    ['Max hops for paths', '2.5', 'Enter a whole number from 1 to 4.'],
    ['Max hops for paths', '', 'Enter a whole number from 1 to 4.'],
    ['Request timeout', '8.001', 'Enter seconds from 0.001 to 8.'],
    ['Request timeout', '1.0005', 'Enter seconds from 0.001 to 8.'],
    ['Heavy-operation warning threshold', '100001', 'Enter a whole number from 1 to 100,000.'],
    ['Concurrent reads per source', '1', 'Per user cannot be more than per source (1).'],
  ])('sends nothing while %s is %j, and says why at the limit', async (label, text, message) => {
    const put = vi.fn<ApiClient['putAdminLimits']>(async () => written(1));
    openToSave(put);
    await loaded();
    await type(label, text);
    expect(screen.getByText(message)).toBeTruthy();
    await userEvent.click(save());
    expect(put).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');
  });

  it('sends nothing when nothing differs, and Discard puts the values in force back', async () => {
    const put = vi.fn<ApiClient['putAdminLimits']>(async () => written(1));
    openToSave(put);
    await loaded();
    await userEvent.click(save());
    await type('Max hops for paths', '2');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(field('Max hops for paths').value).toBe('3');
    expect(row('Max hops for paths').textContent).not.toContain('unsaved');
    await userEvent.click(save());
    expect(put).not.toHaveBeenCalled();
  });

  it('keeps what was typed for each source while another one is looked at', async () => {
    openToSave(vi.fn());
    await loaded();
    await type('Max hops for paths', '2');
    const picker = () => screen.getByRole('combobox', { name: 'Limits for' });
    await userEvent.selectOptions(picker(), 'other');
    await loaded();
    expect(field('Max hops for paths').value).toBe('3');
    await userEvent.selectOptions(picker(), 'demo');
    await loaded();
    expect(field('Max hops for paths').value).toBe('2');
  });

  it('sends one save for two presses, and keeps what was typed when it fails, with a retry', async () => {
    let settle: (result: Awaited<ReturnType<ApiClient['putAdminLimits']>>) => void = () => {};
    const put = vi.fn<ApiClient['putAdminLimits']>(() => new Promise((resolve) => (settle = resolve)));
    openToSave(put);
    await loaded();
    await type('Max hops for paths', '2');
    await userEvent.click(save());
    await userEvent.click(save());
    expect(put).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Saving…')).toBeTruthy();
    await act(async () => settle({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }));
    expect(screen.getByRole('alert').textContent).toMatch(/^Could not save the limits\. /);
    expect(field('Max hops for paths').value).toBe('2');
    await userEvent.click(screen.getByRole('button', { name: 'Try again to save the limits' }));
    expect(put).toHaveBeenCalledTimes(2);
  });

  it.each(['ACCESS_DENIED', 'UNAUTHENTICATED'] as const)('removes every limit and source name when a save answers %s', async (code) => {
    openToSave(async () => ({ ok: false, failure: { code, message: 'refused', retryable: false, traceId: 't' } }));
    await loaded();
    await type('Max hops for paths', '2');
    await userEvent.click(save());
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.queryByText('Source demo')).toBeNull();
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
    await screen.findByText('Request timeout', { exact: false, selector: 'label' });
    expect(screen.getAllByRole('option').map((each) => each.textContent)).toEqual(['Source demo', 'Source other']);
    expect(read).toHaveBeenLastCalledWith('demo', expect.anything());
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Limits for' }), 'other');
    await waitFor(() => expect(read).toHaveBeenLastCalledWith('other', expect.anything()));
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Limits for' }));
  });

  it('opens on the source a link names, and on the first one for a source that is not granted', async () => {
    const read = vi.fn(async (id: string) => answer(id));
    open(two, read, { sourceId: 'other' });
    await screen.findByText('Request timeout', { exact: false, selector: 'label' });
    expect(read.mock.calls.map(([id]) => id)).toEqual(['other']);
  });

  it('never reads a source that is not granted', async () => {
    const read = vi.fn(async (id: string) => answer(id));
    open(two, read, { sourceId: 'hidden' });
    await screen.findByText('Request timeout', { exact: false, selector: 'label' });
    expect(read.mock.calls.map(([id]) => id)).toEqual(['demo']);
  });

  it('shows no limits of the earlier source while another one loads, and drops its late answer', async () => {
    const pending = new Map<string, (result: ApiResult<AdminLimitsResponse>) => void>();
    open(two, (id) => new Promise((resolve) => pending.set(id, resolve)));
    await waitFor(() => expect(pending.has('demo')).toBe(true));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Limits for' }), 'other');
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'label' })).toBeNull();
    await act(async () => pending.get('demo')?.(answer('demo')));
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'label' })).toBeNull();
    await act(async () => pending.get('other')?.(answer('other')));
    expect(screen.getByText('Request timeout', { exact: false, selector: 'label' })).toBeTruthy();
  });

  it('shows the failure with a retry that reads again', async () => {
    let fail = true;
    open(admin, async (id) => (fail ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : answer(id)));
    const retry = await screen.findByRole('button', { name: 'Try again to read the limits' });
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'label' })).toBeNull();
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByText('Request timeout', { exact: false, selector: 'label' })).toBeTruthy();
  });

  it.each(['ACCESS_DENIED', 'UNAUTHENTICATED'] as const)('removes every limit and source name after %s', async (code) => {
    const failure = { code, message: 'refused', retryable: false, traceId: 't' };
    open(two, async () => ({ ok: false, failure }));
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(screen.queryByText('Request timeout', { exact: false, selector: 'label' })).toBeNull();
    expect(screen.queryByText('Source demo')).toBeNull();
  });

  const two_pages = async (older: ApiResult<AdminLimitsResponse>, person: MeResponse = admin) => {
    const read = vi.fn(async (id: string, _signal?: AbortSignal, cursor?: string) => (cursor === undefined ? answer(id, { items: [saved(2, 6000, 8000)], nextCursor: 'older' }) : older));
    open(person, read);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    return read;
  };
  const failureOf = (code: 'NETWORK_UNAVAILABLE'): ApiResult<AdminLimitsResponse> => ({ ok: false, failure: { code } });
  const refusal = (code: 'ACCESS_DENIED' | 'UNAUTHENTICATED' | 'NOT_FOUND' | 'CURSOR_INVALIDATED'): ApiResult<AdminLimitsResponse> => ({ ok: false, failure: { code, message: 'refused', retryable: false, traceId: 't' } });

  it('moves focus to the first version Show older adds', async () => {
    await two_pages(answer('demo', { items: [saved(1, null, 6000)], nextCursor: null }));
    await waitFor(() => expect(lines()).toHaveLength(2));
    expect(document.activeElement?.textContent).toMatch(/^v1/);
  });

  it('keeps what was read when Show older fails, says so and retries', async () => {
    const read = await two_pages(failureOf('NETWORK_UNAVAILABLE'));
    const retry = await screen.findByRole('button', { name: 'Try again to read older changes' });
    expect(screen.getByRole('alert').textContent).toMatch(/^Showing the last answer\./);
    expect(lines()).toHaveLength(1);
    await userEvent.click(retry);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('says the history must be reloaded when its place is no longer good, and reads the newest again', async () => {
    const read = await two_pages(refusal('CURSOR_INVALIDATED'));
    const again = await screen.findByRole('button', { name: 'Reload history' });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    await userEvent.click(again);
    expect(await screen.findByRole('button', { name: 'Show older' })).toBeTruthy();
    expect(read.mock.calls.at(-1)?.[2]).toBeUndefined();
    expect(screen.queryByText('The history must be reloaded.')).toBeNull();
  });

  it.each(['ACCESS_DENIED', 'UNAUTHENTICATED'] as const)('removes the history read before when Show older answers %s', async (code) => {
    await two_pages(refusal(code), two);
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(lines()).toEqual([]);
    expect(screen.queryByText('Source demo')).toBeNull();
  });

  it('takes a source that is gone out of the picker and keeps the others', async () => {
    const read = vi.fn(async (id: string) => (id === 'demo' ? refusal('NOT_FOUND') : answer(id)));
    open(two, read);
    await screen.findByText('A source is no longer available to you.');
    await screen.findByText('Request timeout', { exact: false, selector: 'label' });
    expect(screen.getAllByRole('option').map((each) => each.textContent)).toEqual(['Source other']);
    expect(screen.queryByText('Source demo')).toBeNull();
    expect(read.mock.calls.map(([id]) => id)).toEqual(['demo', 'other']);
  });

  it('says no source is granted when the last one is gone', async () => {
    open(admin, async () => refusal('NOT_FOUND'));
    expect(await screen.findByText('No sources granted')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('drops a source that is gone from the rest of the app too, by reading the person and their sources again', async () => {
    let reads = 0;
    const client = clientWith({ me: two });
    const getSources: ApiClient['getSources'] = async () => ({ ok: true, value: { items: (reads++ === 0 ? ['demo', 'other'] : ['other']).map((id) => source(id)), nextCursor: null } });
    renderApp({ pathname: '/admin/query-budgets' }, { ...client, getSources, getAdminLimits: async (id) => (id === 'demo' ? refusal('NOT_FOUND') : answer(id)) });
    await screen.findByText('A source is no longer available to you.');
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    const sidebar = screen.getByRole('region', { name: 'Source' });
    await waitFor(() => expect(sidebar.textContent).toContain('Source other'));
    expect(document.body.textContent).not.toContain('Source demo');
  });

  it('moves focus to Reload history, then to the history heading once it is read again', async () => {
    await two_pages(refusal('CURSOR_INVALIDATED'));
    const again = await screen.findByRole('button', { name: 'Reload history' });
    expect(document.activeElement).toBe(again);
    await userEvent.click(again);
    await screen.findByRole('button', { name: 'Show older' });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Change history' }));
  });

  it('keeps the limits and history read before when reading them again fails, and says so', async () => {
    let reads = 0;
    open(admin, async (id, _signal, cursor) => {
      if (cursor !== undefined) return refusal('CURSOR_INVALIDATED');
      reads += 1;
      return reads === 1 ? answer(id, { items: [saved(2, 6000, 8000)], nextCursor: 'older' }) : failureOf('NETWORK_UNAVAILABLE');
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reload history' }));
    const retry = await screen.findByRole('button', { name: 'Try again to read the limits' });
    expect(screen.getByRole('alert').textContent).toMatch(/^Showing the last answer\./);
    expect(field('Request timeout').value).toBe('8');
    expect(lines()).toHaveLength(1);
    expect(retry).toBeTruthy();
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
