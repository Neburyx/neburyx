import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminSetting, AdminSettingsResponse, SettingBlocker, SettingKey } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });
const setting = (key: SettingKey, reason: SettingBlocker | null = null): AdminSetting => ({ key, on: reason !== 'console' && reason !== 'deployment', available: reason === null, reason, origin: reason === 'deployment' ? 'deployment' : reason === 'console' ? 'console' : 'default', changeable: reason === null || reason === 'console', version: 1, saved: null });
const settings = (over: Partial<AdminSettingsResponse> = {}): AdminSettingsResponse => ({ items: [setting('features.ask'), setting('features.summary', 'deployment'), setting('features.assistant', 'console')], changes: [], retention: { days: 365, origin: 'default', saved: null, savedUnreadable: false }, ...over });
type Reply = ApiResult<AdminSettingsResponse>;
const ok = (value = settings()): Reply => ({ ok: true, value });
const failed = (code: 'NETWORK_UNAVAILABLE' | 'ACCESS_DENIED'): Reply => ({ ok: false, failure: code === 'NETWORK_UNAVAILABLE' ? { code } : { code, message: 'You do not have access.', retryable: false, traceId: 'synthetic' } });

function reading(replies: Reply[], person = admin) {
  let reads = 0;
  const client: ApiClient = { ...clientWith({ me: person, sources: [source('demo')] }), getAdminAiData: async () => ({ ok: true, value: { policy: null } }), getAdminSettings: async () => (reads++, replies.length > 1 ? (replies.shift() as Reply) : (replies[0] as Reply)) };
  return { client, reads: () => reads };
}

const toggle = (name: string) => screen.findByRole<HTMLInputElement>('switch', { name });

describe('the AI and privacy page', () => {
  it('shows each switch with its state and ties the reason of a locked one to it', async () => {
    renderApp('/admin/ai-privacy', reading([ok()]).client);
    const ask = await toggle('Ask');
    expect(ask.checked).toBe(true);
    expect(ask.disabled).toBe(false);
    const summary = await toggle('AI case summary');
    expect(summary.checked).toBe(false);
    expect(summary.getAttribute('aria-describedby')).toBe('features-summary-about features-summary-reason');
    expect(document.getElementById('features-summary-reason')?.textContent).toBe('Turned off in the deployment settings');
    expect((await toggle('Investigation assistant')).checked).toBe(false);
    expect(screen.getByText('Turned off here')).toBeTruthy();
    expect(screen.getByText('No changes yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'AI and privacy' }).getAttribute('aria-current')).toBe('page');
  });

  it.each([['no-provider', 'No model provider is configured'], ['not-configured', 'Not fully set up in the deployment settings']] as const)('says why a feature is unavailable: %s', async (reason, text) => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ items: [setting('features.ask', reason)] }))]).client);
    expect((await toggle('Ask')).checked).toBe(false);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('lists the latest changes with their author and time', async () => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ changes: [{ key: 'features.ask', version: 3, from: false, to: true, by: 'Avery Quinn', at: '2026-12-30T14:02:00.000Z' }] }))]).client);
    const change = (await screen.findByText('Ask: off → on')).closest('li') as HTMLElement;
    const row = change.closest('.change-row') as HTMLElement;
    expect(row.textContent).not.toContain('v3');
    expect(row.textContent).toContain('Avery Quinn');
    expect(row.querySelector('time')?.getAttribute('title')).toBe('30 Dec 2026, 14:02 UTC');
  });

  it('reads again after a failed first read', async () => {
    const { client } = reading([failed('NETWORK_UNAVAILABLE'), ok()]);
    renderApp('/admin/ai-privacy', client);
    await userEvent.click(await screen.findByRole('button', { name: 'Try again to read the settings' }));
    expect(await toggle('Ask')).toBeTruthy();
  });

  it('removes the page’s data when access is lost', async () => {
    renderApp('/admin/ai-privacy', reading([failed('ACCESS_DENIED')]).client);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Features' })).toBeNull();
  });

  it('asks for no setting for a person who is not an Administrator', async () => {
    const { client, reads } = reading([ok()], me({ identityMode: 'sso', principal: { ...admin.principal, role: 'viewer' } }));
    renderApp('/admin/ai-privacy', client);
    await screen.findByRole('heading', { name: 'Page not found' });
    await act(async () => undefined);
    expect(reads()).toBe(0);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'AI and privacy' })).toBeNull());
  });
});

type Written = Awaited<ReturnType<ApiClient['putAdminSetting']>>;
const on = (version: number, value = true): AdminSetting => ({ ...setting('features.ask', value ? null : 'console'), version, saved: version === 1 ? null : value });
const only = (item: AdminSetting): Reply => ok(settings({ items: [item] }));
const conflict: Written = { ok: false, failure: { code: 'CONFLICT', message: 'It changed.', retryable: false, traceId: 'synthetic' } };

function writing(reads: Reply[], writes: (Written | Promise<Written>)[]) {
  const sent: unknown[] = [];
  const read = reading(reads);
  const client: ApiClient = { ...read.client, putAdminSetting: async (key, body) => (sent.push({ key, ...body }), await (writes.shift() as Written | Promise<Written>)) };
  return { client, sent, reads: read.reads };
}

