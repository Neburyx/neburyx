import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AdminAiConnectionTestResponse, AdminAiDataResponse, AdminSetting, AiConnectionOutcome } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { CONNECTION_TEST_WAIT_MS } from '../api/read-wait.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

type Policy = NonNullable<AdminAiDataResponse['policy']>;
type Reply = ApiResult<AdminAiDataResponse>;

const WINDOWS = { deletedRetention: { days: 30, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true }, exportRetention: { days: 7, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true }, retention: { days: 365, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, asOf: '2026-12-29T10:00:00.000Z' } } as const;
const policy = (over: Partial<Policy> = {}): Policy => ({
  provider: { name: 'anthropic', host: 'api.anthropic.com' },
  features: [
    { feature: 'ask', state: 'configured', model: 'model-a' },
    { feature: 'summary', state: 'not-configured', model: 'model-s' },
    { feature: 'assistant', state: 'deployment', model: null },
  ],
  tracing: { state: 'off' },
  assistantContext: null,
  keptDays: { summary: 30, assistant: 14 },
  examples: [],
  ...over,
});
const ok = (value: AdminAiDataResponse['policy'] = policy()): Reply => ({ ok: true, value: { policy: value } });
const failed = (code: 'NETWORK_UNAVAILABLE' | 'ACCESS_DENIED'): Reply => ({ ok: false, failure: code === 'NETWORK_UNAVAILABLE' ? { code } : { code, message: 'You do not have access.', retryable: false, traceId: 'synthetic' } });

function show(...replies: Reply[]) {
  const client: ApiClient = {
    ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
    getAdminSettings: async () => ({ ok: true, value: { items: [], changes: [], ...WINDOWS } }),
    getAdminAiData: async () => (replies.length > 1 ? (replies.shift() as Reply) : (replies[0] as Reply)),
  };
  renderApp('/admin/ai-privacy', client);
}

const card = async () => (await screen.findByRole('heading', { name: 'Model' })).closest('section') as HTMLElement;
const rows = async () => {
  await screen.findByText('Set in');
  return [...(await card()).querySelectorAll('dl > div')].map((row) => [row.querySelector('dt')?.textContent, ...[...row.querySelectorAll('dd')].flatMap((value) => (value.children.length === 0 ? [value.textContent] : [...value.children].map((part) => part.textContent)))]);
};

