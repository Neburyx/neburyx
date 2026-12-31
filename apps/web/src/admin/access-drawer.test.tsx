import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminUserGrantsRequest, AdminUserGrantsResponse, DirectoryUser } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const admin = me({ identityMode: 'user_based' });
const person: DirectoryUser = { id: 'person-1', name: 'Taylor Reed', email: 'taylor.reed@example.test', role: 'investigator', status: 'active', lastActiveAt: null, signInName: 'taylor', locked: false, breakGlass: false, version: 1, sources: [] };

const stored = (over: Partial<AdminUserGrantsResponse> = {}): AdminUserGrantsResponse => ({
  userId: 'person-1', role: 'investigator', disabled: false, version: 4, keptElsewhere: false,
  sources: [{ sourceId: 'a', name: 'fincrime', held: true, sensitive: false }, { sourceId: 'b', name: 'claims', held: false, sensitive: false }],
  ...over,
});
const failed = (code: ApiFailure['code'], reason?: string): ApiResult<never> => ({ ok: false, failure: { code, message: 'no', retryable: false, traceId: 't', ...(reason === undefined ? {} : { details: { reason } }) } as ApiFailure });

interface Opened {
  readonly answers?: readonly (AdminUserGrantsResponse | ApiResult<never> | Promise<AdminUserGrantsResponse>)[];
  readonly saves?: readonly ApiResult<{ version: number }>[];
  readonly role?: DirectoryUser['role'];
  readonly self?: string;
  readonly sources?: () => ReturnType<typeof source>[];
}

async function open({ answers = [stored()], saves = [], role = person.role, self = person.id, sources = () => [source('demo')] }: Opened = {}) {
  const sent: AdminUserGrantsRequest[] = [];
  const calls = { reads: 0, lists: 0, shell: 0 };
  const queued = [...saves];
  const client: ApiClient = {
    ...clientWith({ me: admin }),
    getMe: async () => {
      calls.shell += 1;
      return { ok: true, value: me({ identityMode: 'user_based', sources: sources().map((held) => ({ sourceId: held.id, viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true })) }) };
    },
    getSources: async () => ({ ok: true, value: { items: sources(), nextCursor: null } }),
    getAdminUsers: async () => {
      calls.lists += 1;
      return { ok: true, value: { mode: 'user_based', items: [{ ...person, id: self, role }], total: { value: 1, quality: 'exact', scope: 'users' }, nextCursor: null } };
    },
    getAdminUserGrants: async () => {
      const asked = answers[Math.min(calls.reads, answers.length - 1)] ?? stored();
      calls.reads += 1;
      const next = await asked;
      return 'ok' in next ? next : { ok: true, value: next };
    },
    putAdminUserGrants: async (_id, body) => {
      sent.push(body);
      return queued.shift() ?? { ok: true, value: { version: body.expectedVersion + body.changes.length } };
    },
  };
  renderApp('/admin/users', client);
  await userEvent.click(await screen.findByRole('button', { name: 'View access of Taylor Reed' }));
  const drawer = screen.getByRole('complementary', { name: 'View access' });
  await waitFor(() => expect(drawer.textContent).not.toContain('Loading source grants'));
  return { drawer, sent, calls };
}

const box = (drawer: HTMLElement, name: string) => within(drawer).getByRole<HTMLInputElement>('checkbox', { name });
const saveButton = (drawer: HTMLElement) => within(drawer).getByRole<HTMLButtonElement>('button', { name: 'Save changes' });

