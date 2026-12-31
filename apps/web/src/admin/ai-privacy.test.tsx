import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AdminSetting, AdminSettingsResponse, SettingBlocker, SettingKey } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });
const setting = (key: SettingKey, reason: SettingBlocker | null = null): AdminSetting => ({ key, on: reason !== 'console' && reason !== 'deployment', available: reason === null, reason, origin: reason === 'deployment' ? 'deployment' : reason === 'console' ? 'console' : 'default', changeable: reason === null || reason === 'console', version: 1, saved: null });
const kept = (over: Partial<AdminSettingsResponse['retention']> = {}): AdminSettingsResponse['retention'] => ({ days: 365, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, asOf: '2026-12-29T10:00:00.000Z', ...over });
const settings = (over: Partial<AdminSettingsResponse> = {}): AdminSettingsResponse => ({ deletedRetention: { days: 30, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: false }, exportRetention: { days: 7, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true }, items: [setting('features.ask'), setting('features.summary', 'deployment'), setting('features.assistant', 'console')], changes: [], retention: kept(), ...over });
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
  const list = () => screen.findByRole<HTMLSelectElement>('combobox', { name: 'Audit events' });
  const text = (select: HTMLSelectElement) => select.selectedOptions[0]?.textContent;

  it('shows how long audit events are kept, the minimum and the choices', async () => {
    await card(kept({ days: 400, origin: 'console', saved: 400, version: 2 }));
    const select = await list();
    expect(text(select)).toBe('400 days (minimum 90)');
    expect([...select.options].map((option) => option.value)).toEqual(['90', '180', '365', '400', '730', '1095', '1825', '2555']);
  });

  it.each([
    [null, false, 'Set in the deployment settings'],
    [730, false, 'Set in the deployment settings. Saved here: 730 days, which applies when the deployment setting is removed.'],
    [null, true, 'Set in the deployment settings. The value saved here cannot be read.'],
  ])('says that the deployment sets it, with what is saved here, and takes no change: %s %s', async (saved, savedUnreadable, words) => {
    const shown = await card(kept({ days: 400, origin: 'deployment', saved, savedUnreadable, changeable: false }));
    expect(shown.getByText(/deployment settings/).textContent).toBe(words);
    expect((await list()).disabled).toBe(true);
  });

  it('shows no number when the saved value cannot be read, and leaves the switches', async () => {
    const shown = await card(kept({ days: null, origin: null, savedUnreadable: true, changeable: false }));
    expect(shown.getByRole('alert').textContent).toContain('cannot be read');
    expect(shown.queryByRole('combobox', { name: 'Audit events' })).toBeNull();
    expect((await toggle('Ask')).checked).toBe(true);
  });

  type Answer = Awaited<ReturnType<ApiClient['putAuditRetention']>>;
  const answered = (days: number, version: number): Answer => ({ ok: true, value: kept({ days, origin: 'console', saved: days, version }) });
  function changing(reads: Reply[], writes: Answer[]) {
    const read = reading(reads);
    const sent: unknown[] = [];
    const client: ApiClient = { ...read.client, putAuditRetention: async (body) => (sent.push(body), writes.shift() as Answer) };
    renderApp('/admin/ai-privacy', client);
    return { sent };
  }
  const at = (days: number, version: number) => ok(settings({ retention: kept({ days, version, origin: 'console', saved: days }) }));

  const choose = async (days: string) => {
    await userEvent.selectOptions(await list(), days);
  };
  const saveChoice = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const shorten = () => userEvent.click(screen.getByRole('button', { name: 'Shorten retention' }));

  it('holds a choice until it is saved, and saves a longer one without asking, on the version read', async () => {
    const { sent } = changing([at(365, 2), at(730, 3)], [answered(730, 3)]);
    await choose('730');
    expect(sent).toEqual([]);
    await saveChoice();
    await waitFor(() => expect(sent).toEqual([{ value: 730, expectedVersion: 2 }]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(text(await list())).toBe('730 days (minimum 90)');
  });

  it('asks before it shortens, naming a day the next run cannot reach past, and sends nothing on Cancel', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00.000Z') });
    try {
      const { sent } = changing([at(365, 2)], []);
      await choose('90');
      await saveChoice();
      const dialog = within(screen.getByRole('dialog', { name: 'Keep audit events for 90 days?' }));
      // the run of the next night reaches into 1 October, so the whole of that day is named
      expect(dialog.getByText(/cannot be brought back/).textContent).toContain('from before 2 October 2026');
      await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      expect(sent).toEqual([]);
      expect(document.activeElement).toBe(await list());
      await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(text(await list())).toBe('365 days (minimum 90)');
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a shorter value once it is confirmed, and asks again before a retry of it', async () => {
    const { sent } = changing([at(365, 2)], [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }, answered(90, 3)]);
    await choose('90');
    await saveChoice();
    await shorten();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again to save the setting' }));
    expect(sent).toHaveLength(1);
    await shorten();
    await waitFor(() => expect(sent).toEqual([{ value: 90, expectedVersion: 2 }, { value: 90, expectedVersion: 2 }]));
  });

  it('sends what was confirmed with the version it was asked against, whatever is read while the dialog is open', async () => {
    const { sent } = changing([at(365, 2), at(1825, 3)], [{ ok: false, failure: { code: 'CONFLICT', message: 'Changed.', retryable: false, traceId: 'synthetic' } }]);
    await choose('90');
    await saveChoice();
    // a switch that fails to save reads the settings again, behind the open dialog
    await userEvent.click(screen.getByRole('switch', { name: 'Ask', hidden: true }));
    await waitFor(() => expect([...(document.getElementById('ai-retention-days') as HTMLSelectElement).options].some((option) => option.value === '90')).toBe(true));
    await screen.findByText(/was 1825 days/);
    await shorten();
    await waitFor(() => expect(sent).toContainEqual({ value: 90, expectedVersion: 2 }));
    expect(await screen.findByText('Not saved: someone else changed the audit retention.')).toBeTruthy();
  });

  it('keeps a refused choice, and asks before Save changes sends it when it is shorter than the value read by then', async () => {
    const { sent } = changing([at(365, 2), at(1825, 3), at(730, 4)], [{ ok: false, failure: { code: 'CONFLICT', message: 'Changed.', retryable: false, traceId: 'synthetic' } }, answered(730, 4)]);
    await choose('730');
    await saveChoice();
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Reload' }));
    await screen.findByText('Your unsaved value · was 1825 days');
    expect(text(await list())).toBe('730 days (minimum 90)');
    await saveChoice();
    expect(sent).toHaveLength(1);
    await shorten();
    await waitFor(() => expect(sent).toEqual([{ value: 730, expectedVersion: 2 }, { value: 730, expectedVersion: 3 }]));
  });

  it('shows the failure of a save with the value still in force, and reads again when the deployment has pinned it since', async () => {
    const pinned = ok(settings({ retention: kept({ days: 400, origin: 'deployment', version: 2, changeable: false }) }));
    const { sent } = changing([at(365, 2), pinned], [{ ok: false, failure: { code: 'CONFLICT', message: 'Pinned.', retryable: false, traceId: 'synthetic', details: { reason: 'setting-pinned' } } }]);
    await choose('730');
    await saveChoice();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save the setting.');
    await waitFor(async () => expect((await list()).disabled).toBe(true));
    expect(text(await list())).toBe('400 days (minimum 90)');
    expect(sent).toHaveLength(1);
  });

  it('gives up what a save answered when a later read says the saved value cannot be read', async () => {
    const unreadable = ok(settings({ retention: kept({ days: null, origin: null, savedUnreadable: true, version: 1, changeable: false }) }));
    changing([at(365, 2), unreadable], [answered(730, 3)]);
    await choose('730');
    await saveChoice();
    expect((await screen.findByRole('alert')).textContent).toContain('cannot be read');
    expect(screen.queryByRole('combobox', { name: 'Audit events' })).toBeNull();
  });

  it('lists a change of the retention in days', async () => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ changes: [{ key: 'retention.audit_days', version: 2, from: 365, to: 90, by: 'Avery Quinn', at: '2026-12-30T14:02:00.000Z' }] }))]).client);
    expect((await screen.findByText(/Audit retention/)).textContent).toBe('Audit retention: 365 days → 90 days');
  });
});