describe('a change on the AI and privacy page', () => {
  it('saves a pressed switch once, shows busy, then the new state and its history entry', async () => {
    let answer: (written: Written) => void = () => undefined;
    const changed = settings({ items: [on(2, false)], changes: [{ key: 'features.ask', version: 2, from: true, to: false, by: 'Avery Quinn', at: '2026-12-30T14:02:00.000Z' }] });
    const { client, sent } = writing([only(on(1)), ok(changed)], [new Promise<Written>((resolve) => (answer = resolve))]);
    renderApp('/admin/ai-privacy', client);
    const ask = await toggle('Ask');
    await userEvent.click(ask);
    await userEvent.click(ask);
    expect(ask.getAttribute('aria-busy')).toBe('true');
    expect(ask.checked).toBe(true);
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(sent).toEqual([{ key: 'features.ask', value: false, expectedVersion: 1 }]);
    await act(async () => answer({ ok: true, value: on(2, false) }));
    expect(await screen.findByText('Ask: on → off')).toBeTruthy();
    expect(ask.checked).toBe(false);
    expect(ask.getAttribute('aria-busy')).toBe('false');
    expect(document.activeElement).toBe(ask);
  });

  it.each([' ', '{Enter}'])('saves from the keyboard with %j', async (key) => {
    const { client, sent } = writing([only(on(1))], [{ ok: true, value: on(2, false) }]);
    renderApp('/admin/ai-privacy', client);
    (await toggle('Ask')).focus();
    await userEvent.keyboard(key);
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it('keeps a refused choice beside the newer value and saves it on the new version', async () => {
    const { client, sent } = writing([only(on(1)), only(on(3))], [conflict, { ok: true, value: on(4, false) }]);
    renderApp('/admin/ai-privacy', client);
    const ask = await toggle('Ask');
    await userEvent.click(ask);
    expect((await screen.findByRole('alert')).textContent).toContain('Changed elsewhere');
    expect(ask.checked).toBe(false);
    expect(screen.getByText('Your unsaved value · was on')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save changes' }).getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.queryByText('Changed elsewhere')).toBeNull());
    expect(document.activeElement).toBe(ask);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByText('Your unsaved value · was on')).toBeNull());
    expect(sent[1]).toEqual({ key: 'features.ask', value: false, expectedVersion: 3 });
    expect(ask.checked).toBe(false);
  });

  it('drops the mark when the newer value is the choice', async () => {
    const { client } = writing([only(on(1)), only(on(2, false))], [conflict]);
    renderApp('/admin/ai-privacy', client);
    const ask = await toggle('Ask');
    await userEvent.click(ask);
    await userEvent.click(await screen.findByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.queryByText(/Your unsaved value/)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(ask.checked).toBe(false);
  });

  it('discards a refused choice', async () => {
    const { client, sent } = writing([only(on(1))], [conflict]);
    renderApp('/admin/ai-privacy', client);
    const ask = await toggle('Ask');
    await userEvent.click(ask);
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(ask.checked).toBe(true);
    expect(screen.queryByText('Changed elsewhere')).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('shows the saved state with the failure of a save, and retries it', async () => {
    const { client, sent } = writing([only(on(1))], [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }, { ok: true, value: on(2, false) }]);
    renderApp('/admin/ai-privacy', client);
    const ask = await toggle('Ask');
    await userEvent.click(ask);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save the setting.');
    expect(ask.checked).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Try again to save the setting' }));
    await waitFor(() => expect(ask.checked).toBe(false));
    expect(sent).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('removes the page’s data when a save is refused for lost access', async () => {
    const { client } = writing([only(on(1))], [{ ok: false, failure: { code: 'ACCESS_DENIED', message: 'You do not have access.', retryable: false, traceId: 'synthetic' } }]);
    renderApp('/admin/ai-privacy', client);
    await userEvent.click(await toggle('Ask'));
    await waitFor(() => expect(screen.queryByRole('switch')).toBeNull());
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

it('reads the status of the AI features again after a save, so this window follows without a reload', async () => {
  let statusReads = 0;
  const { client } = writing([only(on(1))], [{ ok: true, value: on(2, false) }]);
  renderApp('/admin/ai-privacy', { ...client, getAiStatus: (signal) => (statusReads++, client.getAiStatus(signal)) });
  const ask = await toggle('Ask');
  const before = statusReads;
  await userEvent.click(ask);
  await waitFor(() => expect(statusReads).toBe(before + 1));
});

describe('the retention card', () => {
  const card = async (retention: AdminSettingsResponse['retention']) => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ retention }))]).client);
    return within(await screen.findByRole('region', { name: 'Retention' }));
  };

  it('shows how long audit events are kept and the minimum', async () => {
    const shown = await card({ days: 730, origin: 'console', saved: 730, savedUnreadable: false });
    expect(shown.getByText('Audit events').nextElementSibling?.textContent).toBe('730 days (minimum 90)');
    expect(shown.queryByText(/deployment settings/)).toBeNull();
  });

  it.each([
    [null, false, 'Set in the deployment settings'],
    [730, false, 'Set in the deployment settings. Saved here: 730 days, which applies when the deployment setting is removed.'],
    [null, true, 'Set in the deployment settings. The value saved here cannot be read.'],
  ])('says that the deployment sets it, with what is saved here: %s %s', async (saved, savedUnreadable, text) => {
    const shown = await card({ days: 400, origin: 'deployment', saved, savedUnreadable });
    expect(shown.getByText(/deployment settings/).textContent).toBe(text);
    expect(shown.getByText('Audit events').nextElementSibling?.textContent).toBe('400 days (minimum 90)');
  });

  it('shows no number when the saved value cannot be read, and leaves the switches', async () => {
    const shown = await card({ days: null, origin: null, saved: null, savedUnreadable: true });
    expect(shown.getByRole('alert').textContent).toContain('cannot be read');
    expect(shown.queryByText(/minimum/)).toBeNull();
    expect((await toggle('Ask')).checked).toBe(true);
  });
});