describe('the access panel', () => {
  afterEach(() => {
    document.body.hidden = false;
  });

  it('does not call a password account read-only, since its access can be changed here', async () => {
    const { drawer } = await open();
    expect(within(drawer).getByText('User-based sign-in')).toBeTruthy();
    expect(drawer.textContent).not.toContain('read-only');
  });

  it('lists every configured source and sends only what was changed, at the version read', async () => {
    const { drawer, sent, calls } = await open({ answers: [stored(), stored({ version: 5 })] });
    expect(box(drawer, 'fincrime').checked).toBe(true);
    expect(box(drawer, 'claims').checked).toBe(false);
    expect(box(drawer, 'View sensitive properties: claims').disabled).toBe(true);
    expect(saveButton(drawer).disabled).toBe(true);
    expect(drawer.textContent).toContain('Changes to roles and grants are versioned and audited. A change applies from the person’s next request.');
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(box(drawer, 'View sensitive properties: claims'));
    await userEvent.click(saveButton(drawer));
    expect(sent).toEqual([{ expectedVersion: 4, changes: [{ sourceId: 'b', held: true, sensitive: true }] }]);
    expect(await within(drawer).findByText('Saved. The change applies from the person’s next request.')).toBeTruthy();
    await waitFor(() => expect([calls.reads, calls.lists]).toEqual([2, 2]));
  });

  it('has nothing to send once a change is taken back', async () => {
    const { drawer } = await open({ answers: [stored({ sources: [{ sourceId: 'a', name: 'fincrime', held: true, sensitive: true }] })] });
    await userEvent.click(box(drawer, 'fincrime'));
    expect(box(drawer, 'View sensitive properties: fincrime').checked).toBe(false);
    await userEvent.click(box(drawer, 'fincrime'));
    expect(box(drawer, 'View sensitive properties: fincrime').checked).toBe(true);
    expect(saveButton(drawer).disabled).toBe(true);
  });

  it.each([
    ['source-not-configured', 'A source in your changes is no longer configured.'],
    ['person-disabled', 'This account is disabled'],
    ['sensitive-not-allowed', 'does not allow a sensitive grant'],
  ])('keeps the draft on %s until the grants are read again', async (reason, words) => {
    const { drawer, sent } = await open({ answers: [stored(), stored({ version: 9 })], saves: [failed('CONFLICT', reason)] });
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(saveButton(drawer));
    expect((await within(drawer).findByRole('alert')).textContent).toContain(words);
    expect(box(drawer, 'claims').checked).toBe(true);
    expect(within(drawer).queryByRole('button', { name: 'Save changes' })).toBeNull();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Reload grants' }));
    await waitFor(() => expect(box(drawer, 'claims').checked).toBe(false));
    expect(sent).toHaveLength(1);
  });

  const conflict = failed('CONFLICT', 'grants-changed');
  const reloadButton = (drawer: HTMLElement) => within(drawer).getByRole<HTMLButtonElement>('button', { name: 'Reload' });
  const theirs = stored({ version: 9, sources: [{ sourceId: 'a', name: 'fincrime', held: true, sensitive: false }, { sourceId: 'b', name: 'claims', held: true, sensitive: true }] });
  /** Ticks claims and fincrime’s sensitive box, then saves after someone else has. */
  async function savedSecond(answers: Opened['answers']) {
    const opened = await open({ ...(answers === undefined ? {} : { answers }), saves: [conflict] });
    await userEvent.click(box(opened.drawer, 'claims'));
    await userEvent.click(box(opened.drawer, 'View sensitive properties: fincrime'));
    await userEvent.click(saveButton(opened.drawer));
    await within(opened.drawer).findByText('Changed elsewhere');
    return opened;
  }

  it('says who saved first is elsewhere, and keeps the ticks on top of the newer grants once reloaded', async () => {
    const { drawer, sent, calls } = await savedSecond([stored(), theirs]);
    expect(within(drawer).getByRole('alert').textContent).toContain('Someone else changed these grants since you opened them. Reload to see their version; your changes are kept.');
    expect(box(drawer, 'claims').checked).toBe(true);
    expect(saveButton(drawer).disabled).toBe(true);
    await userEvent.click(reloadButton(drawer));
    await waitFor(() => expect(within(drawer).queryByText('Changed elsewhere')).toBeNull());
    // their change shows where nothing was ticked, and nothing was saved by reading
    expect(box(drawer, 'View sensitive properties: claims').checked).toBe(true);
    expect(box(drawer, 'View sensitive properties: fincrime').checked).toBe(true);
    expect(sent).toHaveLength(1);
    expect(calls.lists).toBeGreaterThanOrEqual(2);
    await userEvent.click(saveButton(drawer));
    // the tick on claims equals what is stored now, so it is no longer a change
    expect(sent[1]).toEqual({ expectedVersion: 9, changes: [{ sourceId: 'a', held: true, sensitive: true }] });
  });

  it('has nothing left to save when they stored what was ticked', async () => {
    const same = stored({ version: 9, sources: [{ sourceId: 'a', name: 'fincrime', held: true, sensitive: true }, { sourceId: 'b', name: 'claims', held: true, sensitive: false }] });
    const { drawer } = await savedSecond([stored(), same]);
    await userEvent.click(reloadButton(drawer));
    await waitFor(() => expect(within(drawer).queryByText('Changed elsewhere')).toBeNull());
    expect(box(drawer, 'claims').checked).toBe(true);
    expect(saveButton(drawer).disabled).toBe(true);
  });

  it('keeps the ticks and the notice when the reload fails, and reads again on the next press', async () => {
    const { drawer, sent } = await savedSecond([stored(), failed('NETWORK_UNAVAILABLE'), theirs]);
    await userEvent.click(reloadButton(drawer));
    await waitFor(() => expect(within(drawer).getAllByRole('alert')).toHaveLength(2));
    expect(within(drawer).getByText('Changed elsewhere')).toBeTruthy();
    expect(box(drawer, 'claims').checked).toBe(true);
    expect(box(drawer, 'View sensitive properties: fincrime').checked).toBe(true);
    expect(saveButton(drawer).disabled).toBe(true);
    await userEvent.click(reloadButton(drawer));
    await waitFor(() => expect(within(drawer).queryByRole('alert')).toBeNull());
    expect(saveButton(drawer).disabled).toBe(false);
    expect(sent).toHaveLength(1);
  });

  const held = (a: boolean, b: boolean, sensitive: boolean, version: number) => stored({ version, sources: [{ sourceId: 'a', name: 'fincrime', held: a, sensitive: a && sensitive }, { sourceId: 'b', name: 'claims', held: b, sensitive: false }] });

  it.each([
    ['a source ticked and unticked, which they then granted', held(true, false, false, 4), ['claims', 'claims'], held(true, true, false, 9)],
    ['a source unticked and ticked again, which they then removed', held(true, false, false, 4), ['fincrime', 'fincrime'], held(false, false, false, 9)],
    ['a sensitive grant turned on and off, which they then turned on', held(true, false, false, 4), ['View sensitive properties: fincrime', 'View sensitive properties: fincrime'], held(true, false, true, 9)],
    ['a sensitive grant turned off and on, which they then turned off', held(true, false, true, 4), ['View sensitive properties: fincrime', 'View sensitive properties: fincrime'], held(true, false, false, 9)],
  ])('does not undo their save through %s', async (_name, mine, clicks, newer) => {
    const { drawer, sent } = await open({ answers: [mine, newer], saves: [conflict] });
    for (const name of clicks) await userEvent.click(box(drawer, name));
    // something else is ticked, so that there is a save to come second
    const other = newer.sources[0]?.held === false ? 'claims' : 'View sensitive properties: fincrime';
    const touchesSensitive = clicks[0]?.startsWith('View') === true;
    await userEvent.click(box(drawer, touchesSensitive ? 'claims' : other));
    await userEvent.click(saveButton(drawer));
    await userEvent.click(await within(drawer).findByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(within(drawer).queryByText('Changed elsewhere')).toBeNull());
    await userEvent.click(saveButton(drawer));
    const touched = touchesSensitive || clicks[0] === 'fincrime' ? 'a' : 'b';
    expect(sent[1]?.changes.map((change) => change.sourceId)).not.toContain(touched);
    expect(sent[1]?.changes).toHaveLength(1);
    expect(sent[1]?.expectedVersion).toBe(9);
  });

  it('drops a sensitive tick of a person who was disabled meanwhile, so that a removal can still be saved', async () => {
    const before = stored({ sources: [{ sourceId: 'a', name: 'fincrime', held: true, sensitive: true }, { sourceId: 'b', name: 'claims', held: true, sensitive: false }] });
    const { drawer, sent } = await open({ answers: [before, { ...before, disabled: true, version: 9 }], saves: [conflict] });
    await userEvent.click(box(drawer, 'View sensitive properties: fincrime'));
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(saveButton(drawer));
    await userEvent.click(await within(drawer).findByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(within(drawer).queryByText('Changed elsewhere')).toBeNull());
    await userEvent.click(saveButton(drawer));
    expect(sent[1]).toEqual({ expectedVersion: 9, changes: [{ sourceId: 'b', held: false, sensitive: false }] });
  });

  it.each([
    ['the person is not there', failed('NOT_FOUND')],
    ['the caller may no longer read it', failed('ACCESS_DENIED')],
    ['the caller’s access changed while reading', failed('CONFLICT', 'read-access-changed')],
  ])('keeps nothing when the reload is refused because %s', async (_name, refusal) => {
    const { drawer } = await savedSecond([stored(), refusal]);
    await userEvent.click(reloadButton(drawer));
    await waitFor(() => expect(within(drawer).queryByRole('checkbox', { name: 'claims' })).toBeNull());
  });

  it('drops the ticks on Cancel after someone else saved first', async () => {
    const { drawer, sent } = await savedSecond([stored(), theirs]);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'View access of Taylor Reed' }));
    expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: 'View sensitive properties: fincrime' })).checked).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['a change of the caller’s own access', failed('CONFLICT', 'read-access-changed'), 'Your own access changed while saving.'],
    ['a lost answer', failed('NETWORK_UNAVAILABLE'), 'Whether the change was stored is not known here.'],
    ['an unreadable answer', failed('UNREADABLE_RESPONSE'), 'Whether the change was stored is not known here.'],
  ])('does not call a save failed after %s, and shows what is stored', async (_name, answer, words) => {
    const { drawer, calls } = await open({ answers: [stored(), stored({ version: 5 })], saves: [answer] });
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(saveButton(drawer));
    expect((await screen.findByText(new RegExp(words))).textContent).not.toMatch(/failed|Nothing was saved/);
    await waitFor(() => expect(calls.lists).toBeGreaterThanOrEqual(2));
  });

  it('starts the page again after the caller changes their own grants, and says the change was saved', async () => {
    const self = admin.principal.id;
    let mine = [source('demo')];
    const { drawer, calls } = await open({ self, sources: () => mine });
    await userEvent.click(box(drawer, 'claims'));
    mine = [source('demo'), source('claims')];
    await userEvent.click(saveButton(drawer));
    expect(await screen.findByText('Saved. The change applies from the person’s next request.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'View access' })).toBeNull());
    expect(calls.shell).toBeGreaterThanOrEqual(2);
  });

  it('reads the shell again after a lost answer to a change of the caller’s own grants, and still says it is not known', async () => {
    let mine = [source('demo')];
    const { drawer, calls } = await open({ self: admin.principal.id, sources: () => mine, saves: [failed('NETWORK_UNAVAILABLE')] });
    await userEvent.click(box(drawer, 'claims'));
    const before = calls.shell;
    mine = [];
    await userEvent.click(saveButton(drawer));
    await waitFor(() => expect(calls.shell).toBeGreaterThan(before));
    expect(await screen.findByText(/Whether the change was stored is not known here\./)).toBeTruthy();
  });

  it('keeps the draft and says nothing was saved when the record could not be written', async () => {
    const { drawer, sent } = await open({ saves: [failed('AUDIT_UNAVAILABLE')] });
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(saveButton(drawer));
    expect(await within(drawer).findByText(/Nothing was saved\./)).toBeTruthy();
    expect(box(drawer, 'claims').checked).toBe(true);
    await userEvent.click(saveButton(drawer));
    expect(sent).toHaveLength(2);
  });

  it.each([
    ['Saved. The change applies from the person’s next request.', []],
    ['Whether the change was stored is not known here. These are the grants as stored now.', [failed('NETWORK_UNAVAILABLE')]],
  ])('holds the line about what is stored until it has been read: %s', async (line, saves) => {
    let answer: (grants: AdminUserGrantsResponse) => void = () => {};
    const later = new Promise<AdminUserGrantsResponse>((resolve) => { answer = resolve; });
    const { drawer } = await open({ answers: [stored(), later], saves });
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(saveButton(drawer));
    await waitFor(() => expect(saveButton(drawer).disabled).toBe(true));
    expect(within(drawer).queryByText(line)).toBeNull();
    answer(stored({ version: 5 }));
    expect(await within(drawer).findByText(line)).toBeTruthy();
  });

  it('drops the draft and sends nothing on Cancel', async () => {
    const { drawer, sent } = await open();
    await userEvent.click(box(drawer, 'claims'));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('complementary', { name: 'View access' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'View access of Taylor Reed' }));
    expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: 'claims' })).checked).toBe(false);
    expect(sent).toEqual([]);
  });

  it('lets a disabled person lose access and gain none', async () => {
    const { drawer } = await open({ answers: [stored({ disabled: true, keptElsewhere: true })] });
    expect(drawer.textContent).toContain('This account is disabled. Access can be removed, not added or changed.');
    expect(drawer.textContent).toContain('kept, not editable here');
    expect(box(drawer, 'claims').disabled).toBe(true);
    expect(box(drawer, 'View sensitive properties: fincrime').disabled).toBe(true);
    expect(box(drawer, 'fincrime').disabled).toBe(false);
  });

  it.each([
    ['viewer', 'Off · Restricted for Viewer role.'],
    [null, 'Off · no role'],
  ] as const)('offers a %s no sensitive grant and lets a stored one be turned off only', async (role, line) => {
    const preview = { email: 'j•••@•••', phone: '+1 ••••••42' };
    const { drawer, sent } = await open({ role, answers: [stored({ role, sources: [{ sourceId: 'a', name: 'fincrime', held: true, sensitive: true }, { sourceId: 'b', name: 'claims', held: false, sensitive: false }], ...(role === 'viewer' ? { preview } : {}) })] });
    expect(drawer.textContent).toContain(line);
    expect(box(drawer, 'View sensitive properties').disabled).toBe(true);
    expect(drawer.textContent).toContain('would apply after a role change. It can be turned off, not on.');
    expect(within(drawer).queryByRole('checkbox', { name: 'Stored sensitive grant: claims' })).toBeNull();
    if (role === 'viewer') expect(within(drawer).getByRole('region', { name: 'Restricted viewer preview' }).textContent).toBe('Restricted viewer previewj•••@•••+1 ••••••42Masked values only. Source data is unchanged.The two values are made up.');
    expect(within(drawer).queryByRole('link')).toBeNull();
    await userEvent.click(box(drawer, 'Stored sensitive grant: fincrime'));
    await userEvent.click(saveButton(drawer));
    expect(sent[0]?.changes).toEqual([{ sourceId: 'a', held: true, sensitive: false }]);
  });

  it('says the Administrator role gives sensitive properties, with no grant to tick', async () => {
    const { drawer } = await open({ role: 'administrator', answers: [stored({ role: 'administrator' })] });
    expect(drawer.textContent).toContain('View sensitive properties: On · Administrator role');
    expect(within(drawer).getAllByRole('checkbox')).toHaveLength(2);
  });

  it('says an account is not editable when the server does', async () => {
    const { drawer } = await open({ answers: [failed('CONFLICT', 'not-editable')] });
    expect(drawer.textContent).toContain('Not editable');
    expect(within(drawer).queryByRole('checkbox')).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('says when no source is configured, and offers to read a failed one again', async () => {
    const { drawer, calls } = await open({ answers: [failed('NETWORK_UNAVAILABLE'), stored({ sources: [] })] });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Try again to read the source grants' }));
    expect(await within(drawer).findByText('No sources are configured.')).toBeTruthy();
    expect(calls.reads).toBe(2);
  });
});