describe('the deleted investigations row of the retention card', () => {
  const deleted = (over: Partial<AdminSettingsResponse['deletedRetention']> = {}): AdminSettingsResponse['deletedRetention'] => ({ days: 30, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, ...over });
  const open = async (deletedRetention: AdminSettingsResponse['deletedRetention']) => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ deletedRetention }))]).client);
    await screen.findByRole('heading', { name: 'Retention' });
  };

  it('stands between the audit events and the export files, and says what it applies to', async () => {
    await open(deleted());
    const list = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Deleted investigations' });
    expect(list.value).toBe('30');
    expect(screen.getAllByRole<HTMLSelectElement>('combobox').map((each) => each.labels[0]?.textContent)).toEqual(['Audit events', 'Deleted investigations', 'Exports']);
    expect(screen.getByText('Applies to deletions made from now on, of investigations and of saved patterns.')).toBeTruthy();
  });

  it('cannot be changed while the mapping file sets it, and says where it is set', async () => {
    await open(deleted({ days: 14, origin: 'deployment', changeable: false }));
    expect((await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Deleted investigations' })).disabled).toBe(true);
    expect(screen.getByText('Set in the deployment settings')).toBeTruthy();
  });

  it('saves a shorter value to its own key without asking twice', async () => {
    const user = userEvent.setup();
    const { client } = reading([ok(settings({ deletedRetention: deleted() }))]);
    const putDayRetention = vi.fn(() => Promise.resolve({ ok: true as const, value: deleted({ days: 7, origin: 'console', saved: 7, version: 2 }) }));
    renderApp('/admin/ai-privacy', { ...client, putDayRetention });
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Deleted investigations' }), '7');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(putDayRetention).toHaveBeenCalledWith('retention.deleted_investigations_days', { value: 7, expectedVersion: 1 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows no number while the saved one cannot be read', async () => {
    await open(deleted({ days: null, origin: null, savedUnreadable: true, changeable: false }));
    expect(screen.queryByRole('combobox', { name: 'Deleted investigations' })).toBeNull();
    expect(screen.getByText(/so nothing is deleted/)).toBeTruthy();
  });
});

describe('the exports row of the retention card', () => {
  const exported = (over: Partial<AdminSettingsResponse['exportRetention']> = {}): AdminSettingsResponse['exportRetention'] => ({ days: 7, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, ...over });
  const open = async (exportRetention: AdminSettingsResponse['exportRetention']) => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ exportRetention }))]).client);
    await screen.findByRole('heading', { name: 'Retention' });
  };

  it('shows the days in force', async () => {
    await open(exported({ days: 45, origin: 'console', saved: 45, version: 2 }));
    const list = screen.getByRole('combobox', { name: 'Exports' }) as HTMLSelectElement;
    expect(list.selectedOptions[0]?.textContent).toBe('45 days');
    expect([...list.options].map((option) => option.textContent)).toEqual(['1 day', '7 days', '14 days', '30 days', '45 days', '90 days', '365 days']);
  });

  it('says that the deployment sets it, with the value saved here', async () => {
    await open(exported({ days: 14, origin: 'deployment', saved: 90, version: 2, changeable: false }));
    expect(screen.getByRole('combobox', { name: 'Exports' })).toHaveProperty('disabled', true);
    expect(screen.getByText(/Saved here/).textContent).toBe('Set in the deployment settings. Saved here: 90 days, which applies when the deployment setting is removed.');
  });

  it('shows no number for a saved value that cannot be read, and leaves the other rows', async () => {
    await open(exported({ days: null, origin: null, savedUnreadable: true, changeable: false }));
    expect(screen.getByText(/no export is made/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Exports' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Audit events' })).toBeTruthy();
  });

  const saved = (days: number): AdminSettingsResponse['exportRetention'] => exported({ days, origin: 'console', saved: days, version: 2 });

  it('saves a shorter value without asking twice, and says what it applies to', async () => {
    const put = vi.fn(() => Promise.resolve({ ok: true as const, value: saved(1) }));
    const { client } = reading([ok(settings({ exportRetention: exported() }))]);
    renderApp('/admin/ai-privacy', { ...client, putDayRetention: put });
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Exports' }), '1');
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText('Applies to exports made from now on.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(put).toHaveBeenCalledWith('retention.exports_days', { value: 1, expectedVersion: 1 });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
  });

  it('keeps the choice when someone else changed it, and sends it again only when saved again', async () => {
    const put = vi.fn(() => Promise.resolve({ ok: false as const, failure: { code: 'CONFLICT' as const, message: 'Changed.', retryable: false, traceId: 'synthetic' } }));
    const { client } = reading([ok(settings({ exportRetention: exported() })), ok(settings({ exportRetention: saved(30) }))]);
    renderApp('/admin/ai-privacy', { ...client, putDayRetention: put });
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Exports' }), '90');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Someone else changed the export retention since/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText('Not saved: someone else changed the export retention.')).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Exports' }) as HTMLSelectElement).value).toBe('90');
    expect(put).toHaveBeenCalledTimes(1);
  });
});

