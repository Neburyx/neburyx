import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AdminAiDataResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

type Policy = NonNullable<AdminAiDataResponse['policy']>;
type Reply = ApiResult<AdminAiDataResponse>;

const policy = (over: Partial<Policy> = {}): Policy => ({
  provider: { name: 'anthropic', host: 'api.anthropic.com' },
  features: [
    { feature: 'ask', state: 'configured', model: 'model-a' },
    { feature: 'summary', state: 'not-configured', model: 'model-s' },
    { feature: 'assistant', state: 'deployment', model: null },
  ],
  tracing: { state: 'off' },
  ...over,
});
const ok = (value: AdminAiDataResponse['policy'] = policy()): Reply => ({ ok: true, value: { policy: value } });
const failed = (code: 'NETWORK_UNAVAILABLE' | 'ACCESS_DENIED'): Reply => ({ ok: false, failure: code === 'NETWORK_UNAVAILABLE' ? { code } : { code, message: 'You do not have access.', retryable: false, traceId: 'synthetic' } });

function show(...replies: Reply[]) {
  const client: ApiClient = {
    ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }),
    getAdminSettings: async () => ({ ok: true, value: { items: [], changes: [] } }),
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
      ['Ask', 'model-a', 'Configured'],
      ['AI case summary', 'model-s', 'Not fully set up in the deployment settings'],
      ['Investigation assistant', 'Turned off in the deployment settings'],
      ['Set in', 'deployment settings · read-only here'],
      ['Tracing of the assistant’s tool steps', 'Off'],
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
    expect(screen.queryByText('Tracing of the assistant’s tool steps')).toBeNull();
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
    expect(await screen.findByText('model-a')).toBeTruthy();
  });

  it('removes the page’s data when access is lost', async () => {
    show(failed('ACCESS_DENIED'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: 'Model' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Features' })).toBeNull();
  });
});
