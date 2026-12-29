// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createAppClient } from './app-client.js';
import { createClientState } from './state/client-state.js';

const answered = (headers: Readonly<Record<string, string>>) => () => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json', ...headers } }));

describe('the client of the application', () => {
  it('holds masking on for the source an answer says was made under the masking floor', async () => {
    const state = createClientState();
    const client = createAppClient(state, false, answered({ 'x-neburyx-mask-floor': 'policy', 'x-neburyx-mask-source': 'demo' }));
    await client.getSources();
    await vi.waitFor(() => expect(state.maskRuleOf('demo')).toBe('locked'));
  });

  it('holds nothing on after an answer that names no floor', async () => {
    const state = createClientState();
    const client = createAppClient(state, false, answered({}));
    await client.getSources();
    await new Promise((done) => setTimeout(done, 10));
    expect(state.maskRuleOf('demo')).not.toBe('locked');
  });
});
