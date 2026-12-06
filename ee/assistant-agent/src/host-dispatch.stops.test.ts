import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool } from './host-dispatch.js';
import { hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });

function tool(run: () => Promise<never | { status: 'ok'; output: { done: boolean }; citations: [] } | { status: 'failed'; code: string }>, extra: Partial<HostTool> = {}): HostTool {
  return {
    kind: 'read',
    rowsAtMost: () => 1,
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

describe('the rows a read is admitted by', () => {
  const CEILINGS = { steps: 8, rows: 10, pages: 8, reads: 8, concurrentReads: 2, hops: 3, references: 25 };
  /** A result that read the given rows, as the gate counted them. */
  const readRows = (rows: number) => ({ status: 'ok' as const, output: { done: true }, citations: [{ kind: 'read' as const, key: 'r1' }, { kind: 'coverage' as const, key: 'c1' }], coverage: { scope: 'page', retrieved: { quality: 'exact' as const, value: rows, scope: 'page' }, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'not-retrieved' }, uncounted: 0 } });
  /** A read whose runs end only when the test says, each with the rows the test gives it; `seen` keeps the arguments each run got. */
  const heldRead = () => {
    const pending: { end: (outcome: () => Promise<never> | Promise<ReturnType<typeof readRows>> | Promise<{ status: 'refused'; code: string }>) => void }[] = [];
    const seen: Record<string, unknown>[] = [];
    const made = tool(() => Promise.reject(new Error('replaced')), { rowsAtMost: (args) => Number(args.n ?? 1) });
    const probe: HostTool = { ...made, implementation: { ...made.implementation, run: (args) => (seen.push({ ...args }), new Promise((resolve, reject) => pending.push({ end: (outcome) => void outcome().then(resolve as never, reject) }))) as never } };
    return { probe, pending, seen, started: () => pending.length };
  };
  const until = async (ready: () => boolean): Promise<void> => {
    while (!ready()) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it('holds the bound of a read in flight against the rows left, so a second read that would pass them together is refused before it runs', async () => {
    const { dispatch, events } = hostRig({}, { ceilings: CEILINGS as never });
    const held = heldRead();
    dispatch.addTool(held.probe);
    const first = dispatch.run({ callId: 'c-1', name: 'probe', args: { n: 6 } }, control());
    await until(() => held.started() === 1);
    const second = await dispatch.run({ callId: 'c-2', name: 'probe', args: { n: 5 } }, control());
    expect(second).toMatchObject({ outcome: 'over-ceiling', ceiling: 'rows', entry: { limit: 'rows', cost: { reads: 0, pages: 0, rows: 0 } } });
    expect(held.started()).toBe(1);
    expect(parseAuditDetail(events[0]?.detail).step).toMatchObject({ outcome: 'over-ceiling', cost: { reads: 0, pages: 0, rows: 0 } });
    const fits = dispatch.run({ callId: 'c-3', name: 'probe', args: { n: 4 } }, control());
    await until(() => held.started() === 2);
    held.pending[0]?.end(() => Promise.resolve(readRows(6)));
    held.pending[1]?.end(() => Promise.resolve(readRows(4)));
    expect((await first).outcome).toBe('ok');
    expect((await fits).outcome).toBe('ok');
    expect(dispatch.counts().rows).toBe(10);
  });

  it('replaces the hold by the rows a read returned once it ends, so what it did not read is free again', async () => {
    const { dispatch } = hostRig({}, { ceilings: CEILINGS as never });
    const held = heldRead();
    dispatch.addTool(held.probe);
    const first = dispatch.run({ callId: 'c-1', name: 'probe', args: { n: 8 } }, control());
    await until(() => held.started() === 1);
    held.pending[0]?.end(() => Promise.resolve(readRows(2)));
    await first;
    const next = dispatch.run({ callId: 'c-2', name: 'probe', args: { n: 8 } }, control());
    await until(() => held.started() === 2);
    held.pending[1]?.end(() => Promise.resolve(readRows(0)));
    expect((await next).outcome).toBe('ok');
  });

  it.each([
    ['fails', () => Promise.reject(new Error('broke'))],
    ['is refused by its tool', () => Promise.resolve({ status: 'refused' as const, code: 'not-found' })],
    ['is stopped while it reads', () => Promise.reject(new DOMException('aborted', 'AbortError'))],
  ] as const)('releases the whole hold of a read that %s', async (_how, outcome) => {
    const { dispatch } = hostRig({}, { ceilings: CEILINGS as never });
    const held = heldRead();
    dispatch.addTool(held.probe);
    const first = dispatch.run({ callId: 'c-1', name: 'probe', args: { n: 10 } }, control());
    await until(() => held.started() === 1);
    held.pending[0]?.end(outcome as never);
    await first.catch(() => undefined);
    const next = dispatch.run({ callId: 'c-2', name: 'probe', args: { n: 10 } }, control());
    await until(() => held.started() === 2);
    held.pending[1]?.end(() => Promise.resolve(readRows(1)));
    expect((await next).outcome).toBe('ok');
  });

  it('refuses a read that passes the rows the run has left by the run ceiling, charging nothing, and its entry names the limit', async () => {
    let ran = 0;
    const { dispatch, events } = hostRig({}, { ceilings: { ...CEILINGS, rows: 100 } as never, runCeilings: { rows: 20 }, usage: () => ({ steps: 1, reads: 1, rows: 15 }) });
    dispatch.addTool(tool(() => { ran += 1; return Promise.resolve({ status: 'ok', output: { done: true }, citations: [] }); }, { rowsAtMost: (args) => Number(args.n ?? 1) }));
    const refused = await dispatch.run({ callId: 'c-1', name: 'probe', args: { n: 6 } }, control());
    expect(refused).toMatchObject({ outcome: 'over-ceiling', ceiling: 'run-rows', entry: { limit: 'run-rows', cost: { reads: 0, pages: 0, rows: 0 } } });
    expect(ran).toBe(0);
    expect(dispatch.counts()).toMatchObject({ steps: 0, reads: 0, rows: 0 });
    expect(parseAuditDetail(events[0]?.detail).step).toMatchObject({ outcome: 'over-ceiling', cost: { reads: 0, pages: 0, rows: 0 } });
  });

  it('runs a read whose bound fits with the arguments it was given and no note', async () => {
    const { dispatch } = hostRig({}, { ceilings: CEILINGS as never });
    const held = heldRead();
    dispatch.addTool(held.probe);
    const ran = dispatch.run({ callId: 'c-1', name: 'probe', args: { n: 10 } }, control());
    await until(() => held.started() === 1);
    held.pending[0]?.end(() => Promise.resolve(readRows(3)));
    const done = await ran;
    expect(held.seen).toEqual([{ n: 10 }]);
    expect(done.text).not.toContain('Limit clamped');
    expect(done.outcome).toBe('ok');
  });

  it('never registers a read tool that declares no bound, so a call by its name reaches nothing', async () => {
    let ran = 0;
    const { dispatch } = hostRig();
    const unbounded = tool(() => { ran += 1; return Promise.resolve({ status: 'ok', output: { done: true }, citations: [] }); });
    const { rowsAtMost: _dropped, ...withoutBound } = unbounded;
    expect(dispatch.addTool(withoutBound)).toBe(false);
    expect(dispatch.offers().map((offer) => offer.name)).not.toContain('probe');
    await dispatch.dispatch({ callId: 'c-1', name: 'probe', args: {} }, control());
    expect(ran).toBe(0);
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
