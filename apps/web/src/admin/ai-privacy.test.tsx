import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminSetting, AdminSettingsResponse, SettingBlocker, SettingKey } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });
const setting = (key: SettingKey, reason: SettingBlocker | null = null): AdminSetting => ({ key, on: reason !== 'console' && reason !== 'deployment', available: reason === null, reason, origin: reason === 'deployment' ? 'deployment' : reason === 'console' ? 'console' : 'default', changeable: reason === null || reason === 'console', version: 1, saved: null });
const settings = (over: Partial<AdminSettingsResponse> = {}): AdminSettingsResponse => ({ items: [setting('features.ask'), setting('features.summary', 'deployment'), setting('features.assistant', 'console')], changes: [], ...over });
type Reply = ApiResult<AdminSettingsResponse>;
const ok = (value = settings()): Reply => ({ ok: true, value });
const failed = (code: 'NETWORK_UNAVAILABLE' | 'ACCESS_DENIED'): Reply => ({ ok: false, failure: code === 'NETWORK_UNAVAILABLE' ? { code } : { code, message: 'You do not have access.', retryable: false, traceId: 'synthetic' } });

function reading(replies: Reply[], person = admin) {
  let reads = 0;
  const client: ApiClient = { ...clientWith({ me: person, sources: [source('demo')] }), getAdminSettings: async () => (reads++, replies.length > 1 ? (replies.shift() as Reply) : (replies[0] as Reply)) };
  return { client, reads: () => reads };
}

const toggle = (name: string) => screen.findByRole<HTMLInputElement>('switch', { name });

describe('the AI and privacy page', () => {
  it('shows each switch with its state and ties the reason of a locked one to it', async () => {
    renderApp('/admin/ai-privacy', reading([ok()]).client);
    const ask = await toggle('Ask');
    expect(ask.checked).toBe(true);
    expect(ask.disabled).toBe(true);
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
    expect(within(change).getByText('v3')).toBeTruthy();
    expect(change.textContent).toContain('Avery Quinn');
    expect(change.querySelector('time')?.getAttribute('dateTime')).toBe('2026-12-30T14:02:00.000Z');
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
