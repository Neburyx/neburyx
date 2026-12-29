import { ExtensionRefusal, parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StepSlot, type HostTool } from './host-dispatch.js';
import { createReadRecord } from './read-record.js';
import { ELEMENT, hostRig, itemsSpec, keysTool } from './testing/host-rig.js';

class AppError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}


const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

function throwing(error: () => unknown, kind: HostTool['kind'] = 'analysis', name = 'breaks'): HostTool {
  return {
    kind,
    ...(kind === 'read' ? { rowsAtMost: () => 1 } : {}),
    implementation: {
      descriptor: { name, version: '1.0.0', kind: kind === 'read' ? 'read' : 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      description: 'Breaks.',
      schema: z.strictObject({}),
      run: () => Promise.reject(error()),
    },
  };
}

describe('a step that ends in an error', () => {
  it('writes one failed event with an unexpected-error code and no message, then lets the error out', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(throwing(() => new Error('the secret detail zqsecret739184')));
    await expect(dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toThrow('the secret detail zqsecret739184');
    expect(events).toHaveLength(1);
    expect(stepOf(events[0])).toMatchObject({ tool: 'breaks', kind: 'analysis', outcome: 'failed', codes: ['unexpected-error'] });
    expect(JSON.stringify(events)).not.toContain('zqsecret739184');
  });

  it('tells its fault hook of an unexpected failure with the tool, its kind and the error\'s kind, never the message; a stop, a denial and an audit failure are not faults', async () => {
    const faults: unknown[] = [];
    const { dispatch } = hostRig({}, { onFault: (fault) => void faults.push(fault) });
    dispatch.addTool(throwing(() => new TypeError('the secret detail zqsecret739184')));
    await expect(dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toThrow();
    expect(faults).toEqual([{ tool: 'breaks', kind: 'analysis', error: 'TypeError' }]);
    const denied = hostRig({}, { onFault: (fault) => void faults.push(fault) });
    denied.dispatch.addTool(throwing(() => new ExtensionRefusal({ code: 'NOT_FOUND' })));
    await expect(denied.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toThrow();
    expect(faults).toHaveLength(1);
    expect(JSON.stringify(faults)).not.toContain('zqsecret739184');
  });

  it('writes one denied event with a zero cost for a source the person may not read', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(throwing(() => new ExtensionRefusal({ code: 'NOT_FOUND' })));
    await expect(dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(events).toHaveLength(1);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'denied', cost: { reads: 0, pages: 0, rows: 0 } });
    expect(stepOf(events[0])?.codes).toBeUndefined();
  });

  it('records the stopped step by the turn\'s reason with its code, cancelled when the request was cancelled and deadline when the turn\'s time was spent, never as refused', async () => {
    const request = new AbortController();
    const cancelled = hostRig({ signal: request.signal });
    cancelled.dispatch.addTool(throwing(() => (request.abort(), new Error('stopped'))));
    await expect(cancelled.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toThrow('stopped');
    expect(stepOf(cancelled.events[0])).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
    const deadline = new AbortController();
    const timed = hostRig({}, { deadline: deadline.signal });
    timed.dispatch.addTool(throwing(() => (deadline.abort(), new Error('stopped'))));
    await expect(timed.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toThrow('stopped');
    expect(stepOf(timed.events[0])).toMatchObject({ outcome: 'deadline', codes: ['deadline'] });
  });

  it('records a step that met a failure of the type rules as failed, not by the turn\'s reason, when the turn stopped during it', async () => {
    const rules = () => Object.assign(new Error('the rules could not be read'), { rulesFailure: 'unread' });
    const request = new AbortController();
    const cancelled = hostRig({ signal: request.signal });
    cancelled.dispatch.addTool(throwing(() => (request.abort(), rules())));
    await expect(cancelled.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ rulesFailure: 'unread' });
    expect(stepOf(cancelled.events[0])).toMatchObject({ outcome: 'failed', codes: ['unexpected-error'] });
    const deadline = new AbortController();
    const timed = hostRig({}, { deadline: deadline.signal });
    timed.dispatch.addTool(throwing(() => (deadline.abort(), rules()), 'read'));
    await expect(timed.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ rulesFailure: 'unread' });
    expect(stepOf(timed.events[0])).toMatchObject({ outcome: 'failed' });
  });

  it('keeps the audit failure of the writer as the error, and writes no second event for an audit refusal the tool itself raised', async () => {
    const down = hostRig({}, {}, 'rejects');
    down.dispatch.addTool(throwing(() => new Error('boom')));
    await expect(down.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    const refused = hostRig();
    refused.dispatch.addTool(throwing(() => new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' })));
    await expect(refused.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(refused.events).toEqual([]);
  });

  it('treats the gate\'s own refusal of a source the person may not read as the extension\'s: a denied event with a zero cost', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(throwing(() => new AppError('NOT_FOUND')));
    await expect(dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(stepOf(events[0])).toMatchObject({ outcome: 'denied', cost: { reads: 0, pages: 0, rows: 0 } });
    expect(stepOf(events[0])?.codes).toBeUndefined();
  });

  it('treats an error that only carries a code, and is not the gate\'s, as any other failure', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(throwing(() => Object.assign(new Error('x'), { code: 'NOT_FOUND' })));
    await expect(dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(stepOf(events[0])).toMatchObject({ outcome: 'failed', codes: ['unexpected-error'] });
  });

  it('lets the audit failure win over a cancel that happens at the same moment, whatever shape the failure has, and writes no event', async () => {
    for (const make of [() => new AppError('AUDIT_UNAVAILABLE'), () => new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' })]) {
      const request = new AbortController();
      const rig = hostRig({ signal: request.signal });
      rig.dispatch.addTool(throwing(() => (request.abort(), make())));
      await expect(rig.dispatch.dispatch({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
      expect(rig.events).toEqual([]);
    }
  });

  it('keeps the page a read was admitted when the read ran and then threw', async () => {
    const rig = hostRig({}, {}, 'ok', { spec: itemsSpec, wrap: (implementation) => ({ ...implementation, run: async (args, control) => (await implementation.run(args, control), Promise.reject(new Error('after the read'))) }) });
    await expect(rig.dispatch.dispatch({ callId: 'c', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } }, control())).rejects.toThrow('after the read');
    expect(rig.calls.readElements).toHaveLength(1);
    expect(stepOf(rig.events[0])).toMatchObject({ kind: 'read', outcome: 'failed', cost: { reads: 1, pages: 1 } });
  });

  it('releases the page of a read that threw before any read was admitted', async () => {
    const rig = hostRig({}, {}, 'ok', { spec: itemsSpec, wrap: (implementation) => ({ ...implementation, run: () => Promise.reject(new Error('before the read')) }) });
    await expect(rig.dispatch.dispatch({ callId: 'c', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } }, control())).rejects.toThrow('before the read');
    expect(rig.calls.readElements).toHaveLength(0);
    expect(stepOf(rig.events[0])).toMatchObject({ outcome: 'failed', cost: { reads: 0, pages: 0 } });
  });

  it('records a failed read with the reads it was admitted, and settles its tool as not recorded', async () => {
    const settled: boolean[] = [];
    const { dispatch, events } = hostRig();
    dispatch.addTool({ ...throwing(() => new Error('read broke'), 'read', 'breaks_read'), settled: (recorded) => void settled.push(recorded) });
    await expect(dispatch.dispatch({ callId: 'c', name: 'breaks_read', args: {} }, control())).rejects.toThrow('read broke');
    expect(stepOf(events[0])).toMatchObject({ kind: 'read', outcome: 'failed' });
    expect(settled).toEqual([false]);
  });
});

describe('an argument refusal with many unknown field names', () => {
  it('names each known or scope field once, every other as `field` once, within the limit of the event, and is never an audit failure', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(keysTool());
    const args: Record<string, unknown> = { keys: 7, sourceId: 'x', mask: true };
    for (let index = 0; index < 80; index += 1) args[`unknown_${index}`] = index;
    const text = await dispatch.dispatch({ callId: 'c', name: 'count_keys', args }, control());
    expect(JSON.parse(text)).toEqual({ status: 'failed', code: 'invalid-arguments' });
    const step = stepOf(events[0]);
    expect(step).toMatchObject({ outcome: 'invalid-arguments' });
    expect([...(step?.fields ?? [])].sort()).toEqual(['field', 'keys', 'mask', 'sourceId']);
    expect(new Set(step?.fields).size).toBe(step?.fields?.length);
    expect(step?.fields?.length).toBeLessThanOrEqual(32);
  });
});

describe('the references a read returned', () => {
  const entity = { entities: [ELEMENT] };

  it('are added to the turn\'s record only after the step\'s event is stored', async () => {
    const record = createReadRecord();
    const { dispatch } = hostRig({}, { record });
    const text = await dispatch.dispatch({ callId: 'c', name: 'get_elements', args: entity }, control());
    expect(JSON.parse(text.split('\n')[0] ?? '').status).toBe('ok');
    expect(record.refs().entities).toEqual([ELEMENT]);
  });

  it('are not added when the event cannot be stored, and nothing is released', async () => {
    const record = createReadRecord();
    const { dispatch, events } = hostRig({}, { record }, 'rejects');
    await expect(dispatch.dispatch({ callId: 'c', name: 'get_elements', args: entity }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(record.refs()).toEqual({ entities: [], edges: [], aggregates: [], derived: [] });
    expect(events).toEqual([]);
  });

  it('are not added when there is no durable writer at all', async () => {
    const record = createReadRecord();
    const { dispatch } = hostRig({}, { record }, 'none');
    await expect(dispatch.dispatch({ callId: 'c', name: 'get_elements', args: entity }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(record.refs().entities).toEqual([]);
  });
});

describe('a value a tool keeps for its step', () => {
  const slot = new StepSlot<string>();
  const holding = (name: string, release: Promise<void>): HostTool => ({
    kind: 'analysis',
    describe: () => [slot.get() ?? 'none'],
    implementation: {
      descriptor: { name, version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false }, outputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      description: 'Holds.',
      schema: z.strictObject({ id: z.string() }),
      run: async (args) => {
        slot.set(String(args.id));
        await release;
        return { status: 'ok', output: {}, citations: [] };
      },
    },
  });

  it('is read by that step alone when two calls with the same arguments overlap', async () => {
    let open: () => void = () => undefined;
    const release = new Promise<void>((resolve) => (open = resolve));
    const { dispatch } = hostRig({}, { ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 } });
    dispatch.addTool(holding('holds', release));
    const first = dispatch.dispatch({ callId: 'a', name: 'holds', args: { id: 'one' } }, control());
    const second = dispatch.dispatch({ callId: 'b', name: 'holds', args: { id: 'two' } }, control());
    open();
    expect((await first).split('\n').at(-1)).toBe('one');
    expect((await second).split('\n').at(-1)).toBe('two');
  });

  it('is not seen outside a step', () => {
    slot.set('x');
    expect(slot.get()).toBeUndefined();
  });
});

describe('the read an analysis step is admitted', () => {
  it('counts against the turn\'s reads and the run\'s, refuses past either, and is not a read of the step\'s own', async () => {
    const turn = hostRig();
    const admitted = Array.from({ length: 8 }, () => turn.dispatch.admitRead());
    expect(admitted).toEqual([true, true, true, true, true, true, false, false]);
    expect(turn.dispatch.counts().reads).toBe(6);
    const run = hostRig({}, { runCeilings: { reads: 2 }, usage: () => ({ steps: 0, reads: 1, rows: 0 }) });
    expect([run.dispatch.admitRead(), run.dispatch.admitRead()]).toEqual([true, false]);
  });
});

describe('the entry of a step that ends in an error after it ran', () => {
  const breaksAfterRead = (signal?: AbortController) => hostRig(signal === undefined ? {} : { signal: signal.signal }, {}, 'ok', {
    spec: itemsSpec,
    wrap: (inner) => ({
      ...inner,
      run: async (args, ...rest) => {
        await inner.run(args, ...rest);
        signal?.abort('cancel');
        throw new Error('broke after the read');
      },
    }),
  });

  it('is held for the caller once, with the step ID, outcome and cost of its stored event, zero rows and the references the gate returned', async () => {
    const { dispatch, events } = breaksAfterRead();
    await expect(dispatch.run({ callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT] } }, control())).rejects.toThrow('broke after the read');
    const step = stepOf(events[0]);
    const failed = dispatch.takeFailedStep();
    expect(failed).toEqual({ stepId: step?.stepId, outcome: 'failed', entry: { tool: 'get_elements', kind: 'read', coverage: [], cost: step?.cost, references: [] } });
    expect(failed?.entry.cost).toMatchObject({ reads: 1, pages: 1, rows: 0 });
    expect(dispatch.takeFailedStep()).toBeUndefined();
  });

  it('records the page cost its event records for a read the signal stopped: none, since nothing of it is used', async () => {
    const { dispatch, events } = breaksAfterRead(new AbortController());
    await expect(dispatch.run({ callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT] } }, control())).rejects.toThrow('broke after the read');
    const failed = dispatch.takeFailedStep();
    expect(failed?.outcome).toBe(stepOf(events[0])?.outcome);
    expect(failed?.entry.cost).toEqual(stepOf(events[0])?.cost);
    expect(failed?.entry.cost).toMatchObject({ reads: 0, pages: 0, rows: 0 });
  });

  it('is gone when the next step starts, and there is none for a step whose event could not be stored', async () => {
    const { dispatch } = breaksAfterRead();
    await expect(dispatch.run({ callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT] } }, control())).rejects.toThrow();
    await dispatch.run({ callId: 'c-2', name: 'no_such_tool', args: {} }, control());
    expect(dispatch.takeFailedStep()).toBeUndefined();
    const down = hostRig({}, {}, 'rejects');
    down.dispatch.addTool(throwing(() => new Error('boom')));
    await expect(down.dispatch.run({ callId: 'c', name: 'breaks', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(down.dispatch.takeFailedStep()).toBeUndefined();
  });
});
