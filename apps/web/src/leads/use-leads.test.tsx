import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResultResponse, ReadRefsResponse } from '@neburyx/contracts';
import type { AgentCallResult, ApiClient, ApiResult } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { node } from '../state/test-data.js';
import { entityKey, leadOf, resultOf, RUN_ID, SOURCE } from './leads-test-kit.js';
import { useLeads } from './use-leads.js';

afterEach(cleanup);

const ok = <T,>(value: T): ApiResult<T> => ({ ok: true, value });
const RESULT = resultOf([leadOf(1, [entityKey('e-1')])]);

interface Deferred {
  readonly answer: Promise<AgentCallResult<AgentRunResultResponse>>;
  resolve(value: AgentCallResult<AgentRunResultResponse>): void;
}

function deferred(): Deferred {
  let resolve: Deferred['resolve'] = () => undefined;
  const answer = new Promise<AgentCallResult<AgentRunResultResponse>>((done) => {
    resolve = done;
  });
  return { answer, resolve };
}

const readsAll = vi.fn<ApiClient['readRefs']>(async (request) =>
  ok<ReadRefsResponse>({ nodes: request.entities.map((ref) => node(SOURCE, ref.stableId)), edges: [], missing: { entities: [], edges: [] } }),
);

function bound(): ClientState {
  const state = createClientState();
  state.bindSource(SOURCE);
  return state;
}

function hook(client: ApiClient, initial: { readonly mask: boolean } = { mask: false }, state: ClientState = bound()) {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>{children}</ClientStateProvider>
    </ApiClientProvider>
  );
  return renderHook(({ mask }: { readonly mask: boolean }) => useLeads({ investigationId: 'inv-1', runId: RUN_ID, mask }), { wrapper, initialProps: initial });
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let round = 0; round < 5; round += 1) await Promise.resolve();
  });
};

describe('the leads of a displayed run', () => {
  it('asks the route again on every display and keeps nothing of the answer in storage or the address', async () => {
    const getAgentRunResult = vi.fn<ApiClient['getAgentRunResult']>(async () => ok(RESULT));
    const client = fakeClient({ getAgentRunResult, readRefs: readsAll });
    const before = { local: localStorage.length, session: sessionStorage.length, url: window.location.href };
    const first = hook(client);
    await flush();
    expect(first.result.current.state.kind).toBe('ready');
    first.unmount();
    const second = hook(client);
    await flush();
    expect(second.result.current.state.kind).toBe('ready');
    expect(getAgentRunResult).toHaveBeenCalledTimes(2);
    expect({ local: localStorage.length, session: sessionStorage.length, url: window.location.href }).toEqual(before);
  });

  it('makes one request for two displays of the same run while the first is out', async () => {
    const out = deferred();
    const getAgentRunResult = vi.fn<ApiClient['getAgentRunResult']>(() => out.answer);
    const client = fakeClient({ getAgentRunResult, readRefs: readsAll });
    const first = hook(client);
    const second = hook(client);
    out.resolve(ok(RESULT));
    await flush();
    expect(getAgentRunResult).toHaveBeenCalledTimes(1);
    expect([first.result.current.state.kind, second.result.current.state.kind]).toEqual(['ready', 'ready']);
  });

  it('drops an answer that arrives after the view is gone', async () => {
    const out = deferred();
    const client = fakeClient({ getAgentRunResult: () => out.answer, readRefs: readsAll });
    const shown = hook(client);
    const seen = shown.result.current.state;
    shown.unmount();
    out.resolve(ok(RESULT));
    await flush();
    expect(seen.kind).toBe('loading');
    expect(shown.result.current.state.kind).toBe('loading');
  });

  it('clears what is shown when the mask changes, reads again under the new one, and never shows a read of the old mask', async () => {
    const outs = [deferred(), deferred()];
    let asked = 0;
    const client = fakeClient({ getAgentRunResult: () => outs[asked++]?.answer ?? new Promise(() => undefined), readRefs: readsAll });
    const shown = hook(client);
    shown.rerender({ mask: true });
    expect(shown.result.current.state.kind).toBe('loading');
    outs[0]?.resolve(ok(RESULT));
    await flush();
    expect(shown.result.current.state.kind).toBe('loading');
    outs[1]?.resolve(ok(RESULT));
    await flush();
    const state = shown.result.current.state;
    expect(state.kind === 'ready' ? state.mask : undefined).toBe(true);
    expect(readsAll.mock.calls.at(-1)?.[0].mask).toBe(true);
  });

  it('asks afresh on Try again after an error', async () => {
    const answers: AgentCallResult<AgentRunResultResponse>[] = [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }, ok(RESULT)];
    const getAgentRunResult = vi.fn<ApiClient['getAgentRunResult']>(async () => answers.shift() ?? ok(RESULT));
    const shown = hook(fakeClient({ getAgentRunResult, readRefs: readsAll }));
    await flush();
    expect(shown.result.current.state.kind).toBe('could-not-read');
    act(() => shown.result.current.retry());
    expect(shown.result.current.state.kind).toBe('loading');
    await flush();
    expect(shown.result.current.state.kind).toBe('ready');
    expect(getAgentRunResult).toHaveBeenCalledTimes(2);
  });

  it('reads nothing where no source is bound', async () => {
    const getAgentRunResult = vi.fn<ApiClient['getAgentRunResult']>(async () => ok(RESULT));
    const shown = hook(fakeClient({ getAgentRunResult, readRefs: readsAll }), { mask: false }, createClientState());
    await flush();
    expect(shown.result.current.state.kind).toBe('could-not-read');
    expect(getAgentRunResult).not.toHaveBeenCalled();
  });
});