describe('the assistant thread row of the retention card', () => {
  const threads = (over: Partial<NonNullable<AdminSettingsResponse['threadRetention']>> = {}): NonNullable<AdminSettingsResponse['threadRetention']> => ({ rule: 'clear', origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, ...over });
  const keeping = () => threads({ rule: 'keep', origin: 'console', saved: 'keep', version: 2 });
  const cleared = () => threads({ origin: 'console', saved: 'clear', version: 3 });
  const list = () => screen.findByRole<HTMLSelectElement>('combobox', { name: 'Assistant threads' });
  const APPLIES = 'Chats are kept only for investigations closed while this is chosen.';

  async function open(read: AdminSettingsResponse['threadRetention'], answer = read, put = vi.fn(() => Promise.resolve({ ok: true as const, value: answer as NonNullable<typeof answer> }))) {
    const { client } = reading([ok(settings({ threadRetention: read })), ok(settings({ threadRetention: answer }))]);
    renderApp('/admin/ai-privacy', { ...client, putThreadRetention: put });
    await screen.findByRole('heading', { name: 'Features' });
    return put;
  }

  it('is absent where the answer holds no chat rule', async () => {
    await open(undefined);
    expect(screen.queryByRole('combobox', { name: 'Assistant threads' })).toBeNull();
  });

  it.each([
    ['saved', 'clear', 'clear', false],
    ['unsaved', 'clear', 'keep', true],
    ['saved', 'keep', 'keep', true],
    ['unsaved', 'keep', 'clear', false],
  ] as const)('says which closes keeping applies to whenever keep is in the list and never with clear: %s, from %s to %s', async (_state, saved, picked, said) => {
    await open(saved === 'keep' ? keeping() : threads());
    if (picked !== saved) await userEvent.selectOptions(await list(), picked);
    expect((await list()).value).toBe(picked);
    expect(screen.queryByText(APPLIES) !== null).toBe(said);
    expect((await list()).hasAttribute('aria-describedby')).toBe(said);
  });

  it('saves keep without asking twice, and then says which closes it applies to', async () => {
    const put = await open(threads(), keeping());
    expect((await list()).value).toBe('clear');
    expect(screen.queryByText(APPLIES)).toBeNull();
    await userEvent.selectOptions(await list(), 'keep');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(put).toHaveBeenCalledWith({ value: 'keep', expectedVersion: 1 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(APPLIES)).toBeTruthy();
  });

  it('asks before clearing, sends nothing when cancelled, and sends the version it asked against', async () => {
    const put = await open(keeping(), cleared());
    await userEvent.selectOptions(await list(), 'clear');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clear assistant chats at a close?' });
    expect(dialog.textContent).toContain('will be deleted now and cannot be restored');
    expect(dialog.textContent).not.toMatch(/\d/);
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(put).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(await list());
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete kept chats' }));
    expect(put).toHaveBeenCalledWith({ value: 'clear', expectedVersion: 2 });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
  });

  it('keeps the choice and says why when the change was not recorded', async () => {
    const put = vi.fn(() => Promise.resolve({ ok: false as const, failure: { code: 'AUDIT_UNAVAILABLE' as const, message: 'The change was not recorded.', retryable: true, traceId: 'synthetic' } }));
    await open(threads(), threads(), put as never);
    await userEvent.selectOptions(await list(), 'keep');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save the setting.');
    expect((await list()).value).toBe('keep');
  });

  it('shows the deployment value, locked, and names what is saved here', async () => {
    await open(threads({ rule: 'keep', origin: 'deployment', saved: 'clear', version: 2, changeable: false }));
    expect((await list()).disabled).toBe(true);
    expect((await list()).value).toBe('keep');
    expect(screen.getByText('Set in the deployment settings. Saved here: Clear when the investigation closes, which applies when the deployment setting is removed.')).toBeTruthy();
  });

  it('shows no list while the saved rule cannot be read', async () => {
    await open(threads({ rule: null, origin: null, savedUnreadable: true, changeable: false }));
    expect(screen.queryByRole('combobox', { name: 'Assistant threads' })).toBeNull();
    expect(screen.getByText(/so no investigation can be closed or archived/)).toBeTruthy();
  });

  it('lists a saved change in words', async () => {
    renderApp('/admin/ai-privacy', reading([ok(settings({ changes: [{ key: 'retention.assistant_threads', version: 2, from: 'clear', to: 'keep', by: 'Avery Quinn', at: '2026-12-30T14:02:00.000Z' }] }))]).client);
    expect(await screen.findByText('Assistant thread retention: Clear when the investigation closes → Keep with the investigation')).toBeTruthy();
  });
});