describe('the Model card of the AI and privacy page', () => {
  it('shows the provider and host, the model and state of each feature, where they are set and tracing', async () => {
    show(ok());
    expect(await rows()).toEqual([
      ['Provider', 'Anthropic · api.anthropic.com'],
      ['Ask', 'model-a · configured'],
      ['AI case summary', 'model-s · not fully set up in the deployment settings'],
      ['Investigation assistant', 'Turned off in the deployment settings'],
      ['Set in', 'deployment settings · read-only here'],
      ['Sends', 'See “Data sent to the model” below'],
      ['Tracing of tool steps', 'Off'],
    ]);
  });

  it.each([
    ['an address with a host', 'traces.example.test:8443', 'traces.example.test:8443'],
    ['an address with none', null, 'the service LANGSMITH_ENDPOINT names'],
  ])('says where traces go, with %s', async (_name, host, named) => {
    show(ok(policy({ tracing: { state: 'on', host } })));
    const text = await card();
    expect(await within(text).findByText(`On: questions, the case data the assistant reads and its replies also go to ${named}, outside this product’s audit`)).toBeTruthy();
    expect(within(text).getByText('Router, view and overview answers are not traced.')).toBeTruthy();
  });

  it('says that an incomplete tracing setup exports nothing', async () => {
    show(ok(policy({ tracing: { state: 'incomplete' } })));
    expect(await screen.findByText('Incomplete: nothing is exported')).toBeTruthy();
  });

  it('has no tracing line while the assistant is turned off by the deployment', async () => {
    show(ok(policy({ tracing: null })));
    await screen.findByText('Set in');
    expect(screen.queryByText('Tracing of tool steps')).toBeNull();
  });

  it('names no provider where none is configured', async () => {
    show(ok(policy({ provider: null, features: [{ feature: 'ask', state: 'no-provider', model: null }] })));
    expect((await rows())[0]).toEqual(['Ask', 'No model provider is configured']);
    expect(screen.queryByText('Provider')).toBeNull();
  });

  it('says that no AI feature is part of the deployment', async () => {
    show(ok(null));
    expect(await screen.findByText('No AI feature is part of this deployment.')).toBeTruthy();
  });

  it('retries a failed read from the keyboard', async () => {
    show(failed('NETWORK_UNAVAILABLE'), ok());
    (await screen.findByRole('button', { name: 'Try again to read the model settings' })).focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('model-a · configured')).toBeTruthy();
  });

  it('removes the page’s data when access is lost', async () => {
    show(failed('ACCESS_DENIED'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: 'Model' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Features' })).toBeNull();
  });
});

const sent = async () => (await screen.findByRole('heading', { name: 'Data sent to the model' })).closest('section') as HTMLElement;

describe('the Data sent to the model card', () => {
  const all = policy({
    features: [
      { feature: 'ask', state: 'configured', model: 'model-a' },
      { feature: 'summary', state: 'configured', model: 'model-s' },
      { feature: 'assistant', state: 'configured', model: 'model-t' },
    ],
    assistantContext: { text: true, turns: 3 },
  });

  it('has a part for each feature that is set up, each with what its audit record holds, and no control', async () => {
    show(ok(all));
    const region = await sent();
    expect(within(region).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Ask', 'AI case summary', 'Investigation assistant']);
    expect(within(region).getAllByText(/^Each model call is recorded in the audit log/u)).toHaveLength(3);
    for (const role of ['button', 'checkbox', 'switch', 'textbox', 'combobox', 'radio'] as const) expect(within(region).queryByRole(role)).toBeNull();
    expect(region.textContent).not.toMatch(/never sent|placeholders only/iu);
  });

  it.each([
    [true, 'Sent to the tool steps'],
    [false, 'Not sent'],
  ])('shows the deployment’s context settings locked, with text %s', async (text, shown) => {
    show(ok({ ...all, assistantContext: { text, turns: 5 } }));
    const region = await sent();
    expect(within(region).getByText(shown)).toBeTruthy();
    expect(within(region).getByText('5')).toBeTruthy();
    expect(within(region).getByText('Set in the deployment settings, read-only here')).toBeTruthy();
  });

  it('shows one sentence of each feature and the days calls are kept, with the rest closed under Details', async () => {
    show(ok(all));
    const region = await sent();
    for (const feature of ['Ask', 'AI case summary', 'Investigation assistant']) expect((within(region).getByLabelText(`Details of ${feature}`).closest('details') as HTMLDetailsElement).open).toBe(false);
    expect(within(region).getByText('Sent text and replies are kept in the application database for 30 days.')).toBeTruthy();
    expect(within(region).getByText('Sent text and replies are kept in the application database for 14 days, or until their thread is cleared (drafted summaries for 30 days); each thread’s questions and answers until it is cleared.')).toBeTruthy();
    expect([...region.querySelectorAll('.ai-privacy-brief')].map((line) => /see Details\.$|Nothing read from the graph\.$/u.test(line.textContent ?? ''))).toEqual([true, true, true]);
  });

  it.each([
    ['clear', 'until it is cleared or the investigation is closed, archived or deleted.', 'by them or when the investigation is closed, archived or deleted. Clearing it, themselves or at such a close, also blanks'],
    ['keep', 'until it is cleared or the investigation is deleted.', 'by them or when the investigation is deleted; closing or archiving keeps it. Clearing it, themselves or at a deletion, also blanks'],
  ] as const)('says when a thread is cleared under the rule %s, on the card and in its details', async (threadRetention, brief, details) => {
    show(ok({ ...all, threadRetention }));
    const region = await sent();
    expect(within(region).getByText((line) => line.includes('each thread’s questions and answers') && line.endsWith(brief))).toBeTruthy();
    expect(region.textContent).toContain(details);
  });

  it('claims nothing about a close while the rule cannot be read', async () => {
    show(ok(all));
    expect((await sent()).textContent).not.toMatch(/at such a close|closing or archiving|investigation is (closed|deleted)/u);
  });

  it('names the days of drafted summaries only where they differ', async () => {
    show(ok({ ...all, keptDays: { summary: 30, assistant: 30 } }));
    expect(within(await sent()).queryByText(/drafted summaries for/u)).toBeNull();
  });

  it('leaves out a feature that is not set up', async () => {
    show(ok(policy()));
    const region = await sent();
    expect(within(region).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Ask']);
    expect(within(region).queryByText('Earlier turns used')).toBeNull();
  });

  it('says what a mask leaves, what the application keeps and what a later call holds', async () => {
    show(ok(all));
    const text = (await sent()).textContent ?? '';
    for (const part of [
      'A mask can leave part of a value: the first letter of each word of a name, the first letter of an email address, or the country code and last two digits of a phone number.',
      'for the days NEBURYX_SUMMARY_RUN_RETENTION_DAYS sets.',
      'for the days NEBURYX_ASSISTANT_RUN_RETENTION_DAYS sets.',
      'Each person’s thread also keeps their questions and the answers',
      'which of them are selected and which one the investigation was opened on',
      'with the titles, IDs, properties and relationships of the elements in view.',
      'An answer that is not accepted also gets back what was removed from it and why.',
    ])
      expect(text).toContain(part);
  });

  it('marks a feature that is set up and turned off in the console, and follows the switch', async () => {
    const setting = (on: boolean, version: number): AdminSetting => ({ key: 'features.summary', on, available: on, reason: on ? null : 'console', origin: on ? 'default' : 'console', changeable: true, version, saved: on ? null : false });
    let current = setting(true, 1);
    const client: ApiClient = {
      ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
      getAdminSettings: async () => ({ ok: true, value: { items: [current], changes: [], ...WINDOWS } }),
      putAdminSetting: async (_key, input) => {
        current = setting(input.value, input.expectedVersion + 1);
        return { ok: true, value: current };
      },
      getAdminAiData: async () => ok(all),
    };
    renderApp('/admin/ai-privacy', client);
    const off = 'Turned off here: nothing is sent while it is off. When on, it sends:';
    const region = await sent();
    expect(within(region).queryByText(off)).toBeNull();
    expect(screen.queryByText(/· turned off here/u)).toBeNull();
    const drafting = () => within(region).queryAllByText(/drafted summary/u).length;
    expect(within(region).getByText(/with an attached summary/u)).toBeTruthy();
    expect(drafting()).toBe(2);
    await userEvent.click(screen.getByRole('switch', { name: 'AI case summary' }));
    expect(await within(region).findByText(off)).toBeTruthy();
    // the two assistant sentences drop it; the assistant cannot draft one while the summary is off
    expect(drafting()).toBe(0);
    expect(within(region).queryByText(/with an attached summary/u)).toBeNull();
    expect(within(region).getByText(/stored AI notes\. Where a typology is set/u)).toBeTruthy();
    expect((await rows())[2]).toEqual(['AI case summary', 'model-s · configured · turned off here']);
    expect(within(region).getAllByText(off)).toHaveLength(1);
    await userEvent.click(screen.getByRole('switch', { name: 'AI case summary' }));
    await vi.waitFor(() => expect(within(region).queryByText(off)).toBeNull());
    expect((await rows())[2]).toEqual(['AI case summary', 'model-s · configured']);
  });

  it('keeps the lower cards with the switch when the read after a save fails', async () => {
    const off: AdminSetting = { key: 'features.summary', on: false, available: false, reason: 'console', origin: 'console', changeable: true, version: 2, saved: false };
    let reads = 0;
    const client: ApiClient = {
      ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
      getAdminSettings: async () => ((reads += 1) === 1 ? { ok: true, value: { items: [off], changes: [], ...WINDOWS } } : { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
      putAdminSetting: async () => ({ ok: true, value: { ...off, on: true, available: true, reason: null, version: 3, saved: true } }),
      getAdminAiData: async () => ok(all),
    };
    renderApp('/admin/ai-privacy', client);
    const region = await sent();
    const text = 'Turned off here: nothing is sent while it is off. When on, it sends:';
    expect(within(region).getByText(text)).toBeTruthy();
    await userEvent.click(screen.getByRole('switch', { name: 'AI case summary' }));
    expect(await screen.findByText('Last known settings')).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'AI case summary' }) as HTMLInputElement).checked).toBe(true);
    expect(within(region).queryByText(text)).toBeNull();
    expect(screen.queryByText(/· turned off here/u)).toBeNull();
  });

  it('names no drafted summary where the case summary is not set up', async () => {
    show(ok({ ...all, features: all.features.filter(({ feature }) => feature !== 'summary') }));
    const text = (await sent()).textContent ?? '';
    expect(text).toContain('For the routing call, an answer from the view and an overview,');
    expect(text).not.toContain('drafted summary');
    expect(text).not.toContain('attached summary');
  });

  it.each([
    [['ask', 'summary', 'assistant'], true],
    [['ask', 'assistant'], false],
  ] as const)('shows the example with an attached summary only while the case summary is on (%s)', async (features, there) => {
    const examples = ['Router', 'With a summary'].map((title) => ({ feature: 'assistant' as const, title, sections: [], ...(title === 'With a summary' ? { needs: 'summary' as const } : {}) }));
    show(ok({ ...all, features: all.features.filter(({ feature }) => (features as readonly string[]).includes(feature)), examples }));
    await sent();
    expect(screen.getByText('Router')).toBeTruthy();
    expect(screen.queryByText('With a summary') !== null).toBe(there);
  });

  it('says nothing is sent where no feature is set up', async () => {
    show(ok(policy({ features: [{ feature: 'ask', state: 'no-provider', model: null }] })));
    expect(within(await sent()).getByText('Nothing is sent to a model while no AI feature is set up.')).toBeTruthy();
  });

  it('is not there without an AI feature, before an answer or after lost access', async () => {
    show(ok(null));
    await screen.findByText('No AI feature is part of this deployment.');
    expect(screen.queryByRole('heading', { name: 'Data sent to the model' })).toBeNull();
  });
});

describe('the What the model receives card', () => {
  const examples: Policy['examples'] = [{ feature: 'ask', title: 'Ask: a question', sections: [{ title: 'Instructions', text: '[your classification instructions]' }, { title: 'Content', text: 'Which groups is item-1 a member of?' }] }];

  it('says the data is made up and opens an example from the keyboard', async () => {
    show(ok(policy({ examples })));
    const region = (await screen.findByRole('heading', { name: 'What the model receives' })).closest('section') as HTMLElement;
    expect(within(region).getByText('Made-up data, put together the way a real request is. Where a real request holds text from a file of yours, the example shows its name in square brackets. Which reads a tool step offers depends on the deployment, the source and the person, so the example of tool steps shows a sample.')).toBeTruthy();
    const disclosure = within(region).getByText('Ask: a question').closest('details') as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    await userEvent.click(within(region).getByText('Ask: a question'));
    expect(disclosure.open).toBe(true);
    expect(within(region).getByRole('heading', { name: 'Instructions' })).toBeTruthy();
    expect(within(region).getByText('[your classification instructions]')).toBeTruthy();
  });

  it('stands before the latest changes and gives each long block a name a keyboard can reach', async () => {
    show(ok(policy({ examples })));
    await screen.findByRole('heading', { name: 'What the model receives' });
    const titles = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(titles).toEqual(['Features', 'Model', 'Data sent to the model', 'Retention', 'What the model receives', 'Latest changes']);
    await userEvent.click(screen.getByText('Ask: a question'));
    const block = screen.getByRole('region', { name: 'Ask: a question: Content' });
    block.focus();
    expect(document.activeElement).toBe(block);
  });

  it('is absent where there is no example', async () => {
    show(ok(policy()));
    await screen.findByRole('heading', { name: 'Data sent to the model' });
    expect(screen.queryByRole('heading', { name: 'What the model receives' })).toBeNull();
  });
});

type Tested = ApiResult<AdminAiConnectionTestResponse>;

const both = policy({
  features: [
    { feature: 'ask', state: 'configured', model: 'model-a' },
    { feature: 'summary', state: 'configured', model: 'model-s' },
  ],
});
const tested = (ask: AiConnectionOutcome, summary: AiConnectionOutcome = 'ok'): Tested => ({
  ok: true,
  value: { testedAt: '2026-03-01T14:05:09.000Z', outcomes: [{ model: 'model-a', features: ['ask'], outcome: ask }, { model: 'model-s', features: ['summary'], outcome: summary }] },
});
const refusal = (code: string, details?: Record<string, unknown>): Tested => ({ ok: false, failure: { code, message: 'synthetic', retryable: true, traceId: 'synthetic', ...(details === undefined ? {} : { details }) } as ApiFailure });

function showTest(test: ApiClient['testAiConnection'], ...replies: Reply[]) {
  const read = replies.length === 0 ? [ok(both)] : replies;
  const client: ApiClient = {
    ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
    getAdminSettings: async () => ({ ok: true, value: { items: [], changes: [], ...WINDOWS } }),
    getAdminAiData: async () => (read.length > 1 ? (read.shift() as Reply) : (read[0] as Reply)),
    testAiConnection: test,
  };
  return renderApp('/admin/ai-privacy', client);
}

const button = () => screen.findByRole('button', { name: /^Test model connection/u });
const press = async () => userEvent.click(await button());
const status = async () => within(await card()).getByRole('status');

describe('Test model connection', () => {
  it.each([
    ['no AI feature is part of the deployment', ok(null)],
    ['no feature is configured', ok(policy({ features: [{ feature: 'ask', state: 'no-provider', model: null }] }))],
  ])('is not offered where %s', async (_name, reply) => {
    showTest(async () => tested('ok'), reply);
    await screen.findByRole('heading', { name: 'Model' });
    await act(async () => undefined);
    expect(screen.queryByRole('button', { name: /^Test model/u })).toBeNull();
  });

  it('says before a press what is sent, and claims no state', async () => {
    showTest(async () => tested('ok'));
    const press = await button();
    expect(document.getElementById(press.getAttribute('aria-describedby') as string)?.textContent).toBe('The test sends a short fixed text to each configured model. Your provider may charge for it.');
    expect((await status()).textContent).toBe('');
    expect(screen.queryByText('Connected')).toBeNull();
  });

  it('is busy, keeps the focus and cannot be pressed again while it runs, then says connected with the time', async () => {
    let answer: (value: Tested) => void = () => undefined;
    const test = vi.fn(() => new Promise<Tested>((resolve) => (answer = resolve)));
    showTest(test);
    (await button()).focus();
    await userEvent.keyboard('{Enter}');
    const busy = screen.getByRole('button', { name: 'Testing…' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    await userEvent.keyboard('{Enter}');
    expect(test).toHaveBeenCalledTimes(1);
    await act(async () => answer(tested('ok')));
    expect(screen.getByText('Connected')).toBeTruthy();
    expect((await status()).textContent).toBe('The models answered at 14:05 UTC. This does not check that every feature works.');
    expect(document.activeElement?.textContent).toBe('Test model connection');
    expect((await rows())[1]).toEqual(['Ask', 'model-a · configured']);
  });

  it('shows each feature how its own model ended where one did not answer, and offers the test again', async () => {
    showTest(async () => tested('ok', 'model-not-found'));
    await press();
    expect((await rows()).slice(1, 3)).toEqual([
      ['Ask', 'model-a · configured', 'Answered'],
      ['AI case summary', 'model-s · configured', 'The provider does not know this model'],
    ]);
    expect(screen.queryByText('Connected')).toBeNull();
    expect(screen.getByRole('button', { name: 'Test model connection again' })).toBeTruthy();
  });

  it.each([
    [refusal('CONFLICT', { reason: 'connection-test-running' }), 'A model connection test is already running. Try again when it has finished.'],
    [refusal('CONFLICT', { reason: 'connection-test-too-soon', retryAfterMs: 20_000 }), expect.stringMatching(/^A model connection test has just run\. You can test again from \d\d:\d\d:\d\d UTC\.$/u)],
    [refusal('AUDIT_UNAVAILABLE'), 'The audit log could not record the test, so no outcome is shown. The models may have been called. Try again.'],
    [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as Tested, 'No answer came. The audit log has what happened.'],
    [refusal('INTERNAL_ERROR'), 'The test did not finish. The audit log has what happened.'],
  ])('says so on the card and on no row (%#)', async (reply, text) => {
    showTest(async () => reply);
    await press();
    expect((await status()).textContent).toEqual(text);
    expect((await rows())[2]).toEqual(['AI case summary', 'model-s · configured']);
    expect(screen.getByRole('button', { name: 'Test model connection again' })).toBeTruthy();
  });

  it('gives up after the longest deadline and a margin, sends once, and says that no answer came', async () => {
    const test = vi.fn((_signal?: AbortSignal) => new Promise<Tested>(() => undefined));
    showTest(test);
    const found = await button();
    vi.useFakeTimers();
    try {
      fireEvent.click(found);
      await act(() => vi.advanceTimersByTimeAsync(CONNECTION_TEST_WAIT_MS - 1));
      expect(screen.getByRole('button', { name: 'Testing…' })).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(1));
    } finally {
      vi.useRealTimers();
    }
    expect((await status()).textContent).toBe('No answer came. The audit log has what happened.');
    expect(test).toHaveBeenCalledTimes(1);
    expect(test.mock.calls[0]?.[0]?.aborted).toBe(true);
    expect(CONNECTION_TEST_WAIT_MS).toBeGreaterThan(600_000);
  });

  it('keeps the earlier outcome when a press comes too soon, and says from when it can be pressed again', async () => {
    const replies = [tested('ok'), refusal('CONFLICT', { reason: 'connection-test-too-soon', retryAfterMs: 20_000 })];
    showTest(async () => replies.shift() as Tested);
    await press();
    await press();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect((await status()).textContent).toMatch(/^The models answered at 14:05 UTC\..*You can test again from \d\d:\d\d:\d\d UTC\.$/u);
  });

  it('marks the line of a model that did not answer, and no line of one that did', async () => {
    showTest(async () => tested('ok', 'model-not-found'));
    await press();
    expect((await screen.findByText('The provider does not know this model')).className).toBe('ai-privacy-test-failed');
    expect(screen.getByText('Answered').className).toBe('');
  });

  it('names a time to test again that is never before the wait ends', async () => {
    showTest(async () => refusal('CONFLICT', { reason: 'connection-test-too-soon', retryAfterMs: 20_000 }));
    const found = await button();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T14:05:09.900Z') });
    try {
      fireEvent.click(found);
      await act(async () => undefined);
      expect((await status()).textContent).toBe('A model connection test has just run. You can test again from 14:05:30 UTC.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the request when the page is left', async () => {
    const test = vi.fn((_signal?: AbortSignal) => new Promise<Tested>(() => undefined));
    const view = showTest(test);
    await press();
    view.unmount();
    expect(test.mock.calls[0]?.[0]?.aborted).toBe(true);
  });

  it.each([
    ['another model', { feature: 'ask', state: 'configured', model: 'model-b' } as const],
    ['another state', { feature: 'ask', state: 'not-configured', model: 'model-a' } as const],
  ])('drops the outcome when a later read shows %s', async (_name, changed) => {
    let reread: (value: Reply) => void = () => undefined;
    let reads = 0;
    const client: ApiClient = {
      ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
      getAdminSettings: async () => ({ ok: true, value: { items: [], changes: [], ...WINDOWS } }),
      getAdminAiData: () => ((reads += 1) === 1 ? Promise.resolve(ok(both)) : new Promise<Reply>((resolve) => (reread = resolve))),
      testAiConnection: async () => tested('ok'),
    };
    renderApp('/admin/ai-privacy', client);
    await press();
    expect(screen.getByText('Connected')).toBeTruthy();
    await act(async () => reread(ok({ ...both, features: [changed, ...both.features.slice(1)] })));
    expect(screen.queryByText('Connected')).toBeNull();
    expect((await status()).textContent).toBe('');
  });

  it('removes the card when the test is refused for lost access', async () => {
    showTest(async () => refusal('ACCESS_DENIED'));
    await press();
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Model' })).toBeNull());
  });
});
