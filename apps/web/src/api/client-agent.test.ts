import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE, type ErrorCode } from '@neburyx/contracts';
import { createApiClient, type Fetcher } from './client.js';

const RUN_ID = '0192f000-0000-7000-8000-000000000001';
const refusal = (status: number, code: ErrorCode): Fetcher => async () => new Response(JSON.stringify({ error: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 'trace-1' } }), { status, headers: { 'content-type': 'application/json' } });

describe('the calls of the agent run', () => {
  it('tell an ended session (401) apart from every other refusal, whatever the body says', async () => {
    const ended = await createApiClient(refusal(401, 'NOT_FOUND')).getAgentRunStatus('inv-1', RUN_ID);
    expect(!ended.ok && 'sessionEnded' in ended).toBe(true);
    const missing = await createApiClient(refusal(404, 'NOT_FOUND')).getAgentRunStatus('inv-1', RUN_ID);
    expect(!missing.ok && 'sessionEnded' in missing).toBe(false);
    expect(!missing.ok && missing.failure.code).toBe('NOT_FOUND');
  });

  it('send the start with its key in a header, and read the status and the plan without a cached copy', async () => {
    const fetcher = vi.fn<Fetcher>(async () => new Response(JSON.stringify({ runId: RUN_ID }), { status: 202, headers: { 'content-type': 'application/json' } }));
    const client = createApiClient(fetcher);
    await client.startAgentRun('inv 1', { sourceId: 'a', selection: ['k'], mask: false }, 'key-1');
    const [path, init] = fetcher.mock.calls[0] ?? [];
    expect(path).toBe('/v1/agent/investigations/inv%201/runs');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('key-1');
    await client.getAgentRunStatus('inv-1', RUN_ID);
    expect(fetcher.mock.calls[1]?.[0]).toBe(`/v1/agent/investigations/inv-1/runs/${RUN_ID}`);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ cache: 'no-store' });
    await client.cancelAgentRun('inv-1', RUN_ID);
    expect(fetcher.mock.calls[2]?.[0]).toBe(`/v1/agent/investigations/inv-1/runs/${RUN_ID}/cancel`);
  });

  it('read the waiting step without a cached copy, and post the decision with the wait ID and nothing else', async () => {
    const fetcher = vi.fn<Fetcher>(async () => new Response(JSON.stringify({ accepted: true }), { status: 202, headers: { 'content-type': 'application/json' } }));
    const client = createApiClient(fetcher);
    await client.getAgentRunContinuation('inv-1', RUN_ID);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`/v1/agent/investigations/inv-1/runs/${RUN_ID}/continuation`);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' });
    const decided = await client.decideAgentRun('inv-1', RUN_ID, { waitId: RUN_ID, decision: 'decline' });
    expect(decided).toEqual({ ok: true, value: { accepted: true } });
    const [path, init] = fetcher.mock.calls[1] ?? [];
    expect(path).toBe(`/v1/agent/investigations/inv-1/runs/${RUN_ID}/continuation`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ waitId: RUN_ID, decision: 'decline' });
  });
});
