import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool } from './host-dispatch.js';
import { hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });

function tool(run: () => Promise<never | { status: 'ok'; output: { done: boolean }; citations: [] } | { status: 'failed'; code: string }>, extra: Partial<HostTool> = {}): HostTool {
  return {
    kind: 'read',
    ...extra,
    implementation: {
      descriptor: { name: 'probe', version: '1.0.0', kind: 'read', costClass: 'low', inputSchema: { type: 'object', properties: { n: { type: 'number' } }, additionalProperties: false }, outputSchema: { type: 'object', properties: { done: { type: 'boolean' } }, required: ['done'], additionalProperties: false } },
      description: 'Probes.',
      schema: z.strictObject({ n: z.number().optional() }),
      run,
    },
  };
}

describe('a read that is stopped before it ends', () => {
  it('writes one failed step with no cost and no value, and the stop goes on', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(tool(() => Promise.reject(new DOMException('aborted', 'AbortError'))));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'probe', args: { n: 7 } }, control())).rejects.toThrow('aborted');
    expect(events).toHaveLength(1);
    const step = parseAuditDetail(events[0]?.detail).step;
    expect(step).toMatchObject({ tool: 'probe', outcome: 'failed', cost: { reads: 0, pages: 0, rows: 0 } });
  });

  it('keeps the audit failure when the failed step cannot be written', async () => {
    const { dispatch } = hostRig({}, {}, 'rejects');
    dispatch.addTool(tool(() => Promise.reject(new Error('stopped'))));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'probe', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});

describe('the rows a call may return', () => {
  it('refuses before any read a call whose most rows pass the rows left of the turn, and names the ceiling', async () => {
    let ran = 0;
    const { dispatch, events } = hostRig({}, { ceilings: { steps: 5, rows: 10, pages: 5, reads: 5, concurrentReads: 2, hops: 3, references: 25 } as never });
    dispatch.addTool(tool(() => { ran += 1; return Promise.resolve({ status: 'ok', output: { done: true }, citations: [] }); }, { rowsAtMost: (args) => Number(args.n ?? 1) }));
    const refused = await dispatch.run({ callId: 'c-1', name: 'probe', args: { n: 11 } }, control());
    expect(refused.outcome).toBe('over-ceiling');
    expect(refused.ceiling).toBe('rows');
    expect(ran).toBe(0);
    expect(parseAuditDetail(events[0]?.detail).step).toMatchObject({ outcome: 'over-ceiling' });
    const fits = await dispatch.run({ callId: 'c-2', name: 'probe', args: { n: 10 } }, control());
    expect(fits.outcome).not.toBe('over-ceiling');
    expect(ran).toBe(1);
  });
});

describe('the ceiling a result names', () => {
  it('is the one that kept the rest of the turn for the answer when the last step ran', async () => {
    const { dispatch } = hostRig({}, { ceilings: { steps: 1, pages: 5, reads: 5, concurrentReads: 2, hops: 3, references: 25 } as never });
    dispatch.addTool(tool(() => Promise.resolve({ status: 'ok', output: { done: true }, citations: [] })));
    const ran = await dispatch.run({ callId: 'c-1', name: 'probe', args: {} }, control());
    expect(ran.ceiling).toBe('steps');
  });
});

describe('a gate that could not write its own audit record', () => {
  it('ends the step on the audit failure, with the step recorded, instead of giving the model a failed read', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(tool(() => Promise.resolve({ status: 'failed', code: 'audit-unavailable' })));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'probe', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(parseAuditDetail(events[0]?.detail).step).toMatchObject({ outcome: 'failed' });
  });
});

describe('a call made after the turn was stopped', () => {
  it('is refused as a client cancel when the request was cancelled, and as the time ceiling when only the turn\'s time was spent, with nothing read', async () => {
    let ran = 0;
    const work = () => { ran += 1; return Promise.resolve({ status: 'ok' as const, output: { done: true }, citations: [] as [] }); };
    const cancelled = new AbortController();
    cancelled.abort();
    const a = hostRig({ signal: cancelled.signal });
    a.dispatch.addTool(tool(work));
    const first = await a.dispatch.run({ callId: 'c-1', name: 'probe', args: {} }, control());
    expect(first.outcome).toBe('refused');
    expect(parseAuditDetail(a.events[0]?.detail).step).toMatchObject({ outcome: 'refused' });
    const spent = new AbortController();
    spent.abort();
    const b = hostRig({}, { deadline: spent.signal });
    b.dispatch.addTool(tool(work));
    const second = await b.dispatch.run({ callId: 'c-2', name: 'probe', args: {} }, control());
    expect(second).toMatchObject({ outcome: 'over-ceiling', ceiling: 'time' });
    expect(parseAuditDetail(b.events[0]?.detail).step).toMatchObject({ outcome: 'over-ceiling', ceiling: 'time' });
    expect(ran).toBe(0);
  });
});
